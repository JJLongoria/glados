import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import mammoth from "mammoth";
import TurndownService from "turndown";
import * as XLSX from "xlsx";
import JSZip from "jszip";
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import { generateText } from "ai";
import type {
  OmniDocCapabilities,
  OmniDocConvertResult,
  OmniDocFormat,
  OmniDocMetadata,
} from "@glados/shared";
import type { VaultService } from "../memory/vault.js";
import type { LocalWhisperStt } from "../voice/stt.js";
import type { ModelResolver } from "../models/resolver.js";
import type { ConfigStore } from "../config/store.js";

const execFileAsync = promisify(execFile);

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

const MAX_SPREADSHEET_ROWS = 400;
const MAX_FETCH_BYTES = 10 * 1024 * 1024;

export interface OmniDocConvertOptions {
  /** Local file path or http(s) URL */
  source?: string;
  /** Optional raw file buffer (when uploaded from Web UI or tested offline) */
  buffer?: Buffer;
  /** Original file name (used with buffer) */
  fileName?: string;
  /** MIME type hint */
  mimeType?: string;
  /** Base workspace directory for resolving relative local paths */
  workspaceRoot?: string;
  /** Preferred transcript/subtitle language (default: "es") */
  language?: string;
  /** Save resulting Markdown note into Vault Obsidian */
  saveToVault?: boolean;
  /** Optional Vault subfolder when saving (default: "Inbox/OmniDoc") */
  vaultFolder?: string;
  /** Optional custom note title when saving */
  titleOverride?: string;
  /** Include YAML frontmatter at top of markdown (default: true) */
  includeFrontmatter?: boolean;
  /** Use active multimodal LLM to describe/OCR images (default: false) */
  describeImages?: boolean;
  /** Abort signal */
  signal?: AbortSignal;
}

export interface InternalConversionOutput {
  title: string;
  format: OmniDocFormat;
  bodyMarkdown: string;
  author?: string;
  siteName?: string;
  publishedAt?: string;
  language?: string;
  pageCount?: number;
  durationSeconds?: number;
  sheetNames?: string[];
  warnings?: string[];
}

// ============================================================================
// Pure Utility Helpers
// ============================================================================

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function escapeMdCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

export function slugifyFileName(raw: string, maxLen = 84): string {
  const cleaned = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return `documento-${Date.now()}`;
  if (cleaned.length <= maxLen) return cleaned;
  // Trim cleanly at the last hyphen word boundary so we never chop a word mid-way
  const sliced = cleaned.slice(0, maxLen);
  const lastDash = sliced.lastIndexOf("-");
  const result = lastDash >= Math.floor(maxLen * 0.5) ? sliced.slice(0, lastDash) : sliced;
  return result.replace(/-+$/g, "") || `documento-${Date.now()}`;
}

export function formatTimestamp(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function assertSafeHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Protocolo no soportado: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1"
  ) {
    throw new Error(`Host local/metadata bloqueado por seguridad SSRF: ${host}`);
  }
  return parsed;
}

export function createTurndownService(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  });

  td.remove(["script", "style", "noscript", "iframe", "nav", "footer"]);
  td.remove((node) => node.nodeName.toLowerCase() === "svg");

  // Custom GFM Table converter (works across Domino/LinkeDOM/browser DOM nodes)
  td.addRule("gfmTable", {
    filter: "table",
    replacement: (_content, node) => {
      type SimpleDomNode = {
        nodeName?: string;
        textContent?: string | null;
        childNodes?: ArrayLike<SimpleDomNode>;
      };
      const collectByTag = (root: SimpleDomNode, tags: Set<string>, out: SimpleDomNode[]) => {
        const children = root.childNodes ? Array.from(root.childNodes) : [];
        for (const child of children) {
          const tag = (child.nodeName ?? "").toUpperCase();
          if (tags.has(tag)) {
            out.push(child);
          } else {
            collectByTag(child, tags, out);
          }
        }
      };

      const rows: SimpleDomNode[] = [];
      collectByTag(node as unknown as SimpleDomNode, new Set(["TR"]), rows);
      if (rows.length === 0) return "";
      const matrix: string[][] = [];
      for (const tr of rows) {
        const cellNodes: SimpleDomNode[] = [];
        collectByTag(tr, new Set(["TH", "TD"]), cellNodes);
        const cells = cellNodes.map((c) => escapeMdCell(c.textContent ?? ""));
        if (cells.some((c) => c.length > 0)) {
          matrix.push(cells);
        }
      }
      if (matrix.length === 0) return "";
      const colCount = Math.max(...matrix.map((r) => r.length));
      const padRow = (r: string[]) => {
        const copy = [...r];
        while (copy.length < colCount) copy.push("");
        return `| ${copy.join(" | ")} |`;
      };
      const header = padRow(matrix[0]!);
      const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
      const body = matrix.slice(1).map(padRow);
      return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
    },
  });

  return td;
}

function normalizeMarkdown(md: string): string {
  return md
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildFrontmatter(meta: OmniDocMetadata): string {
  const esc = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
  const lines = [
    "---",
    `title: ${esc(meta.title)}`,
    `format: ${meta.format}`,
    `source: ${esc(meta.source)}`,
  ];
  if (meta.author) lines.push(`author: ${esc(meta.author)}`);
  if (meta.siteName) lines.push(`site: ${esc(meta.siteName)}`);
  if (meta.publishedAt) lines.push(`published: ${esc(meta.publishedAt)}`);
  if (meta.pageCount !== undefined) lines.push(`pages: ${meta.pageCount}`);
  if (meta.durationSeconds !== undefined) {
    lines.push(`duration: ${esc(formatTimestamp(meta.durationSeconds))}`);
  }
  lines.push(`words: ${meta.wordCount}`);
  lines.push(`converted_at: ${esc(new Date().toISOString())}`);
  lines.push(`tags: [omnidoc, ${meta.format}]`);
  lines.push("---", "");
  return lines.join("\n");
}

// ============================================================================
// Pure Document Converters (100% TS/JS, Zero Python, Zero C++ Native Deps)
// ============================================================================

export async function convertPdfBuffer(
  buffer: Buffer,
  fileName = "document.pdf"
): Promise<InternalConversionOutput> {
  const { extractText } = await import("unpdf");
  const extracted = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages = Array.isArray(extracted.text)
    ? extracted.text
    : [String(extracted.text ?? "")];
  const totalPages = extracted.totalPages ?? pages.length;

  const sections: string[] = [];
  const warnings: string[] = [];
  let nonEmptyPages = 0;

  for (let i = 0; i < pages.length; i++) {
    const pageText = String(pages[i] ?? "").trim();
    if (pageText) nonEmptyPages += 1;
    sections.push(`<!-- page: ${i + 1} -->\n\n${pageText || "_(Página sin texto extraíble)_"}`);
  }

  if (nonEmptyPages === 0) {
    warnings.push(
      "El PDF no contiene texto seleccionable; puede ser un documento escaneado como imagen."
    );
  }

  const title = path.basename(fileName, path.extname(fileName)) || "Documento PDF";
  return {
    title,
    format: "pdf",
    bodyMarkdown: normalizeMarkdown(`# ${title}\n\n${sections.join("\n\n")}`),
    pageCount: totalPages,
    warnings,
  };
}

export async function convertDocxBuffer(
  buffer: Buffer,
  fileName = "document.docx"
): Promise<InternalConversionOutput> {
  const result = await mammoth.convertToHtml({ buffer });
  const td = createTurndownService();
  const body = normalizeMarkdown(td.turndown(result.value || ""));
  const title = path.basename(fileName, path.extname(fileName)) || "Documento Word";
  const warnings = result.messages
    .filter((m) => m.type === "warning")
    .slice(0, 5)
    .map((m) => m.message);

  const hasH1 = /^#\s+/m.test(body);
  return {
    title,
    format: "docx",
    bodyMarkdown: hasH1 ? body : normalizeMarkdown(`# ${title}\n\n${body}`),
    warnings,
  };
}

export function convertSpreadsheetBuffer(
  buffer: Buffer,
  fileName = "spreadsheet.xlsx"
): InternalConversionOutput {
  const ext = path.extname(fileName).toLowerCase();
  const isCsv = ext === ".csv" || ext === ".tsv";
  const wb = isCsv
    ? XLSX.read(buffer.toString("utf8"), { type: "string" })
    : XLSX.read(buffer, { type: "buffer" });

  const sheetNames = wb.SheetNames ?? [];
  const title = path.basename(fileName, path.extname(fileName)) || "Hoja de cálculo";
  const sections: string[] = [`# ${title}`];
  const warnings: string[] = [];

  for (let sIdx = 0; sIdx < sheetNames.length; sIdx++) {
    const sheetName = sheetNames[sIdx]!;
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
      blankrows: false,
    });

    const nonEmptyRows = rawRows.filter(
      (r) => Array.isArray(r) && r.some((cell) => String(cell ?? "").trim().length > 0)
    );
    if (nonEmptyRows.length === 0) {
      sections.push(`<!-- page: ${sIdx + 1} -->\n\n## ${sheetName}\n\n_(Hoja vacía)_`);
      continue;
    }

    const totalRows = nonEmptyRows.length;
    const clippedRows = nonEmptyRows.slice(0, MAX_SPREADSHEET_ROWS);
    if (totalRows > MAX_SPREADSHEET_ROWS) {
      warnings.push(
        `Hoja "${sheetName}" truncada a ${MAX_SPREADSHEET_ROWS} de ${totalRows} filas para preservar contexto.`
      );
    }

    const colCount = Math.max(1, ...clippedRows.map((r) => r.length));
    const renderRow = (r: unknown[]) => {
      const cells: string[] = [];
      for (let c = 0; c < colCount; c++) {
        cells.push(escapeMdCell(r[c]));
      }
      return `| ${cells.join(" | ")} |`;
    };

    const header = renderRow(clippedRows[0]!);
    const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
    const body = clippedRows.slice(1).map(renderRow);
    const tail =
      totalRows > MAX_SPREADSHEET_ROWS
        ? `\n\n_… (+${totalRows - MAX_SPREADSHEET_ROWS} filas adicionales omitidas)_`
        : "";

    sections.push(
      `<!-- page: ${sIdx + 1} -->\n\n## ${sheetName}\n\n${[header, sep, ...body].join("\n")}${tail}`
    );
  }

  return {
    title,
    format: isCsv ? "csv" : "xlsx",
    bodyMarkdown: normalizeMarkdown(sections.join("\n\n")),
    pageCount: sheetNames.length,
    sheetNames,
    warnings,
  };
}

function extractDrawingMlParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const pMatches = xml.match(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g) ?? [];
  for (const pXml of pMatches) {
    const runs: string[] = [];
    const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
    let m: RegExpExecArray | null;
    while ((m = tRegex.exec(pXml)) !== null) {
      if (m[1]) runs.push(decodeXmlEntities(m[1]));
    }
    const line = runs.join("").replace(/\s+/g, " ").trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs;
}

export async function convertPptxBuffer(
  buffer: Buffer,
  fileName = "presentation.pptx"
): Promise<InternalConversionOutput> {
  const zip = await JSZip.loadAsync(buffer);
  const slideEntries: Array<{ num: number; filePath: string }> = [];

  for (const key of Object.keys(zip.files)) {
    const m = key.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (m?.[1]) {
      slideEntries.push({ num: Number(m[1]), filePath: key });
    }
  }
  slideEntries.sort((a, b) => a.num - b.num);

  if (slideEntries.length === 0) {
    throw new Error("No se encontraron diapositivas (ppt/slides/slide*.xml) dentro del archivo PPTX.");
  }

  const title = path.basename(fileName, path.extname(fileName)) || "Presentación PowerPoint";
  const sections: string[] = [`# ${title}`];

  for (const slide of slideEntries) {
    const slideXml = await zip.file(slide.filePath)!.async("string");
    const paragraphs = extractDrawingMlParagraphs(slideXml);
    const slideTitle = paragraphs[0] ? `: ${paragraphs[0].slice(0, 100)}` : "";
    const bodyLines = paragraphs.slice(1).map((p) => `- ${p}`);

    // Resolve optional speaker notes via slide rels or direct notesSlideN.xml fallback
    let notesText = "";
    const relsPath = `ppt/slides/_rels/slide${slide.num}.xml.rels`;
    let notesTargetPath: string | null = null;
    if (zip.file(relsPath)) {
      const relsXml = await zip.file(relsPath)!.async("string");
      const noteRel = relsXml.match(/Target="([^"]*notesSlide\d+\.xml)"/i);
      if (noteRel?.[1]) {
        const normalized = path.posix.normalize(
          path.posix.join("ppt/slides", noteRel[1])
        );
        if (zip.file(normalized)) notesTargetPath = normalized;
      }
    }
    if (!notesTargetPath && zip.file(`ppt/notesSlides/notesSlide${slide.num}.xml`)) {
      notesTargetPath = `ppt/notesSlides/notesSlide${slide.num}.xml`;
    }
    if (notesTargetPath && zip.file(notesTargetPath)) {
      const notesXml = await zip.file(notesTargetPath)!.async("string");
      const noteParas = extractDrawingMlParagraphs(notesXml).filter(
        (p) => !/^\d+$/.test(p)
      );
      if (noteParas.length > 0) {
        notesText = `\n\n> **Notas del ponente:** ${noteParas.join(" ")}`;
      }
    }

    sections.push(
      `<!-- page: ${slide.num} -->\n\n## Diapositiva ${slide.num}${slideTitle}\n\n${
        bodyLines.length > 0 ? bodyLines.join("\n") : paragraphs[0] ?? "_(Diapositiva sin texto)_"
      }${notesText}`
    );
  }

  return {
    title,
    format: "pptx",
    bodyMarkdown: normalizeMarkdown(sections.join("\n\n")),
    pageCount: slideEntries.length,
  };
}

export async function convertEpubBuffer(
  buffer: Buffer,
  fileName = "book.epub"
): Promise<InternalConversionOutput> {
  const zip = await JSZip.loadAsync(buffer);
  const containerFile = zip.file("META-INF/container.xml");
  if (!containerFile) {
    throw new Error("EPUB inválido: falta META-INF/container.xml.");
  }
  const containerXml = await containerFile.async("string");
  const rootMatch = containerXml.match(/full-path="([^"]+)"/i);
  if (!rootMatch?.[1]) {
    throw new Error("EPUB inválido: no se encontró el archivo OPF en container.xml.");
  }

  const opfPath = rootMatch[1];
  const opfDir = path.posix.dirname(opfPath);
  const opfFile = zip.file(opfPath);
  if (!opfFile) {
    throw new Error(`EPUB inválido: archivo OPF no encontrado (${opfPath}).`);
  }
  const opfXml = await opfFile.async("string");

  const titleMatch = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
  const authorMatch = opfXml.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i);
  const langMatch = opfXml.match(/<dc:language[^>]*>([\s\S]*?)<\/dc:language>/i);

  const title =
    (titleMatch?.[1] ? decodeXmlEntities(titleMatch[1]).trim() : "") ||
    path.basename(fileName, path.extname(fileName)) ||
    "Libro EPUB";
  const author = authorMatch?.[1] ? decodeXmlEntities(authorMatch[1]).trim() : undefined;
  const language = langMatch?.[1] ? decodeXmlEntities(langMatch[1]).trim() : undefined;

  // Parse manifest id -> href
  const manifest = new Map<string, string>();
  const itemRegex = /<item\b([^>]+)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRegex.exec(opfXml)) !== null) {
    const attrs = im[1] ?? "";
    const idM = attrs.match(/\bid="([^"]+)"/i);
    const hrefM = attrs.match(/\bhref="([^"]+)"/i);
    if (idM?.[1] && hrefM?.[1]) {
      manifest.set(idM[1], decodeURIComponent(hrefM[1]));
    }
  }

  // Parse spine itemrefs in reading order
  const spineIds: string[] = [];
  const spineRegex = /<itemref\b[^>]*\bidref="([^"]+)"[^>]*\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = spineRegex.exec(opfXml)) !== null) {
    if (sm[1]) spineIds.push(sm[1]);
  }

  const td = createTurndownService();
  const chapters: string[] = [`# ${title}`];
  let chapterNum = 0;

  for (const idref of spineIds) {
    const href = manifest.get(idref);
    if (!href) continue;
    const chapterPath = opfDir === "." ? href : path.posix.normalize(path.posix.join(opfDir, href));
    const entry = zip.file(chapterPath);
    if (!entry) continue;
    const xhtml = await entry.async("string");
    const bodyMatch = xhtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const md = normalizeMarkdown(td.turndown(bodyMatch?.[1] ?? xhtml));
    if (!md) continue;
    chapterNum += 1;
    chapters.push(`<!-- page: ${chapterNum} -->\n\n${md}`);
  }

  return {
    title,
    format: "epub",
    bodyMarkdown: normalizeMarkdown(chapters.join("\n\n")),
    author,
    language,
    pageCount: chapterNum,
  };
}

export function convertHtmlToMarkdown(
  html: string,
  url?: string,
  fallbackTitle = "Página web"
): InternalConversionOutput {
  const { document } = parseHTML(html);

  const getMeta = (selectors: string[]): string | undefined => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const val = el?.getAttribute("content")?.trim();
      if (val) return val;
    }
    return undefined;
  };

  let title =
    getMeta(['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    document.querySelector("title")?.textContent?.trim() ||
    fallbackTitle;
  let author = getMeta([
    'meta[name="author"]',
    'meta[property="article:author"]',
    'meta[name="twitter:creator"]',
  ]);
  const siteName = getMeta(['meta[property="og:site_name"]']);
  let publishedAt = getMeta([
    'meta[property="article:published_time"]',
    'meta[name="publish-date"]',
    'meta[name="date"]',
  ]);
  const description = getMeta([
    'meta[property="og:description"]',
    'meta[name="description"]',
    'meta[name="twitter:description"]',
  ]);

  // Extract optional JSON-LD structured metadata
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')]) {
    try {
      const data = JSON.parse(script.textContent ?? "{}") as Record<string, unknown>;
      if (typeof data.headline === "string" && data.headline.trim()) {
        title = data.headline.trim();
      }
      if (!publishedAt && typeof data.datePublished === "string") {
        publishedAt = data.datePublished;
      }
      if (!author && data.author) {
        if (typeof data.author === "string") author = data.author;
        else if (
          typeof data.author === "object" &&
          data.author !== null &&
          "name" in data.author &&
          typeof (data.author as { name?: unknown }).name === "string"
        ) {
          author = (data.author as { name: string }).name;
        }
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }

  let articleHtml = "";
  try {
    const reader = new Readability(document as unknown as Document);
    const parsed = reader.parse();
    if (parsed) {
      if (parsed.title?.trim()) title = parsed.title.trim();
      if (!author && parsed.byline?.trim()) author = parsed.byline.trim();
      if (parsed.content) articleHtml = parsed.content;
    }
  } catch {
    // fallback below
  }

  if (!articleHtml) {
    const mainEl =
      document.querySelector("article") ??
      document.querySelector("main") ??
      document.querySelector("body");
    articleHtml = mainEl?.innerHTML ?? html;
  }

  const td = createTurndownService();
  const converted = normalizeMarkdown(td.turndown(articleHtml));
  const parts: string[] = [`# ${title}`];
  if (description && !converted.toLowerCase().includes(description.slice(0, 40).toLowerCase())) {
    parts.push(`> ${description}`);
  }
  if (url) {
    parts.push(`**Fuente:** ${url}`);
  }
  if (converted) parts.push(converted);

  return {
    title,
    format: "html",
    bodyMarkdown: normalizeMarkdown(parts.join("\n\n")),
    author,
    siteName,
    publishedAt,
  };
}

// ============================================================================
// YouTube Pure-TS Extractor (Metadata + Chapters + TimedText Subtitles)
// ============================================================================

export function parseYouTubeUrl(rawUrl: string): { videoId: string } | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "youtu.be") {
    const id = u.pathname.split("/").filter(Boolean)[0];
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? { videoId: id } : null;
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    const v = u.searchParams.get("v");
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return { videoId: v };
    const m = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/);
    if (m?.[1]) return { videoId: m[1] };
  }
  return null;
}

export function parseYouTubeChapters(
  description: string
): Array<{ startSeconds: number; label: string }> {
  const chapters: Array<{ startSeconds: number; label: string }> = [];
  for (const rawLine of description.split(/\r?\n/)) {
    const m = rawLine
      .trim()
      .match(/^(?:\[)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\])?\s*[-–—:|]?\s*(.+)$/);
    if (!m) continue;
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    const label = (m[4] ?? "").trim();
    if (!label || min >= 60 || sec >= 60) continue;
    chapters.push({ startSeconds: h * 3600 + min * 60 + sec, label });
  }
  if (chapters.length < 2) return [];
  return chapters.sort((a, b) => a.startSeconds - b.startSeconds);
}

export function parseYouTubeTimedTextXml(
  xml: string
): Array<{ startSeconds: number; text: string }> {
  const cues: Array<{ startSeconds: number; text: string }> = [];

  // Format 1: <text start="12.34" dur="2.5">...</text>
  const textRegex = /<text\b[^>]*\bstart="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/gi;
  let m: RegExpExecArray | null;
  while ((m = textRegex.exec(xml)) !== null) {
    const startSeconds = Number(m[1]);
    const cleaned = decodeXmlEntities(m[2] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (Number.isFinite(startSeconds) && cleaned) {
      cues.push({ startSeconds, text: cleaned });
    }
  }
  if (cues.length > 0) return cues;

  // Format 2: srv3 <p t="12340" d="2500">...</p>
  const pRegex = /<p\b[^>]*\bt="(\d+)"[^>]*>([\s\S]*?)<\/p>/gi;
  while ((m = pRegex.exec(xml)) !== null) {
    const startSeconds = Number(m[1]) / 1000;
    const cleaned = decodeXmlEntities(m[2] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (Number.isFinite(startSeconds) && cleaned) {
      cues.push({ startSeconds, text: cleaned });
    }
  }
  return cues;
}

export function parseYouTubeTimedTextJson3(
  rawJson: string
): Array<{ startSeconds: number; text: string }> {
  try {
    const parsed = JSON.parse(rawJson) as {
      events?: Array<{
        tStartMs?: number;
        segs?: Array<{ utf8?: string }>;
      }>;
    };
    const cues: Array<{ startSeconds: number; text: string }> = [];
    for (const ev of parsed?.events ?? []) {
      if (typeof ev.tStartMs !== "number" || !Array.isArray(ev.segs)) continue;
      const text = ev.segs
        .map((s) => s.utf8 ?? "")
        .join("")
        .replace(/\r?\n/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) {
        cues.push({ startSeconds: ev.tStartMs / 1000, text });
      }
    }
    return cues;
  } catch {
    return [];
  }
}

export function formatYouTubeTranscriptMarkdown(params: {
  videoId: string;
  title: string;
  author?: string;
  durationSeconds?: number;
  description?: string;
  cues: Array<{ startSeconds: number; text: string }>;
  captionLanguage?: string;
}): string {
  const chapters = params.description ? parseYouTubeChapters(params.description) : [];
  const lines: string[] = [
    `# ${params.title}`,
    "",
    `- **Canal:** ${params.author || "Desconocido"}`,
    `- **URL:** https://www.youtube.com/watch?v=${params.videoId}`,
  ];
  if (params.durationSeconds !== undefined) {
    lines.push(`- **Duración:** ${formatTimestamp(params.durationSeconds)}`);
  }
  if (params.captionLanguage) {
    lines.push(`- **Idioma de subtítulos:** ${params.captionLanguage}`);
  }

  if (chapters.length > 0) {
    lines.push("", "## Capítulos");
    for (const ch of chapters) {
      lines.push(`- \`[${formatTimestamp(ch.startSeconds)}]\` ${ch.label}`);
    }
  }

  lines.push("", "## Transcripción");

  if (params.cues.length === 0) {
    lines.push("_(No se encontraron subtítulos públicos para este vídeo.)_");
  } else {
    let chapterIdx = -1;
    let bucketStart = params.cues[0]!.startSeconds;
    let bucketTexts: string[] = [];

    const flushBucket = () => {
      if (bucketTexts.length === 0) return;
      lines.push(`- **[${formatTimestamp(bucketStart)}]** ${bucketTexts.join(" ")}`);
      bucketTexts = [];
    };

    for (const cue of params.cues) {
      // Emit chapter header if we crossed a chapter boundary
      while (
        chapterIdx + 1 < chapters.length &&
        cue.startSeconds >= chapters[chapterIdx + 1]!.startSeconds
      ) {
        flushBucket();
        chapterIdx += 1;
        const ch = chapters[chapterIdx]!;
        lines.push("", `### ${ch.label} [${formatTimestamp(ch.startSeconds)}]`, "");
        bucketStart = cue.startSeconds;
      }

      if (bucketTexts.length === 0) {
        bucketStart = cue.startSeconds;
      }
      bucketTexts.push(cue.text);
      // Group roughly every ~25 seconds or ~320 chars into clean readable blocks
      if (
        cue.startSeconds - bucketStart >= 25 ||
        bucketTexts.join(" ").length >= 320
      ) {
        flushBucket();
      }
    }
    flushBucket();
  }

  if (params.description?.trim()) {
    lines.push("", "## Descripción del vídeo", "", params.description.trim().slice(0, 3000));
  }

  return normalizeMarkdown(lines.join("\n"));
}

function extractBalancedJsonObject(source: string, marker: string): Record<string, unknown> | null {
  const idx = source.indexOf(marker);
  if (idx < 0) return null;
  const start = source.indexOf("{", idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ============================================================================
// Social Media & Rich Platform Pure Formatters (100% Testable Offline)
// ============================================================================

export function formatRedditThreadJson(payload: unknown, url: string): InternalConversionOutput {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error("Respuesta JSON de Reddit inesperada.");
  }
  const postData = (payload[0] as { data?: { children?: Array<{ data?: Record<string, unknown> }> } })
    ?.data?.children?.[0]?.data;
  if (!postData) {
    throw new Error("No se encontró el post principal en el JSON de Reddit.");
  }

  const title = String(postData.title ?? "Post de Reddit");
  const subreddit = String(postData.subreddit_name_prefixed ?? `r/${postData.subreddit ?? ""}`);
  const author = String(postData.author ?? "desconocido");
  const score = Number(postData.score ?? 0);
  const numComments = Number(postData.num_comments ?? 0);
  const selftext = String(postData.selftext ?? "").trim();
  const createdUtc =
    typeof postData.created_utc === "number"
      ? new Date(postData.created_utc * 1000).toISOString()
      : undefined;

  const lines: string[] = [
    `# ${title}`,
    "",
    `- **Subreddit:** ${subreddit}`,
    `- **Autor:** u/${author} · **Score:** ${score} · **Comentarios:** ${numComments}`,
    `- **URL:** ${url}`,
  ];
  if (postData.url && String(postData.url) !== url && !String(postData.url).includes("reddit.com")) {
    lines.push(`- **Enlace externo:** ${String(postData.url)}`);
  }
  if (selftext) {
    lines.push("", "## Publicación", "", selftext);
  }

  const commentsRoot = (
    payload[1] as { data?: { children?: Array<{ kind?: string; data?: Record<string, unknown> }> } }
  )?.data?.children;

  if (Array.isArray(commentsRoot) && commentsRoot.length > 0) {
    lines.push("", "## Comentarios destacados", "");
    let count = 0;
    const walkComments = (
      children: Array<{ kind?: string; data?: Record<string, unknown> }>,
      depth: number
    ) => {
      for (const item of children) {
        if (count >= 40 || depth > 3) break;
        if (item.kind !== "t1" || !item.data) continue;
        const body = String(item.data.body ?? "").trim();
        if (!body || body === "[deleted]" || body === "[removed]") continue;
        count += 1;
        const indent = "  ".repeat(depth);
        const cAuthor = String(item.data.author ?? "anon");
        const cScore = Number(item.data.score ?? 0);
        lines.push(`${indent}- **u/${cAuthor}** (${cScore} pts): ${body.replace(/\r?\n/g, `\n${indent}  `)}`);
        const replies = item.data.replies as
          | { data?: { children?: Array<{ kind?: string; data?: Record<string, unknown> }> } }
          | undefined;
        if (replies?.data?.children) {
          walkComments(replies.data.children, depth + 1);
        }
      }
    };
    walkComments(commentsRoot, 0);
  }

  return {
    title,
    format: "reddit",
    bodyMarkdown: normalizeMarkdown(lines.join("\n")),
    author: `u/${author}`,
    siteName: `Reddit (${subreddit})`,
    publishedAt: createdUtc,
  };
}

export function formatFxTwitterJson(payload: unknown, url: string): InternalConversionOutput {
  const root = payload as {
    tweet?: {
      text?: string;
      created_at?: string;
      likes?: number;
      retweets?: number;
      replies?: number;
      views?: number;
      author?: { name?: string; screen_name?: string };
      quote?: { text?: string; author?: { name?: string; screen_name?: string } };
      media?: { all?: Array<{ type?: string; url?: string; altText?: string }> };
      article?: { title?: string; preview_text?: string };
    };
  };
  const tw = root?.tweet;
  if (!tw) throw new Error("No se encontró el post de X/Twitter en la respuesta.");

  const handle = tw.author?.screen_name ? `@${tw.author.screen_name}` : "X User";
  const displayName = tw.author?.name ? `${tw.author.name} (${handle})` : handle;
  const title = tw.article?.title?.trim() || `Post de ${handle}`;
  const lines: string[] = [
    `# ${title}`,
    "",
    `- **Autor:** ${displayName}`,
    `- **URL:** ${url}`,
  ];
  if (tw.created_at) lines.push(`- **Fecha:** ${tw.created_at}`);
  const stats = [
    tw.likes !== undefined ? `${tw.likes} likes` : null,
    tw.retweets !== undefined ? `${tw.retweets} reposts` : null,
    tw.replies !== undefined ? `${tw.replies} respuestas` : null,
    tw.views !== undefined ? `${tw.views} vistas` : null,
  ].filter(Boolean);
  if (stats.length > 0) lines.push(`- **Métricas:** ${stats.join(" · ")}`);

  if (tw.text?.trim()) {
    lines.push("", tw.text.trim());
  }
  if (tw.article?.preview_text?.trim()) {
    lines.push("", "### Artículo adjunto", "", tw.article.preview_text.trim());
  }
  if (tw.quote?.text?.trim()) {
    const qHandle = tw.quote.author?.screen_name ? `@${tw.quote.author.screen_name}` : "cita";
    lines.push("", `> **Cita de ${qHandle}:** ${tw.quote.text.trim().replace(/\n/g, "\n> ")}`);
  }
  const mediaList = tw.media?.all ?? [];
  if (mediaList.length > 0) {
    lines.push("", "## Medios adjuntos");
    for (const m of mediaList) {
      lines.push(`- [${m.type ?? "media"}] ${m.url ?? ""}${m.altText ? ` — _Alt: ${m.altText}_` : ""}`);
    }
  }

  return {
    title,
    format: "twitter",
    bodyMarkdown: normalizeMarkdown(lines.join("\n")),
    author: displayName,
    siteName: "X / Twitter",
    publishedAt: tw.created_at,
  };
}

export function formatBlueskyThreadJson(payload: unknown, url: string): InternalConversionOutput {
  const root = payload as {
    thread?: {
      post?: {
        author?: { displayName?: string; handle?: string };
        record?: { text?: string; createdAt?: string };
        likeCount?: number;
        repostCount?: number;
        replyCount?: number;
      };
      replies?: Array<{
        post?: {
          author?: { displayName?: string; handle?: string };
          record?: { text?: string };
          likeCount?: number;
        };
      }>;
    };
  };
  const main = root?.thread?.post;
  if (!main) throw new Error("No se encontró el post de Bluesky.");

  const handle = main.author?.handle ? `@${main.author.handle}` : "Bluesky User";
  const author = main.author?.displayName ? `${main.author.displayName} (${handle})` : handle;
  const title = `Post de ${handle} en Bluesky`;
  const lines: string[] = [
    `# ${title}`,
    "",
    `- **Autor:** ${author}`,
    `- **URL:** ${url}`,
    `- **Métricas:** ${main.likeCount ?? 0} likes · ${main.repostCount ?? 0} reposts · ${main.replyCount ?? 0} respuestas`,
    "",
    main.record?.text?.trim() || "_(Sin texto)_",
  ];

  const replies = root.thread?.replies ?? [];
  if (replies.length > 0) {
    lines.push("", "## Respuestas del hilo", "");
    for (const r of replies.slice(0, 25)) {
      const rp = r.post;
      if (!rp?.record?.text?.trim()) continue;
      const rHandle = rp.author?.handle ? `@${rp.author.handle}` : "usuario";
      lines.push(`- **${rHandle}** (${rp.likeCount ?? 0} likes): ${rp.record.text.trim()}`);
    }
  }

  return {
    title,
    format: "bluesky",
    bodyMarkdown: normalizeMarkdown(lines.join("\n")),
    author,
    siteName: "Bluesky",
    publishedAt: main.record?.createdAt,
  };
}

export function formatHackerNewsTree(
  story: {
    id: number;
    title?: string;
    by?: string;
    score?: number;
    url?: string;
    text?: string;
    time?: number;
    descendants?: number;
  },
  comments: Array<{ by?: string; text?: string; depth: number }>,
  hnUrl: string
): InternalConversionOutput {
  const td = createTurndownService();
  const title = story.title?.trim() || `Hacker News #${story.id}`;
  const publishedAt = story.time ? new Date(story.time * 1000).toISOString() : undefined;
  const lines: string[] = [
    `# ${title}`,
    "",
    `- **Autor:** ${story.by ?? "anon"} · **Puntos:** ${story.score ?? 0} · **Comentarios:** ${story.descendants ?? comments.length}`,
    `- **HN URL:** ${hnUrl}`,
  ];
  if (story.url) lines.push(`- **Enlace:** ${story.url}`);
  if (story.text) {
    lines.push("", normalizeMarkdown(td.turndown(story.text)));
  }
  if (comments.length > 0) {
    lines.push("", "## Comentarios", "");
    for (const c of comments) {
      if (!c.text) continue;
      const indent = "  ".repeat(Math.min(3, c.depth));
      const clean = normalizeMarkdown(td.turndown(c.text)).replace(/\n/g, `\n${indent}  `);
      lines.push(`${indent}- **${c.by ?? "anon"}**: ${clean}`);
    }
  }
  return {
    title,
    format: "hackernews",
    bodyMarkdown: normalizeMarkdown(lines.join("\n")),
    author: story.by,
    siteName: "Hacker News",
    publishedAt,
  };
}

export function formatGitHubRepoMarkdown(
  repo: {
    full_name?: string;
    description?: string;
    stargazers_count?: number;
    forks_count?: number;
    language?: string;
    topics?: string[];
    license?: { spdx_id?: string };
    html_url?: string;
  },
  readmeMarkdown?: string
): InternalConversionOutput {
  const title = repo.full_name || "Repositorio GitHub";
  const lines: string[] = [
    `# ${title}`,
    "",
    ...(repo.description ? [`> ${repo.description}`, ""] : []),
    `- **URL:** ${repo.html_url ?? ""}`,
    `- **Lenguaje:** ${repo.language ?? "N/A"} · **Stars:** ${repo.stargazers_count ?? 0} · **Forks:** ${repo.forks_count ?? 0}${
      repo.license?.spdx_id ? ` · **Licencia:** ${repo.license.spdx_id}` : ""
    }`,
  ];
  if (repo.topics && repo.topics.length > 0) {
    lines.push(`- **Topics:** ${repo.topics.map((t) => `\`${t}\``).join(", ")}`);
  }
  if (readmeMarkdown?.trim()) {
    lines.push("", "---", "", readmeMarkdown.trim());
  }
  return {
    title,
    format: "github",
    bodyMarkdown: normalizeMarkdown(lines.join("\n")),
    siteName: "GitHub",
  };
}

export function formatGitHubIssueMarkdown(
  issue: {
    number?: number;
    title?: string;
    state?: string;
    user?: { login?: string };
    body?: string;
    html_url?: string;
    created_at?: string;
    labels?: Array<{ name?: string }>;
    pull_request?: unknown;
  },
  comments: Array<{ user?: { login?: string }; body?: string; created_at?: string }>
): InternalConversionOutput {
  const kind = issue.pull_request ? "PR" : "Issue";
  const title = `${kind} #${issue.number ?? ""}: ${issue.title ?? ""}`.trim();
  const lines: string[] = [
    `# ${title}`,
    "",
    `- **Estado:** ${issue.state ?? "open"} · **Autor:** @${issue.user?.login ?? "unknown"}`,
    `- **URL:** ${issue.html_url ?? ""}`,
  ];
  const labels = (issue.labels ?? []).map((l) => l.name).filter(Boolean);
  if (labels.length > 0) lines.push(`- **Etiquetas:** ${labels.join(", ")}`);
  if (issue.body?.trim()) {
    lines.push("", "## Descripción", "", issue.body.trim());
  }
  if (comments.length > 0) {
    lines.push("", "## Comentarios", "");
    for (const c of comments.slice(0, 30)) {
      if (!c.body?.trim()) continue;
      lines.push(`### @${c.user?.login ?? "unknown"} (${c.created_at ?? ""})`, "", c.body.trim(), "");
    }
  }
  return {
    title,
    format: "github",
    bodyMarkdown: normalizeMarkdown(lines.join("\n")),
    author: issue.user?.login ? `@${issue.user.login}` : undefined,
    siteName: "GitHub",
    publishedAt: issue.created_at,
  };
}

// ============================================================================
// Pure-JS Image Header Inspector
// ============================================================================

function inspectImageDimensions(buf: Buffer): { width?: number; height?: number } {
  // PNG: 8-byte signature + IHDR width/height at offset 16..24
  if (
    buf.byteLength >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF: "GIF87a" / "GIF89a" -> width/height uint16LE at 6..10
  if (buf.byteLength >= 10 && buf.subarray(0, 3).toString("ascii") === "GIF") {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  return {};
}

async function checkBinaryAvailable(bin: string): Promise<boolean> {
  try {
    await execFileAsync(bin, ["-version"], { timeout: 3000 });
    return true;
  } catch {
    try {
      await execFileAsync(bin, ["--version"], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }
}

// ============================================================================
// OmniDocService — Unified Universal Markdown Converter
// ============================================================================

export class OmniDocService {
  private cachedFfmpeg: boolean | null = null;
  private cachedYtDlp: boolean | null = null;

  constructor(
    private readonly deps: {
      vault?: VaultService;
      stt?: LocalWhisperStt;
      modelResolver?: ModelResolver;
      configStore?: ConfigStore;
    } = {}
  ) {}

  async getCapabilities(): Promise<OmniDocCapabilities> {
    if (this.cachedFfmpeg === null) {
      this.cachedFfmpeg = await checkBinaryAvailable("ffmpeg");
    }
    if (this.cachedYtDlp === null) {
      this.cachedYtDlp = await checkBinaryAvailable("yt-dlp");
    }
    const sttStatus = this.deps.stt?.getStatus();
    return {
      formats: [
        "pdf",
        "docx",
        "xlsx",
        "csv",
        "pptx",
        "epub",
        "html",
        "markdown",
        "text",
        "youtube",
        "github",
        "reddit",
        "twitter",
        "bluesky",
        "hackernews",
        "wikipedia",
        "audio",
        "video",
        "image",
      ],
      whisperReady: Boolean(sttStatus?.ready),
      whisperModel: sttStatus?.model ?? "onnx-community/whisper-base",
      hasFfmpeg: this.cachedFfmpeg,
      hasYtDlp: this.cachedYtDlp,
    };
  }

  private async fetchText(
    rawUrl: string,
    accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    signal?: AbortSignal
  ): Promise<{ text: string; contentType: string; finalUrl: string }> {
    const parsed = assertSafeHttpUrl(rawUrl);
    const res = await fetch(parsed.toString(), {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: accept,
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: signal ?? AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} al descargar ${parsed.hostname}`);
    }
    const contentType = res.headers.get("content-type") ?? "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_FETCH_BYTES) {
      throw new Error(`Respuesta demasiado grande (${(buf.byteLength / 1024 / 1024).toFixed(1)} MB)`);
    }
    return { text: buf.toString("utf8"), contentType, finalUrl: res.url || rawUrl };
  }

  private async fetchBuffer(rawUrl: string, signal?: AbortSignal): Promise<{ buffer: Buffer; contentType: string }> {
    const parsed = assertSafeHttpUrl(rawUrl);
    const res = await fetch(parsed.toString(), {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: signal ?? AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} al descargar ${parsed.hostname}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_FETCH_BYTES) {
      throw new Error(`Archivo remoto demasiado grande (${(buf.byteLength / 1024 / 1024).toFixed(1)} MB)`);
    }
    return { buffer: buf, contentType: res.headers.get("content-type") ?? "" };
  }

  private async fetchYouTubeInnertubePlayer(
    videoId: string,
    language = "es",
    apiKey?: string,
    signal?: AbortSignal
  ): Promise<{ player: Record<string, unknown> | null; clientUa: string }> {
    const ANDROID_UA = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";
    const endpoint = apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
      : "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": ANDROID_UA,
          Accept: "application/json",
          "Accept-Language": `${language},es;q=0.9,en;q=0.8`,
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: "ANDROID",
              clientVersion: "20.10.38",
              androidSdkVersion: 34,
              hl: language.slice(0, 2) || "es",
              gl: "ES",
            },
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        signal: signal ?? AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { player: null, clientUa: ANDROID_UA };
      const json = (await res.json()) as Record<string, unknown>;
      return { player: json, clientUa: ANDROID_UA };
    } catch {
      return { player: null, clientUa: ANDROID_UA };
    }
  }

  private async extractYouTubeUrl(
    _url: string,
    videoId: string,
    language = "es",
    signal?: AbortSignal
  ): Promise<InternalConversionOutput> {
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

    type CaptionTrack = {
      baseUrl?: string;
      languageCode?: string;
      kind?: string;
      name?: { simpleText?: string; runs?: Array<{ text?: string }> };
    };

    const getTracks = (playerObj: Record<string, unknown> | null): CaptionTrack[] =>
      (
        playerObj?.captions as {
          playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] };
        }
      )?.playerCaptionsTracklistRenderer?.captionTracks ?? [];

    // Strategy 1: Innertube ANDROID player API (bypasses EU GDPR consent wall & reliably exposes captionTracks)
    let { player, clientUa } = await this.fetchYouTubeInnertubePlayer(
      videoId,
      language,
      undefined,
      signal
    );
    let tracks = getTracks(player);

    // Strategy 2: Watch page HTML with SOCS consent cookie + INNERTUBE_API_KEY retry if needed
    if (!player?.videoDetails || tracks.length === 0) {
      try {
        const res = await fetch(watchUrl, {
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": `${language},es;q=0.9,en;q=0.8`,
            Cookie: "CONSENT=YES+cb; SOCS=CAESHAgBEhJnd3NfMjAyNDAxMDEtMF9SQzIaAmVzIAEaBgiA_LyaBg",
          },
          redirect: "follow",
          signal: signal ?? AbortSignal.timeout(18_000),
        });
        if (res.ok) {
          const html = await res.text();
          const webPlayer = extractBalancedJsonObject(html, "ytInitialPlayerResponse =");
          if (webPlayer && !player?.videoDetails) {
            player = webPlayer;
          }
          const webTracks = getTracks(webPlayer);
          if (tracks.length === 0 && webTracks.length > 0) {
            tracks = webTracks;
            clientUa = USER_AGENT;
          } else if (tracks.length === 0) {
            const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
            if (keyMatch?.[1]) {
              const retry = await this.fetchYouTubeInnertubePlayer(
                videoId,
                language,
                keyMatch[1],
                signal
              );
              const retryTracks = getTracks(retry.player);
              if (retryTracks.length > 0) {
                if (!player?.videoDetails && retry.player) player = retry.player;
                tracks = retryTracks;
                clientUa = retry.clientUa;
              }
            }
          }
        }
      } catch {
        // continue with whatever metadata Innertube already returned
      }
    }

    const details = (player?.videoDetails ?? {}) as {
      title?: string;
      author?: string;
      lengthSeconds?: string;
      shortDescription?: string;
    };

    const title = details.title?.trim() || `YouTube Video (${videoId})`;
    const author = details.author?.trim();
    const durationSeconds = details.lengthSeconds ? Number(details.lengthSeconds) : undefined;
    const description = details.shortDescription ?? "";

    const warnings: string[] = [];
    let cues: Array<{ startSeconds: number; text: string }> = [];
    let chosenLang: string | undefined;

    if (tracks.length > 0) {
      const langPrefix = language.toLowerCase().slice(0, 2);
      const scoreTrack = (t: CaptionTrack) => {
        const code = (t.languageCode ?? "").toLowerCase();
        const isManual = t.kind !== "asr" ? 10 : 0;
        if (code === langPrefix || code.startsWith(`${langPrefix}-`)) return 100 + isManual;
        if (code === "es" || code.startsWith("es-")) return 80 + isManual;
        if (code === "en" || code.startsWith("en-")) return 60 + isManual;
        return 10 + isManual;
      };
      const best = [...tracks].sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
      if (best?.baseUrl) {
        chosenLang =
          best.languageCode ??
          best.name?.simpleText ??
          best.name?.runs?.map((r) => r.text ?? "").join("");
        const trackBase = best.baseUrl;
        const json3Url = trackBase.includes("fmt=")
          ? trackBase.replace(/fmt=[^&]+/, "fmt=json3")
          : `${trackBase}&fmt=json3`;
        const xmlUrl = trackBase.replace(/&?fmt=[^&]+/g, "");

        let trackErr: string | null = null;
        // Try json3 first (most reliable format in 2025/2026), then raw XML fallback
        for (const attempt of [
          { url: json3Url, mode: "json3" as const },
          { url: xmlUrl, mode: "xml" as const },
        ]) {
          try {
            const trRes = await fetch(attempt.url, {
              headers: {
                "User-Agent": clientUa,
                "Accept-Language": `${language},es;q=0.9,en;q=0.8`,
              },
              signal: signal ?? AbortSignal.timeout(15_000),
            });
            if (!trRes.ok) {
              trackErr = `HTTP ${trRes.status}`;
              continue;
            }
            const body = await trRes.text();
            if (!body.trim()) continue;
            cues =
              attempt.mode === "json3"
                ? parseYouTubeTimedTextJson3(body)
                : parseYouTubeTimedTextXml(body);
            if (cues.length > 0) {
              trackErr = null;
              break;
            }
          } catch (err) {
            trackErr = err instanceof Error ? err.message : String(err);
          }
        }

        if (cues.length === 0) {
          warnings.push(
            `YouTube devolvió ${tracks.length} pista(s) de subtítulos (${chosenLang ?? "auto"}), pero no se pudo extraer texto${trackErr ? ` (${trackErr})` : " (pista vacía)"}.`
          );
        }
      }
    } else {
      warnings.push("Este vídeo de YouTube no dispone de subtítulos ni transcripción automática pública.");
    }

    // Optional yt-dlp + ffmpeg + local Whisper fallback when captions are unavailable
    if (cues.length === 0 && this.deps.stt) {
      const caps = await this.getCapabilities();
      if (caps.hasYtDlp && caps.hasFfmpeg) {
        const tmpBase = path.join(os.tmpdir(), `glados-yt-${crypto.randomUUID().slice(0, 8)}`);
        const wavPath = `${tmpBase}.wav`;
        try {
          await execFileAsync(
            "yt-dlp",
            [
              "-x",
              "--audio-format",
              "wav",
              "--postprocessor-args",
              "ffmpeg:-ac 1 -ar 16000",
              "-o",
              `${tmpBase}.%(ext)s`,
              watchUrl,
            ],
            { timeout: 120_000 }
          );
          if (fs.existsSync(wavPath)) {
            const wavBuf = fs.readFileSync(wavPath);
            const tr = await this.deps.stt.transcribePcm16(
              wavBuf,
              language.startsWith("en") ? "english" : "spanish"
            );
            if (tr.text.trim()) {
              cues = [{ startSeconds: 0, text: tr.text.trim() }];
              chosenLang = `${language} (Whisper local vía yt-dlp)`;
              warnings.length = 0;
            }
          }
        } catch (err) {
          warnings.push(
            `Fallback de audio (yt-dlp + Whisper local) falló: ${err instanceof Error ? err.message : String(err)}`
          );
        } finally {
          try {
            if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
          } catch {
            // ignore
          }
        }
      } else {
        const missing = [
          !caps.hasYtDlp ? "yt-dlp" : null,
          !caps.hasFfmpeg ? "ffmpeg" : null,
        ].filter(Boolean);
        warnings.push(
          `Fallback de transcripción de audio con Whisper local deshabilitado: falta instalar ${missing.join(" y ")} en el sistema.`
        );
      }
    }

    const bodyMarkdown = formatYouTubeTranscriptMarkdown({
      videoId,
      title,
      author,
      durationSeconds,
      description,
      cues,
      captionLanguage: chosenLang,
    });

    return {
      title,
      format: "youtube",
      bodyMarkdown,
      author,
      siteName: "YouTube",
      durationSeconds,
      language: chosenLang,
      warnings,
    };
  }

  private async extractGitHubUrl(
    u: URL,
    signal?: AbortSignal
  ): Promise<InternalConversionOutput | null> {
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0]!;
    const repo = parts[1]!.replace(/\.git$/i, "");

    // Issue or PR
    if ((parts[2] === "issues" || parts[2] === "pull") && parts[3] && /^\d+$/.test(parts[3])) {
      const num = parts[3];
      const { text: issueText } = await this.fetchText(
        `https://api.github.com/repos/${owner}/${repo}/issues/${num}`,
        "application/vnd.github+json",
        signal
      );
      const issue = JSON.parse(issueText);
      let comments: Array<{ user?: { login?: string }; body?: string; created_at?: string }> = [];
      try {
        const { text: cText } = await this.fetchText(
          `https://api.github.com/repos/${owner}/${repo}/issues/${num}/comments?per_page=30`,
          "application/vnd.github+json",
          signal
        );
        comments = JSON.parse(cText);
      } catch {
        // ignore comments failure
      }
      return formatGitHubIssueMarkdown(issue, comments);
    }

    // Raw file blob
    if (parts[2] === "blob" && parts.length >= 5) {
      const branch = parts[3]!;
      const filePath = parts.slice(4).join("/");
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
      const { text } = await this.fetchText(rawUrl, "text/plain", signal);
      const ext = path.extname(filePath).slice(1) || "txt";
      const isMd = ext === "md" || ext === "mdx";
      return {
        title: `${owner}/${repo}/${filePath}`,
        format: "github",
        bodyMarkdown: isMd
          ? normalizeMarkdown(text)
          : normalizeMarkdown(`# ${owner}/${repo}/${filePath}\n\n\`\`\`${ext}\n${text}\n\`\`\``),
        siteName: "GitHub",
      };
    }

    // Repo root
    if (parts.length === 2) {
      const { text: repoText } = await this.fetchText(
        `https://api.github.com/repos/${owner}/${repo}`,
        "application/vnd.github+json",
        signal
      );
      const repoJson = JSON.parse(repoText);
      let readme = "";
      try {
        const { text: rmText } = await this.fetchText(
          `https://api.github.com/repos/${owner}/${repo}/readme`,
          "application/vnd.github.raw+json",
          signal
        );
        readme = rmText;
      } catch {
        // repo may not have README
      }
      return formatGitHubRepoMarkdown(repoJson, readme);
    }

    return null;
  }

  private async extractUrl(
    rawUrl: string,
    language = "es",
    signal?: AbortSignal
  ): Promise<InternalConversionOutput> {
    const u = assertSafeHttpUrl(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");

    // 1. YouTube
    const yt = parseYouTubeUrl(rawUrl);
    if (yt) {
      return this.extractYouTubeUrl(rawUrl, yt.videoId, language, signal);
    }

    // 2. GitHub
    if (host === "github.com") {
      const gh = await this.extractGitHubUrl(u, signal).catch(() => null);
      if (gh) return gh;
    }

    // 3. Reddit
    if (host === "reddit.com" || host === "old.reddit.com" || host === "np.reddit.com") {
      if (u.pathname.includes("/comments/")) {
        const cleanPath = u.pathname.replace(/\/+$/, "");
        const jsonUrl = `https://www.reddit.com${cleanPath}.json?raw_json=1`;
        const { text } = await this.fetchText(jsonUrl, "application/json", signal);
        return formatRedditThreadJson(JSON.parse(text), rawUrl);
      }
    }

    // 4. X / Twitter
    if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") {
      const m = u.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
      if (m?.[1] && m[2]) {
        const fxUrl = `https://api.fxtwitter.com/${m[1]}/status/${m[2]}`;
        const { text } = await this.fetchText(fxUrl, "application/json", signal);
        return formatFxTwitterJson(JSON.parse(text), rawUrl);
      }
    }

    // 5. Bluesky
    if (host === "bsky.app") {
      const m = u.pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)/);
      if (m?.[1] && m[2]) {
        const atUri = `at://${m[1]}/app.bsky.feed.post/${m[2]}`;
        const apiUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=2`;
        const { text } = await this.fetchText(apiUrl, "application/json", signal);
        return formatBlueskyThreadJson(JSON.parse(text), rawUrl);
      }
    }

    // 6. Hacker News
    if (host === "news.ycombinator.com" && u.pathname === "/item") {
      const id = u.searchParams.get("id");
      if (id && /^\d+$/.test(id)) {
        const { text: storyTxt } = await this.fetchText(
          `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
          "application/json",
          signal
        );
        const story = JSON.parse(storyTxt) as {
          id: number;
          kids?: number[];
          title?: string;
          by?: string;
          score?: number;
          url?: string;
          text?: string;
          time?: number;
          descendants?: number;
        };
        const comments: Array<{ by?: string; text?: string; depth: number }> = [];
        const kidIds = (story.kids ?? []).slice(0, 15);
        await Promise.all(
          kidIds.map(async (kid) => {
            try {
              const { text: kTxt } = await this.fetchText(
                `https://hacker-news.firebaseio.com/v0/item/${kid}.json`,
                "application/json",
                signal
              );
              const item = JSON.parse(kTxt) as { by?: string; text?: string; deleted?: boolean };
              if (!item.deleted && item.text) {
                comments.push({ by: item.by, text: item.text, depth: 0 });
              }
            } catch {
              // skip individual comment error
            }
          })
        );
        return formatHackerNewsTree(story, comments, rawUrl);
      }
    }

    // 7. Direct remote PDF / Office file URLs
    const ext = path.extname(u.pathname).toLowerCase();
    if ([".pdf", ".docx", ".xlsx", ".xls", ".ods", ".csv", ".pptx", ".epub"].includes(ext)) {
      const { buffer, contentType } = await this.fetchBuffer(rawUrl, signal);
      return this.convertBufferByType(
        buffer,
        path.basename(u.pathname) || `remote${ext}`,
        contentType,
        { language }
      );
    }

    // 8. Wikipedia & Generic Web (Readability + OpenGraph + Turndown)
    const { text, contentType, finalUrl } = await this.fetchText(rawUrl, undefined, signal);
    if (contentType.includes("application/pdf")) {
      const { buffer } = await this.fetchBuffer(finalUrl, signal);
      return convertPdfBuffer(buffer, path.basename(u.pathname) || "remote.pdf");
    }
    if (contentType.includes("text/markdown") || ext === ".md") {
      return {
        title: path.basename(u.pathname) || host,
        format: "markdown",
        bodyMarkdown: normalizeMarkdown(text),
        siteName: host,
      };
    }

    const htmlRes = convertHtmlToMarkdown(text, finalUrl, host);
    if (host.endsWith("wikipedia.org")) {
      htmlRes.format = "wikipedia";
      htmlRes.siteName = htmlRes.siteName || "Wikipedia";
    }
    return htmlRes;
  }

  private async convertMediaBufferOrFile(params: {
    buffer?: Buffer;
    filePath?: string;
    fileName: string;
    mimeType?: string;
    isVideo: boolean;
    language?: string;
  }): Promise<InternalConversionOutput> {
    const title = path.basename(params.fileName, path.extname(params.fileName)) || "Media";
    const ext = path.extname(params.fileName).toLowerCase();
    const format: OmniDocFormat = params.isVideo ? "video" : "audio";
    const warnings: string[] = [];

    if (!this.deps.stt) {
      warnings.push("Servicio Whisper STT local no inicializado.");
      return {
        title,
        format,
        bodyMarkdown: `# ${title}\n\n_(No se pudo transcribir: Whisper STT local no está activo.)_`,
        warnings,
      };
    }

    const whisperLang = (params.language ?? "es").toLowerCase().startsWith("en")
      ? "english"
      : "spanish";

    // Native pure-JS/WASM decoding for WAV & OGG/Opus (zero ffmpeg required!)
    const isNativeAudio =
      ext === ".wav" ||
      ext === ".ogg" ||
      ext === ".opus" ||
      /wav|ogg|opus/i.test(params.mimeType ?? "");

    if (isNativeAudio) {
      const buf = params.buffer ?? (params.filePath ? fs.readFileSync(params.filePath) : undefined);
      if (!buf) throw new Error("No se proporcionó archivo o buffer de audio.");
      const tr = await this.deps.stt.transcribeAudioBuffer(buf, params.mimeType ?? ext, whisperLang);
      const body = [
        `# ${title}`,
        "",
        `- **Formato:** ${format.toUpperCase()} (${ext || params.mimeType || "audio"})`,
        `- **Duración:** ${formatTimestamp(tr.audioSeconds)}`,
        `- **Modelo STT:** ${tr.model} (local)`,
        "",
        "## Transcripción",
        "",
        tr.text || "_(No se detectó habla audible en el archivo.)_",
      ].join("\n");
      return {
        title,
        format,
        bodyMarkdown: normalizeMarkdown(body),
        durationSeconds: tr.audioSeconds,
        language: whisperLang,
      };
    }

    // For MP3/M4A/FLAC/MP4/MKV/WebM/MOV: extract 16kHz mono WAV via local ffmpeg if installed
    const caps = await this.getCapabilities();
    if (!caps.hasFfmpeg) {
      warnings.push(
        `El formato ${ext || format} requiere ffmpeg para extraer audio desde disco local, o bien arrastra el archivo en la interfaz web (usa WebAudio nativo del navegador sin ffmpeg).`
      );
      return {
        title,
        format,
        bodyMarkdown: normalizeMarkdown(
          `# ${title}\n\n- **Formato:** ${format.toUpperCase()} (${ext || params.mimeType || "media"})\n\n> ⚠️ ${warnings[0]}`
        ),
        warnings,
      };
    }

    let tempInput: string | null = null;
    try {
      let inputPath = params.filePath;
      if (!inputPath && params.buffer) {
        tempInput = path.join(os.tmpdir(), `glados-media-${crypto.randomUUID().slice(0, 8)}${ext || ".bin"}`);
        fs.writeFileSync(tempInput, params.buffer);
        inputPath = tempInput;
      }
      if (!inputPath) throw new Error("Archivo multimedia no especificado.");

      const { stdout } = await execFileAsync(
        "ffmpeg",
        ["-v", "error", "-i", inputPath, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", "pipe:1"],
        { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 120_000 }
      );
      const wavBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
      const tr = await this.deps.stt.transcribePcm16(wavBuf, whisperLang);
      const body = [
        `# ${title}`,
        "",
        `- **Formato:** ${format.toUpperCase()} (${ext})`,
        `- **Duración:** ${formatTimestamp(tr.audioSeconds)}`,
        `- **Modelo STT:** ${tr.model} (local)`,
        "",
        "## Transcripción",
        "",
        tr.text || "_(No se detectó habla audible en la pista de audio.)_",
      ].join("\n");
      return {
        title,
        format,
        bodyMarkdown: normalizeMarkdown(body),
        durationSeconds: tr.audioSeconds,
        language: whisperLang,
      };
    } finally {
      if (tempInput) {
        try {
          fs.unlinkSync(tempInput);
        } catch {
          // ignore
        }
      }
    }
  }

  private async convertImageBuffer(
    buffer: Buffer,
    fileName: string,
    mimeType: string,
    describeImages = false,
    signal?: AbortSignal
  ): Promise<InternalConversionOutput> {
    const title = path.basename(fileName, path.extname(fileName)) || "Imagen";
    const dims = inspectImageDimensions(buffer);
    const sizeKb = (buffer.byteLength / 1024).toFixed(1);
    const lines: string[] = [
      `# ${title}`,
      "",
      `- **Tipo:** ${mimeType}`,
      `- **Tamaño:** ${sizeKb} KB${dims.width && dims.height ? ` · ${dims.width}×${dims.height}px` : ""}`,
    ];
    const warnings: string[] = [];

    if (describeImages && this.deps.modelResolver && this.deps.configStore) {
      try {
        const modelId = this.deps.configStore.get().defaultModel;
        const resolved = this.deps.modelResolver.resolve(modelId);
        const res = await generateText({
          model: resolved.languageModel,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Describe esta imagen en Markdown estructurado en español y transcribe literalmente (OCR) cualquier texto, tabla o diagrama visible.",
                },
                {
                  type: "image",
                  image: buffer,
                  mimeType,
                },
              ],
            },
          ],
          abortSignal: signal,
        });
        if (res.text.trim()) {
          lines.push("", "## Análisis visual y OCR", "", res.text.trim());
        }
      } catch (err) {
        warnings.push(
          `No se pudo describir la imagen con el modelo multimodal: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return {
      title,
      format: "image",
      bodyMarkdown: normalizeMarkdown(lines.join("\n")),
      warnings,
    };
  }

  private async convertBufferByType(
    buffer: Buffer,
    fileName: string,
    mimeType = "",
    opts: { filePath?: string; language?: string; describeImages?: boolean; signal?: AbortSignal } = {}
  ): Promise<InternalConversionOutput> {
    const ext = path.extname(fileName).toLowerCase();
    const mime = mimeType.toLowerCase();

    if (ext === ".pdf" || mime === "application/pdf") {
      return convertPdfBuffer(buffer, fileName);
    }
    if (
      ext === ".docx" ||
      mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
      return convertDocxBuffer(buffer, fileName);
    }
    if (
      ext === ".xlsx" ||
      ext === ".xls" ||
      ext === ".ods" ||
      ext === ".csv" ||
      ext === ".tsv" ||
      mime.includes("spreadsheet") ||
      mime === "text/csv"
    ) {
      return convertSpreadsheetBuffer(buffer, fileName);
    }
    if (
      ext === ".pptx" ||
      mime === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    ) {
      return convertPptxBuffer(buffer, fileName);
    }
    if (ext === ".epub" || mime === "application/epub+zip") {
      return convertEpubBuffer(buffer, fileName);
    }
    if (ext === ".html" || ext === ".htm" || mime === "text/html") {
      return convertHtmlToMarkdown(
        buffer.toString("utf8"),
        undefined,
        path.basename(fileName, ext)
      );
    }
    if (
      [".mp3", ".wav", ".ogg", ".opus", ".m4a", ".flac", ".aac"].includes(ext) ||
      mime.startsWith("audio/")
    ) {
      return this.convertMediaBufferOrFile({
        buffer,
        filePath: opts.filePath,
        fileName,
        mimeType: mime,
        isVideo: false,
        language: opts.language,
      });
    }
    if (
      [".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v"].includes(ext) ||
      mime.startsWith("video/")
    ) {
      return this.convertMediaBufferOrFile({
        buffer,
        filePath: opts.filePath,
        fileName,
        mimeType: mime,
        isVideo: true,
        language: opts.language,
      });
    }
    if (
      [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext) ||
      mime.startsWith("image/")
    ) {
      const resolvedMime = mime.startsWith("image/")
        ? mime
        : ext === ".png"
          ? "image/png"
          : ext === ".webp"
            ? "image/webp"
            : ext === ".gif"
              ? "image/gif"
              : "image/jpeg";
      return this.convertImageBuffer(buffer, fileName, resolvedMime, opts.describeImages, opts.signal);
    }

    // Markdown or plain text / code fallback
    const raw = buffer.toString("utf8");
    const isMd = ext === ".md" || ext === ".mdx" || mime === "text/markdown";
    const title = path.basename(fileName, ext) || fileName;
    return {
      title,
      format: isMd ? "markdown" : "text",
      bodyMarkdown: isMd
        ? normalizeMarkdown(raw)
        : normalizeMarkdown(`# ${title}\n\n${raw}`),
    };
  }

  async convert(options: OmniDocConvertOptions): Promise<OmniDocConvertResult> {
    let sourceLabel = options.source?.trim() ?? options.fileName ?? "upload";
    let sourceKind: "file" | "url" | "upload" = "upload";
    let inner: InternalConversionOutput;

    if (options.buffer) {
      sourceKind = "upload";
      const fileName = options.fileName || "document.txt";
      sourceLabel = fileName;
      inner = await this.convertBufferByType(options.buffer, fileName, options.mimeType, {
        language: options.language,
        describeImages: options.describeImages,
        signal: options.signal,
      });
    } else if (options.source && /^https?:\/\//i.test(options.source.trim())) {
      sourceKind = "url";
      sourceLabel = options.source.trim();
      inner = await this.extractUrl(sourceLabel, options.language, options.signal);
    } else if (options.source?.trim()) {
      sourceKind = "file";
      const rawPath = options.source.trim();
      const resolved = path.isAbsolute(rawPath)
        ? path.resolve(rawPath)
        : path.resolve(options.workspaceRoot ?? process.cwd(), rawPath);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        throw new Error(`Archivo no encontrado: ${resolved}`);
      }
      sourceLabel = resolved;
      const ext = path.extname(resolved).toLowerCase();
      // For local video/audio files needing ffmpeg, pass filePath directly without loading huge video into RAM
      if ([".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".mp3", ".m4a", ".flac", ".aac"].includes(ext)) {
        inner = await this.convertMediaBufferOrFile({
          filePath: resolved,
          fileName: path.basename(resolved),
          isVideo: [".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v"].includes(ext),
          language: options.language,
        });
      } else {
        const buf = fs.readFileSync(resolved);
        inner = await this.convertBufferByType(buf, path.basename(resolved), options.mimeType, {
          filePath: resolved,
          language: options.language,
          describeImages: options.describeImages,
          signal: options.signal,
        });
      }
    } else {
      throw new Error("Debes indicar `source` (ruta local o URL) o adjuntar un archivo.");
    }

    const finalTitle = options.titleOverride?.trim() || inner.title;
    const bodyMarkdown = inner.bodyMarkdown;
    const words = bodyMarkdown.split(/\s+/).filter(Boolean).length;
    const chars = bodyMarkdown.length;

    const metadata: OmniDocMetadata = {
      title: finalTitle,
      format: inner.format,
      source: sourceLabel,
      sourceKind,
      author: inner.author,
      siteName: inner.siteName,
      publishedAt: inner.publishedAt,
      language: inner.language,
      pageCount: inner.pageCount,
      durationSeconds: inner.durationSeconds,
      sheetNames: inner.sheetNames,
      wordCount: words,
      charCount: chars,
      tokenEstimate: Math.ceil(chars / 4),
      warnings: inner.warnings ?? [],
    };

    const markdown =
      options.includeFrontmatter === false
        ? bodyMarkdown
        : `${buildFrontmatter(metadata)}\n${bodyMarkdown}`;

    let savedVaultPath: string | null = null;
    if (options.saveToVault && this.deps.vault) {
      const folder = (options.vaultFolder?.trim() || "Inbox/OmniDoc")
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");
      if (folder) {
        try {
          this.deps.vault.createFolder(folder);
        } catch {
          // folder may already exist
        }
      }
      const slug = slugifyFileName(finalTitle);
      const noteRel = folder ? `${folder}/${slug}.md` : `${slug}.md`;
      const saved = this.deps.vault.writeNote(noteRel, markdown);
      savedVaultPath = saved.path;
    }

    return {
      markdown,
      bodyMarkdown,
      metadata,
      savedVaultPath,
    };
  }
}
