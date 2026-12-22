import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type {
  LanguageModelV1,
  LanguageModelV1CallOptions,
  LanguageModelV1Prompt,
  LanguageModelV1StreamPart,
} from "ai";
import type { CliStatus } from "@glados/shared";

type FunctionToolDef = Extract<
  NonNullable<Extract<LanguageModelV1CallOptions["mode"], { type: "regular" }>["tools"]>[number],
  { type: "function" }
>;

const execFileAsync = promisify(execFile);

export type CliBackendKind = "claude-cli" | "gemini-cli";

const SAFE_MODEL_REGEX = /^[a-zA-Z0-9._:/-]+$/;
const TOOL_FENCE_OPEN_REGEX = /```\s*glados-tool-call\b[^\r\n]*/gi;

export interface ParsedToolCallBlock {
  toolCallId: string;
  toolName: string;
  args: string;
}

/**
 * Finds the end index (exclusive) of a balanced JSON object or array starting at `startIdx`,
 * properly ignoring braces/brackets/backticks inside JSON string literals.
 */
function findBalancedJsonEnd(text: string, startIdx: number): number {
  const opener = text[startIdx];
  if (opener !== "{" && opener !== "[") return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/**
 * Extracts structured `glados-tool-call` fenced JSON blocks emitted by CLI backends
 * using a JSON-string-aware balanced scanner (immune to nested triple backticks like
 * ```mermaid or ```ts inside file contents or artifacts).
 */
export function extractGladosToolCalls(text: string): {
  cleanedText: string;
  toolCalls: ParsedToolCallBlock[];
} {
  const toolCalls: ParsedToolCallBlock[] = [];
  const keptSegments: string[] = [];
  let cursor = 0;

  TOOL_FENCE_OPEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOOL_FENCE_OPEN_REGEX.exec(text)) !== null) {
    const fenceStart = match.index;
    const afterHeader = fenceStart + match[0].length;

    // Skip whitespace/newlines to locate the JSON root `{` or `[`
    let jsonStart = afterHeader;
    while (jsonStart < text.length && /\s/.test(text[jsonStart]!)) {
      jsonStart++;
    }

    const jsonEnd = findBalancedJsonEnd(text, jsonStart);
    if (jsonEnd === -1) {
      continue;
    }

    const jsonBody = text.slice(jsonStart, jsonEnd);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonBody);
    } catch {
      continue;
    }

    const items = Array.isArray(parsed) ? parsed : [parsed];
    const extractedFromBlock: ParsedToolCallBlock[] = [];
    for (const item of items) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { name?: unknown }).name === "string"
      ) {
        const name = (item as { name: string }).name.trim();
        const rawArgs = (item as { args?: unknown }).args ?? {};
        if (name) {
          extractedFromBlock.push({
            toolCallId: `cli_${crypto.randomUUID().slice(0, 12)}`,
            toolName: name,
            args: JSON.stringify(rawArgs),
          });
        }
      }
    }

    if (extractedFromBlock.length === 0) {
      continue;
    }

    toolCalls.push(...extractedFromBlock);
    keptSegments.push(text.slice(cursor, fenceStart));

    // Advance past trailing whitespace and closing ``` fence if present
    let blockEnd = jsonEnd;
    while (blockEnd < text.length && /\s/.test(text[blockEnd]!)) {
      blockEnd++;
    }
    if (text.startsWith("```", blockEnd)) {
      blockEnd += 3;
    }

    cursor = blockEnd;
    TOOL_FENCE_OPEN_REGEX.lastIndex = blockEnd;
  }

  keptSegments.push(text.slice(cursor));

  return {
    cleanedText: keptSegments.join("").trim(),
    toolCalls,
  };
}

/**
 * Parses a single JSONL line from `claude --output-format stream-json --verbose --include-partial-messages`.
 */
export function parseClaudeCliJsonLine(line: string): {
  deltaText?: string;
  deltaReasoning?: string;
  fallbackFullText?: string;
  error?: string;
  usage?: { promptTokens: number; completionTokens: number };
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return {};

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return {};
  }

  // Incremental token & thinking deltas
  if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
    const evt = obj.event as Record<string, unknown>;
    if (evt.type === "content_block_delta" && evt.delta && typeof evt.delta === "object") {
      const delta = evt.delta as Record<string, unknown>;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        return { deltaText: delta.text };
      }
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        return { deltaReasoning: delta.thinking };
      }
    }
    return {};
  }

  // Full assistant message block (fallback if partial deltas were not streamed)
  if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
    const msg = obj.message as { content?: unknown };
    if (Array.isArray(msg.content)) {
      const texts = msg.content
        .filter(
          (part): part is { type: string; text: string } =>
            Boolean(part) &&
            typeof part === "object" &&
            (part as { type?: unknown }).type === "text" &&
            typeof (part as { text?: unknown }).text === "string"
        )
        .map((p) => p.text);
      if (texts.length > 0) {
        return { fallbackFullText: texts.join("") };
      }
    }
    return {};
  }

  // Final result event
  if (obj.type === "result") {
    const isError = obj.is_error === true;
    const resultStr = typeof obj.result === "string" ? obj.result : undefined;
    const usageObj = obj.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    const usage = usageObj
      ? {
          promptTokens: Number(usageObj.input_tokens ?? 0),
          completionTokens: Number(usageObj.output_tokens ?? 0),
        }
      : undefined;

    if (isError) {
      return { error: resultStr || "Claude CLI devolvió un error.", usage };
    }
    return { fallbackFullText: resultStr, usage };
  }

  return {};
}

/**
 * Parses a single JSONL line from `gemini --output-format stream-json`.
 */
export function parseGeminiCliJsonLine(line: string): {
  deltaText?: string;
  deltaReasoning?: string;
  fallbackFullText?: string;
  error?: string;
  usage?: { promptTokens: number; completionTokens: number };
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return {};

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return {};
  }

  if (obj.type === "error") {
    const msg =
      typeof obj.message === "string"
        ? obj.message
        : typeof obj.error === "string"
          ? obj.error
          : JSON.stringify(obj);
    return { error: msg };
  }

  if (obj.type === "message" && obj.role === "assistant") {
    const content = obj.content;
    let text = "";
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      text = content
        .map((part) => {
          if (typeof part === "string") return part;
          if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
            return (part as { text: string }).text;
          }
          return "";
        })
        .join("");
    }
    if (!text) return {};
    return obj.delta === true ? { deltaText: text } : { fallbackFullText: text };
  }

  if (obj.type === "result") {
    const stats = obj.stats as { input_tokens?: number; output_tokens?: number } | undefined;
    const usage = stats
      ? {
          promptTokens: Number(stats.input_tokens ?? 0),
          completionTokens: Number(stats.output_tokens ?? 0),
        }
      : undefined;
    if (obj.status === "error") {
      const errText =
        typeof obj.error === "string"
          ? obj.error
          : typeof (obj.error as { message?: unknown } | undefined)?.message === "string"
            ? (obj.error as { message: string }).message
            : "Gemini CLI devolvió un error.";
      return { error: errText, usage };
    }
    const responseText = typeof obj.response === "string" ? obj.response : undefined;
    return { fallbackFullText: responseText, usage };
  }

  return {};
}

export interface SerializedCliPrompt {
  text: string;
  images: Array<{ mediaType: string; dataBase64: string }>;
}

export function serializePromptForCli(
  prompt: LanguageModelV1Prompt,
  tools?: FunctionToolDef[]
): SerializedCliPrompt {
  const sections: string[] = [];
  const images: Array<{ mediaType: string; dataBase64: string }> = [];

  const systemMessages = prompt.filter((m) => m.role === "system");
  if (systemMessages.length > 0) {
    sections.push(
      "[SYSTEM INSTRUCTIONS]\n" + systemMessages.map((m) => m.content).join("\n\n")
    );
  }

  if (tools && tools.length > 0) {
    const toolSpecs = tools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      parameters: t.parameters,
    }));
    sections.push(
      [
        "[GLADOS TOOL PROTOCOL]",
        "You have access to GLaDOS tools listed below. Do NOT use any built-in CLI tools; use ONLY these GLaDOS tools when needed.",
        "To invoke one or more tools, emit a fenced block tagged `glados-tool-call` containing valid JSON (`{\"name\": \"...\", \"args\": {...}}` or a JSON array of calls) and stop your turn so GLaDOS can execute them and return the results.",
        "If no tool is needed, reply normally in Markdown without any `glados-tool-call` block.",
        JSON.stringify(toolSpecs, null, 2),
      ].join("\n")
    );
  }

  const transcriptLines: string[] = [];
  for (const msg of prompt) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      const textParts: string[] = [];
      for (const part of msg.content) {
        if (part.type === "text") {
          textParts.push(part.text);
        } else if (part.type === "image") {
          const mediaType = part.mimeType || "image/png";
          if (part.image instanceof Uint8Array) {
            images.push({
              mediaType,
              dataBase64: Buffer.from(part.image).toString("base64"),
            });
            textParts.push(`[Attached image #${images.length} (${mediaType})]`);
          } else {
            textParts.push("[image attachment]");
          }
        } else {
          textParts.push("[attachment]");
        }
      }
      transcriptLines.push(`USER:\n${textParts.join("\n")}`);
    } else if (msg.role === "assistant") {
      const parts: string[] = [];
      for (const part of msg.content) {
        if (part.type === "text" && part.text) parts.push(part.text);
        if (part.type === "tool-call") {
          parts.push(
            `[Called tool ${part.toolName} (${part.toolCallId}) with args: ${JSON.stringify(part.args)}]`
          );
        }
      }
      transcriptLines.push(`ASSISTANT:\n${parts.join("\n")}`);
    } else if (msg.role === "tool") {
      const parts = msg.content.map(
        (part) =>
          `[Tool result for ${part.toolName} (${part.toolCallId})]:\n${
            typeof part.result === "string" ? part.result : JSON.stringify(part.result)
          }`
      );
      transcriptLines.push(`TOOL_RESULTS:\n${parts.join("\n\n")}`);
    }
  }

  sections.push("[CONVERSATION]\n" + transcriptLines.join("\n\n"));
  sections.push("Respond as the ASSISTANT now:");
  return {
    text: sections.join("\n\n---\n\n"),
    images,
  };
}

export function buildClaudeStreamJsonInput(serialized: SerializedCliPrompt): string {
  const content: Array<
    | { type: "text"; text: string }
    | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  > = [{ type: "text", text: serialized.text }];

  for (const img of serialized.images) {
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: img.mediaType,
        data: img.dataBase64,
      },
    });
  }

  return (
    JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content,
      },
    }) + "\n"
  );
}

export function resolveCliCommand(
  kind: CliBackendKind,
  modelId: string,
  hasImages: boolean,
  reasoningEffort?: string
): { bin: string; args: string[] } {
  const cleanModel = modelId.trim();
  if (cleanModel && !SAFE_MODEL_REGEX.test(cleanModel)) {
    throw new Error(`Invalid CLI model name: "${modelId}"`);
  }

  const isWin = process.platform === "win32";

  if (kind === "claude-cli") {
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--no-session-persistence",
      "--disable-slash-commands",
    ];
    if (hasImages) {
      args.push("--input-format", "stream-json");
    }
    if (cleanModel && cleanModel !== "default") {
      args.push("--model", cleanModel);
    }
    // Pass official `--effort` flag for Claude CLI when requested on reasoning-capable models
    const lowerModel = cleanModel.toLowerCase();
    const isHaiku3 = lowerModel === "haiku" || lowerModel.includes("3-5-haiku");
    if (reasoningEffort && reasoningEffort !== "off" && !isHaiku3) {
      const cliEffort =
        reasoningEffort === "xhigh"
          ? "high"
          : reasoningEffort === "on"
            ? "high"
            : ["low", "medium", "high", "max"].includes(reasoningEffort)
              ? reasoningEffort
              : undefined;
      if (cliEffort) {
        args.push("--effort", cliEffort);
      }
    }
    // Disable Claude CLI built-in tools so GLaDOS owns tool execution & HITL.
    // On Windows with shell:true, an empty "" arg gets stripped by cmd.exe unless quoted via --tools="".
    args.push(isWin ? '--tools=""' : "--tools=");
    return { bin: "claude", args };
  }

  // gemini-cli requires -p/--prompt for non-interactive headless mode (appended to stdin)
  const args = [
    "-p",
    "Follow the instructions provided on stdin.",
    "--skip-trust",
    "--approval-mode",
    "plan",
    "--output-format",
    "stream-json",
  ];
  if (cleanModel && cleanModel !== "default") {
    args.push("--model", cleanModel);
  }
  return { bin: "gemini", args };
}

/**
 * Official CLI-backed Vercel AI SDK `LanguageModelV1` adapter.
 * Delegates inference to the officially installed `claude` or `gemini` CLI
 * so users can use their Claude Pro/Max or Google account subscriptions cleanly.
 */
export class CliLanguageModel implements LanguageModelV1 {
  readonly specificationVersion = "v1" as const;
  readonly defaultObjectGenerationMode = "json" as const;
  readonly provider: string;
  readonly modelId: string;

  constructor(
    private readonly kind: CliBackendKind,
    modelId: string
  ) {
    this.provider = kind;
    this.modelId = modelId;
  }

  private getFunctionTools(options: LanguageModelV1CallOptions): FunctionToolDef[] {
    if (options.mode.type !== "regular" || !options.mode.tools) return [];
    return options.mode.tools.filter((t): t is FunctionToolDef => t.type === "function");
  }

  async doGenerate(options: LanguageModelV1CallOptions) {
    const { stream } = await this.doStream(options);
    const reader = stream.getReader();
    let text = "";
    const toolCalls: Array<{
      toolCallType: "function";
      toolCallId: string;
      toolName: string;
      args: string;
    }> = [];
    let finishReason: "stop" | "tool-calls" | "error" | "other" = "stop";
    let usage = { promptTokens: 0, completionTokens: 0 };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text-delta") text += value.textDelta;
      if (value.type === "tool-call") toolCalls.push(value);
      if (value.type === "finish") {
        finishReason = value.finishReason === "tool-calls" ? "tool-calls" : "stop";
        usage = value.usage;
      }
      if (value.type === "error") {
        throw value.error instanceof Error ? value.error : new Error(String(value.error));
      }
    }

    return {
      text: text || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      finishReason,
      usage,
      rawCall: { rawPrompt: null, rawSettings: {} },
    };
  }

  async doStream(options: LanguageModelV1CallOptions) {
    const functionTools = this.getFunctionTools(options);
    const serialized = serializePromptForCli(options.prompt, functionTools);
    const useClaudeMultimodal = this.kind === "claude-cli" && serialized.images.length > 0;
    const stdinPayload = useClaudeMultimodal
      ? buildClaudeStreamJsonInput(serialized)
      : serialized.text;
    const rawEffort = (
      options.providerMetadata as { glados?: { reasoningEffort?: string } } | undefined
    )?.glados?.reasoningEffort;
    const { bin, args } = resolveCliCommand(
      this.kind,
      this.modelId,
      useClaudeMultimodal,
      rawEffort
    );
    const isWin = process.platform === "win32";
    const parseLine =
      this.kind === "claude-cli" ? parseClaudeCliJsonLine : parseGeminiCliJsonLine;

    const stream = new ReadableStream<LanguageModelV1StreamPart>({
      start: (controller) => {
        // Strip ANTHROPIC_API_KEY / GEMINI_API_KEY so the official CLI uses its subscription login
        const cleanEnv = { ...process.env };
        if (this.kind === "claude-cli") {
          delete cleanEnv.ANTHROPIC_API_KEY;
        } else {
          delete cleanEnv.GEMINI_API_KEY;
          delete cleanEnv.GOOGLE_API_KEY;
        }

        // On Windows, spawn cmd.exe directly to invoke npm .cmd shims cleanly without DEP0190 warnings
        const child = isWin
          ? spawn(
              process.env.ComSpec || "cmd.exe",
              [
                "/d",
                "/s",
                "/c",
                [bin, ...args.map((a) => (a.includes(" ") && !a.startsWith('"') ? `"${a}"` : a))].join(
                  " "
                ),
              ],
              {
                env: cleanEnv,
                stdio: ["pipe", "pipe", "pipe"],
                windowsVerbatimArguments: true,
              }
            )
          : spawn(bin, args, {
              env: cleanEnv,
              stdio: ["pipe", "pipe", "pipe"],
            });

        let stdoutBuffer = "";
        let stderrBuffer = "";
        let accumulatedText = "";
        let sawDelta = false;
        let fallbackFullText = "";
        let cliError: string | undefined;
        let usage = { promptTokens: 0, completionTokens: 0 };
        let finished = false;

        // Progressive streaming even when tools are enabled:
        // Stream regular prose immediately (keeping a 24-char lookback guard for partial
        // ```glados-tool-call fences), then emit tool-call-delta progress while JSON streams.
        const bufferForTools = functionTools.length > 0;
        const FENCE_GUARD_CHARS = 24;
        const FENCE_REGEX = /```\s*glados-tool-call/i;
        let emittedPrefixLen = 0;
        let inToolFence = false;
        let toolFenceStart = -1;
        let detectedToolName = "";
        let pendingToolDelta = "";
        let lastToolDeltaAt = 0;

        const onAbort = () => {
          child.kill();
        };
        options.abortSignal?.addEventListener("abort", onAbort, { once: true });

        let plainStdoutFallback = "";

        const handleLine = (line: string) => {
          const parsed = parseLine(line);
          if (parsed.usage) usage = parsed.usage;
          if (parsed.error) cliError = parsed.error;
          if (parsed.deltaReasoning) {
            controller.enqueue({ type: "reasoning", textDelta: parsed.deltaReasoning });
          }
          if (parsed.deltaText) {
            sawDelta = true;
            accumulatedText += parsed.deltaText;
            if (!bufferForTools) {
              controller.enqueue({ type: "text-delta", textDelta: parsed.deltaText });
            } else if (!inToolFence) {
              const tail = accumulatedText.slice(emittedPrefixLen);
              const fenceMatch = FENCE_REGEX.exec(tail);
              if (fenceMatch) {
                const beforeFence = tail.slice(0, fenceMatch.index);
                if (beforeFence) {
                  controller.enqueue({ type: "text-delta", textDelta: beforeFence });
                }
                inToolFence = true;
                toolFenceStart = emittedPrefixLen + fenceMatch.index;
                emittedPrefixLen = toolFenceStart;
                pendingToolDelta = tail.slice(fenceMatch.index);
                const nameMatch = pendingToolDelta.match(/"name"\s*:\s*"([^"]+)"/);
                if (nameMatch?.[1]) detectedToolName = nameMatch[1];
                controller.enqueue({
                  type: "tool-call-delta",
                  toolCallType: "function",
                  toolCallId: "cli-stream",
                  toolName: detectedToolName || "tool",
                  argsTextDelta: pendingToolDelta,
                });
                pendingToolDelta = "";
                lastToolDeltaAt = Date.now();
              } else if (tail.length > FENCE_GUARD_CHARS) {
                const safeEnd = accumulatedText.length - FENCE_GUARD_CHARS;
                const chunk = accumulatedText.slice(emittedPrefixLen, safeEnd);
                if (chunk) {
                  controller.enqueue({ type: "text-delta", textDelta: chunk });
                  emittedPrefixLen = safeEnd;
                }
              }
            } else {
              pendingToolDelta += parsed.deltaText;
              if (!detectedToolName) {
                const nameMatch = accumulatedText
                  .slice(toolFenceStart)
                  .match(/"name"\s*:\s*"([^"]+)"/);
                if (nameMatch?.[1]) detectedToolName = nameMatch[1];
              }
              const now = Date.now();
              if (now - lastToolDeltaAt >= 220) {
                controller.enqueue({
                  type: "tool-call-delta",
                  toolCallType: "function",
                  toolCallId: "cli-stream",
                  toolName: detectedToolName || "tool",
                  argsTextDelta: pendingToolDelta,
                });
                pendingToolDelta = "";
                lastToolDeltaAt = now;
              }
            }
          } else if (parsed.fallbackFullText) {
            fallbackFullText = parsed.fallbackFullText;
          } else if (!line.trim().startsWith("{")) {
            plainStdoutFallback += (plainStdoutFallback ? "\n" : "") + line;
          }
        };

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutBuffer += chunk.toString("utf8");
          const lines = stdoutBuffer.split(/\r?\n/);
          stdoutBuffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) handleLine(line);
          }
        });

        child.stderr.on("data", (chunk: Buffer) => {
          stderrBuffer += chunk.toString("utf8");
        });

        child.on("error", (err) => {
          if (finished) return;
          finished = true;
          options.abortSignal?.removeEventListener("abort", onAbort);
          const hint =
            this.kind === "claude-cli"
              ? "Instala el CLI oficial con `npm install -g @anthropic-ai/claude-code` y ejecuta `claude login`."
              : "Instala el CLI oficial con `npm install -g @google/gemini-cli` y ejecuta `gemini` para iniciar sesión.";
          controller.error(new Error(`No se pudo ejecutar \`${bin}\`: ${err.message}. ${hint}`));
        });

        child.on("close", (code) => {
          if (finished) return;
          finished = true;
          options.abortSignal?.removeEventListener("abort", onAbort);

          if (stdoutBuffer.trim()) {
            handleLine(stdoutBuffer);
          }

          const fullText = sawDelta
            ? accumulatedText
            : fallbackFullText || (code === 0 ? plainStdoutFallback.trim() : "");

          if (cliError || (code !== 0 && !fullText)) {
            const detail =
              cliError ||
              stderrBuffer.trim() ||
              plainStdoutFallback.trim() ||
              `El proceso \`${bin}\` terminó con código ${code ?? "null"}. Verifica que has iniciado sesión en el CLI.`;
            controller.error(new Error(detail));
            return;
          }

          if (bufferForTools) {
            const { cleanedText, toolCalls } = extractGladosToolCalls(fullText);
            if (!sawDelta) {
              if (cleanedText) {
                controller.enqueue({ type: "text-delta", textDelta: cleanedText });
              }
            } else if (!inToolFence) {
              const unsent = fullText.slice(emittedPrefixLen);
              if (unsent) {
                controller.enqueue({ type: "text-delta", textDelta: unsent });
              }
            } else {
              const afterFenceProse = extractGladosToolCalls(fullText.slice(toolFenceStart)).cleanedText;
              if (afterFenceProse) {
                controller.enqueue({ type: "text-delta", textDelta: `\n\n${afterFenceProse}` });
              }
            }
            for (const tc of toolCalls) {
              controller.enqueue({
                type: "tool-call",
                toolCallType: "function",
                toolCallId: tc.toolCallId,
                toolName: tc.toolName,
                args: tc.args,
              });
            }
            controller.enqueue({
              type: "finish",
              finishReason: toolCalls.length > 0 ? "tool-calls" : "stop",
              usage,
            });
          } else {
            if (!sawDelta && fullText) {
              controller.enqueue({ type: "text-delta", textDelta: fullText });
            }
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage,
            });
          }

          controller.close();
        });

        child.stdin.write(stdinPayload, "utf8");
        child.stdin.end();
      },
    });

    return {
      stream,
      rawCall: { rawPrompt: serialized.text, rawSettings: { bin, args } },
    };
  }
}

async function probeBinary(binary: string): Promise<{ installed: boolean; path?: string; version?: string }> {
  const locator = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(locator, [binary], { timeout: 3000 });
    const firstPath = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    if (!firstPath) return { installed: false };

    let version: string | undefined;
    try {
      const verRes = await execFileAsync(binary, ["--version"], {
        timeout: 4000,
        shell: process.platform === "win32",
      });
      version = verRes.stdout.trim().split(/\r?\n/)[0]?.slice(0, 60);
    } catch {
      // ignore version lookup error
    }
    return { installed: true, path: firstPath, version };
  } catch {
    return { installed: false };
  }
}

export async function detectInstalledClis(): Promise<CliStatus[]> {
  const [claude, gemini] = await Promise.all([probeBinary("claude"), probeBinary("gemini")]);

  return [
    {
      providerId: "claude-cli",
      binary: "claude",
      installed: claude.installed,
      path: claude.path,
      version: claude.version,
      installCommand: "npm install -g @anthropic-ai/claude-code",
      loginCommand: "claude login",
    },
    {
      providerId: "gemini-cli",
      binary: "gemini",
      installed: gemini.installed,
      path: gemini.path,
      version: gemini.version,
      installCommand: "npm install -g @google/gemini-cli",
      loginCommand: "gemini",
    },
  ];
}
