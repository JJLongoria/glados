import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_INLINE_CHARS = 20_000;
const ANSI_ESCAPE_REGEX =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

/**
 * Strips terminal ANSI escape codes (Hermes Phase-1 cheap pruning) so logs don't burn context tokens.
 */
export function stripAnsiCodes(input: string): string {
  if (!input.includes("\u001b") && !input.includes("\u009b")) return input;
  return input.replace(ANSI_ESCAPE_REGEX, "");
}

/**
 * Computes an adaptive inline character budget based on the active model's real context window.
 */
export function computeInlineBudgetForWindow(contextWindow?: number): number {
  if (!contextWindow || !Number.isFinite(contextWindow)) return DEFAULT_MAX_INLINE_CHARS;
  if (contextWindow <= 32_768) return 8_000;
  if (contextWindow <= 131_072) return 16_000;
  return 24_000;
}

/**
 * Hybrid Tool Result Offloader (Claude Code + OpenClaw + Hermes):
 * - Strips ANSI noise first.
 * - Adapts inline threshold to the active model's real context window.
 * - Offloads oversized payloads to `~/.glados/tool-results/<sessionId>/<tool>-<id>.{json|txt}`.
 * - Returns exact KB + line count + file path + Head & Tail preview so the end of logs/errors is never lost.
 */
export class ToolResultStore {
  constructor(
    private readonly baseDir: string,
    private readonly defaultMaxInlineChars = DEFAULT_MAX_INLINE_CHARS
  ) {}

  saveToDisk(
    sessionId: string,
    toolCallId: string,
    rawOutput: string,
    toolName?: string
  ): { filePath: string; bytes: number; lines: number } {
    const safeSession = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
    const safeCall = toolCallId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
    const safeTool = toolName ? toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) + "-" : "";
    const trimmed = rawOutput.trimStart();
    const isLikelyJson =
      (trimmed.startsWith("{") && rawOutput.trimEnd().endsWith("}")) ||
      (trimmed.startsWith("[") && rawOutput.trimEnd().endsWith("]"));
    const ext = isLikelyJson ? "json" : "txt";

    const targetDir = path.join(this.baseDir, safeSession);
    fs.mkdirSync(targetDir, { recursive: true });
    const filePath = path.join(targetDir, `${safeTool}${safeCall}.${ext}`);
    fs.writeFileSync(filePath, rawOutput, "utf8");

    const bytes = Buffer.byteLength(rawOutput, "utf8");
    const lines = rawOutput.split(/\r?\n/).length;
    return { filePath, bytes, lines };
  }

  maybeOffload(
    sessionId: string,
    toolCallId: string,
    rawOutput: string,
    options?: { toolName?: string; contextWindow?: number }
  ): string {
    const cleaned = stripAnsiCodes(rawOutput);
    const budget = options?.contextWindow
      ? Math.min(this.defaultMaxInlineChars, computeInlineBudgetForWindow(options.contextWindow))
      : this.defaultMaxInlineChars;

    if (cleaned.length <= budget) {
      return cleaned;
    }

    const { filePath, bytes, lines } = this.saveToDisk(
      sessionId,
      toolCallId,
      cleaned,
      options?.toolName
    );
    const kb = (bytes / 1024).toFixed(1);
    const headChars = 1500;
    const tailChars = 1500;
    const head = cleaned.slice(0, headChars);
    const tail = cleaned.slice(Math.max(headChars, cleaned.length - tailChars));
    const omittedChars = Math.max(0, cleaned.length - head.length - tail.length);

    return [
      `[Tool output too large (${kb} KB · ${cleaned.length.toLocaleString()} chars · ${lines.toLocaleString()} lines) — saved to ${filePath}]`,
      `Use fs_read(path="${filePath}", offset, limit) or fs_grep(query, baseDir="${path.dirname(filePath)}") if you need details from the middle.`,
      `--- Head (first ${head.length} chars) ---`,
      head,
      `--- … ${omittedChars.toLocaleString()} chars omitted (full output on disk) … ---`,
      `--- Tail (last ${tail.length} chars) ---`,
      tail,
      `--- End preview ---`,
    ].join("\n");
  }
}
