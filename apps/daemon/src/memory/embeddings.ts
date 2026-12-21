import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { VaultSearchResult, VaultSemanticStatus } from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";

export const DEFAULT_EMBEDDING_MODEL = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
const MAX_EMBED_CHARS = 3600;
const MIN_SEMANTIC_SIMILARITY = 0.28;

export type EmbedFunction = (text: string) => Promise<Float32Array>;

type FeatureExtractionPipeline = (
  text: string,
  options?: { pooling?: "mean" | "cls" | "none"; normalize?: boolean }
) => Promise<{ data: Float32Array | number[] }>;

export function float32ToUint8(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer.slice(vec.byteOffset, vec.byteOffset + vec.byteLength));
}

export function uint8ToFloat32(bytes: Uint8Array): Float32Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export function normalizeVector(vec: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]!;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (norm === 0 || !Number.isFinite(norm)) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i]! / norm;
  }
  return out;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Reciprocal Rank Fusion (RRF) combining BM25/FTS5 lexical hits and semantic cosine hits.
 * Formula: score(d) = sum( 1 / (k + rank_i(d)) ), with k = 60.
 */
export function reciprocalRankFusion(
  ftsHits: VaultSearchResult[],
  semanticHits: VaultSearchResult[],
  limit: number,
  k = 60
): VaultSearchResult[] {
  const merged = new Map<
    string,
    {
      hit: VaultSearchResult;
      rrfScore: number;
      hasFts: boolean;
      hasSemantic: boolean;
      semanticScore?: number;
    }
  >();

  ftsHits.forEach((hit, idx) => {
    const contrib = 1 / (k + idx + 1);
    merged.set(hit.path, {
      hit: { ...hit },
      rrfScore: contrib,
      hasFts: true,
      hasSemantic: false,
    });
  });

  semanticHits.forEach((hit, idx) => {
    const contrib = 1 / (k + idx + 1);
    const existing = merged.get(hit.path);
    if (existing) {
      existing.rrfScore += contrib;
      existing.hasSemantic = true;
      existing.semanticScore = hit.semanticScore ?? hit.score;
    } else {
      merged.set(hit.path, {
        hit: { ...hit },
        rrfScore: contrib,
        hasFts: false,
        hasSemantic: true,
        semanticScore: hit.semanticScore ?? hit.score,
      });
    }
  });

  return [...merged.values()]
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, limit)
    .map((entry) => ({
      ...entry.hit,
      score: Number(entry.rrfScore.toFixed(5)),
      semanticScore:
        entry.semanticScore !== undefined ? Number(entry.semanticScore.toFixed(4)) : undefined,
      matchMode:
        entry.hasFts && entry.hasSemantic
          ? "hybrid"
          : entry.hasSemantic
            ? "semantic"
            : "fts",
    }));
}

export function hashNoteForEmbedding(title: string, tags: string[], content: string): string {
  return crypto
    .createHash("sha256")
    .update(`${title}\n${tags.join(",")}\n${content}`)
    .digest("hex");
}

function buildEmbedText(title: string, tags: string[], content: string): string {
  const header = tags.length > 0 ? `${title} (${tags.join(", ")})\n\n` : `${title}\n\n`;
  const cleanBody = content
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${header}${cleanBody}`.slice(0, MAX_EMBED_CHARS);
}

function makeSemanticSnippet(content: string, maxLen = 190): string {
  const clean = content
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen).trimEnd()}...`;
}

export interface VaultEmbeddingNoteInput {
  path: string;
  title: string;
  tags: string[];
  content: string;
}

/**
 * Local ONNX multilingual embedding engine for Obsidian Vault semantic search.
 * Reuses `@huggingface/transformers` (zero C++ deps, shared `~/.glados/models` cache)
 * and persists compact Float32 vectors in SQLite `vault_embeddings`.
 */
export class VaultEmbeddingService {
  private readonly cacheDir: string;
  private readonly modelId: string;
  private readonly customEmbedFn?: EmbedFunction;
  private pipelineInstance: FeatureExtractionPipeline | null = null;
  private loadingPromise: Promise<FeatureExtractionPipeline> | null = null;
  private indexing = false;
  private lastIndexedAt: string | null = null;
  private lastError: string | null = null;
  private enabledGetter: () => boolean;

  constructor(
    homeDir: string,
    private readonly database: GladosDatabase,
    options?: {
      modelId?: string;
      embedFn?: EmbedFunction;
      isEnabled?: () => boolean;
    }
  ) {
    this.cacheDir = path.join(homeDir, "models");
    this.modelId = options?.modelId ?? process.env.GLADOS_EMBED_MODEL ?? DEFAULT_EMBEDDING_MODEL;
    this.customEmbedFn = options?.embedFn;
    this.enabledGetter = options?.isEnabled ?? (() => true);
  }

  isEnabled(): boolean {
    return this.enabledGetter();
  }

  isReady(): boolean {
    return Boolean(this.customEmbedFn) || this.pipelineInstance !== null;
  }

  getStatus(totalNotes: number): VaultSemanticStatus {
    return {
      enabled: this.isEnabled(),
      ready: this.isReady(),
      loading: this.loadingPromise !== null,
      indexing: this.indexing,
      model: this.modelId,
      indexedNotes: this.database.countVaultEmbeddings(this.modelId),
      totalNotes,
      lastIndexedAt: this.lastIndexedAt,
      error: this.lastError,
    };
  }

  async ensureLoaded(): Promise<void> {
    if (this.customEmbedFn || this.pipelineInstance) return;
    if (this.loadingPromise) {
      await this.loadingPromise;
      return;
    }

    this.lastError = null;
    fs.mkdirSync(this.cacheDir, { recursive: true });

    this.loadingPromise = (async () => {
      try {
        const transformers = await import("@huggingface/transformers");
        transformers.env.cacheDir = this.cacheDir;
        transformers.env.useFSCache = true;
        transformers.env.useBrowserCache = false;
        transformers.env.allowLocalModels = true;
        transformers.env.allowRemoteModels = true;

        let lastErr: unknown = null;
        for (const dtype of ["q8", "fp32"] as const) {
          try {
            const pipe = (await transformers.pipeline("feature-extraction", this.modelId, {
              dtype,
              device: "cpu",
              cache_dir: this.cacheDir,
            })) as unknown as FeatureExtractionPipeline;
            this.pipelineInstance = pipe;
            return pipe;
          } catch (err) {
            lastErr = err;
          }
        }
        throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      } finally {
        this.loadingPromise = null;
      }
    })();

    await this.loadingPromise;
  }

  async embedText(text: string): Promise<Float32Array> {
    const clean = text.trim();
    if (!clean) return new Float32Array(0);
    if (this.customEmbedFn) {
      return normalizeVector(await this.customEmbedFn(clean));
    }
    await this.ensureLoaded();
    const out = await this.pipelineInstance!(clean, { pooling: "mean", normalize: true });
    const vec = out.data instanceof Float32Array ? out.data : Float32Array.from(out.data);
    return normalizeVector(vec);
  }

  async indexNotes(notes: VaultEmbeddingNoteInput[], forceAll = false): Promise<{
    embedded: number;
    skipped: number;
    total: number;
  }> {
    if (!this.isEnabled()) {
      return { embedded: 0, skipped: notes.length, total: notes.length };
    }
    this.indexing = true;
    this.lastError = null;
    try {
      await this.ensureLoaded();
      const existing = this.database.listVaultEmbeddings(this.modelId);
      const existingByPath = new Map(existing.map((e) => [e.path, e]));
      const activePaths = new Set(notes.map((n) => n.path));

      // Remove stale embeddings for notes no longer present in the vault
      for (const row of existing) {
        if (!activePaths.has(row.path)) {
          this.database.deleteVaultEmbedding(row.path);
        }
      }

      let embedded = 0;
      let skipped = 0;

      for (const note of notes) {
        const hash = hashNoteForEmbedding(note.title, note.tags, note.content);
        const prev = existingByPath.get(note.path);
        if (!forceAll && prev && prev.contentHash === hash && prev.model === this.modelId) {
          skipped += 1;
          continue;
        }
        const vec = await this.embedText(buildEmbedText(note.title, note.tags, note.content));
        if (vec.length > 0) {
          this.database.upsertVaultEmbedding({
            path: note.path,
            model: this.modelId,
            contentHash: hash,
            dim: vec.length,
            vector: float32ToUint8(vec),
          });
          embedded += 1;
        }
      }

      this.lastIndexedAt = new Date().toISOString();
      return { embedded, skipped, total: notes.length };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      this.indexing = false;
    }
  }

  async embedSingleNote(note: VaultEmbeddingNoteInput): Promise<void> {
    if (!this.isEnabled() || !this.isReady()) return;
    const hash = hashNoteForEmbedding(note.title, note.tags, note.content);
    const vec = await this.embedText(buildEmbedText(note.title, note.tags, note.content));
    if (vec.length === 0) return;
    this.database.upsertVaultEmbedding({
      path: note.path,
      model: this.modelId,
      contentHash: hash,
      dim: vec.length,
      vector: float32ToUint8(vec),
    });
    this.lastIndexedAt = new Date().toISOString();
  }

  async search(
    query: string,
    limit = 10,
    options?: { minSimilarity?: number; allowLoad?: boolean }
  ): Promise<VaultSearchResult[]> {
    if (!this.isEnabled()) return [];
    const stored = this.database.listVaultEmbeddings(this.modelId);
    if (stored.length === 0) return [];
    if (!this.isReady() && options?.allowLoad === false) return [];

    const queryVec = await this.embedText(query);
    if (queryVec.length === 0) return [];

    const minSim = options?.minSimilarity ?? MIN_SEMANTIC_SIMILARITY;
    const scored: Array<{ path: string; sim: number }> = [];
    for (const row of stored) {
      const noteVec = uint8ToFloat32(row.vector);
      const sim = cosineSimilarity(queryVec, noteVec);
      if (sim >= minSim) {
        scored.push({ path: row.path, sim });
      }
    }

    scored.sort((a, b) => b.sim - a.sim);
    const top = scored.slice(0, limit);
    if (top.length === 0) return [];

    const selectNote = this.database.db.prepare(
      `SELECT path, title, tags_json, content FROM vault_notes WHERE path = ?`
    );

    const results: VaultSearchResult[] = [];
    for (const item of top) {
      const row = selectNote.get(item.path) as unknown as
        | { path: string; title: string; tags_json: string; content: string }
        | undefined;
      if (!row) continue;
      results.push({
        path: row.path,
        title: row.title,
        tags: JSON.parse(row.tags_json) as string[],
        snippet: makeSemanticSnippet(row.content),
        score: Number(item.sim.toFixed(4)),
        semanticScore: Number(item.sim.toFixed(4)),
        matchMode: "semantic",
      });
    }
    return results;
  }
}

