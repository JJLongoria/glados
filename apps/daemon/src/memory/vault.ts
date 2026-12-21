import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type {
  VaultGraph,
  VaultGraphEdge,
  VaultGraphNode,
  VaultNote,
  VaultNoteSummary,
  VaultSearchResult,
  VaultSemanticStatus,
} from "@glados/shared";
import { GladosDatabase, sanitizeFtsQuery } from "../db/database.js";
import {
  reciprocalRankFusion,
  type VaultEmbeddingService,
} from "./embeddings.js";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const WIKILINK_REGEX = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
const INLINE_TAG_REGEX = /(?:^|\s)#([a-zA-Z0-9_/-]+)/g;

interface ParsedNote {
  title: string;
  tags: string[];
  frontmatter: Record<string, unknown>;
  links: string[];
  body: string;
}

export function normalizeVaultRelPath(inputPath: string): string {
  const cleaned = inputPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
  return cleaned.endsWith(".md") ? cleaned : `${cleaned}.md`;
}

export function normalizeVaultFolderPath(inputFolder: string): string {
  return inputFolder
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/+/g, "/")
    .trim();
}

function noteLinkKey(relPath: string): string {
  const posix = relPath.replace(/\\/g, "/").replace(/\.md$/i, "");
  return posix.toLowerCase();
}

function noteBaseKey(relPath: string): string {
  const base = path.posix.basename(relPath.replace(/\\/g, "/"), ".md");
  return base.toLowerCase();
}

export function parseMarkdownNote(relPath: string, rawContent: string): ParsedNote {
  let frontmatter: Record<string, unknown> = {};
  let body = rawContent;

  const fmMatch = rawContent.match(FRONTMATTER_REGEX);
  if (fmMatch && fmMatch[1]) {
    try {
      const parsed = YAML.parse(fmMatch[1]) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        frontmatter = parsed as Record<string, unknown>;
      }
    } catch {
      frontmatter = {};
    }
    body = rawContent.slice(fmMatch[0].length);
  }

  const tagSet = new Set<string>();
  const fmTags = frontmatter.tags;
  if (Array.isArray(fmTags)) {
    for (const item of fmTags) {
      if (typeof item === "string" && item.trim()) tagSet.add(item.trim().toLowerCase());
    }
  } else if (typeof fmTags === "string") {
    for (const item of fmTags.split(/[,\s]+/)) {
      if (item.trim()) tagSet.add(item.trim().toLowerCase());
    }
  }

  for (const match of body.matchAll(INLINE_TAG_REGEX)) {
    const tag = match[1]?.trim().toLowerCase();
    if (tag) tagSet.add(tag);
  }

  const linkSet = new Set<string>();
  for (const match of body.matchAll(WIKILINK_REGEX)) {
    const target = match[1]?.trim();
    if (target) linkSet.add(target);
  }

  let title =
    typeof frontmatter.title === "string" && frontmatter.title.trim().length > 0
      ? frontmatter.title.trim()
      : "";
  if (!title) {
    const headingMatch = body.match(/^#\s+(.+)$/m);
    if (headingMatch?.[1]) {
      title = headingMatch[1].trim();
    } else {
      title = path.posix.basename(relPath.replace(/\\/g, "/"), ".md");
    }
  }

  return {
    title,
    tags: [...tagSet],
    frontmatter,
    links: [...linkSet],
    body,
  };
}

/**
 * Obsidian-compatible Markdown Vault backed by SQLite FTS5 & wikilinks graph.
 */
export class VaultService {
  private vaultRoot: string;
  private watcher: fs.FSWatcher | null = null;
  private embeddingService?: VaultEmbeddingService;

  constructor(
    vaultRoot: string,
    private readonly database: GladosDatabase
  ) {
    this.vaultRoot = path.resolve(vaultRoot);
  }

  setEmbeddingService(service: VaultEmbeddingService): void {
    this.embeddingService = service;
  }

  getSemanticStatus(): VaultSemanticStatus {
    const totalNotes = this.listNotes().length;
    if (!this.embeddingService) {
      return {
        enabled: false,
        ready: false,
        loading: false,
        indexing: false,
        model: "disabled",
        indexedNotes: 0,
        totalNotes,
        lastIndexedAt: null,
        error: null,
      };
    }
    return this.embeddingService.getStatus(totalNotes);
  }

  async indexSemanticAll(forceAll = false): Promise<{
    embedded: number;
    skipped: number;
    total: number;
    status: VaultSemanticStatus;
  }> {
    if (!this.embeddingService) {
      return { embedded: 0, skipped: 0, total: 0, status: this.getSemanticStatus() };
    }
    const rows = this.database.db
      .prepare(`SELECT path, title, tags_json, content FROM vault_notes`)
      .all() as unknown as Array<{
      path: string;
      title: string;
      tags_json: string;
      content: string;
    }>;
    const notes = rows.map((r) => ({
      path: r.path,
      title: r.title,
      tags: JSON.parse(r.tags_json) as string[],
      content: r.content,
    }));
    const res = await this.embeddingService.indexNotes(notes, forceAll);
    return { ...res, status: this.getSemanticStatus() };
  }

  getRoot(): string {
    return this.vaultRoot;
  }

  setRoot(newRoot: string): void {
    this.stopWatching();
    this.vaultRoot = path.resolve(newRoot);
    fs.mkdirSync(this.vaultRoot, { recursive: true });
    this.reindexAll();
    this.startWatching();
  }

  private resolveSafePath(relPath: string): { absPath: string; relPath: string } {
    const normalized = normalizeVaultRelPath(relPath);
    const absPath = path.resolve(this.vaultRoot, normalized);
    const relativeCheck = path.relative(this.vaultRoot, absPath);
    if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
      throw new Error(`Invalid vault path outside root: ${relPath}`);
    }
    return {
      absPath,
      relPath: relativeCheck.replace(/\\/g, "/"),
    };
  }

  private resolveSafeFolder(relFolder: string): { absPath: string; relPath: string } {
    const normalized = normalizeVaultFolderPath(relFolder);
    if (!normalized) {
      throw new Error("Folder path cannot be empty.");
    }
    const absPath = path.resolve(this.vaultRoot, normalized);
    const relativeCheck = path.relative(this.vaultRoot, absPath);
    if (!relativeCheck || relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
      throw new Error(`Invalid vault folder outside root: ${relFolder}`);
    }
    return {
      absPath,
      relPath: relativeCheck.replace(/\\/g, "/"),
    };
  }

  listFolders(): string[] {
    const folders: string[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        if (entry.isDirectory()) {
          const full = path.join(dir, entry.name);
          const rel = path.relative(this.vaultRoot, full).replace(/\\/g, "/");
          folders.push(rel);
          walk(full);
        }
      }
    };
    walk(this.vaultRoot);
    return folders.sort((a, b) => a.localeCompare(b));
  }

  createFolder(relFolder: string): string {
    const { absPath, relPath } = this.resolveSafeFolder(relFolder);
    fs.mkdirSync(absPath, { recursive: true });
    return relPath;
  }

  moveNote(fromPath: string, toPath: string): VaultNote {
    const src = this.resolveSafePath(fromPath);
    const dst = this.resolveSafePath(toPath);
    if (!fs.existsSync(src.absPath)) {
      throw new Error(`Source note not found: ${src.relPath}`);
    }
    if (src.relPath === dst.relPath) {
      return this.readNote(src.relPath)!;
    }
    if (fs.existsSync(dst.absPath)) {
      throw new Error(`Target note already exists: ${dst.relPath}`);
    }
    fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
    fs.renameSync(src.absPath, dst.absPath);
    this.removeFromIndex(src.relPath);
    this.indexSingleFile(dst.relPath);
    return this.readNote(dst.relPath)!;
  }

  private collectMarkdownFiles(dir: string, acc: string[] = []): string[] {
    if (!fs.existsSync(dir)) return acc;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        this.collectMarkdownFiles(fullPath, acc);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const rel = path.relative(this.vaultRoot, fullPath).replace(/\\/g, "/");
        acc.push(rel);
      }
    }
    return acc;
  }

  reindexAll(): number {
    fs.mkdirSync(this.vaultRoot, { recursive: true });
    const files = this.collectMarkdownFiles(this.vaultRoot);

    this.database.db.exec("DELETE FROM vault_notes; DELETE FROM vault_fts; DELETE FROM vault_links;");

    for (const relPath of files) {
      this.indexSingleFile(relPath);
    }
    return files.length;
  }

  indexSingleFile(relPath: string): void {
    const { absPath, relPath: cleanRel } = this.resolveSafePath(relPath);
    if (!fs.existsSync(absPath)) {
      this.removeFromIndex(cleanRel);
      return;
    }

    const stat = fs.statSync(absPath);
    const content = fs.readFileSync(absPath, "utf8");
    const parsed = parseMarkdownNote(cleanRel, content);
    const updatedAt = stat.mtime.toISOString();

    this.database.db
      .prepare(
        `INSERT OR REPLACE INTO vault_notes (path, title, tags_json, frontmatter_json, content, updated_at, size)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        cleanRel,
        parsed.title,
        JSON.stringify(parsed.tags),
        JSON.stringify(parsed.frontmatter),
        content,
        updatedAt,
        stat.size
      );

    this.database.db.prepare(`DELETE FROM vault_fts WHERE path = ?`).run(cleanRel);
    this.database.db
      .prepare(`INSERT INTO vault_fts (path, title, tags, content) VALUES (?, ?, ?, ?)`)
      .run(cleanRel, parsed.title, parsed.tags.join(" "), content);

    this.database.db.prepare(`DELETE FROM vault_links WHERE source_path = ?`).run(cleanRel);
    const insertLink = this.database.db.prepare(
      `INSERT OR IGNORE INTO vault_links (source_path, target_key) VALUES (?, ?)`
    );
    for (const target of parsed.links) {
      insertLink.run(cleanRel, target.replace(/\\/g, "/").replace(/\.md$/i, "").toLowerCase());
    }

    // Keep semantic vector fresh in background when embeddings model is already loaded
    if (this.embeddingService?.isEnabled() && this.embeddingService.isReady()) {
      void this.embeddingService
        .embedSingleNote({
          path: cleanRel,
          title: parsed.title,
          tags: parsed.tags,
          content,
        })
        .catch(() => {
          // non-fatal background update
        });
    }
  }

  private removeFromIndex(relPath: string): void {
    this.database.db.prepare(`DELETE FROM vault_notes WHERE path = ?`).run(relPath);
    this.database.db.prepare(`DELETE FROM vault_fts WHERE path = ?`).run(relPath);
    this.database.db.prepare(`DELETE FROM vault_links WHERE source_path = ?`).run(relPath);
    this.database.deleteVaultEmbedding(relPath);
  }

  startWatching(): void {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(this.vaultRoot, { recursive: true }, (_event, filename) => {
        if (!filename || !filename.toLowerCase().endsWith(".md")) return;
        const rel = filename.replace(/\\/g, "/");
        if (rel.startsWith(".")) return;
        try {
          this.indexSingleFile(rel);
        } catch {
          // Ignore transient write locks from external editors like Obsidian
        }
      });
    } catch {
      this.watcher = null;
    }
  }

  stopWatching(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  listNotes(): VaultNoteSummary[] {
    const rows = this.database.db
      .prepare(`SELECT path, title, tags_json, updated_at, size FROM vault_notes ORDER BY updated_at DESC`)
      .all() as unknown as Array<{
      path: string;
      title: string;
      tags_json: string;
      updated_at: string;
      size: number;
    }>;

    return rows.map((row) => ({
      path: row.path,
      title: row.title,
      tags: JSON.parse(row.tags_json) as string[],
      updatedAt: row.updated_at,
      size: row.size,
    }));
  }

  readNote(relPath: string): VaultNote | null {
    const { absPath, relPath: cleanRel } = this.resolveSafePath(relPath);
    if (!fs.existsSync(absPath)) return null;
    const stat = fs.statSync(absPath);
    const content = fs.readFileSync(absPath, "utf8");
    const parsed = parseMarkdownNote(cleanRel, content);
    const backlinks = this.getBacklinks(cleanRel);

    return {
      path: cleanRel,
      title: parsed.title,
      tags: parsed.tags,
      frontmatter: parsed.frontmatter,
      content,
      links: parsed.links,
      backlinks,
      updatedAt: stat.mtime.toISOString(),
      size: stat.size,
    };
  }

  writeNote(relPath: string, content: string): VaultNote {
    const { absPath, relPath: cleanRel } = this.resolveSafePath(relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
    this.indexSingleFile(cleanRel);
    return this.readNote(cleanRel)!;
  }

  deleteNote(relPath: string): boolean {
    const { absPath, relPath: cleanRel } = this.resolveSafePath(relPath);
    if (!fs.existsSync(absPath)) return false;
    fs.unlinkSync(absPath);
    this.removeFromIndex(cleanRel);
    return true;
  }

  appendDailyNote(entry: string, date = new Date()): VaultNote {
    const isoDate = date.toISOString().slice(0, 10);
    const timeStr = date.toTimeString().slice(0, 5);
    const dailyPath = `Daily/${isoDate}.md`;
    const existing = this.readNote(dailyPath);

    if (!existing) {
      const initial = `---\ntitle: Diario ${isoDate}\ntags: [daily]\n---\n\n# Diario — ${isoDate}\n\n- **${timeStr}** — ${entry.trim()}\n`;
      return this.writeNote(dailyPath, initial);
    }

    const updated = `${existing.content.trimEnd()}\n- **${timeStr}** — ${entry.trim()}\n`;
    return this.writeNote(dailyPath, updated);
  }

  getBacklinks(relPath: string): string[] {
    const cleanRel = normalizeVaultRelPath(relPath);
    const fullKey = noteLinkKey(cleanRel);
    const baseKey = noteBaseKey(cleanRel);

    const rows = this.database.db
      .prepare(
        `SELECT DISTINCT source_path FROM vault_links
         WHERE target_key = ? OR target_key = ?
         ORDER BY source_path ASC`
      )
      .all(fullKey, baseKey) as unknown as Array<{ source_path: string }>;

    return rows.map((r) => r.source_path).filter((source) => source !== cleanRel);
  }

  search(query: string, limit = 10): VaultSearchResult[] {
    const sanitized = sanitizeFtsQuery(query);
    if (!sanitized) return [];

    const rows = this.database.db
      .prepare(
        `SELECT
           f.path,
           n.title,
           n.tags_json,
           snippet(vault_fts, 3, '**', '**', '...', 24) AS snippet,
           bm25(vault_fts) AS rank
         FROM vault_fts f
         JOIN vault_notes n ON n.path = f.path
         WHERE vault_fts MATCH ?
         ORDER BY rank
         LIMIT ?`
      )
      .all(sanitized, limit) as unknown as Array<{
      path: string;
      title: string;
      tags_json: string;
      snippet: string;
      rank: number;
    }>;

    return rows.map((row) => ({
      path: row.path,
      title: row.title,
      tags: JSON.parse(row.tags_json) as string[],
      snippet: row.snippet,
      score: Math.abs(row.rank),
      matchMode: "fts",
    }));
  }

  /**
   * Hybrid Vault search combining SQLite FTS5 (BM25) + local multilingual semantic embeddings
   * via Reciprocal Rank Fusion (RRF). Gracefully falls back to pure FTS5 if semantic embeddings
   * are disabled, not yet indexed, or unavailable.
   */
  async searchHybrid(
    query: string,
    limit = 10,
    options?: { allowModelLoad?: boolean; minSimilarity?: number }
  ): Promise<VaultSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const ftsHits = this.search(trimmed, Math.max(limit * 2, 16));
    if (!this.embeddingService || !this.embeddingService.isEnabled()) {
      return ftsHits.slice(0, limit);
    }

    try {
      const semanticHits = await this.embeddingService.search(
        trimmed,
        Math.max(limit * 2, 16),
        {
          allowLoad: options?.allowModelLoad ?? false,
          minSimilarity: options?.minSimilarity,
        }
      );
      if (semanticHits.length === 0) {
        return ftsHits.slice(0, limit);
      }
      return reciprocalRankFusion(ftsHits, semanticHits, limit);
    } catch {
      return ftsHits.slice(0, limit);
    }
  }

  getCorePromptFiles(): { soul: string; user: string } {
    const soul = this.readNote("SOUL.md")?.content ?? "Eres GLaDOS, un asistente personal agéntico.";
    const user = this.readNote("USER.md")?.content ?? "";
    return { soul, user };
  }

  getGraph(options?: { includeTagEdges?: boolean; includePhantoms?: boolean }): VaultGraph {
    const includeTagEdges = options?.includeTagEdges ?? false;
    const includePhantoms = options?.includePhantoms ?? true;
    const notes = this.listNotes();
    const folders = this.listFolders();

    const nodeMap = new Map<string, VaultGraphNode>();
    const fullKeyToPath = new Map<string, string>();
    const baseKeyToPath = new Map<string, string>();

    for (const note of notes) {
      const slashIdx = note.path.lastIndexOf("/");
      const folder = slashIdx === -1 ? "" : note.path.slice(0, slashIdx);
      const topFolder = folder ? folder.split("/")[0]! : "(Raíz)";

      nodeMap.set(note.path, {
        id: note.path,
        path: note.path,
        title: note.title,
        folder,
        topFolder,
        tags: note.tags,
        degree: 0,
        inDegree: 0,
        outDegree: 0,
      });

      fullKeyToPath.set(noteLinkKey(note.path), note.path);
      const baseKey = noteBaseKey(note.path);
      if (!baseKeyToPath.has(baseKey)) {
        baseKeyToPath.set(baseKey, note.path);
      }
    }

    const linkRows = this.database.db
      .prepare(`SELECT source_path, target_key FROM vault_links`)
      .all() as unknown as Array<{ source_path: string; target_key: string }>;

    const edges: VaultGraphEdge[] = [];
    const seenEdges = new Set<string>();

    for (const row of linkRows) {
      if (!nodeMap.has(row.source_path)) continue;
      let targetPath =
        fullKeyToPath.get(row.target_key) ?? baseKeyToPath.get(row.target_key) ?? null;

      if (!targetPath) {
        if (!includePhantoms) continue;
        const cleanPhantom = normalizeVaultRelPath(row.target_key);
        targetPath = `phantom:${cleanPhantom}`;
        if (!nodeMap.has(targetPath)) {
          const title = path.posix.basename(cleanPhantom, ".md");
          nodeMap.set(targetPath, {
            id: targetPath,
            path: cleanPhantom,
            title,
            folder: cleanPhantom.includes("/") ? cleanPhantom.slice(0, cleanPhantom.lastIndexOf("/")) : "",
            topFolder: "(Sin crear)",
            tags: [],
            degree: 0,
            inDegree: 0,
            outDegree: 0,
            phantom: true,
          });
        }
      }

      if (targetPath === row.source_path) continue;
      const edgeKey = `wl:${row.source_path}->${targetPath}`;
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);

      edges.push({
        source: row.source_path,
        target: targetPath,
        kind: "wikilink",
      });

      const srcNode = nodeMap.get(row.source_path)!;
      const dstNode = nodeMap.get(targetPath)!;
      srcNode.outDegree += 1;
      srcNode.degree += 1;
      dstNode.inDegree += 1;
      dstNode.degree += 1;
    }

    if (includeTagEdges) {
      const genericTags = new Set(["daily", "knowledge", "note", "general"]);
      const tagBuckets = new Map<string, string[]>();
      for (const note of notes) {
        for (const tag of note.tags) {
          const t = tag.toLowerCase();
          if (genericTags.has(t)) continue;
          const bucket = tagBuckets.get(t) ?? [];
          bucket.push(note.path);
          tagBuckets.set(t, bucket);
        }
      }

      for (const [tag, paths] of tagBuckets.entries()) {
        if (paths.length < 2 || paths.length > 12) continue;
        for (let i = 0; i < paths.length; i++) {
          for (let j = i + 1; j < paths.length; j++) {
            const a = paths[i]!;
            const b = paths[j]!;
            const pairKey = a < b ? `tag:${a}<->${b}` : `tag:${b}<->${a}`;
            if (seenEdges.has(pairKey)) continue;
            seenEdges.add(pairKey);
            edges.push({
              source: a,
              target: b,
              kind: "tag",
              label: `#${tag}`,
            });
          }
        }
      }
    }

    return {
      nodes: [...nodeMap.values()],
      edges,
      folders,
    };
  }

  traverseConnections(
    notePath: string,
    maxDepth = 2
  ): {
    root: { path: string; title: string; folder: string };
    connections: Array<{
      path: string;
      title: string;
      folder: string;
      hop: number;
      via: string;
      direction: "outgoing" | "incoming";
      phantom?: boolean;
    }>;
  } {
    const cleanRel = normalizeVaultRelPath(notePath);
    const graph = this.getGraph({ includeTagEdges: false, includePhantoms: true });
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const rootNode = nodeById.get(cleanRel);
    if (!rootNode) {
      throw new Error(`Note not found in vault: ${cleanRel}`);
    }

    const adj = new Map<string, Array<{ neighbor: string; direction: "outgoing" | "incoming" }>>();
    for (const edge of graph.edges) {
      if (edge.kind !== "wikilink") continue;
      const out = adj.get(edge.source) ?? [];
      out.push({ neighbor: edge.target, direction: "outgoing" });
      adj.set(edge.source, out);

      const inc = adj.get(edge.target) ?? [];
      inc.push({ neighbor: edge.source, direction: "incoming" });
      adj.set(edge.target, inc);
    }

    const depthLimit = Math.max(1, Math.min(3, Math.round(maxDepth)));
    const visited = new Set<string>([cleanRel]);
    const queue: Array<{ id: string; hop: number }> = [{ id: cleanRel, hop: 0 }];
    const connections: Array<{
      path: string;
      title: string;
      folder: string;
      hop: number;
      via: string;
      direction: "outgoing" | "incoming";
      phantom?: boolean;
    }> = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.hop >= depthLimit) continue;

      for (const step of adj.get(current.id) ?? []) {
        if (visited.has(step.neighbor)) continue;
        visited.add(step.neighbor);
        const targetNode = nodeById.get(step.neighbor);
        if (!targetNode) continue;

        connections.push({
          path: targetNode.path,
          title: targetNode.title,
          folder: targetNode.folder,
          hop: current.hop + 1,
          via: current.id,
          direction: step.direction,
          phantom: targetNode.phantom,
        });

        if (!targetNode.phantom) {
          queue.push({ id: step.neighbor, hop: current.hop + 1 });
        }
      }
    }

    return {
      root: { path: rootNode.path, title: rootNode.title, folder: rootNode.folder },
      connections,
    };
  }
}

