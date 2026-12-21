import crypto from "node:crypto";
import { spawn } from "node:child_process";
import type {
  HookConfigEntry,
  HookEventName,
  HookExecutionLog,
} from "@glados/shared";
import { toClaudeToolAlias } from "./permissions.js";

const DEFAULT_HOOK_TIMEOUT_MS = 15_000;
const MAX_HOOK_LOGS_PER_PROJECT = 50;
const MAX_OUTPUT_PREVIEW_CHARS = 2500;

export interface HookRunInput {
  projectRoot: string;
  sessionId: string;
  event: HookEventName;
  toolName?: string;
  toolInput?: unknown;
  toolOutput?: string;
  prompt?: string;
  signal?: AbortSignal;
}

export interface HookRunAggregateResult {
  blocked: boolean;
  blockReason?: string;
  additionalContext: string[];
  logs: HookExecutionLog[];
}

function matcherMatchesTool(matcher: string, gladosToolName?: string): boolean {
  const clean = matcher.trim();
  if (!clean || clean === "*") return true;
  if (!gladosToolName) return true;

  const claudeAlias = toClaudeToolAlias(gladosToolName);
  try {
    const rx = new RegExp(`^(?:${clean})$`, "i");
    return rx.test(gladosToolName) || rx.test(claudeAlias);
  } catch {
    const lower = clean.toLowerCase();
    return lower === gladosToolName.toLowerCase() || lower === claudeAlias.toLowerCase();
  }
}

function expandHookCommand(command: string, projectRoot: string): string {
  return command
    .replace(/\$\{CLAUDE_PROJECT_DIR\}/g, projectRoot)
    .replace(/\$\{GLADOS_PROJECT_DIR\}/g, projectRoot)
    .replace(/\$CLAUDE_PROJECT_DIR\b/g, projectRoot)
    .replace(/\$GLADOS_PROJECT_DIR\b/g, projectRoot);
}

function parseStructuredHookStdout(stdout: string): {
  blocked: boolean;
  blockReason?: string;
  additionalContext?: string;
} {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return { blocked: false };
  try {
    const parsed = JSON.parse(trimmed) as {
      decision?: string;
      reason?: string;
      continue?: boolean;
      stopReason?: string;
      additionalContext?: string;
      hookSpecificOutput?: {
        permissionDecision?: string;
        permissionDecisionReason?: string;
        additionalContext?: string;
      };
    };

    const hso = parsed.hookSpecificOutput;
    if (
      parsed.decision === "block" ||
      parsed.continue === false ||
      hso?.permissionDecision === "deny"
    ) {
      return {
        blocked: true,
        blockReason:
          hso?.permissionDecisionReason ||
          parsed.reason ||
          parsed.stopReason ||
          "Bloqueado por hook de proyecto.",
        additionalContext: hso?.additionalContext || parsed.additionalContext,
      };
    }

    return {
      blocked: false,
      additionalContext: hso?.additionalContext || parsed.additionalContext,
    };
  } catch {
    return { blocked: false };
  }
}

function executeSingleHookProcess(
  command: string,
  cwd: string,
  stdinJson: string,
  envExtra: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ exitCode: number | null; stdout: string; stderr: string; durationMs: number }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, {
      cwd,
      env: { ...process.env, ...envExtra },
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_PREVIEW_CHARS * 2) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_PREVIEW_CHARS * 2) {
        stderr += chunk.toString("utf8");
      }
    });

    const timer = setTimeout(() => {
      stderr += `\n[Hook timed out after ${timeoutMs}ms]`;
      child.kill();
    }, timeoutMs);

    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode: code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        durationMs: Date.now() - started,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode: -1,
        stdout: "",
        stderr: err.message,
        durationMs: Date.now() - started,
      });
    });

    try {
      child.stdin.write(stdinJson, "utf8");
      child.stdin.end();
    } catch {
      // ignore EPIPE if hook closed stdin early
    }
  });
}

/**
 * Deterministic lifecycle Hooks runner compatible with `.glados/settings.json`,
 * `.claude/settings.json`, and `.gemini/settings.json` hooks:
 * - Pipes standard JSON payload via `stdin`
 * - Supports exit code `2` hard-block + stderr feedback AND structured JSON stdout
 * - Maintains a per-project execution log ring buffer for live inspection in the UI
 */
export class HookRunner {
  private readonly logsByProject = new Map<string, HookExecutionLog[]>();

  getLogs(projectRoot: string): HookExecutionLog[] {
    return [...(this.logsByProject.get(projectRoot) ?? [])];
  }

  private pushLog(projectRoot: string, log: HookExecutionLog): void {
    const arr = this.logsByProject.get(projectRoot) ?? [];
    arr.unshift(log);
    if (arr.length > MAX_HOOK_LOGS_PER_PROJECT) {
      arr.length = MAX_HOOK_LOGS_PER_PROJECT;
    }
    this.logsByProject.set(projectRoot, arr);
  }

  async run(
    hooks: HookConfigEntry[],
    input: HookRunInput,
    options?: { allowProjectHooks?: boolean }
  ): Promise<HookRunAggregateResult> {
    const matching = hooks.filter((h) => {
      if (h.event !== input.event) return false;
      // Security: repository-level hooks require explicit workspace trust; user global hooks always run
      if (h.origin !== "user" && !options?.allowProjectHooks) return false;
      return matcherMatchesTool(h.matcher, input.toolName);
    });

    if (matching.length === 0) {
      return { blocked: false, additionalContext: [], logs: [] };
    }

    const claudeToolName = input.toolName ? toClaudeToolAlias(input.toolName) : undefined;
    const toolInputObj =
      input.toolInput && typeof input.toolInput === "object" && !Array.isArray(input.toolInput)
        ? (input.toolInput as Record<string, unknown>)
        : undefined;
    const filePathArg =
      toolInputObj && typeof toolInputObj.path === "string" ? toolInputObj.path : "";

    const stdinPayload = JSON.stringify({
      session_id: input.sessionId,
      hook_event_name: input.event,
      cwd: input.projectRoot,
      tool_name: claudeToolName,
      glados_tool_name: input.toolName,
      tool_input: input.toolInput ?? {},
      ...(input.toolOutput !== undefined ? { tool_output: input.toolOutput.slice(0, 8000) } : {}),
      ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    });

    const envExtra: Record<string, string> = {
      CLAUDE_PROJECT_DIR: input.projectRoot,
      GLADOS_PROJECT_DIR: input.projectRoot,
      GLADOS_SESSION_ID: input.sessionId,
      ...(claudeToolName ? { CLAUDE_TOOL_NAME: claudeToolName } : {}),
      ...(input.toolName ? { GLADOS_TOOL_NAME: input.toolName } : {}),
      ...(filePathArg ? { CLAUDE_TOOL_INPUT_FILE_PATH: filePathArg } : {}),
    };

    const additionalContext: string[] = [];
    const executedLogs: HookExecutionLog[] = [];

    for (const hook of matching) {
      const expandedCmd = expandHookCommand(hook.command, input.projectRoot);
      const res = await executeSingleHookProcess(
        expandedCmd,
        input.projectRoot,
        stdinPayload,
        envExtra,
        hook.timeoutMs || DEFAULT_HOOK_TIMEOUT_MS,
        input.signal
      );

      let blocked = false;
      let blockReason: string | null = null;

      if (res.exitCode === 2) {
        // Exact Claude Code & Gemini CLI contract: exit code 2 = deterministic hard block
        blocked = true;
        blockReason = res.stderr || res.stdout || `Bloqueado por hook (${hook.event}).`;
      } else if (res.exitCode === 0 && res.stdout) {
        const parsed = parseStructuredHookStdout(res.stdout);
        if (parsed.blocked) {
          blocked = true;
          blockReason = parsed.blockReason ?? `Bloqueado por hook (${hook.event}).`;
        }
        if (parsed.additionalContext) {
          additionalContext.push(parsed.additionalContext);
        } else if (
          (input.event === "PostToolUse" ||
            input.event === "UserPromptSubmit" ||
            input.event === "SessionStart") &&
          !res.stdout.startsWith("{")
        ) {
          additionalContext.push(res.stdout.slice(0, 1500));
        }
      }

      const log: HookExecutionLog = {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        projectRoot: input.projectRoot,
        sessionId: input.sessionId,
        event: input.event,
        toolName: input.toolName ?? null,
        matcher: hook.matcher,
        command: hook.command,
        exitCode: res.exitCode,
        blocked,
        blockReason,
        stdout: res.stdout.slice(0, MAX_OUTPUT_PREVIEW_CHARS),
        stderr: res.stderr.slice(0, MAX_OUTPUT_PREVIEW_CHARS),
        durationMs: res.durationMs,
      };
      this.pushLog(input.projectRoot, log);
      executedLogs.push(log);

      if (blocked) {
        return {
          blocked: true,
          blockReason: blockReason ?? "Bloqueado por hook.",
          additionalContext,
          logs: executedLogs,
        };
      }
    }

    return {
      blocked: false,
      additionalContext,
      logs: executedLogs,
    };
  }
}

