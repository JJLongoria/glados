import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_INLINE_CHARS = 24_000;

/**
 * Offloads oversized tool outputs to disk so they never blow up the LLM context window.
 */
export class ToolResultStore {
  constructor(
    private readonly baseDir: string,
    private readonly maxInlineChars = DEFAULT_MAX_INLINE_CHARS
  ) {}

  maybeOffload(sessionId: string, toolCallId: string, rawOutput: string): string {
    if (rawOutput.length <= this.maxInlineChars) {
      return rawOutput;
    }

    const safeSession = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeCall = toolCallId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const targetDir = path.join(this.baseDir, safeSession);
    fs.mkdirSync(targetDir, { recursive: true });
    const filePath = path.join(targetDir, `${safeCall}.txt`);
    fs.writeFileSync(filePath, rawOutput, "utf8");

    const preview = rawOutput.slice(0, 4000);
    return [
      `[Tool output too large (${rawOutput.length} chars) — saved to ${filePath}]`,
      `Use fs_read with path="${filePath}" and offset/limit to inspect specific ranges.`,
      `--- Preview (first 4000 chars) ---`,
      preview,
      `--- End preview ---`,
    ].join("\n");
  }
}

