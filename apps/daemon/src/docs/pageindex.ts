import crypto from "node:crypto";
import { generateText } from "ai";
import type {
  OmniDocFormat,
  PageIndexCitation,
  PageIndexDoc,
  PageIndexNodeDetail,
  PageIndexNodeSummary,
  PageIndexQueryResult,
} from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "../memory/vault.js";
import type { ModelResolver } from "../models/resolver.js";
import type { AgentRegistry } from "../agents/loader.js";
import type { ConfigStore } from "../config/store.js";
import type { OmniDocService } from "./omnidoc.js";

const PAGE_MARKER_REGEX = /^<!--\s*page:\s*(\d+)\s*-->$/i;
const HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*$/;
const DEFAULT_MAX_LEAF_TOKENS = 3200;

export interface RawTreeNode {
  nodeId: string;
  parentNodeId: string | null;
  orderIndex: number;
  level: number;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  tokenEstimate: number;
  summary: string;
  content: string;
}

export interface PageIndexIndexOptions {
  /** Local file path or URL (converted automatically via OmniDoc) */
  source?: string;
  /** Raw file buffer (uploaded via Web UI) */
  buffer?: Buffer;
  fileName?: string;
  mimeType?: string;
  /** Existing Vault note relative path */
  vaultNotePath?: string;
  /** Raw Markdown input */
  markdown?: string;
  /** Document title override */
  title?: string;
  format?: OmniDocFormat;
  workspaceRoot?: string;
  projectId?: string | null;
  /** Also save converted Markdown to Vault */
  saveToVault?: boolean;
  vaultFolder?: string;
  language?: string;
  /** Enhance node summaries with `system-indexer` LLM when available (default: false for fast indexing unless requested) */
  useLlmSummaries?: boolean;
  maxLeafTokens?: number;
  signal?: AbortSignal;
}

export interface PageIndexQueryOptions {
  query: string;
  docId?: string;
  projectId?: string;
  maxNodes?: number;
  useLlm?: boolean;
  signal?: AbortSignal;
}

// ============================================================================
// Pure Deterministic Tree Builder (Zero Vector DB, Zero Loss of Tables/Code)
// ============================================================================

function stripYamlFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function buildExtractiveSummary(title: string, content: string, maxChars = 240): string {
  const cleaned = content
    .replace(/<!--\s*page:\s*\d+\s*-->/gi, " ")
    .replace(/```[\s\S]*?```/g, " [bloque de código] ")
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .trim();

  if (!cleaned) return `Sección "${title}".`;

  const hasTable = /^\|.+\|$/m.test(content);
  const plainLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\|?[\s:-]+\|[\s|:-]*$/.test(l));

  let summary = "";
  for (const line of plainLines) {
    const normalized = line.replace(/^[-*+]\s+/, "• ").replace(/\|/g, " · ").replace(/\s+/g, " ").trim();
    if (!normalized) continue;
    const candidate = summary ? `${summary} ${normalized}` : normalized;
    if (candidate.length >= maxChars) {
      summary = candidate.slice(0, maxChars - 1).trimEnd() + "…";
      break;
    }
    summary = candidate;
  }

  if (hasTable && !summary.includes("tabla")) {
    const suffix = " [incluye tabla]";
    if (summary.length + suffix.length <= maxChars + 20) {
      summary += suffix;
    }
  }
  return summary || `Sección "${title}".`;
}

interface RawSection {
  level: number;
  title: string;
  lines: string[];
  pages: Set<number>;
}

/**
 * Splits a huge Markdown leaf section into balanced sub-parts without breaking
 * fenced code blocks or Markdown tables.
 */
function splitOversizedContent(
  content: string,
  maxTokens: number
): Array<{ content: string; pages: Set<number> }> {
  if (estimateTokens(content) <= maxTokens) {
    const pages = new Set<number>();
    for (const line of content.split(/\r?\n/)) {
      const pm = line.trim().match(PAGE_MARKER_REGEX);
      if (pm?.[1]) pages.add(Number(pm[1]));
    }
    return [{ content, pages }];
  }

  // Group into atomic blocks (fenced code blocks, tables, or paragraphs)
  const lines = content.split(/\r?\n/);
  const blocks: string[] = [];
  let buf: string[] = [];
  let inFence = false;
  let inTable = false;

  const flush = () => {
    if (buf.length > 0) {
      blocks.push(buf.join("\n"));
      buf = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      if (!inFence) {
        if (inTable) {
          flush();
          inTable = false;
        }
        buf.push(line);
        inFence = true;
      } else {
        buf.push(line);
        inFence = false;
        flush();
      }
      continue;
    }
    if (inFence) {
      buf.push(line);
      continue;
    }
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      if (!inTable && buf.length > 0) flush();
      inTable = true;
      buf.push(line);
      continue;
    }
    if (inTable) {
      flush();
      inTable = false;
    }
    if (trimmed === "") {
      flush();
    } else {
      buf.push(line);
    }
  }
  flush();

  const parts: Array<{ content: string; pages: Set<number> }> = [];
  let currentBlocks: string[] = [];
  let currentTokens = 0;

  const commitPart = () => {
    if (currentBlocks.length === 0) return;
    const text = currentBlocks.join("\n\n").trim();
    const pages = new Set<number>();
    for (const l of text.split(/\r?\n/)) {
      const pm = l.trim().match(PAGE_MARKER_REGEX);
      if (pm?.[1]) pages.add(Number(pm[1]));
    }
    parts.push({ content: text, pages });
    currentBlocks = [];
    currentTokens = 0;
  };

  for (const blk of blocks) {
    const bt = estimateTokens(blk);
    if (currentTokens > 0 && currentTokens + bt > maxTokens) {
      commitPart();
    }
    currentBlocks.push(blk);
    currentTokens += bt;
  }
  commitPart();

  return parts.length > 0 ? parts : [{ content, pages: new Set<number>() }];
}

/**
 * Deterministically parses any Markdown document (with optional `<!-- page: N -->` markers
 * from OmniDoc) into a hierarchical PageIndex tree (`0001`, `0001.01`, …) preserving intact
 * tables, code blocks, and exact page ranges.
 */
export function buildHierarchicalTreeFromMarkdown(
  rawMarkdown: string,
  docTitle: string,
  opts?: { maxLeafTokens?: number }
): { nodes: RawTreeNode[]; pageCount: number; docSummary: string } {
  const maxLeafTokens = opts?.maxLeafTokens ?? DEFAULT_MAX_LEAF_TOKENS;
  const body = stripYamlFrontmatter(rawMarkdown).replace(/\r\n/g, "\n").trim();
  const lines = body.split("\n");

  const sections: RawSection[] = [];
  let currentPage: number | null = null;
  let maxPageSeen = 0;
  let inFence = false;
  let active: RawSection | null = null;

  const startSection = (level: number, title: string): RawSection => {
    const sec: RawSection = {
      level,
      title: title.trim() || docTitle,
      lines: [],
      pages: new Set<number>(),
    };
    if (currentPage !== null) sec.pages.add(currentPage);
    sections.push(sec);
    return sec;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      if (!active) active = startSection(1, docTitle);
      active.lines.push(line);
      continue;
    }

    if (!inFence) {
      const pm = trimmed.match(PAGE_MARKER_REGEX);
      if (pm?.[1]) {
        currentPage = Number(pm[1]);
        if (currentPage > maxPageSeen) maxPageSeen = currentPage;
        // Only record page marker once real content follows on this page (avoids bleeding next heading's page into previous section)
        continue;
      }

      const hm = line.match(HEADING_REGEX);
      if (hm?.[1] && hm[2]) {
        const level = hm[1].length;
        const headingText = hm[2].trim();
        active = startSection(level, headingText);
        continue;
      }
    }

    if (!active) active = startSection(1, docTitle);
    if (trimmed.length > 0 && currentPage !== null) {
      if (!active.pages.has(currentPage)) {
        active.pages.add(currentPage);
        if (active.lines.length > 0) {
          active.lines.push(`<!-- page: ${currentPage} -->`);
        }
      }
    }
    active.lines.push(line);
  }

  // Fallback for heading-less multi-page documents (e.g. raw PDFs without # headings):
  // If we only got 1 root section with multiple pages, split cleanly by page groups!
  if (sections.length <= 1 && maxPageSeen > 1) {
    const singleText = sections[0]?.lines.join("\n") ?? body;
    const pageChunks: Array<{ page: number; text: string }> = [];
    let curP = 1;
    let curBuf: string[] = [];
    for (const l of singleText.split("\n")) {
      const pm = l.trim().match(PAGE_MARKER_REGEX);
      if (pm?.[1]) {
        if (curBuf.join("\n").trim()) {
          pageChunks.push({ page: curP, text: curBuf.join("\n").trim() });
          curBuf = [];
        }
        curP = Number(pm[1]);
      } else {
        curBuf.push(l);
      }
    }
    if (curBuf.join("\n").trim()) {
      pageChunks.push({ page: curP, text: curBuf.join("\n").trim() });
    }
    if (pageChunks.length > 1) {
      sections.length = 0;
      const pagesPerGroup = pageChunks.length > 20 ? 5 : pageChunks.length > 8 ? 3 : 1;
      for (let i = 0; i < pageChunks.length; i += pagesPerGroup) {
        const group = pageChunks.slice(i, i + pagesPerGroup);
        const pStart = group[0]!.page;
        const pEnd = group[group.length - 1]!.page;
        const pagesSet = new Set<number>(group.map((g) => g.page));
        sections.push({
          level: 1,
          title: pStart === pEnd ? `Página ${pStart}` : `Páginas ${pStart}–${pEnd}`,
          lines: group.map((g) => `<!-- page: ${g.page} -->\n\n${g.text}`),
          pages: pagesSet,
        });
      }
    }
  }

  if (sections.length === 0) {
    sections.push({
      level: 1,
      title: docTitle,
      lines: [body],
      pages: new Set<number>(maxPageSeen > 0 ? [1] : []),
    });
  }

  // Build hierarchical tree structure using heading-level stack
  interface BuildNode {
    nodeId: string;
    parentNodeId: string | null;
    level: number;
    title: string;
    content: string;
    pageStart: number | null;
    pageEnd: number | null;
    children: BuildNode[];
  }

  const roots: BuildNode[] = [];
  const stack: BuildNode[] = [];

  for (const sec of sections) {
    const rawContent = sec.lines.join("\n").trim();
    const sortedPages = [...sec.pages].sort((a, b) => a - b);
    const pageStart = sortedPages.length > 0 ? sortedPages[0]! : null;
    const pageEnd = sortedPages.length > 0 ? sortedPages[sortedPages.length - 1]! : null;

    while (stack.length > 0 && stack[stack.length - 1]!.level >= sec.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1] ?? null;

    const node: BuildNode = {
      nodeId: "",
      parentNodeId: null,
      level: sec.level,
      title: sec.title,
      content: rawContent,
      pageStart,
      pageEnd,
      children: [],
    };

    // Split oversized leaf content into numbered child parts without breaking tables/code
    const parts = splitOversizedContent(rawContent, maxLeafTokens);
    if (parts.length > 1) {
      node.content = "";
      parts.forEach((part, idx) => {
        const pArr = [...part.pages].sort((a, b) => a - b);
        node.children.push({
          nodeId: "",
          parentNodeId: null,
          level: Math.min(6, sec.level + 1),
          title: `${sec.title} (Parte ${idx + 1}/${parts.length})`,
          content: part.content,
          pageStart: pArr[0] ?? pageStart,
          pageEnd: pArr[pArr.length - 1] ?? pageEnd,
          children: [],
        });
      });
    }

    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  // Propagate pageStart/pageEnd upward from children & assign hierarchical IDs ("0001", "0001.01", …)
  const flatNodes: RawTreeNode[] = [];
  let orderCounter = 0;

  const finalize = (node: BuildNode, parentId: string | null, siblingIdx: number): void => {
    const segment = parentId === null
      ? String(siblingIdx + 1).padStart(4, "0")
      : `${parentId}.${String(siblingIdx + 1).padStart(2, "0")}`;
    node.nodeId = segment;
    node.parentNodeId = parentId;

    const myOrder = orderCounter++;
    const myIndex = flatNodes.length;

    // Reserve slot to maintain exact preorder traversal
    const placeholder: RawTreeNode = {
      nodeId: segment,
      parentNodeId: parentId,
      orderIndex: myOrder,
      level: node.level,
      title: node.title,
      pageStart: node.pageStart,
      pageEnd: node.pageEnd,
      tokenEstimate: estimateTokens(node.content || node.title),
      summary: "",
      content: node.content,
    };
    flatNodes.push(placeholder);

    let minPage = node.pageStart;
    let maxPage = node.pageEnd;
    let totalChildTokens = 0;
    const childTitles: string[] = [];

    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      finalize(child, segment, i);
      childTitles.push(child.title);
      const childFlat = flatNodes.find((f) => f.nodeId === child.nodeId);
      if (childFlat) {
        totalChildTokens += childFlat.tokenEstimate;
        if (childFlat.pageStart !== null) {
          minPage = minPage === null ? childFlat.pageStart : Math.min(minPage, childFlat.pageStart);
        }
        if (childFlat.pageEnd !== null) {
          maxPage = maxPage === null ? childFlat.pageEnd : Math.max(maxPage, childFlat.pageEnd);
        }
      }
    }

    const combinedContent = node.content;
    const summaryBase = combinedContent
      ? buildExtractiveSummary(node.title, combinedContent)
      : childTitles.length > 0
        ? `Contiene ${childTitles.length} subsecciones: ${childTitles.slice(0, 5).join(", ")}${childTitles.length > 5 ? ", …" : ""}.`
        : `Sección "${node.title}".`;

    flatNodes[myIndex] = {
      ...placeholder,
      pageStart: minPage,
      pageEnd: maxPage,
      tokenEstimate: combinedContent ? estimateTokens(combinedContent) : Math.max(1, totalChildTokens),
      summary: summaryBase,
    };
  };

  roots.forEach((root, idx) => finalize(root, null, idx));

  const topOutline = roots
    .slice(0, 8)
    .map((r) => r.title)
    .join(" · ");
  const docSummary = buildExtractiveSummary(
    docTitle,
    `${topOutline ? `Secciones principales: ${topOutline}. ` : ""}${body.slice(0, 1200)}`,
    320
  );

  return {
    nodes: flatNodes,
    pageCount: maxPageSeen,
    docSummary,
  };
}

export function nestPageIndexNodes(flat: PageIndexNodeSummary[]): PageIndexNodeSummary[] {
  const map = new Map<string, PageIndexNodeSummary>();
  for (const n of flat) {
    map.set(n.nodeId, { ...n, children: [] });
  }
  const roots: PageIndexNodeSummary[] = [];
  for (const n of flat) {
    const copy = map.get(n.nodeId)!;
    if (n.parentNodeId && map.has(n.parentNodeId)) {
      map.get(n.parentNodeId)!.children!.push(copy);
    } else {
      roots.push(copy);
    }
  }
  return roots;
}

export function formatTreeOutlineForPrompt(
  doc: PageIndexDoc,
  flatNodes: PageIndexNodeSummary[]
): string {
  const lines: string[] = [
    `# PageIndex Tree: ${doc.title} (docId: ${doc.id})`,
    `Format: ${doc.format} | Pages: ${doc.pageCount} | Nodes: ${doc.nodeCount} | ~${doc.tokenEstimate} tokens`,
    `Overview: ${doc.summary}`,
    "",
  ];
  for (const n of flatNodes) {
    const depth = Math.max(0, n.nodeId.split(".").length - 1);
    const indent = "  ".repeat(depth);
    const pageStr =
      n.pageStart !== null
        ? n.pageEnd && n.pageEnd !== n.pageStart
          ? ` [pág. ${n.pageStart}–${n.pageEnd}]`
          : ` [pág. ${n.pageStart}]`
        : "";
    lines.push(
      `${indent}- [${n.nodeId}] ${n.title}${pageStr} (~${n.tokenEstimate} tok): ${n.summary}`
    );
  }
  return lines.join("\n");
}

// ============================================================================
// Pure Lexical Tree-Reasoning Scorer (Deterministic Offline Fallback)
// ============================================================================

const STOPWORDS = new Set([
  "de", "la", "el", "los", "las", "un", "una", "unos", "unas", "y", "o", "en", "a", "por", "para",
  "con", "sin", "que", "se", "su", "sus", "del", "al", "es", "son", "como", "mas", "más", "pero",
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "what", "which", "how",
  "cual", "cuál", "cuales", "donde", "dónde", "cuando", "cuándo", "sobre", "hay", "tiene",
]);

function tokenizeQuery(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function extractMatchingQuote(content: string, terms: string[], maxLen = 240): string {
  const lines = content
    .replace(/<!--\s*page:\s*\d+\s*-->/gi, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  let bestLine = lines[0]!;
  let bestScore = -1;
  for (const line of lines) {
    const norm = line
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (norm.includes(term)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = line;
    }
  }
  return bestLine.length > maxLen ? `${bestLine.slice(0, maxLen - 1)}…` : bestLine;
}

// ============================================================================
// PageIndexService — Native Vectorless Tree RAG Engine
// ============================================================================

export class PageIndexService {
  constructor(
    private readonly database: GladosDatabase,
    private readonly omniDoc: OmniDocService,
    private readonly deps: {
      vault?: VaultService;
      modelResolver?: ModelResolver;
      agentRegistry?: AgentRegistry;
      configStore?: ConfigStore;
    } = {}
  ) {}

  listDocs(filter?: { projectId?: string }): PageIndexDoc[] {
    return this.database.listPageIndexDocs(filter);
  }

  getDoc(docId: string): PageIndexDoc | undefined {
    return this.database.getPageIndexDoc(docId);
  }

  getTree(docId: string): {
    doc: PageIndexDoc;
    flatNodes: PageIndexNodeSummary[];
    tree: PageIndexNodeSummary[];
  } | null {
    const doc = this.database.getPageIndexDoc(docId);
    if (!doc) return null;
    const flatNodes = this.database.listPageIndexNodes(docId, false);
    return {
      doc,
      flatNodes,
      tree: nestPageIndexNodes(flatNodes),
    };
  }

  readNodes(docId: string, nodeIds: string[]): PageIndexNodeDetail[] {
    return this.database.getPageIndexNodesByIds(docId, nodeIds);
  }

  deleteDoc(docId: string): boolean {
    return this.database.deletePageIndexDoc(docId);
  }

  private resolveIndexerModel(): ReturnType<ModelResolver["resolve"]> | null {
    if (!this.deps.modelResolver || !this.deps.configStore) return null;
    try {
      const indexerAgent = this.deps.agentRegistry
        ?.listSystemWorkers()
        .find((a) => a.name === "system-indexer");
      const cfg = this.deps.configStore.get();
      const modelId = indexerAgent?.model?.trim() || cfg.fastModel?.trim() || cfg.defaultModel;
      if (!modelId) return null;
      return this.deps.modelResolver.resolve(modelId);
    } catch {
      return null;
    }
  }

  private async enrichSummariesWithLlm(
    docTitle: string,
    nodes: RawTreeNode[],
    signal?: AbortSignal
  ): Promise<{ enhanced: boolean; docSummary?: string }> {
    const resolved = this.resolveIndexerModel();
    if (!resolved || nodes.length === 0) return { enhanced: false };

    const targets = nodes.filter((n) => n.content.length > 140).slice(0, 36);
    if (targets.length === 0) return { enhanced: false };

    const batchSize = 10;
    let anyUpdated = false;

    for (let i = 0; i < targets.length; i += batchSize) {
      const batch = targets.slice(i, i + batchSize);
      const promptItems = batch
        .map(
          (n) =>
            `[${n.nodeId}] ${n.title}\n${n.content.slice(0, 1400)}`
        )
        .join("\n\n---\n\n");

      try {
        const res = await generateText({
          model: resolved.languageModel,
          temperature: 0.1,
          system:
            'Eres system-indexer de PageIndex. Devuelve SOLO un JSON válido con el formato {"summaries": {"<nodeId>": "resumen denso en 1-2 frases con términos clave y cifras"}} sin texto adicional.',
          prompt: `Documento: "${docTitle}"\nResume cada sección con precisión técnica para navegación por árbol:\n\n${promptItems}`,
          abortSignal: signal,
        });
        const jsonMatch = res.text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) continue;
        const parsed = JSON.parse(jsonMatch[0]) as { summaries?: Record<string, string> };
        if (parsed.summaries && typeof parsed.summaries === "object") {
          for (const n of batch) {
            const s = parsed.summaries[n.nodeId];
            if (typeof s === "string" && s.trim().length > 12) {
              n.summary = s.trim().slice(0, 320);
              anyUpdated = true;
            }
          }
        }
      } catch {
        // gracefully keep extractive summaries for failed batches
      }
    }

    return { enhanced: anyUpdated };
  }

  async indexDocument(options: PageIndexIndexOptions): Promise<{
    doc: PageIndexDoc;
    tree: PageIndexNodeSummary[];
    flatNodes: PageIndexNodeSummary[];
  }> {
    let title = options.title?.trim() ?? "";
    let source = options.source?.trim() ?? options.vaultNotePath?.trim() ?? options.fileName ?? "manual";
    let format: OmniDocFormat = options.format ?? "markdown";
    let markdown = "";
    let vaultPath: string | null = null;
    let pageCount = 0;

    if (options.markdown !== undefined) {
      markdown = options.markdown;
      title = title || options.fileName || "Documento Markdown";
    } else if (options.vaultNotePath) {
      if (!this.deps.vault) throw new Error("VaultService not initialized.");
      const note = this.deps.vault.readNote(options.vaultNotePath);
      if (!note) throw new Error(`Nota del Vault no encontrada: ${options.vaultNotePath}`);
      markdown = note.content;
      title = title || note.title || options.vaultNotePath;
      source = `vault://${note.path}`;
      vaultPath = note.path;
      format = "markdown";
    } else {
      const converted = await this.omniDoc.convert({
        source: options.source,
        buffer: options.buffer,
        fileName: options.fileName,
        mimeType: options.mimeType,
        workspaceRoot: options.workspaceRoot,
        saveToVault: options.saveToVault,
        vaultFolder: options.vaultFolder,
        titleOverride: options.title,
        language: options.language,
        includeFrontmatter: false,
        signal: options.signal,
      });
      markdown = converted.bodyMarkdown;
      title = title || converted.metadata.title;
      source = converted.metadata.source;
      format = converted.metadata.format;
      vaultPath = converted.savedVaultPath;
      pageCount = converted.metadata.pageCount ?? 0;
    }

    const built = buildHierarchicalTreeFromMarkdown(markdown, title, {
      maxLeafTokens: options.maxLeafTokens,
    });

    let summarizerMode: "llm" | "extractive" = "extractive";
    if (options.useLlmSummaries) {
      const enriched = await this.enrichSummariesWithLlm(title, built.nodes, options.signal);
      if (enriched.enhanced) summarizerMode = "llm";
    }

    const docId = `pidx-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const wordCount = markdown.split(/\s+/).filter(Boolean).length;
    const tokenEstimate = estimateTokens(markdown);

    const doc: PageIndexDoc = {
      id: docId,
      title,
      source,
      format,
      summary: built.docSummary,
      pageCount: Math.max(pageCount, built.pageCount),
      nodeCount: built.nodes.length,
      wordCount,
      tokenEstimate,
      summarizerMode,
      vaultPath,
      projectId: options.projectId ?? null,
      createdAt: now,
      updatedAt: now,
    };

    const detailNodes: PageIndexNodeDetail[] = built.nodes.map((n) => ({
      id: `${docId}:${n.nodeId}`,
      docId,
      nodeId: n.nodeId,
      parentNodeId: n.parentNodeId,
      orderIndex: n.orderIndex,
      level: n.level,
      title: n.title,
      pageStart: n.pageStart,
      pageEnd: n.pageEnd,
      tokenEstimate: n.tokenEstimate,
      summary: n.summary,
      content: n.content,
    }));

    this.database.savePageIndexDoc(doc, detailNodes);

    const flatNodes = this.database.listPageIndexNodes(docId, false);
    return {
      doc,
      flatNodes,
      tree: nestPageIndexNodes(flatNodes),
    };
  }

  /**
   * True 2-stage vectorless reasoning-based retrieval over hierarchical document trees:
   *  1. Tree Navigation (LLM reasoning over compact TOC or deterministic lexical tree scorer)
   *  2. Full intact section reading + grounded answer with exact `[nodeId · pág. X-Y]` citations.
   */
  async query(options: PageIndexQueryOptions): Promise<PageIndexQueryResult> {
    const startedAt = Date.now();
    const queryText = options.query.trim();
    if (!queryText) throw new Error("La consulta no puede estar vacía.");
    const maxNodes = Math.max(1, Math.min(10, options.maxNodes ?? 5));

    const targetDocs = options.docId
      ? [this.database.getPageIndexDoc(options.docId)].filter((d): d is PageIndexDoc => Boolean(d))
      : this.database.listPageIndexDocs({ projectId: options.projectId }).slice(0, 8);

    if (targetDocs.length === 0) {
      throw new Error(
        options.docId
          ? `Documento PageIndex no encontrado: ${options.docId}`
          : "No hay documentos indexados en PageIndex todavía."
      );
    }

    const terms = tokenizeQuery(queryText);

    // Stage 1A: Try LLM tree-navigation if enabled and model available
    const resolved = options.useLlm !== false ? this.resolveIndexerModel() : null;
    if (resolved) {
      try {
        const outlines = targetDocs
          .map((d) => formatTreeOutlineForPrompt(d, this.database.listPageIndexNodes(d.id, false)))
          .join("\n\n---\n\n")
          .slice(0, 28_000);

        const navRes = await generateText({
          model: resolved.languageModel,
          temperature: 0.1,
          system:
            'Eres system-indexer de PageIndex. Analiza el árbol jerárquico de contenidos y elige SOLO los nodos más relevantes para responder la pregunta. Devuelve SOLO JSON válido: {"reasoning": "explicación breve de qué ramas elegiste", "picks": [{"docId": "...", "nodeId": "0001.02", "reason": "por qué es relevante"}]}.',
          prompt: `Pregunta: ${queryText}\nMáximo de nodos: ${maxNodes}\n\n${outlines}`,
          abortSignal: options.signal,
        });

        const jsonMatch = navRes.text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const navParsed = JSON.parse(jsonMatch[0]) as {
            reasoning?: string;
            picks?: Array<{ docId?: string; nodeId?: string; reason?: string }>;
          };
          const picks = (navParsed.picks ?? []).slice(0, maxNodes);
          const retrieved: Array<{
            doc: PageIndexDoc;
            node: PageIndexNodeDetail;
            reason: string;
          }> = [];

          for (const p of picks) {
            if (!p.nodeId) continue;
            const d =
              targetDocs.find((td) => td.id === p.docId) ??
              (targetDocs.length === 1 ? targetDocs[0] : undefined);
            if (!d) continue;
            const found = this.database.getPageIndexNodesByIds(d.id, [p.nodeId]);
            if (found[0]) {
              retrieved.push({
                doc: d,
                node: found[0],
                reason: p.reason?.trim() || "Seleccionado mediante navegación por árbol.",
              });
            }
          }

          if (retrieved.length > 0) {
            const contextBlocks = retrieved
              .map(({ doc, node }) => {
                const pageLabel =
                  node.pageStart !== null
                    ? node.pageEnd && node.pageEnd !== node.pageStart
                      ? `pág. ${node.pageStart}-${node.pageEnd}`
                      : `pág. ${node.pageStart}`
                    : "sin página";
                return `### [${node.nodeId} · ${pageLabel}] ${doc.title} — ${node.title}\n${node.content.slice(0, 6000)}`;
              })
              .join("\n\n---\n\n");

            const answerRes = await generateText({
              model: resolved.languageModel,
              temperature: 0.15,
              system:
                "Responde en español con máxima precisión basándote EXCLUSIVAMENTE en las secciones recuperadas. Incluye citas exactas con formato `[nodeId · pág. X-Y]` junto a cada dato relevante.",
              prompt: `Pregunta: ${queryText}\n\nSecciones recuperadas:\n${contextBlocks}`,
              abortSignal: options.signal,
            });

            const citations: PageIndexCitation[] = retrieved.map(({ doc, node, reason }) => ({
              docId: doc.id,
              docTitle: doc.title,
              nodeId: node.nodeId,
              title: node.title,
              pageStart: node.pageStart,
              pageEnd: node.pageEnd,
              quote: extractMatchingQuote(node.content || node.summary, terms),
              relevanceReason: reason,
            }));

            return {
              query: queryText,
              docIds: targetDocs.map((d) => d.id),
              answer: answerRes.text.trim(),
              reasoningTrace:
                navParsed.reasoning?.trim() ||
                `Ramas seleccionadas por razonamiento del árbol: ${retrieved.map((r) => `${r.node.nodeId} (${r.node.title})`).join(", ")}.`,
              selectedNodeIds: retrieved.map((r) => r.node.nodeId),
              citations,
              mode: "llm",
              durationMs: Date.now() - startedAt,
            };
          }
        }
      } catch {
        // Fall through cleanly to deterministic lexical tree reasoning
      }
    }

    // Stage 1B: Deterministic Lexical Tree Reasoning (instant, zero API cost, 100% offline-capable)
    const scored: Array<{
      doc: PageIndexDoc;
      node: PageIndexNodeDetail;
      score: number;
      matchedTerms: string[];
    }> = [];

    for (const doc of targetDocs) {
      const nodes = this.database.listPageIndexNodes(doc.id, true);
      const titleById = new Map(nodes.map((n) => [n.nodeId, n.title]));

      for (const node of nodes) {
        const normTitle = node.title
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const normSummary = node.summary
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const normContent = node.content
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const parentTitle = node.parentNodeId
          ? (titleById.get(node.parentNodeId) ?? "")
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .toLowerCase()
          : "";

        let score = 0;
        const matchedTerms: string[] = [];

        for (const term of terms) {
          let hit = false;
          if (normTitle.includes(term)) {
            score += 6;
            hit = true;
          }
          if (parentTitle.includes(term)) {
            score += 2.5;
            hit = true;
          }
          if (normSummary.includes(term)) {
            score += 3;
            hit = true;
          }
          if (normContent.includes(term)) {
            // Bonus for repeated occurrences capped at 5
            const occurrences = Math.min(5, normContent.split(term).length - 1);
            score += 1.5 + occurrences * 0.5;
            hit = true;
          }
          if (hit) matchedTerms.push(term);
        }

        // Prefer leaf/content-bearing sections slightly over empty structural headers
        if (score > 0 && node.content.trim().length > 0) {
          score += 1;
        }
        // Full phrase match boost
        const normQuery = queryText
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        if (normQuery.length >= 4 && (normTitle.includes(normQuery) || normContent.includes(normQuery))) {
          score += 8;
        }

        if (score > 0) {
          scored.push({ doc, node, score, matchedTerms });
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.node.orderIndex - b.node.orderIndex);
    const top = scored.slice(0, maxNodes);

    const citations: PageIndexCitation[] = top.map(({ doc, node, matchedTerms }) => ({
      docId: doc.id,
      docTitle: doc.title,
      nodeId: node.nodeId,
      title: node.title,
      pageStart: node.pageStart,
      pageEnd: node.pageEnd,
      quote: extractMatchingQuote(node.content || node.summary, terms),
      relevanceReason: `Coincidencia en rama [${node.nodeId}] con: ${matchedTerms.join(", ")}`,
    }));

    const reasoningTrace =
      top.length > 0
        ? `Navegación por árbol sin vectores sobre ${targetDocs.length} documento(s): seleccionadas ${top.length} secciones (${top
            .map((t) => `${t.node.nodeId} "${t.node.title}" [score ${t.score.toFixed(1)}]`)
            .join("; ")}).`
        : `No se encontraron coincidencias para "${queryText}" en los ${targetDocs.length} documento(s) indexados.`;

    const answer =
      top.length === 0
        ? `No se encontró información relevante para **"${queryText}"** en los documentos consultados.`
        : [
            `Se encontraron **${top.length} secciones relevantes** para *"${queryText}"*:`,
            "",
            ...top.map(({ doc, node }) => {
              const pageTag =
                node.pageStart !== null
                  ? node.pageEnd && node.pageEnd !== node.pageStart
                    ? `pág. ${node.pageStart}–${node.pageEnd}`
                    : `pág. ${node.pageStart}`
                  : "sección";
              const excerpt = extractMatchingQuote(node.content || node.summary, terms, 340);
              return `- **[${node.nodeId} · ${pageTag}] ${node.title}** _(${doc.title})_:\n  ${excerpt}`;
            }),
          ].join("\n");

    return {
      query: queryText,
      docIds: targetDocs.map((d) => d.id),
      answer,
      reasoningTrace,
      selectedNodeIds: top.map((t) => t.node.nodeId),
      citations,
      mode: "lexical_reasoning",
      durationMs: Date.now() - startedAt,
    };
  }
}
