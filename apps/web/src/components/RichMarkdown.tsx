import React, { useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Expand,
  Eye,
  Flame,
  Hash,
  Info,
  Lightbulb,
  Loader2,
  Maximize2,
  Minimize2,
  Sparkles,
  Square,
  WrapText,
  X,
} from "lucide-react";
import type { ArtifactType } from "@glados/shared";
import { MermaidDiagram } from "./ZoomPanStage.js";
import { CodeSyntax, formatLanguageLabel } from "./CodeSyntax.js";

export interface OpenInCanvasRequest {
  title: string;
  type: ArtifactType;
  content: string;
  language?: string | null;
}

type AlertKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

const ALERT_STYLES: Record<
  AlertKind,
  {
    label: string;
    border: string;
    bg: string;
    titleColor: string;
    icon: typeof Info;
  }
> = {
  NOTE: {
    label: "Nota",
    border: "border-l-[#00c8ff] border-cyan-800/40",
    bg: "bg-cyan-950/25",
    titleColor: "text-cyan-300",
    icon: Info,
  },
  TIP: {
    label: "Consejo",
    border: "border-l-emerald-400 border-emerald-800/40",
    bg: "bg-emerald-950/25",
    titleColor: "text-emerald-300",
    icon: Lightbulb,
  },
  IMPORTANT: {
    label: "Importante",
    border: "border-l-purple-400 border-purple-800/45",
    bg: "bg-purple-950/25",
    titleColor: "text-purple-300",
    icon: AlertCircle,
  },
  WARNING: {
    label: "Aviso",
    border: "border-l-[#ff8c1a] border-amber-700/45",
    bg: "bg-amber-950/25",
    titleColor: "text-amber-300",
    icon: AlertTriangle,
  },
  CAUTION: {
    label: "Precaución",
    border: "border-l-red-500 border-red-800/45",
    bg: "bg-red-950/25",
    titleColor: "text-red-300",
    icon: Flame,
  },
};

const ALERT_TAG_REGEX = /^\s*\[!?(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;

/**
 * Inspects a blockquote's React children for GitHub Alert syntax (`> [!NOTE]` or `> [NOTE]`,
 * TIP, IMPORTANT, WARNING, CAUTION) and returns the matched alert kind plus cleaned children.
 */
function extractGitHubAlert(children: React.ReactNode): {
  kind: AlertKind;
  body: React.ReactNode;
} | null {
  const arr = React.Children.toArray(children);
  const firstIdx = arr.findIndex(
    (c) => !(typeof c === "string" && c.trim() === "")
  );
  if (firstIdx === -1) return null;

  const first = arr[firstIdx];

  const stripFromNode = (node: React.ReactNode): { kind: AlertKind; cleaned: React.ReactNode } | null => {
    if (typeof node === "string") {
      const m = ALERT_TAG_REGEX.exec(node);
      if (!m) return null;
      const kind = m[1]!.toUpperCase() as AlertKind;
      const rest = node.slice(m[0].length).replace(/^\n/, "");
      return { kind, cleaned: rest || null };
    }
    if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
      const inner = React.Children.toArray(node.props.children);
      if (inner.length === 0) return null;
      const firstInner = inner[0];
      if (typeof firstInner === "string") {
        const m = ALERT_TAG_REGEX.exec(firstInner);
        if (!m) return null;
        const kind = m[1]!.toUpperCase() as AlertKind;
        const rest = firstInner.slice(m[0].length).replace(/^\n/, "");
        const nextInner = rest ? [rest, ...inner.slice(1)] : inner.slice(1);
        if (
          nextInner.length > 0 &&
          React.isValidElement(nextInner[0]) &&
          nextInner[0].type === "br"
        ) {
          nextInner.shift();
        }
        const cleaned =
          nextInner.length > 0
            ? React.cloneElement(node, { ...node.props, children: nextInner })
            : null;
        return { kind, cleaned };
      }
    }
    return null;
  };

  const match = stripFromNode(first);
  if (!match) return null;

  const nextChildren: React.ReactNode[] = [...arr];
  if (match.cleaned === null) {
    nextChildren.splice(firstIdx, 1);
  } else {
    nextChildren[firstIdx] = match.cleaned;
  }

  return { kind: match.kind, body: nextChildren };
}

function inferArtifactTypeFromLang(lang?: string): ArtifactType {
  const k = (lang ?? "").trim().toLowerCase();
  if (k === "html" || k === "htm") return "html";
  if (k === "svg") return "svg";
  if (k === "mermaid") return "mermaid";
  if (k === "md" || k === "markdown" || k === "mdx") return "markdown";
  if (k === "json" || k === "jsonc") return "json";
  if (k === "csv") return "csv";
  return "code";
}

function EmbeddedMermaidBlock({
  code,
  streaming = false,
  onOpenInCanvas,
}: {
  code: string;
  streaming?: boolean;
  onOpenInCanvas?: (req: OpenInCanvasRequest) => void;
}) {
  const [showCode, setShowCode] = useState(false);
  const [tall, setTall] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);

  return (
    <>
      <div className="my-3 rounded-xl border border-[#253147] bg-[#0a0d14] overflow-hidden not-prose shadow-sm">
        <div className="px-3 py-1.5 border-b border-[#1d2638] bg-[#101520] flex items-center justify-between gap-2 text-[11px]">
          <span className="font-mono text-cyan-300 font-semibold flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#00c8ff]" />
            mermaid
          </span>
          <div className="flex items-center gap-1">
            {!streaming && onOpenInCanvas && (
              <button
                type="button"
                onClick={() =>
                  onOpenInCanvas({
                    title: "Diagrama Mermaid",
                    type: "mermaid",
                    content: code,
                    language: "mermaid",
                  })
                }
                className="px-2 py-0.5 rounded bg-[#ff8c1a]/15 hover:bg-[#ff8c1a]/25 border border-[#ff8c1a]/45 text-amber-200 flex items-center gap-1 cursor-pointer"
                title="Abrir diagrama en el Live Canvas"
              >
                <Sparkles className="w-3 h-3 text-[#ff8c1a]" />
                Canvas
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCode((v) => !v)}
              className="px-2 py-0.5 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
            >
              {showCode ? <Eye className="w-3 h-3" /> : <Code2 className="w-3 h-3" />}
              {showCode ? "Diagrama" : "Código"}
            </button>
            {!showCode && !streaming && (
              <>
                <button
                  type="button"
                  onClick={() => setTall((v) => !v)}
                  className="p-1 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white cursor-pointer"
                  title={tall ? "Reducir altura" : "Ampliar altura del diagrama"}
                >
                  {tall ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreen(true)}
                  className="p-1 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white cursor-pointer"
                  title="Expandir diagrama a pantalla completa"
                >
                  <Expand className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(code);
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              }}
              className="px-1.5 py-0.5 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
              title="Copiar código Mermaid"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span className="text-[10px] text-emerald-300">Copiado</span>
                </>
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          </div>
        </div>

        {showCode ? (
          <div className="overflow-x-auto bg-[#080b10]">
            <CodeSyntax code={code} language="markdown" showLineNumbers />
          </div>
        ) : streaming ? (
          <div className="h-32 flex items-center justify-center gap-2 text-xs text-cyan-300/80 bg-[#080b10]">
            <Loader2 className="w-4 h-4 animate-spin text-[#00c8ff]" />
            <span>Generando diagrama Mermaid…</span>
          </div>
        ) : (
          <div className={`${tall ? "h-[520px]" : "h-[340px]"} w-full transition-all`}>
            <MermaidDiagram code={code} compact />
          </div>
        )}
      </div>

      {fullscreen && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex flex-col p-5"
          onClick={() => setFullscreen(false)}
        >
          <div
            className="flex-1 w-full max-w-6xl mx-auto rounded-2xl border border-[#2a3650] bg-[#0a0d14] overflow-hidden flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-[#1f283a] bg-[#101520] flex items-center justify-between text-xs">
              <span className="font-mono font-semibold text-cyan-300">
                Diagrama Mermaid · Vista ampliada (rueda para zoom, arrastra para mover)
              </span>
              <button
                type="button"
                onClick={() => setFullscreen(false)}
                className="p-1.5 rounded-lg bg-[#171f2e] text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              <MermaidDiagram code={code} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const COLLAPSE_LINE_THRESHOLD = 32;

function FencedCodeBlock({
  language,
  code,
  onOpenInCanvas,
}: {
  language?: string;
  code: string;
  onOpenInCanvas?: (req: OpenInCanvasRequest) => void;
}) {
  const lineCount = useMemo(() => (code ? code.split("\n").length : 0), [code]);
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(
    () => Boolean(language) && lineCount >= 4 && lineCount <= 400
  );
  const [expanded, setExpanded] = useState(lineCount <= COLLAPSE_LINE_THRESHOLD);

  const label = formatLanguageLabel(language);
  const artifactType = inferArtifactTypeFromLang(language);
  const canOpenCanvas =
    Boolean(onOpenInCanvas) &&
    (lineCount >= 6 ||
      artifactType === "html" ||
      artifactType === "svg" ||
      artifactType === "markdown" ||
      artifactType === "csv" ||
      artifactType === "json");

  const isCollapsed = !expanded && lineCount > COLLAPSE_LINE_THRESHOLD;

  return (
    <div className="my-2.5 rounded-xl border border-[#232f45] bg-[#080b11] overflow-hidden not-prose shadow-sm">
      <div className="px-3 py-1.5 border-b border-[#1a2234] bg-[#0f1420] flex items-center justify-between gap-2 text-[10px]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-1.5 py-0.5 rounded bg-[#161e2e] border border-[#26324a] font-mono font-semibold text-cyan-200 truncate">
            {label}
          </span>
          <span className="font-mono text-slate-500">
            {lineCount} {lineCount === 1 ? "línea" : "líneas"}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {lineCount >= 2 && (
            <button
              type="button"
              onClick={() => setShowLineNumbers((v) => !v)}
              className={`p-1 rounded transition cursor-pointer ${
                showLineNumbers
                  ? "bg-[#1a2538] text-cyan-300"
                  : "text-slate-500 hover:text-slate-200 hover:bg-[#161e2e]"
              }`}
              title="Mostrar/ocultar números de línea"
            >
              <Hash className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setWrap((v) => !v)}
            className={`p-1 rounded transition cursor-pointer ${
              wrap
                ? "bg-[#1a2538] text-cyan-300"
                : "text-slate-500 hover:text-slate-200 hover:bg-[#161e2e]"
            }`}
            title="Ajustar líneas largas (Word Wrap)"
          >
            <WrapText className="w-3 h-3" />
          </button>
          {canOpenCanvas && onOpenInCanvas && (
            <button
              type="button"
              onClick={() =>
                onOpenInCanvas({
                  title: `${label} (${lineCount} líneas)`,
                  type: artifactType,
                  content: code,
                  language: language ?? null,
                })
              }
              className="px-1.5 py-0.5 rounded bg-[#ff8c1a]/15 hover:bg-[#ff8c1a]/25 border border-[#ff8c1a]/45 text-amber-200 flex items-center gap-1 cursor-pointer"
              title="Abrir este bloque en el Live Canvas"
            >
              <Sparkles className="w-3 h-3 text-[#ff8c1a]" />
              Canvas
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="px-2 py-0.5 rounded bg-[#161e2e] hover:bg-[#1f2b40] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                <span className="text-emerald-300">Copiado</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                Copiar
              </>
            )}
          </button>
        </div>
      </div>

      <div
        className={`relative overflow-x-auto ${
          isCollapsed ? "max-h-72 overflow-y-hidden" : ""
        }`}
      >
        <CodeSyntax
          code={code}
          language={language}
          wrap={wrap}
          showLineNumbers={showLineNumbers}
        />
        {isCollapsed && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#080b11] via-[#080b11]/80 to-transparent" />
        )}
      </div>

      {lineCount > COLLAPSE_LINE_THRESHOLD && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full py-1.5 border-t border-[#192233] bg-[#0c111b] hover:bg-[#121a29] text-[11px] text-cyan-300 font-medium flex items-center justify-center gap-1 cursor-pointer"
        >
          {expanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              Contraer código
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              Expandir todo ({lineCount} líneas)
            </>
          )}
        </button>
      )}
    </div>
  );
}

function RichTableWrapper({ children }: { children: React.ReactNode }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);

  const handleCopyTsv = () => {
    const tbl = tableRef.current;
    if (!tbl) return;
    const rows = Array.from(tbl.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th, td"))
        .map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim())
        .join("\t")
    );
    void navigator.clipboard?.writeText(rows.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="my-3 rounded-xl border border-[#252e40] bg-[#0b0f17] overflow-hidden not-prose">
      <div className="px-2.5 py-1 border-b border-[#1c2436] bg-[#101623] flex items-center justify-end">
        <button
          type="button"
          onClick={handleCopyTsv}
          className="text-[10px] px-1.5 py-0.5 rounded hover:bg-[#1a2438] text-slate-400 hover:text-cyan-200 flex items-center gap-1 cursor-pointer"
          title="Copiar tabla para pegar en Excel / Sheets"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span className="text-emerald-300">Tabla copiada</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              Copiar tabla
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table ref={tableRef} className="w-full text-left border-collapse text-xs">
          {children}
        </table>
      </div>
    </div>
  );
}

interface RichMarkdownProps {
  children: string;
  className?: string;
  streaming?: boolean;
  onOpenInCanvas?: (req: OpenInCanvasRequest) => void;
}

/**
 * Unified Aperture Markdown renderer supporting:
 * - Full GFM (headings, tables with Copy, task lists with Aperture checkboxes, strikethrough)
 * - AST syntax-highlighted code blocks (CodeMirror/Lezer + Shell/Diff/C-family) with Copy, Wrap, Line Numbers, Collapse & Open in Live Canvas
 * - Embedded ```mermaid diagrams rendered live with interactive Pan, Zoom, Fullscreen & Open in Live Canvas
 * - GitHub Alerts / Callouts (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION])
 * - Responsive images with click-to-zoom lightbox
 */
export function RichMarkdown({
  children,
  className = "",
  streaming = false,
  onOpenInCanvas,
}: RichMarkdownProps) {
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt: string } | null>(null);

  return (
    <div className={`glados-md ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children: preChildren }) {
            return <>{preChildren}</>;
          },
          code({ className: codeClass, children: codeChildren, ...rest }) {
            const rawText = String(codeChildren ?? "");
            const langMatch = /language-([\w+-]+)/i.exec(codeClass ?? "");
            const isBlock = Boolean(langMatch) || rawText.includes("\n");

            if (!isBlock) {
              return (
                <code className={codeClass} {...rest}>
                  {codeChildren}
                </code>
              );
            }

            const lang = langMatch?.[1]?.toLowerCase();
            const cleanCode = rawText.replace(/\n$/, "");

            if (lang === "mermaid") {
              return (
                <EmbeddedMermaidBlock
                  code={cleanCode}
                  streaming={streaming}
                  onOpenInCanvas={onOpenInCanvas}
                />
              );
            }

            return (
              <FencedCodeBlock
                language={lang}
                code={cleanCode}
                onOpenInCanvas={onOpenInCanvas}
              />
            );
          },
          input({ type, checked, ...rest }) {
            if (type === "checkbox") {
              return checked ? (
                <CheckSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-1" />
              ) : (
                <Square className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-1" />
              );
            }
            return <input type={type} checked={checked} readOnly {...rest} />;
          },
          blockquote({ children: bqChildren }) {
            const alert = extractGitHubAlert(bqChildren);
            if (alert) {
              const style = ALERT_STYLES[alert.kind];
              const Icon = style.icon;
              return (
                <div
                  className={`my-3 rounded-xl border border-l-4 px-4 py-3 ${style.border} ${style.bg} space-y-1.5`}
                >
                  <div
                    className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ${style.titleColor}`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    {style.label}
                  </div>
                  <div className="text-slate-200 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0">
                    {alert.body}
                  </div>
                </div>
              );
            }
            return (
              <blockquote className="my-3 border-l-2 border-[#ff8c1a]/60 pl-3.5 text-slate-300 italic">
                {bqChildren}
              </blockquote>
            );
          },
          table({ children: tableChildren }) {
            return <RichTableWrapper>{tableChildren}</RichTableWrapper>;
          },
          thead({ children: theadChildren }) {
            return <thead className="bg-[#131926] border-b border-[#252e40]">{theadChildren}</thead>;
          },
          th({ children: thChildren }) {
            return (
              <th className="px-3 py-2 font-semibold text-cyan-200 border-r border-[#1d2638] last:border-r-0">
                {thChildren}
              </th>
            );
          },
          td({ children: tdChildren }) {
            return (
              <td className="px-3 py-1.5 text-slate-300 border-t border-r border-[#1a2232] last:border-r-0">
                {tdChildren}
              </td>
            );
          },
          a({ href, children: linkChildren, ...rest }) {
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#00c8ff] hover:underline break-words"
                {...rest}
              >
                {linkChildren}
              </a>
            );
          },
          img({ src, alt }) {
            if (!src) return null;
            return (
              <figure className="my-3 inline-block max-w-full">
                <img
                  src={src}
                  alt={alt ?? ""}
                  onClick={() => setLightboxImg({ src, alt: alt ?? "" })}
                  className="max-h-96 max-w-full rounded-xl border border-[#252e40] bg-[#0a0d14] cursor-zoom-in hover:border-[#00c8ff]/60 transition"
                />
                {alt && (
                  <figcaption className="text-[11px] text-slate-400 mt-1 text-center">
                    {alt}
                  </figcaption>
                )}
              </figure>
            );
          },
        }}
      >
        {children}
      </ReactMarkdown>

      {lightboxImg && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-6"
          onClick={() => setLightboxImg(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxImg(null)}
            className="fixed top-4 right-4 p-2 rounded-xl bg-[#151c29] border border-[#2c3850] text-slate-200 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="max-w-[92vw] max-h-[90vh] flex flex-col items-center gap-2">
            <img
              src={lightboxImg.src}
              alt={lightboxImg.alt}
              onClick={(e) => e.stopPropagation()}
              className="max-w-full max-h-[84vh] rounded-xl border border-[#2a3650] shadow-2xl object-contain"
            />
            {lightboxImg.alt && (
              <span className="text-xs text-slate-300">{lightboxImg.alt}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
