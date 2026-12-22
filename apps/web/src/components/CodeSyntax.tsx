import React, { useMemo } from "react";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import type { Parser } from "@lezer/common";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { sql } from "@codemirror/lang-sql";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { xml } from "@codemirror/lang-xml";
import { markdown } from "@codemirror/lang-markdown";

interface TokenSegment {
  text: string;
  className?: string;
}

const LANGUAGE_LABELS: Record<string, string> = {
  ts: "TypeScript",
  typescript: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JSX",
  json: "JSON",
  jsonc: "JSONC",
  py: "Python",
  python: "Python",
  html: "HTML",
  htm: "HTML",
  vue: "Vue",
  svelte: "Svelte",
  css: "CSS",
  scss: "SCSS",
  less: "LESS",
  sql: "SQL",
  postgres: "PostgreSQL",
  sqlite: "SQLite",
  mysql: "MySQL",
  rs: "Rust",
  rust: "Rust",
  yml: "YAML",
  yaml: "YAML",
  xml: "XML",
  svg: "SVG",
  md: "Markdown",
  markdown: "Markdown",
  mdx: "MDX",
  sh: "Shell",
  bash: "Bash",
  zsh: "Zsh",
  shell: "Shell",
  powershell: "PowerShell",
  ps1: "PowerShell",
  pwsh: "PowerShell",
  cmd: "CMD",
  bat: "Batch",
  diff: "Diff",
  patch: "Patch",
  go: "Go",
  golang: "Go",
  java: "Java",
  c: "C",
  cpp: "C++",
  "c++": "C++",
  cs: "C#",
  csharp: "C#",
  kt: "Kotlin",
  kotlin: "Kotlin",
  swift: "Swift",
  php: "PHP",
  rb: "Ruby",
  ruby: "Ruby",
  toml: "TOML",
  ini: "INI",
  env: "ENV",
  dockerfile: "Dockerfile",
  docker: "Dockerfile",
  prisma: "Prisma",
  graphql: "GraphQL",
  gql: "GraphQL",
  mermaid: "Mermaid",
};

export function formatLanguageLabel(lang?: string): string {
  if (!lang) return "texto";
  const key = lang.trim().toLowerCase();
  return LANGUAGE_LABELS[key] ?? lang;
}

// Lazily cached Lezer parsers so we instantiate each language grammar once
const parserCache = new Map<string, Parser>();

function getLezerParser(lang?: string): Parser | null {
  if (!lang) return null;
  const key = lang.trim().toLowerCase();

  const cacheKey = (() => {
    switch (key) {
      case "ts":
      case "typescript":
      case "mts":
      case "cts":
        return "ts";
      case "tsx":
        return "tsx";
      case "js":
      case "javascript":
      case "mjs":
      case "cjs":
        return "js";
      case "jsx":
        return "jsx";
      case "json":
      case "jsonc":
        return "json";
      case "py":
      case "python":
        return "py";
      case "html":
      case "htm":
      case "vue":
      case "svelte":
        return "html";
      case "css":
      case "scss":
      case "less":
        return "css";
      case "sql":
      case "postgres":
      case "sqlite":
      case "mysql":
        return "sql";
      case "rs":
      case "rust":
        return "rs";
      case "yml":
      case "yaml":
        return "yaml";
      case "xml":
      case "svg":
        return "xml";
      case "md":
      case "markdown":
      case "mdx":
        return "md";
      default:
        return null;
    }
  })();

  if (!cacheKey) return null;
  const existing = parserCache.get(cacheKey);
  if (existing) return existing;

  let parser: Parser;
  switch (cacheKey) {
    case "ts":
      parser = javascript({ typescript: true }).language.parser;
      break;
    case "tsx":
      parser = javascript({ typescript: true, jsx: true }).language.parser;
      break;
    case "js":
      parser = javascript().language.parser;
      break;
    case "jsx":
      parser = javascript({ jsx: true }).language.parser;
      break;
    case "json":
      parser = json().language.parser;
      break;
    case "py":
      parser = python().language.parser;
      break;
    case "html":
      parser = html().language.parser;
      break;
    case "css":
      parser = css().language.parser;
      break;
    case "sql":
      parser = sql().language.parser;
      break;
    case "rs":
      parser = rust().language.parser;
      break;
    case "yaml":
      parser = yaml().language.parser;
      break;
    case "xml":
      parser = xml().language.parser;
      break;
    case "md":
      parser = markdown().language.parser;
      break;
    default:
      return null;
  }

  parserCache.set(cacheKey, parser);
  return parser;
}

function tokenizeWithLezer(code: string, parser: Parser): TokenSegment[] {
  const tree = parser.parse(code);
  const segments: TokenSegment[] = [];
  let cursor = 0;

  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > cursor) {
      segments.push({ text: code.slice(cursor, from) });
    }
    if (to > from) {
      segments.push({ text: code.slice(from, to), className: classes });
    }
    cursor = to;
  });

  if (cursor < code.length) {
    segments.push({ text: code.slice(cursor) });
  }
  return segments;
}

const SHELL_LANGS = new Set(["sh", "bash", "zsh", "shell", "powershell", "ps1", "pwsh", "cmd", "bat"]);
const DIFF_LANGS = new Set(["diff", "patch"]);
const GENERIC_CODE_LANGS = new Set([
  "go",
  "golang",
  "java",
  "c",
  "cpp",
  "c++",
  "cs",
  "csharp",
  "kt",
  "kotlin",
  "swift",
  "php",
  "rb",
  "ruby",
  "prisma",
  "graphql",
  "gql",
  "dockerfile",
  "docker",
  "toml",
  "ini",
  "env",
]);

function tokenizeRegex(code: string, pattern: RegExp, classify: (match: RegExpExecArray) => string | undefined): TokenSegment[] {
  const segments: TokenSegment[] = [];
  let cursor = 0;
  pattern.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(code)) !== null) {
    if (m.index > cursor) {
      segments.push({ text: code.slice(cursor, m.index) });
    }
    const cls = classify(m);
    segments.push({ text: m[0], className: cls });
    cursor = m.index + m[0].length;
    if (m[0].length === 0) {
      pattern.lastIndex++;
    }
  }
  if (cursor < code.length) {
    segments.push({ text: code.slice(cursor) });
  }
  return segments;
}

function tokenizeShell(code: string): TokenSegment[] {
  const regex =
    /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]+\})|(\b(?:if|then|else|elif|fi|for|in|do|done|while|case|esac|function|return|export|local|echo|cd|npm|npx|git|node|docker|curl|Invoke-RestMethod|Get-ChildItem|Set-Location|foreach|param|exit)\b)|(--?[A-Za-z][A-Za-z0-9_-]*)/g;
  return tokenizeRegex(code, regex, (m) => {
    if (m[1]) return "tok-comment";
    if (m[2]) return "tok-string";
    if (m[3]) return "tok-variableName";
    if (m[4]) return "tok-keyword";
    if (m[5]) return "tok-propertyName";
    return undefined;
  });
}

function tokenizeGenericCode(code: string): TokenSegment[] {
  const regex =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b(?:func|function|package|import|export|from|return|if|else|for|while|switch|case|default|break|continue|class|struct|interface|enum|type|trait|impl|pub|public|private|protected|static|final|const|let|var|val|async|await|try|catch|throw|new|nil|null|true|false|void|int|string|bool|float|model|datasource|generator|FROM|RUN|COPY|WORKDIR|CMD|ENTRYPOINT|ENV|EXPOSE)\b)|(\b\d+(?:\.\d+)?\b)|(\b[A-Z][A-Za-z0-9_]*\b)/g;
  return tokenizeRegex(code, regex, (m) => {
    if (m[1]) return "tok-comment";
    if (m[2]) return "tok-string";
    if (m[3]) return "tok-keyword";
    if (m[4]) return "tok-number";
    if (m[5]) return "tok-typeName";
    return undefined;
  });
}

interface CodeSyntaxProps {
  code: string;
  language?: string;
  wrap?: boolean;
  showLineNumbers?: boolean;
}

/**
 * Renders syntax-highlighted code using CodeMirror 6 / Lezer AST parsers (zero extra deps)
 * with tailored fallbacks for Diff, Shell/PowerShell, and C-family/Go/Java/Docker/TOML.
 */
export const CodeSyntax = React.memo(function CodeSyntax({
  code,
  language,
  wrap = false,
  showLineNumbers = false,
}: CodeSyntaxProps) {
  const langKey = language?.trim().toLowerCase() ?? "";

  // Dedicated line-by-line renderer for unified diffs / patches
  if (DIFF_LANGS.has(langKey)) {
    const lines = code.split("\n");
    return (
      <div className={`font-mono text-xs leading-relaxed ${wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"}`}>
        {lines.map((line, i) => {
          const isAdd = line.startsWith("+") && !line.startsWith("+++");
          const isDel = line.startsWith("-") && !line.startsWith("---");
          const isHunk = line.startsWith("@@");
          const isMeta =
            line.startsWith("diff --git") ||
            line.startsWith("index ") ||
            line.startsWith("---") ||
            line.startsWith("+++");
          return (
            <div
              key={i}
              className={`px-3 ${
                isAdd
                  ? "bg-emerald-950/45 text-emerald-200"
                  : isDel
                    ? "bg-red-950/45 text-red-200"
                    : isHunk
                      ? "bg-cyan-950/40 text-cyan-300 font-semibold"
                      : isMeta
                        ? "text-amber-300/90"
                        : "text-slate-300"
              }`}
            >
              {showLineNumbers && (
                <span className="inline-block w-8 mr-3 text-right select-none text-[10px] text-slate-600">
                  {i + 1}
                </span>
              )}
              {line || " "}
            </div>
          );
        })}
      </div>
    );
  }

  const segments = useMemo<TokenSegment[]>(() => {
    // Guard against multi-megabyte pasted logs freezing the main thread
    if (code.length > 60_000) {
      return [{ text: code }];
    }
    const parser = getLezerParser(langKey);
    if (parser) {
      try {
        return tokenizeWithLezer(code, parser);
      } catch {
        return [{ text: code }];
      }
    }
    if (SHELL_LANGS.has(langKey)) {
      return tokenizeShell(code);
    }
    if (GENERIC_CODE_LANGS.has(langKey)) {
      return tokenizeGenericCode(code);
    }
    return [{ text: code }];
  }, [code, langKey]);

  if (!showLineNumbers) {
    return (
      <code
        className={`glados-syntax block p-3.5 text-xs font-mono leading-relaxed text-slate-200 ${
          wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
        }`}
      >
        {segments.map((seg, i) =>
          seg.className ? (
            <span key={i} className={seg.className}>
              {seg.text}
            </span>
          ) : (
            <React.Fragment key={i}>{seg.text}</React.Fragment>
          )
        )}
      </code>
    );
  }

  // Split highlighted token stream into visual lines for optional gutter line numbers
  const lineTokens = useMemo<TokenSegment[][]>(() => {
    const out: TokenSegment[][] = [[]];
    for (const seg of segments) {
      const parts = seg.text.split("\n");
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) out.push([]);
        const piece = parts[p]!;
        if (piece.length > 0) {
          out[out.length - 1]!.push({ text: piece, className: seg.className });
        }
      }
    }
    return out;
  }, [segments]);

  return (
    <code
      className={`glados-syntax block py-2.5 text-xs font-mono leading-relaxed text-slate-200 ${
        wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
      }`}
    >
      {lineTokens.map((toks, idx) => (
        <div key={idx} className="flex px-3 hover:bg-white/[0.025]">
          <span className="w-8 mr-3 shrink-0 text-right select-none text-[10px] leading-relaxed text-slate-600">
            {idx + 1}
          </span>
          <span className="flex-1 min-w-0">
            {toks.length === 0
              ? " "
              : toks.map((t, j) =>
                  t.className ? (
                    <span key={j} className={t.className}>
                      {t.text}
                    </span>
                  ) : (
                    <React.Fragment key={j}>{t.text}</React.Fragment>
                  )
                )}
          </span>
        </div>
      ))}
    </code>
  );
});

