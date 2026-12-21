import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Eye,
  Flame,
  Info,
  Lightbulb,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import { MermaidDiagram } from "./ZoomPanStage.js";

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
        // Strip leading <br /> if present right after [!NOTE]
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

function EmbeddedMermaidBlock({ code }: { code: string }) {
  const [showCode, setShowCode] = useState(false);
  const [tall, setTall] = useState(false);
  const [copied, setCopied] = useState(false);

  return (
    <div className="my-3 rounded-xl border border-[#253147] bg-[#0a0d14] overflow-hidden not-prose">
      <div className="px-3 py-1.5 border-b border-[#1d2638] bg-[#101520] flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-cyan-300 font-semibold">mermaid</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCode((v) => !v)}
            className="px-2 py-0.5 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            {showCode ? <Eye className="w-3 h-3" /> : <Code2 className="w-3 h-3" />}
            {showCode ? "Diagrama" : "Código"}
          </button>
          {!showCode && (
            <button
              type="button"
              onClick={() => setTall((v) => !v)}
              className="p-1 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white cursor-pointer"
              title={tall ? "Reducir altura" : "Ampliar altura del diagrama"}
            >
              {tall ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="p-1 rounded bg-[#161e2e] hover:bg-[#1f2b42] text-slate-300 hover:text-white cursor-pointer"
            title="Copiar código Mermaid"
          >
            {copied ? (
              <Check className="w-3 h-3 text-emerald-400" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
          </button>
        </div>
      </div>

      {showCode ? (
        <pre className="p-3 text-xs font-mono text-slate-300 overflow-x-auto leading-relaxed">
          {code}
        </pre>
      ) : (
        <div className={`${tall ? "h-[520px]" : "h-[340px]"} w-full transition-all`}>
          <MermaidDiagram code={code} compact />
        </div>
      )}
    </div>
  );
}

function FencedCodeBlock({ language, code }: { language?: string; code: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="my-2.5 rounded-xl border border-[#222c40] bg-[#090c12] overflow-hidden not-prose">
      <div className="px-3 py-1 border-b border-[#1a2232] bg-[#0f141f] flex items-center justify-between text-[10px]">
        <span className="font-mono text-slate-400">{language || "código"}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          className="px-1.5 py-0.5 rounded hover:bg-[#1b2436] text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              Copiado
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              Copiar
            </>
          )}
        </button>
      </div>
      <pre className="p-3 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

interface RichMarkdownProps {
  children: string;
  className?: string;
}

/**
 * Unified Aperture Markdown renderer supporting:
 * - GFM tables, task lists, strikethrough
 * - Embedded ```mermaid diagrams rendered live with interactive Pan & Zoom
 * - GitHub Alerts / Callouts (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION])
 * - Code blocks with language header & 1-click Copy
 * - Responsive images with click-to-zoom lightbox
 */
export function RichMarkdown({ children, className = "" }: RichMarkdownProps) {
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt: string } | null>(null);

  return (
    <div className={`glados-md ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children: preChildren }) {
            // Unwrap fenced code blocks so EmbeddedMermaidBlock / FencedCodeBlock control their own container
            return <>{preChildren}</>;
          },
          code({ className: codeClass, children: codeChildren, ...rest }) {
            const rawText = String(codeChildren ?? "");
            const langMatch = /language-([\w-]+)/i.exec(codeClass ?? "");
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
              return <EmbeddedMermaidBlock code={cleanCode} />;
            }

            return <FencedCodeBlock language={lang} code={cleanCode} />;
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
            return (
              <div className="my-3 overflow-x-auto rounded-xl border border-[#252e40]">
                <table className="w-full text-left border-collapse text-xs">
                  {tableChildren}
                </table>
              </div>
            );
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
