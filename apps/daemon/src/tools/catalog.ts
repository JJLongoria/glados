import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const execFileAsync = promisify(execFile);
import {
  ArtifactTypeSchema,
  AskUserFieldTypeSchema,
  ForgedToolCapabilitySchema,
  ForgedToolTestCaseSchema,
  MemoryProposalCategorySchema,
  PlanStepStatusSchema,
  type AskUserField,
  type AskUserOption,
  type AskUserPage,
  type DesktopMode,
  type ForgedToolDefinition,
  type PermissionMode,
  type ServerWsMessage,
  type ToolDescriptor,
} from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";
import type { ConfigStore } from "../config/store.js";
import type { SecretsStore } from "../config/secrets.js";
import type { VaultService } from "../memory/vault.js";
import { performWebSearch } from "./web-search.js";
import type { AgentRegistry } from "../agents/loader.js";
import type { HitlGate } from "../engine/hitl.js";
import type { UserInputGate } from "../engine/user-input.js";
import type { SkillsRegistry } from "../skills/loader.js";
import type { McpManager } from "../mcp/manager.js";
import type { CronScheduler } from "../cron/scheduler.js";
import type { ChannelManager } from "../channels/manager.js";
import type { MemoryConsolidator } from "../memory/consolidator.js";
import type { SessionCompactor } from "../engine/compactor.js";
import type { ProjectStandardsService } from "../standards/manager.js";
import type { CodeGraphService } from "../code/graph.js";
import type {
  WorkflowChildWorkerParams,
  WorkflowChildWorkerResult,
  WorkflowEngine,
} from "../workflows/engine.js";
import type { ToolForgeService } from "./forge.js";
import type { OmniDocService } from "../docs/omnidoc.js";
import { formatTreeOutlineForPrompt, type PageIndexService } from "../docs/pageindex.js";
import type { AutoMemoryService } from "../memory/auto-memory.js";
import { formatSnapshotMarkdown, type BrowserService } from "../browser/cdp.js";
import type { ReactiveAutomationService } from "../automation/reactive.js";
import { editTypeScriptSymbol } from "../code/ast-edit.js";
import { applyUnifiedPatchAtomic } from "../code/patch.js";
import { runCodeDiagnostics } from "../code/diagnostics.js";
import { searchSkillsSh } from "../skills/skills-sh.js";
import {
  clickAt,
  clickElement,
  focusWindow,
  inspectUiTree,
  listWindows,
  moveWindow,
  openApp,
  readElement,
  scrollWheel,
  sendHotkey,
  sendMediaKey,
  takeScreenshot,
  typeIntoElement,
  typeText,
  waitDesktop,
} from "./desktop.js";

export interface ReadFileRecord {
  mtimeMs: number;
  readAt: number;
}

export interface PendingImageAttachment {
  path: string;
  mimeType: string;
  label: string;
}

export interface ToolExecutionContext {
  sessionId: string;
  runId: string;
  workspaceRoot: string;
  screenshotsDir?: string;
  permissionMode: PermissionMode;
  desktopMode: DesktopMode;
  planMode?: boolean;
  workflowsEnabled?: boolean;
  supportsInteractiveQuestions?: boolean;
  projectId?: string | null;
  defaultModel?: string;
  setPlanMode?: (enabled: boolean, reason?: string) => void;
  readFiles: Map<string, ReadFileRecord>;
  readArtifactVersions?: Map<string, number>;
  readPlanVersions?: Map<string, number>;
  pendingImages?: PendingImageAttachment[];
  recordFileCheckpoint?: (params: {
    toolName: string;
    filePath: string;
    existedBefore: boolean;
    beforeContent: string | null;
    afterContent: string | null;
  }) => void;
  emit: (event: ServerWsMessage) => void;
  signal?: AbortSignal;
  depth: number;
  subagentId?: string;
  runChildAgent: (params: {
    agentName: string;
    goal: string;
    instructions?: string;
    tools?: string[];
    modelOverride?: string;
    temperature?: number;
  }) => Promise<string>;
  runChildWorker?: (params: WorkflowChildWorkerParams) => Promise<WorkflowChildWorkerResult>;
}

export interface GladosToolDefinition<TInput = unknown> {
  descriptor: ToolDescriptor;
  parameters: z.ZodType<TInput>;
  risk: "medium" | "high";
  summarizeApproval?: (args: TInput) => string;
  execute: (args: TInput, ctx: ToolExecutionContext) => Promise<string>;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "__pycache__",
  ".venv",
  "venv",
]);

function resolveWorkspacePath(workspaceRoot: string, inputPath: string): string {
  if (path.isAbsolute(inputPath)) {
    return path.resolve(inputPath);
  }
  return path.resolve(workspaceRoot, inputPath);
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  let regexStr = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    const next = normalized[i + 1];
    if (ch === "*" && next === "*") {
      if (normalized[i + 2] === "/") {
        regexStr += "(?:.*/)?";
        i += 2;
      } else {
        regexStr += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      regexStr += "[^/]*";
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
  }
  regexStr += "$";
  return new RegExp(regexStr, "i");
}

function walkFiles(dir: string, root: string, results: Array<{ rel: string; mtimeMs: number }>, limit = 2000): void {
  if (results.length >= limit || !fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= limit) break;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkFiles(path.join(dir, entry.name), root, results, limit);
    } else if (entry.isFile()) {
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(full);
        results.push({
          rel: path.relative(root, full).replace(/\\/g, "/"),
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        // skip unreadable file
      }
    }
  }
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const shellBin = isWin ? "powershell.exe" : "/bin/sh";
    const shellArgs = isWin
      ? ["-NoProfile", "-NonInteractive", "-Command", command]
      : ["-c", command];

    const child = spawn(shellBin, shellArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const onAbort = () => {
      child.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr, timedOut });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code: -1, stdout, stderr: err.message, timedOut });
    });
  });
}

function htmlToReadableText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|tr|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

const MCP_MUTATING_TOKENS =
  /(?:^|[_-])(create|write|edit|update|delete|remove|drop|insert|put|post|patch|send|run|exec|execute|deploy|push|merge|kill|set|add|modify|save|apply|install|uninstall|publish|trigger|start|stop|restart|reset|clear|purge|revoke|approve|reject|commit|checkout|rename|move)(?:$|[_-])/i;

const MCP_READONLY_TOKENS =
  /(?:^|[_-])(get|read|list|search|query|find|fetch|resolve|lookup|docs|doc|inspect|describe|show|status|info|check|view|explain|browse|count|stats|summary|outline|symbols|graph|diff|log|history)(?:$|[_-])/i;

export function isMcpToolReadOnlySafe(originalName: string, readOnlyHint?: boolean): boolean {
  if (readOnlyHint === true) return true;
  if (readOnlyHint === false) return false;
  if (MCP_MUTATING_TOKENS.test(originalName)) return false;
  return MCP_READONLY_TOKENS.test(originalName);
}

export class ToolCatalog {
  private readonly tools = new Map<string, GladosToolDefinition<unknown>>();
  private cronScheduler?: CronScheduler;
  private channelManager?: ChannelManager;
  private memoryConsolidator?: MemoryConsolidator;
  private sessionCompactor?: SessionCompactor;
  private database?: GladosDatabase;
  private configStore?: ConfigStore;
  private secretsStore?: SecretsStore;
  private standardsService?: ProjectStandardsService;
  private codeGraphService?: CodeGraphService;
  private workflowEngine?: WorkflowEngine;
  private userInputGate?: UserInputGate;
  private toolForge?: ToolForgeService;
  private omniDoc?: OmniDocService;
  private pageIndex?: PageIndexService;
  private autoMemory?: AutoMemoryService;
  private browserService?: BrowserService;
  private reactiveAutomation?: ReactiveAutomationService;

  constructor(
    private readonly vault: VaultService,
    private readonly agentRegistry: AgentRegistry,
    private readonly hitlGate: HitlGate,
    private readonly skillsRegistry?: SkillsRegistry,
    private readonly mcpManager?: McpManager
  ) {
    this.registerDefaults();
  }

  setCronScheduler(scheduler: CronScheduler): void {
    this.cronScheduler = scheduler;
  }

  setChannelManager(manager: ChannelManager): void {
    this.channelManager = manager;
  }

  setMemoryConsolidator(consolidator: MemoryConsolidator): void {
    this.memoryConsolidator = consolidator;
  }

  setDatabase(database: GladosDatabase): void {
    this.database = database;
  }

  setConfigStore(configStore: ConfigStore): void {
    this.configStore = configStore;
  }

  setSecretsStore(secrets: SecretsStore): void {
    this.secretsStore = secrets;
  }

  setSessionCompactor(compactor: SessionCompactor): void {
    this.sessionCompactor = compactor;
  }

  setStandardsService(standards: ProjectStandardsService): void {
    this.standardsService = standards;
  }

  setCodeGraphService(codeGraph: CodeGraphService): void {
    this.codeGraphService = codeGraph;
  }

  setWorkflowEngine(engine: WorkflowEngine): void {
    this.workflowEngine = engine;
  }

  setUserInputGate(gate: UserInputGate): void {
    this.userInputGate = gate;
  }

  setToolForge(service: ToolForgeService): void {
    this.toolForge = service;
  }

  setOmniDoc(service: OmniDocService): void {
    this.omniDoc = service;
  }

  setPageIndex(service: PageIndexService): void {
    this.pageIndex = service;
  }

  setAutoMemory(service: AutoMemoryService): void {
    this.autoMemory = service;
  }

  setBrowserService(service: BrowserService): void {
    this.browserService = service;
  }

  setReactiveAutomation(service: ReactiveAutomationService): void {
    this.reactiveAutomation = service;
  }

  listApprovedForgedTools(workspaceRoot?: string): ForgedToolDefinition[] {
    return this.toolForge ? this.toolForge.listApprovedTools(workspaceRoot) : [];
  }

  findForgedTool(nameOrFullName: string, workspaceRoot?: string): ForgedToolDefinition | undefined {
    return this.toolForge?.getTool(nameOrFullName, workspaceRoot);
  }

  async invokeForgedToolWithGuards(
    fullName: string,
    rawArgs: unknown,
    ctx: ToolExecutionContext
  ): Promise<{ output: string; isError: boolean }> {
    if (!this.toolForge) {
      return { output: `Tool Forge not initialized: ${fullName}`, isError: true };
    }
    const forged = this.toolForge.getTool(fullName, ctx.workspaceRoot);
    if (!forged) {
      return { output: `Unknown forged tool: ${fullName}`, isError: true };
    }
    if (forged.status !== "approved") {
      return {
        output: `La herramienta forjada "${forged.fullName}" está en estado "${forged.status}" y NO puede ejecutarse hasta que el usuario la apruebe explícitamente en el panel Tool Forge.`,
        isError: true,
      };
    }

    const argsObj =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    // Phase 18: Strict read-only guard while Plan Mode is active
    if (ctx.planMode && !forged.readOnly) {
      return {
        output: `MODO PLAN (solo lectura) está activo: no puedes ejecutar la herramienta forjada mutante "${forged.fullName}".`,
        isError: true,
      };
    }

    // Phase 16: Granular allow/ask/deny permissions (deny > ask > allow)
    const permEval = this.standardsService?.evaluatePermission(
      ctx.workspaceRoot,
      forged.fullName,
      argsObj
    );
    if (permEval?.decision === "deny") {
      return {
        output: `Blocked by project permission rule (${permEval.matchedRule}): ${forged.fullName} is denied.`,
        isError: true,
      };
    }

    const needsApproval =
      permEval?.decision === "allow"
        ? false
        : permEval?.decision === "ask"
          ? true
          : forged.requiresApproval;

    if (needsApproval) {
      const decision = await this.hitlGate.requestApproval({
        sessionId: ctx.sessionId,
        toolName: forged.fullName,
        summary: `Tool Forge [${forged.scope}] → ${forged.fullName} (${forged.capabilities.join(", ") || "sin caps"})`,
        args: argsObj,
        risk: forged.readOnly ? "medium" : "high",
        permissionMode: permEval?.decision === "ask" ? "ask" : ctx.permissionMode,
        emit: ctx.emit,
        signal: ctx.signal,
      });
      if (decision === "deny") {
        return {
          output: `User denied execution of forged tool ${forged.fullName}.`,
          isError: true,
        };
      }
    }

    // Phase 16: PreToolUse Hooks
    if (this.standardsService) {
      const preHook = await this.standardsService.runHooks({
        projectRoot: ctx.workspaceRoot,
        sessionId: ctx.sessionId,
        event: "PreToolUse",
        toolName: forged.fullName,
        toolInput: argsObj,
        signal: ctx.signal,
      });
      if (preHook.blocked) {
        return {
          output: `Blocked by PreToolUse hook: ${preHook.blockReason ?? "action rejected"}`,
          isError: true,
        };
      }
    }

    try {
      const res = await this.toolForge.executeTool(forged, argsObj, {
        workspaceRoot: ctx.workspaceRoot,
        vault: this.vault,
      });
      let finalOutput = res.output;
      if (this.standardsService) {
        const postHook = await this.standardsService.runHooks({
          projectRoot: ctx.workspaceRoot,
          sessionId: ctx.sessionId,
          event: "PostToolUse",
          toolName: forged.fullName,
          toolInput: argsObj,
          toolOutput: finalOutput,
          signal: ctx.signal,
        });
        if (postHook.additionalContext.length > 0) {
          finalOutput = `${finalOutput}\n\n[Hook PostToolUse]\n${postHook.additionalContext.join("\n")}`;
        }
      }
      return { output: finalOutput, isError: false };
    } catch (error) {
      return {
        output: `Error executing forged tool ${forged.fullName}: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      };
    }
  }

  private register<T>(def: GladosToolDefinition<T>): void {
    this.tools.set(def.descriptor.name, def as GladosToolDefinition<unknown>);
  }

  listDescriptors(): ToolDescriptor[] {
    return [...this.tools.values()].map((t) => t.descriptor);
  }

  get(name: string): GladosToolDefinition<unknown> | undefined {
    return this.tools.get(name);
  }

  getAllowed(toolNames: string[]): GladosToolDefinition<unknown>[] {
    if (toolNames.length === 0) return [...this.tools.values()];
    const allowed = new Set(toolNames);
    return [...this.tools.values()].filter((t) => allowed.has(t.descriptor.name));
  }

  async invokeMcpToolWithGuards(
    fullName: string,
    rawArgs: unknown,
    ctx: ToolExecutionContext
  ): Promise<{ output: string; isError: boolean }> {
    if (!this.mcpManager) {
      return { output: `Unknown tool: ${fullName}`, isError: true };
    }
    const mcpTool = this.mcpManager.findTool(fullName);
    if (!mcpTool) {
      return { output: `Unknown or disconnected MCP tool: ${fullName}`, isError: true };
    }

    const argsObj =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    // Phase 18: Strict read-only guard while Plan Mode is active.
    // Allow MCP tools explicitly marked readOnlyHint=true, plus read/query/lookup tools
    // (such as Context7 docs lookup or web search MCPs) that omit MCP annotations.
    if (ctx.planMode && !isMcpToolReadOnlySafe(mcpTool.originalName, mcpTool.readOnlyHint)) {
      return {
        output: `MODO PLAN (solo lectura) está activo: no puedes ejecutar la herramienta MCP mutante "${mcpTool.fullName}". Usa solo herramientas de lectura/consulta (código, web, Vault o MCPs de consulta como Context7) y actualiza el plan con plan_create o plan_update hasta que el usuario lo apruebe.`,
        isError: true,
      };
    }

    // Phase 16: Granular allow/ask/deny permissions (deny > ask > allow)
    const permEval = this.standardsService?.evaluatePermission(
      ctx.workspaceRoot,
      mcpTool.fullName,
      argsObj
    );
    if (permEval?.decision === "deny") {
      return {
        output: `Blocked by project permission rule (${permEval.matchedRule}): ${mcpTool.fullName} is denied.`,
        isError: true,
      };
    }

    const needsApproval =
      permEval?.decision === "allow"
        ? false
        : permEval?.decision === "ask"
          ? true
          : mcpTool.requireApproval;

    if (needsApproval) {
      const decision = await this.hitlGate.requestApproval({
        sessionId: ctx.sessionId,
        toolName: mcpTool.fullName,
        summary: `MCP [${mcpTool.serverName}] → ${mcpTool.originalName}`,
        args: argsObj,
        risk: "medium",
        permissionMode: permEval?.decision === "ask" ? "ask" : ctx.permissionMode,
        emit: ctx.emit,
        signal: ctx.signal,
      });
      if (decision === "deny") {
        return {
          output: `User denied execution of MCP tool ${mcpTool.fullName}.`,
          isError: true,
        };
      }
    }

    // Phase 16: PreToolUse Hooks
    if (this.standardsService) {
      const preHook = await this.standardsService.runHooks({
        projectRoot: ctx.workspaceRoot,
        sessionId: ctx.sessionId,
        event: "PreToolUse",
        toolName: mcpTool.fullName,
        toolInput: argsObj,
        signal: ctx.signal,
      });
      if (preHook.blocked) {
        return {
          output: `Blocked by PreToolUse hook: ${preHook.blockReason ?? "action rejected"}`,
          isError: true,
        };
      }
    }

    const res = await this.mcpManager.callTool(fullName, argsObj);

    if (this.standardsService && !res.isError) {
      const postHook = await this.standardsService.runHooks({
        projectRoot: ctx.workspaceRoot,
        sessionId: ctx.sessionId,
        event: "PostToolUse",
        toolName: mcpTool.fullName,
        toolInput: argsObj,
        toolOutput: res.output,
        signal: ctx.signal,
      });
      if (postHook.additionalContext.length > 0) {
        return {
          output: `${res.output}\n\n[Hook PostToolUse]\n${postHook.additionalContext.join("\n")}`,
          isError: false,
        };
      }
    }

    return res;
  }

  async invokeWithGuards(
    tool: GladosToolDefinition<unknown>,
    rawArgs: unknown,
    ctx: ToolExecutionContext
  ): Promise<{ output: string; isError: boolean }> {
    const parsed = tool.parameters.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        output: `Invalid tool arguments for ${tool.descriptor.name}: ${parsed.error.message}`,
        isError: true,
      };
    }

    // Phase 18: Strict read-only guard while Plan Mode is active
    if (ctx.planMode && !tool.descriptor.readOnly && tool.descriptor.category !== "plan") {
      return {
        output: `MODO PLAN (solo lectura) está activo: no puedes ejecutar la herramienta mutante "${tool.descriptor.name}". Explora el código/contexto con herramientas de solo lectura y crea o actualiza el plan con plan_create / plan_update. El usuario aprobará el plan antes de ejecutar cambios.`,
        isError: true,
      };
    }

    if (tool.descriptor.category === "desktop") {
      if (ctx.desktopMode === "off") {
        return {
          output:
            "Desktop mode is OFF. Tell the user to enable Escritorio (Observar / Confirmar / Control) in the top bar.",
          isError: true,
        };
      }
      if (ctx.desktopMode === "observe" && !tool.descriptor.readOnly) {
        return {
          output: `Desktop is in OBSERVE (read-only) mode. Cannot execute ${tool.descriptor.name}. Describe the exact click/action to the user or ask them to switch Desktop mode to Confirmar or Control.`,
          isError: true,
        };
      }
    }

    // Phase 16: Granular allow/ask/deny permission rules from .glados/.claude/.gemini settings.json
    // Evaluation order (Claude Code spec): deny (blocks even read-only & auto) -> ask -> allow -> default
    const permEval = this.standardsService?.evaluatePermission(
      ctx.workspaceRoot,
      tool.descriptor.name,
      parsed.data
    );
    if (permEval?.decision === "deny") {
      return {
        output: `Blocked by permission rule (${permEval.matchedRule}): execution of ${tool.descriptor.name} is denied.`,
        isError: true,
      };
    }

    let effectivePermissionMode: PermissionMode =
      tool.descriptor.category === "desktop"
        ? ctx.desktopMode === "drive"
          ? "auto"
          : "ask"
        : ctx.permissionMode;

    if (permEval?.decision === "ask") {
      effectivePermissionMode = "ask";
    } else if (permEval?.decision === "allow") {
      effectivePermissionMode = "auto";
    }

    const shouldGateApproval =
      permEval?.decision === "ask"
        ? true
        : permEval?.decision === "allow"
          ? false
          : tool.descriptor.requiresApproval;

    if (shouldGateApproval) {
      const summary = tool.summarizeApproval
        ? tool.summarizeApproval(parsed.data)
        : `Execute ${tool.descriptor.name}`;
      const decision = await this.hitlGate.requestApproval({
        sessionId: ctx.sessionId,
        toolName: tool.descriptor.name,
        summary,
        args: parsed.data,
        risk: tool.risk,
        permissionMode: effectivePermissionMode,
        emit: ctx.emit,
        signal: ctx.signal,
      });

      if (decision === "deny") {
        return {
          output: `User denied permission to execute ${tool.descriptor.name}. Do not retry without explaining or asking first.`,
          isError: true,
        };
      }
    }

    // Phase 16: Deterministic PreToolUse lifecycle Hooks (exit code 2 or JSON block halts execution)
    if (this.standardsService) {
      const preHook = await this.standardsService.runHooks({
        projectRoot: ctx.workspaceRoot,
        sessionId: ctx.sessionId,
        event: "PreToolUse",
        toolName: tool.descriptor.name,
        toolInput: parsed.data,
        signal: ctx.signal,
      });
      if (preHook.blocked) {
        return {
          output: `Blocked by PreToolUse hook: ${preHook.blockReason ?? "action rejected by project hook."}`,
          isError: true,
        };
      }
    }

    try {
      const output = await tool.execute(parsed.data, ctx);
      if (this.standardsService) {
        const postHook = await this.standardsService.runHooks({
          projectRoot: ctx.workspaceRoot,
          sessionId: ctx.sessionId,
          event: "PostToolUse",
          toolName: tool.descriptor.name,
          toolInput: parsed.data,
          toolOutput: output,
          signal: ctx.signal,
        });
        if (postHook.additionalContext.length > 0) {
          return {
            output: `${output}\n\n[Hook PostToolUse]\n${postHook.additionalContext.join("\n")}`,
            isError: false,
          };
        }
      }
      return { output, isError: false };
    } catch (error) {
      return {
        output: `Error executing ${tool.descriptor.name}: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      };
    }
  }

  private registerDefaults(): void {
    // 1. fs_read
    this.register({
      descriptor: {
        name: "fs_read",
        description:
          "Read a file from disk with line numbers. Always call fs_read before editing an existing file with fs_edit or fs_write.",
        category: "filesystem",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("Absolute or workspace-relative file path"),
        offset: z.number().int().min(1).optional().describe("1-based start line"),
        limit: z.number().int().min(1).max(1000).optional().describe("Max lines to return (default 250)"),
      }),
      execute: async (args, ctx) => {
        const target = resolveWorkspacePath(ctx.workspaceRoot, args.path);
        if (!fs.existsSync(target)) {
          throw new Error(`File not found: ${target}`);
        }
        const stat = fs.statSync(target);
        if (!stat.isFile()) {
          throw new Error(`Path is not a file: ${target}`);
        }
        const raw = fs.readFileSync(target, "utf8");
        ctx.readFiles.set(target, { mtimeMs: stat.mtimeMs, readAt: Date.now() });

        const lines = raw.split(/\r?\n/);
        const startLine = args.offset ?? 1;
        const limit = args.limit ?? 250;
        const slice = lines.slice(startLine - 1, startLine - 1 + limit);
        const numbered = slice.map((line, idx) => `${startLine + idx}: ${line}`).join("\n");
        const header = `File: ${target} (lines ${startLine}-${startLine + slice.length - 1} of ${lines.length})`;
        return `${header}\n${numbered}`;
      },
    });

    // 2. fs_edit (with read-before-write + mtime guard)
    this.register({
      descriptor: {
        name: "fs_edit",
        description:
          "Surgically replace an exact string in an existing file. Requires prior fs_read and checks mtime integrity.",
        category: "filesystem",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("File path to edit"),
        oldString: z.string().min(1).describe("Exact text to find"),
        newString: z.string().describe("Replacement text"),
        replaceAll: z.boolean().optional().describe("Replace all occurrences instead of requiring uniqueness"),
      }),
      summarizeApproval: (args) => `Edit file ${args.path}`,
      execute: async (args, ctx) => {
        const target = resolveWorkspacePath(ctx.workspaceRoot, args.path);
        if (!fs.existsSync(target)) {
          throw new Error(`File not found: ${target}`);
        }
        const readRec = ctx.readFiles.get(target);
        if (!readRec) {
          throw new Error(`Read-before-write guard: call fs_read on "${target}" before calling fs_edit.`);
        }
        const stat = fs.statSync(target);
        if (Math.abs(stat.mtimeMs - readRec.mtimeMs) > 5) {
          throw new Error(
            `File "${target}" changed on disk since your last fs_read. Read it again before editing.`
          );
        }

        const original = fs.readFileSync(target, "utf8");
        const count = original.split(args.oldString).length - 1;
        if (count === 0) {
          throw new Error(`oldString was not found in ${target}. Verify exact whitespace and content.`);
        }
        if (count > 1 && !args.replaceAll) {
          throw new Error(
            `oldString matched ${count} times in ${target}. Include more surrounding context or set replaceAll=true.`
          );
        }

        const updated = args.replaceAll
          ? original.split(args.oldString).join(args.newString)
          : original.replace(args.oldString, args.newString);

        fs.writeFileSync(target, updated, "utf8");
        ctx.recordFileCheckpoint?.({
          toolName: "fs_edit",
          filePath: target,
          existedBefore: true,
          beforeContent: original,
          afterContent: updated,
        });
        const newStat = fs.statSync(target);
        ctx.readFiles.set(target, { mtimeMs: newStat.mtimeMs, readAt: Date.now() });
        return `Successfully edited ${target} (${args.replaceAll ? count : 1} replacement(s)).`;
      },
    });

    // 3. fs_write
    this.register({
      descriptor: {
        name: "fs_write",
        description:
          "Create a new file or overwrite an existing file. Existing files require a prior fs_read in this session.",
        category: "filesystem",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("File path to create or overwrite"),
        content: z.string().describe("Complete file contents"),
      }),
      summarizeApproval: (args) => `Write file ${args.path} (${args.content.length} chars)`,
      execute: async (args, ctx) => {
        const target = resolveWorkspacePath(ctx.workspaceRoot, args.path);
        const existedBefore = fs.existsSync(target);
        let beforeContent: string | null = null;
        if (existedBefore) {
          const readRec = ctx.readFiles.get(target);
          if (!readRec) {
            throw new Error(`Read-before-write guard: call fs_read on existing "${target}" before overwriting.`);
          }
          const stat = fs.statSync(target);
          if (Math.abs(stat.mtimeMs - readRec.mtimeMs) > 5) {
            throw new Error(`File "${target}" changed on disk since your last fs_read. Read it again first.`);
          }
          beforeContent = fs.readFileSync(target, "utf8");
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, args.content, "utf8");
        ctx.recordFileCheckpoint?.({
          toolName: "fs_write",
          filePath: target,
          existedBefore,
          beforeContent,
          afterContent: args.content,
        });
        const newStat = fs.statSync(target);
        ctx.readFiles.set(target, { mtimeMs: newStat.mtimeMs, readAt: Date.now() });
        return `Wrote ${args.content.length} characters to ${target}.`;
      },
    });

    // 4. fs_glob
    this.register({
      descriptor: {
        name: "fs_glob",
        description: "Find files in the workspace matching a glob pattern (e.g. '**/*.ts').",
        category: "filesystem",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        pattern: z.string().optional().describe("Glob pattern relative to base directory (default '**/*')"),
        baseDir: z.string().optional().describe("Optional directory to search within"),
        limit: z.number().int().min(1).max(200).optional().describe("Max files to return (default 80)"),
      }),
      execute: async (args, ctx) => {
        const root = args.baseDir
          ? resolveWorkspacePath(ctx.workspaceRoot, args.baseDir)
          : ctx.workspaceRoot;
        const pattern = args.pattern ?? "**/*";
        const all: Array<{ rel: string; mtimeMs: number }> = [];
        walkFiles(root, root, all, 2500);
        const rx = globToRegExp(pattern);
        const matches = all
          .filter((item) => rx.test(item.rel))
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, args.limit ?? 80);

        if (matches.length === 0) return `No files matched "${pattern}" in ${root}.`;
        return matches.map((m) => m.rel).join("\n");
      },
    });

    // 5. fs_grep
    this.register({
      descriptor: {
        name: "fs_grep",
        description: "Search for a text or regex pattern across files in the workspace.",
        category: "filesystem",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(1).describe("Regex or literal substring to search"),
        baseDir: z.string().optional().describe("Optional directory to restrict search"),
        maxMatches: z.number().int().min(1).max(200).optional().describe("Max matching lines (default 50)"),
      }),
      execute: async (args, ctx) => {
        const root = args.baseDir
          ? resolveWorkspacePath(ctx.workspaceRoot, args.baseDir)
          : ctx.workspaceRoot;
        const all: Array<{ rel: string; mtimeMs: number }> = [];
        walkFiles(root, root, all, 1500);

        let regex: RegExp;
        try {
          regex = new RegExp(args.query, "i");
        } catch {
          regex = new RegExp(args.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        }

        const maxMatches = args.maxMatches ?? 50;
        const hits: string[] = [];

        for (const file of all) {
          if (hits.length >= maxMatches) break;
          const full = path.join(root, file.rel);
          let stat: fs.Stats;
          try {
            stat = fs.statSync(full);
          } catch {
            continue;
          }
          if (stat.size > 512_000) continue;
          let content: string;
          try {
            content = fs.readFileSync(full, "utf8");
          } catch {
            continue;
          }
          if (content.includes("\u0000")) continue;

          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            if (regex.test(line)) {
              hits.push(`${file.rel}:${i + 1}: ${line.slice(0, 220)}`);
              if (hits.length >= maxMatches) break;
            }
          }
        }

        if (hits.length === 0) return `No matches for "${args.query}" in ${root}.`;
        return hits.join("\n");
      },
    });

    // 6. shell_exec
    this.register({
      descriptor: {
        name: "shell_exec",
        description:
          "Execute a local shell command (PowerShell on Windows, /bin/sh on Unix). Requires user approval in 'ask' mode.",
        category: "shell",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        command: z.string().min(1).describe("Shell command to run"),
        cwd: z.string().optional().describe("Working directory (defaults to configured workspace)"),
        timeoutMs: z.number().int().min(1000).max(120_000).optional().describe("Timeout in ms (default 30000)"),
      }),
      summarizeApproval: (args) => `Run shell command: ${args.command}`,
      execute: async (args, ctx) => {
        const cwd = args.cwd
          ? resolveWorkspacePath(ctx.workspaceRoot, args.cwd)
          : ctx.workspaceRoot;
        const result = await runShellCommand(args.command, cwd, args.timeoutMs ?? 30_000, ctx.signal);
        const parts: string[] = [];
        parts.push(`Exit code: ${result.code ?? "null"}${result.timedOut ? " (TIMED OUT)" : ""}`);
        if (result.stdout.trim()) parts.push(`--- STDOUT ---\n${result.stdout.trim()}`);
        if (result.stderr.trim()) parts.push(`--- STDERR ---\n${result.stderr.trim()}`);
        return parts.join("\n");
      },
    });

    // 7. web_search (native zero-API-key web search + optional SearXNG/Tavily/Brave)
    this.register({
      descriptor: {
        name: "web_search",
        description:
          "Search the live web for up-to-date facts, documentation, news, or URLs (works out of the box with zero API keys via DuckDuckGo/Bing, or uses SearXNG/Tavily/Brave if configured). Combine with web_fetch to read specific result pages.",
        category: "web",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(1).max(300).describe("Search query string"),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(12)
          .optional()
          .describe("Maximum results to return (default 6)"),
      }),
      execute: async (args, ctx) => {
        const cfg = this.configStore?.get();
        const res = await performWebSearch({
          query: args.query,
          maxResults: args.maxResults ?? 6,
          provider: cfg?.webSearchProvider ?? "auto",
          searxngUrl: cfg?.webSearchSearxngUrl ?? "",
          tavilyApiKey: this.secretsStore?.get("websearch:tavily"),
          braveApiKey: this.secretsStore?.get("websearch:brave"),
          signal: ctx.signal,
        });
        if (res.results.length === 0) {
          return `No web results found for "${args.query}" (provider: ${res.provider}).`;
        }
        const lines = res.results.map(
          (hit, i) =>
            `${i + 1}. **${hit.title}**\n   URL: ${hit.url}${hit.snippet ? `\n   ${hit.snippet}` : ""}`
        );
        return `Web search results for "${args.query}" (provider: ${res.provider}):\n\n${lines.join("\n\n")}`;
      },
    });

    // 7b. web_fetch
    this.register({
      descriptor: {
        name: "web_fetch",
        description: "Fetch an HTTP/HTTPS URL and return readable text content.",
        category: "web",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        url: z.string().url().describe("HTTP or HTTPS URL to fetch"),
      }),
      execute: async (args, ctx) => {
        const response = await fetch(args.url, {
          headers: { "User-Agent": "GLaDOS-AgenticOS/0.1" },
          signal: ctx.signal ?? AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`);
        }
        const contentType = response.headers.get("content-type") ?? "";
        const raw = await response.text();
        const text = contentType.includes("html") ? htmlToReadableText(raw) : raw;
        return `URL: ${args.url}\n\n${text.slice(0, 20_000)}`;
      },
    });

    // 8. vault_search
    this.register({
      descriptor: {
        name: "vault_search",
        description:
          "Search GLaDOS's Obsidian Markdown memory vault using hybrid FTS5 + local semantic search (RRF).",
        category: "vault",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(1).describe("Keywords, concept, or topic to search in the vault"),
        limit: z.number().int().min(1).max(20).optional().describe("Max results (default 8)"),
      }),
      execute: async (args) => {
        const results = await this.vault.searchHybrid(args.query, args.limit ?? 8, {
          allowModelLoad: true,
        });
        if (results.length === 0) return `No notes matched "${args.query}" in the vault.`;
        return results
          .map(
            (r, idx) =>
              `${idx + 1}. [[${r.path.replace(/\.md$/, "")}]] — ${r.title}${r.matchMode ? ` [${r.matchMode}]` : ""}\n   Tags: ${r.tags.join(", ") || "none"}\n   Snippet: ${r.snippet}`
          )
          .join("\n\n");
      },
    });

    // 9. vault_read
    this.register({
      descriptor: {
        name: "vault_read",
        description: "Read a specific Markdown note from the Obsidian memory vault, including its backlinks.",
        category: "vault",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("Vault-relative note path (e.g. 'USER.md' or 'Knowledge/Topic.md')"),
      }),
      execute: async (args) => {
        const note = this.vault.readNote(args.path);
        if (!note) return `Note not found: ${args.path}`;
        const backlinks = note.backlinks.length > 0 ? note.backlinks.join(", ") : "none";
        return `Note: ${note.path}\nBacklinks: ${backlinks}\n---\n${note.content}`;
      },
    });

    // 10. vault_write
    this.register({
      descriptor: {
        name: "vault_write",
        description:
          "Create or update a Markdown note in the Obsidian memory vault. Use [[wikilinks]] and YAML frontmatter tags.",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("Vault-relative path (e.g. 'Knowledge/Project-X.md' or 'Lessons/Tip.md')"),
        content: z.string().min(1).describe("Full Markdown content of the note"),
      }),
      execute: async (args) => {
        const saved = this.vault.writeNote(args.path, args.content);
        return `Saved vault note "${saved.path}" (${saved.size} bytes, links: ${saved.links.join(", ") || "none"}).`;
      },
    });

    // 11. vault_append_daily
    this.register({
      descriptor: {
        name: "vault_append_daily",
        description: "Append a timestamped bullet entry to today's Daily Note in the Obsidian vault.",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        entry: z.string().min(1).describe("Concise note/event/decision to log in today's daily note"),
      }),
      execute: async (args) => {
        const saved = this.vault.appendDailyNote(args.entry);
        return `Appended entry to ${saved.path}.`;
      },
    });

    // 12. vault_backlinks
    this.register({
      descriptor: {
        name: "vault_backlinks",
        description: "List all notes in the vault that link to the specified note via [[wikilinks]].",
        category: "vault",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("Note path or title to inspect backlinks for"),
      }),
      execute: async (args) => {
        const links = this.vault.getBacklinks(args.path);
        if (links.length === 0) return `No backlinks found for ${args.path}.`;
        return `Notes linking to ${args.path}:\n${links.map((l) => `- ${l}`).join("\n")}`;
      },
    });

    // 12b. vault_list_folders
    this.register({
      descriptor: {
        name: "vault_list_folders",
        description:
          "List all folders and subfolders in the Obsidian Vault along with note counts per folder.",
        category: "vault",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async () => {
        const folders = this.vault.listFolders();
        const notes = this.vault.listNotes();
        const counts = new Map<string, number>();
        for (const n of notes) {
          const idx = n.path.lastIndexOf("/");
          const folder = idx === -1 ? "(root)" : n.path.slice(0, idx);
          counts.set(folder, (counts.get(folder) ?? 0) + 1);
        }
        return JSON.stringify(
          {
            folders: folders.map((f) => ({ path: f, noteCount: counts.get(f) ?? 0 })),
            rootNoteCount: counts.get("(root)") ?? 0,
            totalNotes: notes.length,
          },
          null,
          2
        );
      },
    });

    // 12c. vault_create_folder
    this.register({
      descriptor: {
        name: "vault_create_folder",
        description:
          "Create a folder or nested subfolder inside the Obsidian Vault (e.g. 'Empresa/Clientes', 'Proyectos/GLaDOS', 'Flujos').",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("Vault-relative folder path (e.g. 'Empresa/Clientes')"),
      }),
      execute: async (args) => {
        const created = this.vault.createFolder(args.path);
        return `Created vault folder "${created}".`;
      },
    });

    // 12d. vault_move
    this.register({
      descriptor: {
        name: "vault_move",
        description:
          "Move or rename a note to another folder/subfolder in the Obsidian Vault and update the index.",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        fromPath: z.string().min(1).describe("Current vault-relative note path"),
        toPath: z.string().min(1).describe("Destination vault-relative note path (e.g. 'Empresa/Proyecto-A.md')"),
      }),
      execute: async (args) => {
        const moved = this.vault.moveNote(args.fromPath, args.toPath);
        return `Moved note to "${moved.path}".`;
      },
    });

    // 12e. vault_graph (neural pathway traversal)
    this.register({
      descriptor: {
        name: "vault_graph",
        description:
          "Traverse the Obsidian knowledge graph (neural connections via [[wikilinks]] and backlinks). Provide 'path' to walk 1-2 hops from a concept, or omit 'path' for a global brain overview (top hubs & clusters).",
        category: "vault",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().optional().describe("Optional starting note path to traverse connected ideas from"),
        depth: z.number().int().min(1).max(3).optional().describe("Hop depth (default 2)"),
      }),
      execute: async (args) => {
        if (args.path?.trim()) {
          const traversal = this.vault.traverseConnections(args.path, args.depth ?? 2);
          return JSON.stringify(traversal, null, 2);
        }
        const graph = this.vault.getGraph({ includeTagEdges: false, includePhantoms: false });
        const hubs = [...graph.nodes]
          .sort((a, b) => b.degree - a.degree)
          .slice(0, 15)
          .map((n) => ({
            path: n.path,
            title: n.title,
            folder: n.folder || "(root)",
            connections: n.degree,
            tags: n.tags,
          }));
        return JSON.stringify(
          {
            totalNotes: graph.nodes.length,
            totalWikilinks: graph.edges.length,
            folders: graph.folders,
            topHubs: hubs,
          },
          null,
          2
        );
      },
    });

    // 13. spawn_subagent (ephemeral Claude-Code-style subagent)
    this.register({
      descriptor: {
        name: "spawn_subagent",
        description:
          "Spawn an isolated ephemeral subagent to research files, analyze logs, or run a focused subtask without polluting the main conversation context.",
        category: "orchestration",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        goal: z.string().min(1).describe("Clear, self-contained task and expected output for the subagent"),
        tools: z
          .array(z.string())
          .optional()
          .describe("Optional restricted tool names (defaults to read-only exploration tools)"),
        model: z.string().optional().describe("Optional model ID override (e.g. 'ollama/qwen3:8b')"),
      }),
      execute: async (args, ctx) => {
        if (ctx.depth >= 2) {
          throw new Error("Maximum subagent nesting depth (2) reached.");
        }
        const defaultExploreTools = [
          "fs_read",
          "fs_glob",
          "fs_grep",
          "vault_search",
          "vault_read",
          "vault_backlinks",
          "web_fetch",
        ];
        return ctx.runChildAgent({
          agentName: "subagent",
          goal: args.goal,
          instructions:
            "You are an ephemeral Aperture Science worker subagent spawned by GLaDOS. Focus strictly on the assigned goal using your tools, and return a crisp, factual, well-structured report.",
          tools: args.tools && args.tools.length > 0 ? args.tools : defaultExploreTools,
          modelOverride: args.model,
          temperature: 0.2,
        });
      },
    });

    // 14. delegate_to_agent (persistent custom system agents from ~/.glados/agents/*.md)
    this.register({
      descriptor: {
        name: "delegate_to_agent",
        description:
          "Delegate a task to one of the persistent custom agents defined in the system (each with its own personality, allowed tools, and dedicated model).",
        category: "orchestration",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        agentName: z.string().min(1).describe("Exact slug name of the target system agent (e.g. 'coder', 'researcher')"),
        task: z.string().min(1).describe("Complete task brief and context for the target agent"),
      }),
      execute: async (args, ctx) => {
        if (ctx.depth >= 2) {
          throw new Error("Maximum agent delegation depth (2) reached.");
        }
        const projectAgent = this.standardsService
          ?.resolve(ctx.workspaceRoot)
          .agents.find((a) => a.name.toLowerCase() === args.agentName.toLowerCase());
        const target = projectAgent ?? this.agentRegistry.get(args.agentName);
        if (!target || target.name === "glados") {
          const allCustom = [
            ...this.agentRegistry.listCustomAgents(),
            ...(this.standardsService?.resolve(ctx.workspaceRoot).agents ?? []),
          ];
          const available = allCustom
            .map((a) => `${a.name} (${a.description})`)
            .join("; ");
          throw new Error(`Unknown system agent "${args.agentName}". Available agents: ${available || "none"}`);
        }

        return ctx.runChildAgent({
          agentName: target.name,
          goal: args.task,
          instructions: target.instructions,
          tools: target.tools.filter((t) => t !== "delegate_to_agent"),
          modelOverride: target.model,
          temperature: target.temperature,
        });
      },
    });

    // 15-22. Windows Desktop Control & Screen Perception (Skydive / Freefall v1)
    this.register({
      descriptor: {
        name: "desktop_list_windows",
        description:
          "List visible desktop windows with their title, process name, PID, focus status, and screen bounds.",
        category: "desktop",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async (_args, ctx) => listWindows(ctx.signal),
    });

    this.register({
      descriptor: {
        name: "desktop_ui_tree",
        description:
          "Inspect interactive Windows UI Automation elements across ALL matching windows (including msedgewebview2/WebView2 child windows). Returns compact single-line elements with fresh DPI-aware (x, y) coordinates. Use 'query' to filter across all matching windows.",
        category: "desktop",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        windowTitle: z
          .string()
          .optional()
          .describe("Substring of window title or process name (automatically includes matching WebView2 windows)"),
        query: z
          .string()
          .optional()
          .describe("Accent-insensitive filter across Name, AutomationId, HelpText, and ControlType"),
        includeText: z
          .boolean()
          .optional()
          .describe("Include static text labels (default false)"),
        maxElements: z
          .number()
          .int()
          .min(10)
          .max(140)
          .optional()
          .describe("Max elements to return (default 80)"),
      }),
      execute: async (args, ctx) =>
        inspectUiTree({
          windowTitle: args.windowTitle,
          query: args.query,
          includeText: args.includeText,
          maxElements: args.maxElements,
          signal: ctx.signal,
        }),
    });

    this.register({
      descriptor: {
        name: "desktop_click_element",
        description:
          "Find a visible UI element live by name/query (across main + WebView2 child windows), focus its window, and click its fresh center coordinates immediately. Preferred over desktop_click so coordinates never go stale.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        query: z.string().min(1).describe("Element name, label, or automationId substring (e.g. 'Escribir un mensaje', 'Play', contact name)"),
        windowTitle: z.string().optional().describe("Optional window title substring (e.g. 'WhatsApp', 'Chrome')"),
        controlType: z.string().optional().describe("Optional control type filter (e.g. 'button', 'edit', 'listitem')"),
        button: z.enum(["left", "right", "double"]).optional().describe("Click type (default left)"),
        index: z.number().int().min(0).optional().describe("Match index if multiple elements match (default 0)"),
      }),
      summarizeApproval: (args) =>
        `Click UI element "${args.query}"${args.windowTitle ? ` in "${args.windowTitle}"` : ""}`,
      execute: async (args, ctx) => {
        const res = await clickElement({
          windowTitle: args.windowTitle,
          query: args.query,
          controlType: args.controlType,
          button: args.button,
          index: args.index,
          signal: ctx.signal,
        });
        const coordMatch = res.match(/at\s*\((-?\d+),\s*(-?\d+)\)/);
        if (coordMatch?.[1] && coordMatch[2]) {
          ctx.emit({
            type: "desktop.highlight",
            x: Number(coordMatch[1]),
            y: Number(coordMatch[2]),
            label: args.query,
          });
        }
        return res;
      },
    });

    this.register({
      descriptor: {
        name: "desktop_type_into",
        description:
          "Find an editable UI element live by name/query (across main + WebView2 windows), focus it, optionally clear it, type UTF-8 text, optionally press Enter, and return its verified text value. Replaces click + select-all + type in one atomic call.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        query: z.string().min(1).describe("Input label or automationId substring (e.g. 'Escribir un mensaje', 'Buscar')"),
        text: z.string().min(1).describe("Text to type into the element"),
        windowTitle: z.string().optional().describe("Optional window title substring (e.g. 'WhatsApp')"),
        clear: z.boolean().optional().describe("Clear existing text (Ctrl+A + Backspace) before typing (default false)"),
        pressEnter: z.boolean().optional().describe("Press Enter after typing (default false; NEVER true if user said not to send)"),
      }),
      summarizeApproval: (args) =>
        `Type "${args.text.slice(0, 50)}" into "${args.query}"${args.pressEnter ? " + Enter" : ""}`,
      execute: async (args, ctx) => {
        const res = await typeIntoElement({
          windowTitle: args.windowTitle,
          query: args.query,
          text: args.text,
          clear: args.clear,
          pressEnter: args.pressEnter,
          signal: ctx.signal,
        });
        try {
          const parsed = JSON.parse(res) as { clickedAt?: [number, number] };
          if (parsed.clickedAt && parsed.clickedAt.length === 2) {
            ctx.emit({
              type: "desktop.highlight",
              x: parsed.clickedAt[0],
              y: parsed.clickedAt[1],
              label: `Type: ${args.query}`,
            });
          }
        } catch {
          // ignore
        }
        return res;
      },
    });

    this.register({
      descriptor: {
        name: "desktop_read_element",
        description:
          "Read the current live text/value of a UI element matching query (via ValuePattern / TextPattern). Use this to verify what is written inside an input box or label.",
        category: "desktop",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(1).describe("Element name or automationId substring to inspect"),
        windowTitle: z.string().optional().describe("Optional window title substring"),
      }),
      execute: async (args, ctx) =>
        readElement({
          windowTitle: args.windowTitle,
          query: args.query,
          signal: ctx.signal,
        }),
    });

    this.register({
      descriptor: {
        name: "desktop_move_window",
        description:
          "Move and optionally resize a visible window (ideal for rescuing off-screen or secondary-monitor windows onto the primary monitor).",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        titleSubstring: z.string().min(1).describe("Substring of the window title or process name"),
        x: z.number().optional().describe("Target X coordinate (defaults to centered on primary monitor)"),
        y: z.number().optional().describe("Target Y coordinate (defaults to centered on primary monitor)"),
        width: z.number().optional().describe("Optional new width in pixels"),
        height: z.number().optional().describe("Optional new height in pixels"),
        toPrimaryMonitor: z.boolean().optional().describe("Center window on primary monitor when x/y omitted (default true)"),
      }),
      summarizeApproval: (args) => `Move/resize window "${args.titleSubstring}"`,
      execute: async (args, ctx) =>
        moveWindow({
          titleSubstring: args.titleSubstring,
          x: args.x,
          y: args.y,
          width: args.width,
          height: args.height,
          toPrimaryMonitor: args.toPrimaryMonitor,
          signal: ctx.signal,
        }),
    });

    this.register({
      descriptor: {
        name: "desktop_wait",
        description:
          "Pause briefly (100-10000ms) after launching or focusing an app so its UI finishes rendering before calling desktop_ui_tree or typing.",
        category: "desktop",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        ms: z.number().int().min(100).max(10_000).describe("Milliseconds to wait (e.g. 1200)"),
      }),
      execute: async (args, ctx) => waitDesktop(args.ms, ctx.signal),
    });

    this.register({
      descriptor: {
        name: "desktop_open_app",
        description:
          "Launch a Windows application, URI protocol (e.g. 'whatsapp:', 'spotify:'), or URL and wait briefly for it to open.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        target: z.string().min(1).describe("App executable, URI protocol (e.g. 'whatsapp:'), or URL"),
      }),
      summarizeApproval: (args) => `Launch application/URI: ${args.target}`,
      execute: async (args, ctx) => openApp(args.target, ctx.signal),
    });

    this.register({
      descriptor: {
        name: "desktop_media_key",
        description:
          "Send a native Windows hardware media key (play_pause, next, previous, stop, volume_up, volume_down, mute). Ideal for playing/pausing video players or music immediately.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        action: z.enum(["play_pause", "next", "previous", "stop", "volume_up", "volume_down", "mute"]),
      }),
      summarizeApproval: (args) => `Send media key: ${args.action}`,
      execute: async (args, ctx) => sendMediaKey(args.action, ctx.signal),
    });

    this.register({
      descriptor: {
        name: "desktop_screenshot",
        description:
          "Capture a PNG screenshot of a window (even on secondary monitors) or monitor AND attach the actual image directly to your visual context so you can SEE the screen. Set annotate=true to draw numbered Set-of-Marks boxes over interactive elements with their screen (x, y) coordinates.",
        category: "desktop",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        windowTitle: z.string().optional().describe("Window title substring to capture just that window (works off primary monitor)"),
        monitor: z.number().int().min(0).optional().describe("Optional 0-based monitor index"),
        allMonitors: z.boolean().optional().describe("Capture the entire multi-monitor virtual desktop"),
        annotate: z.boolean().optional().describe("Draw numbered Set-of-Marks boxes over interactive controls (default true when windowTitle is provided)"),
      }),
      execute: async (args, ctx) => {
        const dir = ctx.screenshotsDir ?? path.join(ctx.workspaceRoot, ".glados-screenshots");
        const shouldAnnotate = args.annotate ?? Boolean(args.windowTitle);
        const shot = await takeScreenshot({
          outputDir: dir,
          windowTitle: args.windowTitle,
          monitor: args.monitor,
          allMonitors: args.allMonitors,
          annotate: shouldAnnotate,
          signal: ctx.signal,
        });
        ctx.pendingImages?.push({
          path: shot.filePath,
          mimeType: "image/png",
          label: `Screenshot (${shot.region}, ${shot.width}x${shot.height}, origin=(${shot.originX},${shot.originY}))`,
        });
        const legendText = shot.annotations ? `\nSet-of-Marks legend: ${shot.annotations}` : "";
        return `Screenshot captured and attached to your vision (${shot.width}x${shot.height}, origin=(${shot.originX},${shot.originY}), region=${shot.region}, file=${shot.filePath}).${legendText}`;
      },
    });

    this.register({
      descriptor: {
        name: "desktop_focus_window",
        description: "Bring an open desktop window matching titleSubstring to the foreground.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        titleSubstring: z.string().min(1).describe("Substring of the window title to focus"),
      }),
      summarizeApproval: (args) => `Focus window matching "${args.titleSubstring}"`,
      execute: async (args, ctx) => focusWindow(args.titleSubstring, ctx.signal),
    });

    this.register({
      descriptor: {
        name: "desktop_click",
        description:
          "Move the mouse to screen coordinates (x, y) and perform a left, right, or double click. Always inspect coordinates first via desktop_ui_tree.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        x: z.number().describe("Screen X pixel coordinate"),
        y: z.number().describe("Screen Y pixel coordinate"),
        button: z.enum(["left", "right", "double"]).optional().describe("Click type (default left)"),
      }),
      summarizeApproval: (args) => `Mouse ${args.button ?? "left"} click at (${args.x}, ${args.y})`,
      execute: async (args, ctx) => {
        ctx.emit({
          type: "desktop.highlight",
          x: Math.round(args.x),
          y: Math.round(args.y),
          label: `Click (${args.button ?? "left"})`,
        });
        return clickAt({ x: args.x, y: args.y, button: args.button, signal: ctx.signal });
      },
    });

    this.register({
      descriptor: {
        name: "desktop_type",
        description:
          "Type text into the currently focused field/application (supports Spanish accents/Unicode) and optionally press Enter.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        text: z.string().min(1).describe("Text to type"),
        pressEnter: z.boolean().optional().describe("Press Enter after typing"),
      }),
      summarizeApproval: (args) =>
        `Type "${args.text.slice(0, 60)}"${args.pressEnter ? " + Enter" : ""}`,
      execute: async (args, ctx) =>
        typeText({ text: args.text, pressEnter: args.pressEnter, signal: ctx.signal }),
    });

    this.register({
      descriptor: {
        name: "desktop_hotkey",
        description:
          "Send a keyboard shortcut such as 'ctrl+l', 'ctrl+c', 'alt+tab', 'enter', 'escape', 'f5'.",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        shortcut: z.string().min(1).describe("Hotkey combo like 'ctrl+l' or 'alt+f4'"),
      }),
      summarizeApproval: (args) => `Send keyboard shortcut: ${args.shortcut}`,
      execute: async (args, ctx) => sendHotkey(args.shortcut, ctx.signal),
    });

    this.register({
      descriptor: {
        name: "desktop_scroll",
        description: "Scroll the mouse wheel up (positive delta) or down (negative delta).",
        category: "desktop",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        delta: z.number().describe("Positive to scroll up, negative to scroll down (e.g. -3)"),
        x: z.number().optional().describe("Optional X coordinate to move cursor before scrolling"),
        y: z.number().optional().describe("Optional Y coordinate to move cursor before scrolling"),
      }),
      summarizeApproval: (args) => `Scroll mouse wheel (delta=${args.delta})`,
      execute: async (args, ctx) =>
        scrollWheel({ delta: args.delta, x: args.x, y: args.y, signal: ctx.signal }),
    });

    // ---- Dynamic Skills (agentskills.io SKILL.md) ----

    this.register({
      descriptor: {
        name: "skill_list",
        description:
          "List all installed GLaDOS & workspace SKILL.md skills with name, description, enabled state, and tags.",
        category: "skills",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async () => {
        if (!this.skillsRegistry) return "Skills registry is not configured.";
        const list = this.skillsRegistry.listSummaries();
        if (list.length === 0) return "No skills installed.";
        return JSON.stringify(list, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "skill_read",
        description:
          "Load the full SKILL.md instructions (and list companion files) for an installed skill by name.",
        category: "skills",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(1).describe("Skill slug name (e.g. 'whatsapp-desktop')"),
      }),
      execute: async (args, ctx) => {
        const projectSkill = this.standardsService
          ?.resolve(ctx.workspaceRoot)
          .skills.find((s) => s.name.toLowerCase() === args.name.toLowerCase());
        const skill = projectSkill ?? this.skillsRegistry?.get(args.name);
        if (!skill) {
          const available = [
            ...(this.skillsRegistry?.listSummaries() ?? []),
            ...(this.standardsService?.resolve(ctx.workspaceRoot).snapshot.skills ?? []),
          ]
            .map((s) => s.name)
            .join(", ");
          throw new Error(`Skill "${args.name}" not found. Available: ${available || "none"}`);
        }
        const companionSection =
          skill.companionFiles.length > 0
            ? `\n\nCompanion files in ${skill.dirPath}:\n${skill.companionFiles.map((f) => `- ${f}`).join("\n")}`
            : "";
        return `# Skill: ${skill.name} (${skill.source})\nPath: ${skill.filePath}\nDescription: ${skill.description}\n\n${skill.instructions}${companionSection}`;
      },
    });

    this.register({
      descriptor: {
        name: "skill_save",
        description:
          "Create or update a reusable SKILL.md skill in ~/.glados/skills/<name>/SKILL.md (agentskills.io format).",
        category: "skills",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(1).describe("Short lowercase slug (e.g. 'deploy-prod', 'whatsapp-desktop')"),
        description: z.string().min(1).describe("When and why this skill should be triggered"),
        instructions: z.string().min(1).describe("Full Markdown procedure and verification steps"),
        tags: z.array(z.string()).optional().describe("Optional tags"),
        enabled: z.boolean().optional().describe("Whether skill is enabled (default true)"),
      }),
      summarizeApproval: (args) => `Save SKILL.md "${args.name}": ${args.description.slice(0, 80)}`,
      execute: async (args) => {
        if (!this.skillsRegistry) return "Skills registry is not configured.";
        const saved = this.skillsRegistry.save({
          name: args.name,
          description: args.description,
          instructions: args.instructions,
          tags: args.tags,
          enabled: args.enabled,
        });
        return JSON.stringify(
          {
            saved: true,
            name: saved.name,
            filePath: saved.filePath,
            slashCommand: `/${saved.name}`,
          },
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "skill_search_registry",
        description:
          "Search the public skills.sh Agent Skills Directory for installable community/official skills (returns name, source repo, install count, installSpec, and URL).",
        category: "skills",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(1).describe("Search keywords (preferably in English, e.g. 'react testing', 'playwright', 'pdf')"),
        limit: z.number().int().min(1).max(25).optional().describe("Max results (default 10)"),
      }),
      execute: async (args) => {
        const results = await searchSkillsSh(args.query, args.limit ?? 10);
        if (results.length === 0) {
          return `No skills found on skills.sh for query "${args.query}".`;
        }
        return JSON.stringify(
          {
            query: args.query,
            count: results.length,
            results,
          },
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "skill_install_from_registry",
        description:
          "Download and install a SKILL.md bundle (plus companion files) from skills.sh or GitHub into ~/.glados/skills/. Accepts 'owner/repo@skill-name', 'https://skills.sh/owner/repo/skill-name', or 'npx skills add ...'.",
        category: "skills",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        spec: z
          .string()
          .min(1)
          .describe("Skill reference, e.g. 'vercel-labs/agent-skills@react-best-practices' or 'https://skills.sh/...'"),
      }),
      summarizeApproval: (args) => `Install skill from skills.sh: ${args.spec}`,
      execute: async (args) => {
        if (!this.skillsRegistry) return "Skills registry is not configured.";
        const installed = await this.skillsRegistry.installFromRegistry(args.spec);
        return JSON.stringify(
          {
            installed: true,
            name: installed.skill.name,
            description: installed.skill.description,
            filePath: installed.skill.filePath,
            installedFiles: installed.installedFiles,
            sourceUrl: installed.sourceUrl,
            slashCommand: `/${installed.skill.name}`,
          },
          null,
          2
        );
      },
    });

    // ---- Scheduled Tasks (Cron & Reminders) ----

    this.register({
      descriptor: {
        name: "cron_list",
        description:
          "List all scheduled routines and one-shot reminders with their schedule, nextRunAt, enabled status, and last result.",
        category: "cron",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async () => {
        if (!this.cronScheduler) return "Cron scheduler is not configured.";
        const jobs = this.cronScheduler.listJobs();
        if (jobs.length === 0) return "No scheduled tasks or reminders configured.";
        return JSON.stringify(jobs, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "cron_create",
        description:
          "Create a scheduled routine (5-field cronExpr like '0 9 * * 1-5') or a one-shot reminder (using delayMinutes like 20 or an ISO runAt timestamp). Always runs safely without mutating shell/files unless user enables mutations in the UI.",
        category: "cron",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(1).describe("Short human-friendly title (e.g. 'Briefing mañana', 'Revisar horno')"),
        prompt: z.string().min(1).describe("Instruction GLaDOS will execute when triggered (can use /skill-name)"),
        scheduleType: z.enum(["cron", "once"]).describe("'cron' for recurring or 'once' for one-shot reminder"),
        cronExpr: z.string().optional().describe("5-field cron expression in local time (required if scheduleType='cron')"),
        delayMinutes: z.number().positive().optional().describe("Minutes from now for scheduleType='once' (e.g. 20)"),
        runAt: z.string().optional().describe("ISO-8601 timestamp for scheduleType='once' if not using delayMinutes"),
        agentName: z.string().optional().describe("Agent to run (default 'glados')"),
        speakResult: z.boolean().optional().describe("Speak notification aloud when triggered (default false)"),
        openHud: z.boolean().optional().describe("Pop open the Overlay HUD when triggered (default false)"),
        appendToDaily: z.boolean().optional().describe("Also log result into today's Obsidian Daily Note"),
      }),
      execute: async (args) => {
        if (!this.cronScheduler) return "Cron scheduler is not configured.";
        const created = this.cronScheduler.createJob({
          name: args.name,
          prompt: args.prompt,
          scheduleType: args.scheduleType,
          cronExpr: args.cronExpr,
          delayMinutes: args.delayMinutes,
          runAt: args.runAt,
          agentName: args.agentName,
          allowMutations: false, // Safety policy: LLM-created routines stay read-only + Vault
          speakResult: args.speakResult ?? args.scheduleType === "once",
          openHud: args.openHud ?? false,
          appendToDaily: args.appendToDaily ?? false,
        });
        return JSON.stringify(
          {
            created: true,
            id: created.id,
            name: created.name,
            scheduleType: created.scheduleType,
            cronExpr: created.cronExpr,
            nextRunAt: created.nextRunAt,
            speakResult: created.speakResult,
          },
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "cron_toggle",
        description: "Enable or pause a scheduled task/reminder by its ID or name.",
        category: "cron",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        idOrName: z.string().min(1).describe("Job ID or name"),
        enabled: z.boolean().describe("true to activate, false to pause"),
      }),
      execute: async (args) => {
        if (!this.cronScheduler) return "Cron scheduler is not configured.";
        const job = this.cronScheduler.findJob(args.idOrName);
        if (!job) throw new Error(`Scheduled task not found: "${args.idOrName}"`);
        const updated = this.cronScheduler.toggleJob(job.id, args.enabled);
        return JSON.stringify({
          id: updated.id,
          name: updated.name,
          enabled: updated.enabled,
          nextRunAt: updated.nextRunAt,
        });
      },
    });

    this.register({
      descriptor: {
        name: "cron_delete",
        description: "Delete a scheduled task or reminder by its ID or name.",
        category: "cron",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        idOrName: z.string().min(1).describe("Job ID or name to delete"),
      }),
      execute: async (args) => {
        if (!this.cronScheduler) return "Cron scheduler is not configured.";
        const job = this.cronScheduler.findJob(args.idOrName);
        if (!job) throw new Error(`Scheduled task not found: "${args.idOrName}"`);
        this.cronScheduler.deleteJob(job.id);
        return `Deleted scheduled task "${job.name}" (${job.id}).`;
      },
    });

    // ---- External Channels (Telegram, WhatsApp, Discord, Microsoft Teams) ----

    this.register({
      descriptor: {
        name: "channel_list",
        description:
          "List all configured external messaging channels (telegram, whatsapp, discord, teams), their connection state, account label, defaultNotifyTarget, and allowlisted peers.",
        category: "channels",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async () => {
        if (!this.channelManager) return "External channels manager is not configured.";
        const statuses = this.channelManager.listStatuses().map((s) => ({
          id: s.config.id,
          enabled: s.config.enabled,
          state: s.state,
          accountLabel: s.accountLabel,
          defaultNotifyTarget: s.config.defaultNotifyTarget || null,
          allowedPeers: s.config.allowedPeers,
          whatsappMode: s.config.id === "whatsapp" ? s.config.whatsappMode : undefined,
          supportsVoice: s.config.id === "telegram" || s.config.id === "whatsapp",
          error: s.error,
        }));
        return JSON.stringify({ channels: statuses }, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "channel_send",
        description:
          "Send a direct message (and optional Neural TTS voice note on Telegram/WhatsApp) through a connected external channel without needing UI automation. ALWAYS requires HITL user approval in 'ask' mode.",
        category: "channels",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        channelId: z
          .enum(["telegram", "whatsapp", "discord", "teams"])
          .describe("Connected channel to send through"),
        text: z.string().min(1).describe("Message content to deliver"),
        targetId: z
          .string()
          .optional()
          .describe(
            "Optional recipient ID (Telegram chat_id, WhatsApp phone/JID or 'self' for user's own chat, Discord channelId). Defaults to channel's defaultNotifyTarget or WhatsApp Self-Chat."
          ),
        asVoice: z
          .boolean()
          .optional()
          .describe("Also send a Neural TTS voice note audio clip (supported on Telegram and WhatsApp)"),
      }),
      summarizeApproval: (args) => {
        const dest = args.targetId?.trim() || "destino por defecto / Auto-chat";
        const preview = args.text.trim().slice(0, 90);
        const suffix = args.text.trim().length > 90 ? "…" : "";
        return `Enviar por ${args.channelId} a ${dest}${args.asVoice ? " (con audio)" : ""}: "${preview}${suffix}"`;
      },
      execute: async (args) => {
        if (!this.channelManager) throw new Error("External channels manager is not configured.");
        const res = await this.channelManager.sendMessageFromTool({
          channelId: args.channelId,
          targetId: args.targetId,
          text: args.text,
          asVoice: args.asVoice,
        });
        return JSON.stringify(res, null, 2);
      },
    });

    // ---- Living Brain: Memory Consolidation ----

    this.register({
      descriptor: {
        name: "vault_consolidate",
        description:
          "Analyze recent conversations and automatically distill durable facts, preferences, people, projects, and decisions into organized Vault Markdown notes with [[wikilinks]].",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        hours: z
          .number()
          .min(1)
          .max(168)
          .optional()
          .describe("Optional lookback window in hours (defaults to all messages since last consolidation)"),
        force: z
          .boolean()
          .optional()
          .describe("Re-analyze the last 48 hours even if already consolidated"),
      }),
      execute: async (args) => {
        if (!this.memoryConsolidator) return "Memory consolidator is not configured.";
        const res = await this.memoryConsolidator.consolidate({
          hours: args.hours,
          force: args.force,
        });
        return JSON.stringify(
          {
            skipped: res.skipped,
            sessionsAnalyzed: res.sessionsAnalyzed,
            messagesAnalyzed: res.messagesAnalyzed,
            notesTouched: res.notesTouched,
            summary: res.summary,
          },
          null,
          2
        );
      },
    });

    // ---- Session Transcript Recall (Lossless Compaction Archives) ----

    this.register({
      descriptor: {
        name: "session_read_transcript",
        description:
          "Read lines from the archived full Markdown transcript of a compacted conversation so no exact detail is ever lost.",
        category: "session",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        transcriptPath: z
          .string()
          .optional()
          .describe("Path to the archived transcript file (defaults to the current session's latest archive)"),
        offset: z.number().int().min(1).optional().describe("1-based start line (default 1)"),
        limit: z.number().int().min(1).max(500).optional().describe("Max lines to return (default 180)"),
      }),
      execute: async (args, ctx) => {
        if (!this.sessionCompactor) return "Session compactor is not configured.";
        const res = this.sessionCompactor.readTranscript({
          transcriptPath: args.transcriptPath,
          sessionId: ctx.sessionId,
          offset: args.offset,
          limit: args.limit,
        });
        return `Transcript: ${path.basename(res.filePath)} (total ${res.totalLines} lines)\n${res.content}`;
      },
    });

    this.register({
      descriptor: {
        name: "session_search_transcript",
        description:
          "Search for a keyword or regex inside the archived full transcript of a compacted conversation to recover exact past quotes, code, or decisions.",
        category: "session",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(1).describe("Keyword or regex to search inside the archived transcript"),
        transcriptPath: z
          .string()
          .optional()
          .describe("Optional transcript path (defaults to current session's latest archive)"),
        maxMatches: z.number().int().min(1).max(100).optional().describe("Max matches (default 30)"),
      }),
      execute: async (args, ctx) => {
        if (!this.sessionCompactor) return "Session compactor is not configured.";
        const res = this.sessionCompactor.searchTranscript({
          transcriptPath: args.transcriptPath,
          sessionId: ctx.sessionId,
          query: args.query,
          maxMatches: args.maxMatches,
        });
        if (res.matches.length === 0) {
          return `No matches for "${args.query}" in ${path.basename(res.filePath)}.`;
        }
        return `Matches in ${path.basename(res.filePath)} (${res.matches.length}):\n${res.matches.join("\n")}`;
      },
    });

    // ---- Safe Read-Only Git Project Tools ----

    const runGitReadOnly = async (gitArgs: string[], cwd: string): Promise<string> => {
      try {
        const { stdout, stderr } = await execFileAsync("git", gitArgs, {
          cwd,
          windowsHide: true,
          timeout: 12_000,
          maxBuffer: 2 * 1024 * 1024,
        });
        return (stdout || stderr || "(sin salida)").trim();
      } catch (err) {
        const e = err as { stderr?: string; message?: string };
        throw new Error(e.stderr?.trim() || e.message || "Error ejecutando git");
      }
    };

    this.register({
      descriptor: {
        name: "git_status",
        description:
          "Inspect the current Git branch, ahead/behind state, and modified/staged/untracked files in the active project workspace.",
        category: "git",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        cwd: z.string().optional().describe("Optional subfolder inside the active project"),
      }),
      execute: async (args, ctx) => {
        const dir = args.cwd ? resolveWorkspacePath(ctx.workspaceRoot, args.cwd) : ctx.workspaceRoot;
        return runGitReadOnly(["status", "--short", "--branch"], dir);
      },
    });

    this.register({
      descriptor: {
        name: "git_diff",
        description:
          "Show unified Git diff of working tree changes (or staged changes with staged=true) in the active project workspace.",
        category: "git",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        staged: z.boolean().optional().describe("Show staged diff (--staged)"),
        filePath: z.string().optional().describe("Optional relative file path to limit diff"),
      }),
      execute: async (args, ctx) => {
        const gitArgs = ["diff"];
        if (args.staged) gitArgs.push("--staged");
        if (args.filePath?.trim()) gitArgs.push("--", args.filePath.trim());
        const out = await runGitReadOnly(gitArgs, ctx.workspaceRoot);
        return out || "(Sin cambios en git diff)";
      },
    });

    this.register({
      descriptor: {
        name: "git_log",
        description: "Show recent Git commits in the active project workspace.",
        category: "git",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        limit: z.number().int().min(1).max(50).optional().describe("Max commits to show (default 15)"),
      }),
      execute: async (args, ctx) => {
        const limit = args.limit ?? 15;
        return runGitReadOnly(
          ["log", `-n${limit}`, "--pretty=format:%h %ad %an — %s", "--date=short"],
          ctx.workspaceRoot
        );
      },
    });

    // ---- Versioned Artifacts / Live Canvas (Phase 13) ----

    this.register({
      descriptor: {
        name: "artifact_create",
        description:
          "Create a rich interactive Artifact in GLaDOS Live Canvas (side panel): self-contained HTML/CSS/JS widgets, Mermaid diagrams, SVG graphics, Markdown reports, code modules, CSV tables, or JSON datasets. Persisted with version history (v1, v2, ...).",
        category: "artifacts",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        title: z.string().min(1).max(160).describe("Clear title displayed in the Live Canvas header"),
        type: ArtifactTypeSchema.describe("Artifact renderer type: html, mermaid, svg, markdown, code, csv, or json"),
        content: z.string().min(1).describe("Full content of the artifact"),
        language: z.string().optional().describe("Optional programming language when type is 'code' (e.g. typescript, python, sql)"),
        summary: z.string().optional().describe("Optional short note describing this version"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for artifacts.");
        }
        const session = this.database.getSession(ctx.sessionId);
        const artifact = this.database.createArtifact({
          sessionId: ctx.sessionId,
          projectId: session?.projectId ?? null,
          title: args.title,
          type: args.type,
          language: args.language ?? null,
          content: args.content,
          summary: args.summary ?? "Versión inicial",
          author: "assistant",
        });
        ctx.readArtifactVersions?.set(artifact.id, artifact.version);
        ctx.emit({
          type: "chat.artifact",
          sessionId: ctx.sessionId,
          action: "created",
          artifact,
        });
        return JSON.stringify({
          artifactId: artifact.id,
          version: artifact.version,
          title: artifact.title,
          type: artifact.type,
          note: "Artifact rendered live in the user's Canvas side panel.",
        });
      },
    });

    this.register({
      descriptor: {
        name: "artifact_update",
        description:
          "Update an existing Artifact in GLaDOS Live Canvas, creating a new version (v2, v3, ...) while preserving previous versions.",
        category: "artifacts",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        artifactId: z.string().min(1).describe("ID of the existing artifact (from artifact_create or artifact_list)"),
        content: z.string().min(1).describe("Complete updated content for the new version"),
        title: z.string().optional().describe("Optional updated title"),
        type: ArtifactTypeSchema.optional().describe("Optional updated type"),
        language: z.string().optional().describe("Optional programming language"),
        summary: z.string().optional().describe("Short description of what changed in this version"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for artifacts.");
        }
        const existing = this.database.getArtifact(args.artifactId);
        if (!existing) {
          throw new Error(`Artifact not found: ${args.artifactId}`);
        }
        // Co-editing conflict guard: never silently overwrite manual user edits!
        if (
          existing.lastEditedBy === "user" &&
          ctx.readArtifactVersions?.get(existing.id) !== existing.version
        ) {
          throw new Error(
            `Co-editing conflict guard: the user manually edited artifact "${existing.title}" to v${existing.version}. Call artifact_read({ artifactId: "${existing.id}" }) first to inspect their changes, merge them carefully, and then call artifact_update so you do not overwrite their work.`
          );
        }
        const artifact = this.database.updateArtifact(args.artifactId, {
          title: args.title,
          type: args.type,
          language: args.language,
          content: args.content,
          summary: args.summary,
          author: "assistant",
        });
        ctx.readArtifactVersions?.set(artifact.id, artifact.version);
        ctx.emit({
          type: "chat.artifact",
          sessionId: ctx.sessionId,
          action: "updated",
          artifact,
        });
        return JSON.stringify({
          artifactId: artifact.id,
          version: artifact.version,
          title: artifact.title,
          type: artifact.type,
          note: `Artifact updated to v${artifact.version} in Live Canvas.`,
        });
      },
    });

    this.register({
      descriptor: {
        name: "artifact_list",
        description:
          "List all Artifacts created in the current chat session with their IDs, types, titles, current version numbers, and whether the user edited them manually.",
        category: "artifacts",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async (_args, ctx) => {
        if (!this.database) return "No artifacts store available.";
        const list = this.database.listArtifacts(ctx.sessionId);
        if (list.length === 0) return "No artifacts exist in this session yet.";
        return list
          .map(
            (a) =>
              `- ${a.id} | v${a.version} (${a.lastEditedBy === "user" ? "editado por usuario" : "GLaDOS"}) | [${a.type}] ${a.title} (updated ${a.updatedAt})`
          )
          .join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "artifact_read",
        description:
          "Read the full content and metadata of an existing Artifact (latest version by default, or a specific version number) so you can inspect user edits, refine it, or embed it into files or Markdown.",
        category: "artifacts",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        artifactId: z.string().min(1).describe("Artifact ID (from artifact_list or artifact_create)"),
        version: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Optional specific version number to read (defaults to latest version)"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for artifacts.");
        }
        const artifact = this.database.getArtifact(args.artifactId);
        if (!artifact) {
          throw new Error(`Artifact not found: ${args.artifactId}`);
        }
        if (args.version !== undefined && args.version !== artifact.version) {
          const versions = this.database.listArtifactVersions(artifact.id);
          const match = versions.find((v) => v.version === args.version);
          if (!match) {
            throw new Error(
              `Version v${args.version} not found for artifact ${artifact.id} (available: ${versions.map((v) => `v${v.version}`).join(", ")})`
            );
          }
          return [
            `Artifact: ${match.title} (${artifact.id})`,
            `Type: ${artifact.type}${match.language ? ` (${match.language})` : ""} | Version: v${match.version} by ${match.author} (latest: v${artifact.version})`,
            "",
            match.content,
          ].join("\n");
        }
        ctx.readArtifactVersions?.set(artifact.id, artifact.version);
        return [
          `Artifact: ${artifact.title} (${artifact.id})`,
          `Type: ${artifact.type}${artifact.language ? ` (${artifact.language})` : ""} | Version: v${artifact.version} | Last edited by: ${artifact.lastEditedBy}`,
          "",
          artifact.content,
        ].join("\n");
      },
    });

    // ---- Interactive Plan Mode, Live Checklist & Review Comments (Phase 18) ----

    this.register({
      descriptor: {
        name: "plan_enter",
        description:
          "Activate interactive Plan Mode (strict read-only planning phase) on the current chat session. Call this whenever the user asks to plan a feature, refactor, architecture, or complex task before editing anything.",
        category: "plan",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        reason: z
          .string()
          .optional()
          .describe("Short explanation of what you are going to plan (shown in the UI)"),
      }),
      execute: async (args, ctx) => {
        ctx.planMode = true;
        if (ctx.setPlanMode) {
          ctx.setPlanMode(true, args.reason);
        } else if (this.database) {
          this.database.updateSession(ctx.sessionId, { planMode: true });
          ctx.emit({
            type: "chat.plan_mode",
            sessionId: ctx.sessionId,
            enabled: true,
            reason: args.reason,
          });
        }
        return JSON.stringify({
          planMode: true,
          reason: args.reason ?? "Modo Plan activado",
          note: "Plan Mode is now ACTIVE (strict read-only). Explore the codebase/context with read-only tools and call plan_create when ready to present the structured plan to the user.",
        });
      },
    });

    this.register({
      descriptor: {
        name: "plan_create",
        description:
          "Create a structured, versioned implementation plan with an interactive checklist of steps and detailed Markdown documentation (supports Mermaid diagrams and GitHub callouts). Opens automatically in the user's Plan review side panel.",
        category: "plan",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        title: z.string().min(1).max(180).describe("Clear title for the plan"),
        summary: z.string().optional().describe("Short executive summary (1-2 sentences)"),
        content: z
          .string()
          .min(1)
          .describe("Detailed Markdown plan: architecture, files to change, risks, verification steps (supports Mermaid & callouts)"),
        steps: z
          .array(
            z.object({
              id: z.string().optional().describe("Optional short stable ID like 'step-1'"),
              title: z.string().min(1).describe("Concise actionable step title"),
              description: z.string().optional().describe("Optional detail on files or approach for this step"),
              status: PlanStepStatusSchema.optional().describe("Defaults to 'pending'"),
            })
          )
          .min(1)
          .describe("Ordered checklist of executable steps"),
        note: z.string().optional().describe("Version note"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for plans.");
        }
        const session = this.database.getSession(ctx.sessionId);
        const plan = this.database.createPlan({
          sessionId: ctx.sessionId,
          projectId: session?.projectId ?? null,
          title: args.title,
          summary: args.summary ?? "",
          content: args.content,
          steps: args.steps,
          status: "review",
          author: "assistant",
          note: args.note ?? "Versión inicial del plan",
        });
        ctx.readPlanVersions?.set(plan.id, plan.version);
        ctx.emit({
          type: "chat.plan",
          sessionId: ctx.sessionId,
          action: "created",
          plan,
        });
        return JSON.stringify({
          planId: plan.id,
          version: plan.version,
          title: plan.title,
          status: plan.status,
          steps: plan.steps.map((s) => ({ id: s.id, title: s.title, status: s.status })),
          note: "Plan created and opened in the user's Plan panel for review and inline comments. Wait for user approval before executing mutations.",
        });
      },
    });

    this.register({
      descriptor: {
        name: "plan_update",
        description:
          "Update an existing session plan (creating v2, v3, ...) to incorporate user inline review comments or refinements. Always call plan_read first if the user edited the plan manually.",
        category: "plan",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        planId: z.string().optional().describe("Plan ID (defaults to the latest plan in this session)"),
        title: z.string().min(1).max(180).optional(),
        summary: z.string().optional(),
        content: z.string().optional().describe("Full updated Markdown plan"),
        steps: z
          .array(
            z.object({
              id: z.string().optional(),
              title: z.string().min(1),
              description: z.string().optional(),
              status: PlanStepStatusSchema.optional(),
              note: z.string().optional(),
            })
          )
          .optional()
          .describe("Updated checklist of steps"),
        note: z.string().optional().describe("Short description of what changed in this revision"),
        resolveComments: z
          .boolean()
          .optional()
          .describe("Set true after addressing the user's pending inline review comments"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for plans.");
        }
        const existing = args.planId
          ? this.database.getPlan(args.planId)
          : this.database.getLatestSessionPlan(ctx.sessionId);
        if (!existing) {
          throw new Error("No existing plan found in this session. Use plan_create first.");
        }
        if (
          existing.lastEditedBy === "user" &&
          ctx.readPlanVersions?.get(existing.id) !== existing.version
        ) {
          throw new Error(
            `Co-editing guard: the user manually edited plan "${existing.title}" to v${existing.version}. Call plan_read({ planId: "${existing.id}" }) first to preserve their edits before calling plan_update.`
          );
        }
        const plan = this.database.updatePlan(existing.id, {
          title: args.title,
          summary: args.summary,
          content: args.content,
          steps: args.steps,
          author: "assistant",
          note: args.note,
          resolveComments: args.resolveComments,
        });
        ctx.readPlanVersions?.set(plan.id, plan.version);
        ctx.emit({
          type: "chat.plan",
          sessionId: ctx.sessionId,
          action: "updated",
          plan,
        });
        return JSON.stringify({
          planId: plan.id,
          version: plan.version,
          title: plan.title,
          status: plan.status,
          steps: plan.steps.map((s) => ({ id: s.id, title: s.title, status: s.status })),
          note: `Plan updated to v${plan.version} in the Plan review panel.`,
        });
      },
    });

    this.register({
      descriptor: {
        name: "plan_read",
        description:
          "Read the active plan for this session, including its full Markdown content, step IDs/statuses, version history metadata, and any unresolved inline review comments left by the user.",
        category: "plan",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        planId: z.string().optional().describe("Optional plan ID (defaults to latest plan in this session)"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for plans.");
        }
        const plan = args.planId
          ? this.database.getPlan(args.planId)
          : this.database.getLatestSessionPlan(ctx.sessionId);
        if (!plan) return "No plan exists in this session yet.";
        ctx.readPlanVersions?.set(plan.id, plan.version);

        const openComments = plan.comments.filter((c) => !c.resolved);
        const lines = [
          `Plan: ${plan.title} (${plan.id})`,
          `Version: v${plan.version} | Status: ${plan.status} | Last edited by: ${plan.lastEditedBy}`,
          ...(plan.summary ? [`Summary: ${plan.summary}`] : []),
          "",
          "## Checklist Steps",
          ...plan.steps.map(
            (s, idx) =>
              `${idx + 1}. [${s.status}] (${s.id}) ${s.title}${s.description ? ` — ${s.description}` : ""}${s.note ? ` [nota: ${s.note}]` : ""}`
          ),
        ];

        if (openComments.length > 0) {
          lines.push(
            "",
            `## Unresolved User Review Comments (${openComments.length})`,
            ...openComments.map(
              (c, idx) =>
                `#${idx + 1}${c.stepId ? ` [step ${c.stepId}]` : ""}${c.quotedText ? ` sobre "${c.quotedText}"` : ""}: ${c.comment}`
            )
          );
        }

        lines.push("", "## Full Plan Markdown", plan.content);
        return lines.join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "plan_update_step",
        description:
          "Update the live checklist status of one or more steps in the active plan during execution (pending, in_progress, done, skipped, failed). Updates the user's live progress bar and Plan panel immediately.",
        category: "plan",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        planId: z.string().optional().describe("Optional plan ID (defaults to latest plan in this session)"),
        updates: z
          .array(
            z.object({
              stepId: z.string().min(1).describe("Step ID from the plan (e.g. 'step-1')"),
              status: PlanStepStatusSchema,
              note: z.string().optional().describe("Optional concise progress note"),
            })
          )
          .min(1)
          .describe("One or more step status updates"),
      }),
      execute: async (args, ctx) => {
        if (!this.database) {
          throw new Error("Database not attached to ToolCatalog for plans.");
        }
        const target = args.planId
          ? this.database.getPlan(args.planId)
          : this.database.getLatestSessionPlan(ctx.sessionId);
        if (!target) {
          throw new Error("No active plan found in this session.");
        }
        let updatedPlan = target;
        for (const u of args.updates) {
          updatedPlan = this.database.updatePlanStep(updatedPlan.id, u.stepId, u.status, u.note);
        }
        ctx.emit({
          type: "chat.plan",
          sessionId: ctx.sessionId,
          action: "step_updated",
          plan: updatedPlan,
        });
        const doneCount = updatedPlan.steps.filter((s) => s.status === "done").length;
        return JSON.stringify({
          planId: updatedPlan.id,
          planStatus: updatedPlan.status,
          progress: `${doneCount}/${updatedPlan.steps.length}`,
          steps: updatedPlan.steps.map((s) => ({ id: s.id, title: s.title, status: s.status })),
        });
      },
    });

    // ---- Code Intelligence & Deterministic Code Graph (Phase 20 — Read-Only) ----

    this.register({
      descriptor: {
        name: "code_graph_overview",
        description:
          "Build or read the cached deterministic Code Graph of the active project/workspace (languages, modules/communities, critical hub files, and cross-module dependencies). Use this FIRST to orient yourself in a codebase without reading dozens of files.",
        category: "code",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        forceRefresh: z.boolean().optional().describe("Force full re-parse ignoring mtime cache"),
      }),
      execute: async (args, ctx) => {
        if (!this.codeGraphService) {
          throw new Error("CodeGraphService not initialized.");
        }
        const graph = this.codeGraphService.buildGraph(ctx.workspaceRoot, {
          forceRefresh: args.forceRefresh,
          view: "files",
        });
        const ov = graph.overview;
        const langLine = Object.entries(ov.languages)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => `${k}: ${v}`)
          .join(", ");
        const lines = [
          `# Code Graph Overview (${ov.rootPath})`,
          `Files: ${ov.fileCount} | Symbols: ${ov.symbolCount} | File edges: ${ov.edgeCount}`,
          `Languages: ${langLine || "none"}`,
          "",
          "## Modules / Communities" +
            (ov.communities.length > 15 ? ` (showing top 15 of ${ov.communities.length})` : ""),
          ...ov.communities
            .slice(0, 15)
            .map((c) => `- ${c.label} (${c.fileCount} files, ${c.symbolCount} symbols)`),
          "",
          "## Top Architectural Hubs (most imported/connected)",
          ...ov.hubs
            .slice(0, 10)
            .map((h) => `- ${h.filePath} [in:${h.inDegree} out:${h.outDegree}] (${h.language})`),
        ];
        return lines.join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "code_symbols",
        description:
          "Search symbol definitions (classes, interfaces, types, enums, functions, methods, constructors, SQL/Prisma tables) across the project with exact file paths, line ranges/lengths, full typed parameter/return signatures, total match counts, and pagination.",
        category: "code",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().default("").describe("Symbol name, signature, or file substring to match"),
        kind: z
          .enum([
            "file",
            "class",
            "interface",
            "type",
            "enum",
            "function",
            "method",
            "const",
            "table",
            "schema",
            "doc",
            "config",
          ])
          .optional(),
        file: z
          .string()
          .optional()
          .describe("Optional file path substring filter (e.g. 'src/db/database.ts' or 'engine/')"),
        exportedOnly: z
          .boolean()
          .optional()
          .describe("If true, return only exported/public symbols"),
        limit: z.number().int().min(1).max(100).optional().describe("Max symbols per page (default 35)"),
        offset: z.number().int().min(0).optional().describe("Pagination offset (default 0)"),
      }),
      execute: async (args, ctx) => {
        if (!this.codeGraphService) {
          throw new Error("CodeGraphService not initialized.");
        }
        const res = this.codeGraphService.findSymbolsDetailed(ctx.workspaceRoot, {
          query: args.query ?? "",
          kind: args.kind,
          file: args.file,
          exportedOnly: args.exportedOnly,
          limit: args.limit ?? 35,
          offset: args.offset ?? 0,
        });
        if (res.totalMatches === 0) {
          return `0 matching symbols (total: 0) for query="${args.query ?? ""}"${args.kind ? ` kind=${args.kind}` : ""}${args.file ? ` file="${args.file}"` : ""}.`;
        }
        const startIdx = res.offset + 1;
        const endIdx = res.offset + res.symbols.length;
        const remaining = Math.max(0, res.totalMatches - endIdx);
        const header = res.hasMore
          ? `Showing ${startIdx}-${endIdx} of ${res.totalMatches} matching symbol(s) (${remaining} more — pass offset=${endIdx} or refine query/file/kind):`
          : res.offset > 0
            ? `Showing ${startIdx}-${endIdx} of ${res.totalMatches} matching symbol(s) (end of results):`
            : `Showing all ${res.totalMatches} matching symbol(s) (total: ${res.totalMatches}):`;
        const rows = res.symbols.map((s) => {
          const span = Math.max(1, s.endLine - s.line + 1);
          return `- [${s.kind}] ${s.name} — ${s.filePath}:${s.line}-${s.endLine} (${span}L)${s.exported ? " (export)" : ""}${s.signature ? ` | ${s.signature}` : ""}`;
        });
        return [header, ...rows].join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "code_impact",
        description:
          "Analyze blast radius and references for a file or symbol (who imports, calls, extends, implements, or references it within 1-3 hops, with every edge explained). Optionally pass `toTarget` to find the shortest dependency path between two files/symbols.",
        category: "code",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        target: z.string().min(1).describe("File path (e.g. src/db/database.ts) or symbol name (e.g. ReactEngine)"),
        toTarget: z
          .string()
          .optional()
          .describe("Optional second target to compute the shortest path connecting target and toTarget"),
        hops: z.number().int().min(1).max(3).optional().describe("Max traversal depth (default 2)"),
      }),
      execute: async (args, ctx) => {
        if (!this.codeGraphService) {
          throw new Error("CodeGraphService not initialized.");
        }
        if (args.toTarget?.trim()) {
          const found = this.codeGraphService.findShortestPath(
            ctx.workspaceRoot,
            args.target,
            args.toTarget
          );
          if (!found) {
            return `No dependency path found between "${args.target}" and "${args.toTarget}".`;
          }
          const lines = [
            `Shortest path (${found.edges.length} hop(s)):`,
            ...found.nodes.map((n, i) => {
              const edge = found.edges[i];
              const base = `${i + 1}. [${n.kind}] ${n.name} (${n.filePath}:${n.line})`;
              return edge ? `${base}\n   ↳ [${edge.kind}] ${edge.explanation}` : base;
            }),
          ];
          return lines.join("\n");
        }

        const impact = this.codeGraphService.getImpact(
          ctx.workspaceRoot,
          args.target,
          args.hops ?? 2
        );
        if (!impact) {
          return `Target "${args.target}" not found in the Code Graph.`;
        }
        const lines = [
          `# Impact & References: ${impact.target.name} (${impact.target.filePath}:${impact.target.line})`,
          `Blast radius: ${impact.affectedFiles.length} file(s) | Incoming dependents: ${impact.incoming.length} | Outgoing deps: ${impact.outgoing.length}`,
          "",
          `## Incoming (who depends on this target)${impact.incoming.length > 25 ? ` — showing 25 of ${impact.incoming.length}` : ""}`,
          ...(impact.incoming.length === 0
            ? ["- (none)"]
            : impact.incoming
                .slice(0, 25)
                .map(
                  (x) =>
                    `- [hop ${x.hops} · ${x.edge.kind}] ${x.node.filePath}:${x.node.line} (${x.node.name}) — ${x.edge.explanation}`
                )),
          "",
          `## Outgoing (what this target depends on)${impact.outgoing.length > 20 ? ` — showing 20 of ${impact.outgoing.length}` : ""}`,
          ...(impact.outgoing.length === 0
            ? ["- (none)"]
            : impact.outgoing
                .slice(0, 20)
                .map(
                  (x) =>
                    `- [hop ${x.hops} · ${x.edge.kind}] ${x.node.filePath}:${x.node.line} (${x.node.name}) — ${x.edge.explanation}`
                )),
        ];
        return lines.join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "code_diagnostics",
        description:
          "Run deterministic compiler/type diagnostics (TypeScript `tsc --noEmit`) across the project or a subfolder and return structured file/line/code errors.",
        category: "code",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        subdir: z.string().optional().describe("Optional subfolder relative to workspace root"),
      }),
      execute: async (args, ctx) => {
        const res = await runCodeDiagnostics(ctx.workspaceRoot, args.subdir);
        if (res.diagnostics.length === 0) {
          return res.note
            ? `Diagnostics (${res.runner}): ${res.note}`
            : `0 errors found (${res.runner}, checked: ${res.checkedConfigs.join(", ")}).`;
        }
        return [
          `Found ${res.diagnostics.length} diagnostic(s) via ${res.runner}:`,
          ...res.diagnostics.map(
            (d) => `- ${d.filePath}:${d.line}:${d.column} [${d.severity}${d.code ? ` ${d.code}` : ""}] ${d.message}`
          ),
        ].join("\n");
      },
    });

    // ---- Pro Code-Editing Tools (Phase 20 — Atomic, AST-aware, HITL + Rewind) ----

    this.register({
      descriptor: {
        name: "fs_multi_edit",
        description:
          "Apply multiple exact search-and-replace edits to a single file atomically in one call (Claude Code MultiEdit pattern). Validates every edit before writing, requires prior fs_read, and records a single Rewind checkpoint.",
        category: "filesystem",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("File path to edit"),
        edits: z
          .array(
            z.object({
              oldString: z.string().min(1),
              newString: z.string(),
              replaceAll: z.boolean().optional(),
            })
          )
          .min(1)
          .max(50),
      }),
      summarizeApproval: (args) => `Multi-edit ${args.path} (${args.edits.length} changes)`,
      execute: async (args, ctx) => {
        const target = resolveWorkspacePath(ctx.workspaceRoot, args.path);
        if (!fs.existsSync(target)) {
          throw new Error(`File not found: ${target}`);
        }
        const readRec = ctx.readFiles.get(target);
        if (!readRec) {
          throw new Error(`Read-before-write guard: call fs_read on "${target}" before fs_multi_edit.`);
        }
        const stat = fs.statSync(target);
        if (Math.abs(stat.mtimeMs - readRec.mtimeMs) > 5) {
          throw new Error(
            `File "${target}" changed on disk since your last fs_read. Read it again first.`
          );
        }

        const original = fs.readFileSync(target, "utf8");
        let working = original;
        let totalReplacements = 0;

        for (let i = 0; i < args.edits.length; i++) {
          const edit = args.edits[i]!;
          const count = working.split(edit.oldString).length - 1;
          if (count === 0) {
            throw new Error(
              `Edit #${i + 1} failed: oldString not found in ${target}. No changes were written.`
            );
          }
          if (count > 1 && !edit.replaceAll) {
            throw new Error(
              `Edit #${i + 1} failed: oldString matched ${count} times (provide more context or set replaceAll=true). No changes were written.`
            );
          }
          working = edit.replaceAll
            ? working.split(edit.oldString).join(edit.newString)
            : working.replace(edit.oldString, edit.newString);
          totalReplacements += edit.replaceAll ? count : 1;
        }

        fs.writeFileSync(target, working, "utf8");
        ctx.recordFileCheckpoint?.({
          toolName: "fs_multi_edit",
          filePath: target,
          existedBefore: true,
          beforeContent: original,
          afterContent: working,
        });
        const newStat = fs.statSync(target);
        ctx.readFiles.set(target, { mtimeMs: newStat.mtimeMs, readAt: Date.now() });
        return `Atomically applied ${args.edits.length} edit(s) (${totalReplacements} replacement(s)) to ${target}.`;
      },
    });

    this.register({
      descriptor: {
        name: "fs_apply_patch",
        description:
          "Apply an atomic multi-file unified diff patch (`--- a/path`, `+++ b/path`, `@@ ... @@`). Validates all hunks in memory first (zero partial writes on conflict) and records per-file Rewind checkpoints.",
        category: "filesystem",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        patch: z.string().min(10).describe("Standard unified diff patch text"),
      }),
      summarizeApproval: (args) => {
        const fileCount = (args.patch.match(/^\+\+\+\s+/gm) ?? []).length;
        return `Apply unified diff patch (${fileCount || 1} file(s))`;
      },
      execute: async (args, ctx) => {
        const applied = applyUnifiedPatchAtomic(ctx.workspaceRoot, args.patch);
        for (const item of applied) {
          ctx.recordFileCheckpoint?.({
            toolName: "fs_apply_patch",
            filePath: item.absolutePath,
            existedBefore: item.existedBefore,
            beforeContent: item.beforeContent,
            afterContent: item.afterContent,
          });
          if (item.action !== "deleted" && fs.existsSync(item.absolutePath)) {
            const st = fs.statSync(item.absolutePath);
            ctx.readFiles.set(item.absolutePath, { mtimeMs: st.mtimeMs, readAt: Date.now() });
          } else {
            ctx.readFiles.delete(item.absolutePath);
          }
        }
        return [
          `Patch applied atomically to ${applied.length} file(s):`,
          ...applied.map((a) => `- [${a.action}] ${a.relativePath}`),
        ].join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "code_edit_symbol",
        description:
          "AST-aware surgical edit of a TypeScript/JavaScript symbol by name (`function`, `class`, `interface`, `type`, `enum`, `const`, or `ClassName.methodName`). Supports `replace`, `insert_before`, or `insert_after` without fragile whitespace matching. Requires prior fs_read.",
        category: "code",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        path: z.string().min(1).describe("Path to the .ts/.tsx/.js/.jsx file"),
        symbolName: z.string().min(1).describe("Exact symbol name, e.g. 'calculateTotal' or 'UserService.login'"),
        action: z.enum(["replace", "insert_before", "insert_after"]).default("replace"),
        newCode: z.string().min(1).describe("New TypeScript/JavaScript code for the symbol or insertion"),
      }),
      summarizeApproval: (args) => `${args.action} symbol ${args.symbolName} in ${args.path}`,
      execute: async (args, ctx) => {
        const target = resolveWorkspacePath(ctx.workspaceRoot, args.path);
        if (!fs.existsSync(target)) {
          throw new Error(`File not found: ${target}`);
        }
        const readRec = ctx.readFiles.get(target);
        if (!readRec) {
          throw new Error(`Read-before-write guard: call fs_read on "${target}" before code_edit_symbol.`);
        }
        const stat = fs.statSync(target);
        if (Math.abs(stat.mtimeMs - readRec.mtimeMs) > 5) {
          throw new Error(
            `File "${target}" changed on disk since your last fs_read. Read it again first.`
          );
        }

        const original = fs.readFileSync(target, "utf8");
        const edited = editTypeScriptSymbol({
          filePath: target,
          content: original,
          symbolName: args.symbolName,
          action: args.action ?? "replace",
          newCode: args.newCode,
        });

        fs.writeFileSync(target, edited.updatedContent, "utf8");
        ctx.recordFileCheckpoint?.({
          toolName: "code_edit_symbol",
          filePath: target,
          existedBefore: true,
          beforeContent: original,
          afterContent: edited.updatedContent,
        });
        const newStat = fs.statSync(target);
        ctx.readFiles.set(target, { mtimeMs: newStat.mtimeMs, readAt: Date.now() });
        return `AST ${args.action} succeeded on ${edited.kind} "${edited.symbolName}" (${target}:${edited.startLine}-${edited.endLine}).`;
      },
    });

    this.register({
      descriptor: {
        name: "fs_move",
        description:
          "Move or rename a file within the workspace safely, recording Rewind checkpoints so the move can be undone.",
        category: "filesystem",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      parameters: z.object({
        fromPath: z.string().min(1),
        toPath: z.string().min(1),
      }),
      summarizeApproval: (args) => `Move ${args.fromPath} -> ${args.toPath}`,
      execute: async (args, ctx) => {
        const src = resolveWorkspacePath(ctx.workspaceRoot, args.fromPath);
        const dst = resolveWorkspacePath(ctx.workspaceRoot, args.toPath);
        const root = path.resolve(ctx.workspaceRoot);
        for (const p of [src, dst]) {
          const rel = path.relative(root, p);
          if (rel.startsWith("..") || path.isAbsolute(rel) || rel === "" || rel.split(/[\\/]/)[0] === ".git") {
            throw new Error(`Unsafe path outside workspace or targeting .git: ${p}`);
          }
        }
        if (!fs.existsSync(src)) {
          throw new Error(`Source path not found: ${src}`);
        }
        if (fs.existsSync(dst) && src.toLowerCase() !== dst.toLowerCase()) {
          throw new Error(`Destination already exists: ${dst}`);
        }

        const isFile = fs.statSync(src).isFile();
        const content = isFile ? fs.readFileSync(src, "utf8") : null;
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(src, dst);

        if (isFile) {
          ctx.recordFileCheckpoint?.({
            toolName: "fs_move",
            filePath: src,
            existedBefore: true,
            beforeContent: content,
            afterContent: null,
          });
          ctx.recordFileCheckpoint?.({
            toolName: "fs_move",
            filePath: dst,
            existedBefore: false,
            beforeContent: null,
            afterContent: content,
          });
          ctx.readFiles.delete(src);
          const newStat = fs.statSync(dst);
          ctx.readFiles.set(dst, { mtimeMs: newStat.mtimeMs, readAt: Date.now() });
        }
        return `Moved ${src} -> ${dst}.`;
      },
    });

    this.register({
      descriptor: {
        name: "fs_delete",
        description:
          "Safely delete a file inside the workspace (blocks .git and workspace root) with HITL approval and Rewind checkpoint so it can be restored if needed.",
        category: "filesystem",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      parameters: z.object({
        path: z.string().min(1).describe("Workspace-relative or absolute path to delete"),
      }),
      summarizeApproval: (args) => `Delete file ${args.path}`,
      execute: async (args, ctx) => {
        const target = resolveWorkspacePath(ctx.workspaceRoot, args.path);
        const root = path.resolve(ctx.workspaceRoot);
        const rel = path.relative(root, target);
        if (rel.startsWith("..") || path.isAbsolute(rel) || rel === "" || rel.split(/[\\/]/)[0] === ".git") {
          throw new Error(`Refusing to delete unsafe path: ${target}`);
        }
        if (!fs.existsSync(target)) {
          throw new Error(`File not found: ${target}`);
        }
        const stat = fs.statSync(target);
        if (!stat.isFile()) {
          throw new Error(`fs_delete only deletes individual files (not directories): ${target}`);
        }
        const before = fs.readFileSync(target, "utf8");
        fs.rmSync(target, { force: false });
        ctx.recordFileCheckpoint?.({
          toolName: "fs_delete",
          filePath: target,
          existedBefore: true,
          beforeContent: before,
          afterContent: null,
        });
        ctx.readFiles.delete(target);
        return `Deleted file ${target} (reversible via Rewind).`;
      },
    });

    // ---- Dynamic Workflows & Parallel Subagent Orchestration / UltraCode (Phase 21 + 21.5 Pro) ----

    this.register({
      descriptor: {
        name: "workflow_run",
        description:
          "Execute a dynamic sandboxed orchestration workflow (UltraCode Pro) that fans out isolated subagents in parallel (up to 16) with FinOps budget caps, structured JSON `schema`, `git worktree` isolation, durable Lobster `approve()` gates, and optional non-blocking `background: true` mode. Provide either a `script` using async primitives (`phase`/`stage`, `parallel`, `pipeline`, `agent`/`spawnAgent`, `approve`, `callTool`, `aggregate`, `inputs`) or a saved `templateId`.",
        category: "workflows",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(1).max(120).optional().describe("Display name for this workflow run"),
        description: z.string().max(300).optional(),
        script: z
          .string()
          .optional()
          .describe(
            "Async JS body using phase/stage(name, fn), parallel(items, fn, {concurrency, onError}), pipeline(steps, init), agent/spawnAgent({role, goal, agentName?, model?, tools?, schema?, worktree?, retries?, maxSteps?}), approve({id?, title, summary?, preview?, risk?}), callTool(name, args), aggregate(results, {header?}), and inputs"
          ),
        templateId: z
          .string()
          .optional()
          .describe("Optional saved workflow template ID (from workflow_list_templates)"),
        inputs: z.record(z.string(), z.unknown()).optional().describe("Optional input object passed as `inputs`"),
        maxConcurrency: z.number().int().min(1).max(16).optional().describe("Max parallel workers (default 4, max 16)"),
        maxBudgetUsd: z.number().min(0).max(50).optional().describe("FinOps cost ceiling in USD (default 1.0)"),
        background: z
          .boolean()
          .optional()
          .describe("If true, launch asynchronously in background without blocking the chat turn (check later with workflow_status / workflow_steer)"),
      }),
      execute: async (args, ctx) => {
        if (!this.workflowEngine) {
          throw new Error("WorkflowEngine not initialized.");
        }
        if (ctx.depth > 0) {
          throw new Error("Nested workflow_run inside a child worker is not allowed.");
        }
        const wfExecCtx = {
          sessionId: ctx.sessionId,
          projectId: ctx.projectId ?? null,
          workspaceRoot: ctx.workspaceRoot,
          defaultModel: ctx.defaultModel ?? "default",
          emit: ctx.emit,
          signal: ctx.signal,
          runChildWorker: async (workerParams: WorkflowChildWorkerParams): Promise<WorkflowChildWorkerResult> => {
            if (ctx.runChildWorker) {
              return ctx.runChildWorker(workerParams);
            }
            const text = await ctx.runChildAgent({
              agentName: workerParams.agentName || "subagent",
              goal: workerParams.goal,
              instructions: workerParams.instructions,
              tools: workerParams.tools,
              modelOverride: workerParams.model,
              temperature: workerParams.temperature,
            });
            return {
              text,
              model: workerParams.model ?? ctx.defaultModel ?? "default",
              inputTokens: 0,
              outputTokens: 0,
              toolCallsCount: 0,
            };
          },
          callTool: async (toolName: string, toolArgs: unknown) => {
            if (toolName === "workflow_run") {
              return { output: "Recursive workflow_run is not permitted.", isError: true };
            }
            const def = this.get(toolName);
            if (!def) {
              if (toolName.startsWith("mcp__")) {
                return this.invokeMcpToolWithGuards(toolName, toolArgs, ctx);
              }
              if (toolName.startsWith("forge_")) {
                return this.invokeForgedToolWithGuards(toolName, toolArgs, ctx);
              }
              return { output: `Unknown tool: ${toolName}`, isError: true };
            }
            return this.invokeWithGuards(def, toolArgs, ctx);
          },
        };

        if (args.background) {
          const { run } = await this.workflowEngine.startBackgroundWorkflow(args, wfExecCtx);
          return JSON.stringify({
            workflowRunId: run.id,
            name: run.name,
            status: run.status,
            background: true,
            message:
              "Workflow lanzado en segundo plano. El usuario puede seguir conversando y ver el progreso en vivo en el panel de Workflows. Usa `workflow_status` para consultar su estado o `workflow_steer` para enviar directrices en vivo.",
          });
        }

        const run = await this.workflowEngine.executeWorkflow(args, wfExecCtx);

        if (run.status === "paused_approval") {
          return JSON.stringify({
            workflowRunId: run.id,
            name: run.name,
            status: "paused_approval",
            stagesCount: run.stages.length,
            workersCount: run.workers.length,
            totalCostUsd: Number(run.totalCostUsd.toFixed(5)),
            pendingApproval: run.pendingApproval,
            message:
              "El workflow se ha pausado en un punto de aprobación (Approval Gate). Informa al usuario del resumen/vista previa para que apruebe y reanude desde el panel de Workflows sin re-ejecutar las fases previas.",
          });
        }

        if (run.status === "failed" || run.status === "cancelled") {
          throw new Error(run.error || `Workflow ${run.status}.`);
        }

        return JSON.stringify({
          workflowRunId: run.id,
          name: run.name,
          status: run.status,
          stagesCount: run.stages.length,
          workersCount: run.workers.length,
          totalInputTokens: run.totalInputTokens,
          totalOutputTokens: run.totalOutputTokens,
          totalCostUsd: Number(run.totalCostUsd.toFixed(5)),
          worktreeWorkers: run.workers
            .filter((w) => w.worktreeUsed && w.worktreeFiles?.length)
            .map((w) => ({ workerId: w.id, role: w.role, files: w.worktreeFiles })),
          output: run.finalOutput ?? "",
        });
      },
    });

    this.register({
      descriptor: {
        name: "workflow_status",
        description:
          "Inspect the live status, stages, workers, FinOps cost, pending approvals, or final output of a running/paused/completed workflow (or list recent workflows in this session).",
        category: "workflows",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        runId: z.string().optional().describe("Specific workflowRunId to inspect; omit to list recent runs in this session"),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.database) throw new Error("Database not available.");
        if (args.runId?.trim()) {
          const run = this.database.getWorkflowRun(args.runId.trim());
          if (!run) throw new Error(`Workflow run not found: ${args.runId}`);
          return JSON.stringify(
            {
              workflowRunId: run.id,
              name: run.name,
              status: run.status,
              background: run.background,
              stages: run.stages.map((s) => ({
                name: s.name,
                status: s.status,
                workers: s.workerIds.length,
                summary: s.summary,
              })),
              workers: run.workers.map((w) => ({
                id: w.id,
                role: w.role,
                status: w.status,
                model: w.model,
                toolCallsCount: w.toolCallsCount,
                worktreeFiles: w.worktreeFiles,
                error: w.error,
              })),
              totalInputTokens: run.totalInputTokens,
              totalOutputTokens: run.totalOutputTokens,
              totalCostUsd: Number(run.totalCostUsd.toFixed(5)),
              pendingApproval: run.pendingApproval ?? null,
              steeringNotes: run.steeringNotes ?? [],
              finalOutput: run.finalOutput,
              error: run.error,
            },
            null,
            2
          );
        }
        const runs = this.database.listWorkflowRuns({
          sessionId: ctx.sessionId,
          limit: args.limit ?? 10,
        });
        if (runs.length === 0) return "No hay ejecuciones de workflows en esta sesión.";
        return JSON.stringify(
          runs.map((r) => ({
            workflowRunId: r.id,
            name: r.name,
            status: r.status,
            background: r.background,
            stagesCount: r.stages.length,
            workersCount: r.workers.length,
            totalCostUsd: Number(r.totalCostUsd.toFixed(5)),
            hasPendingApproval: Boolean(r.pendingApproval),
            updatedAt: r.updatedAt,
          })),
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "workflow_steer",
        description:
          "Send a live steering directive to an active/paused workflow (injected automatically into subsequent workers) or cancel it.",
        category: "workflows",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        runId: z.string().min(1).describe("Workflow run ID to steer or cancel"),
        action: z.enum(["steer", "cancel"]).default("steer"),
        instruction: z.string().optional().describe("Live steering directive when action='steer'"),
      }),
      execute: async (args, ctx) => {
        if (!this.workflowEngine) throw new Error("WorkflowEngine not initialized.");
        const action = args.action ?? "steer";
        if (action === "cancel") {
          const ok = this.workflowEngine.cancelRun(args.runId);
          return ok
            ? `Workflow ${args.runId} cancelado.`
            : `No se pudo cancelar ${args.runId} (puede que ya haya finalizado).`;
        }
        if (!args.instruction?.trim()) {
          throw new Error("Debes proporcionar `instruction` cuando action='steer'.");
        }
        const { note } = this.workflowEngine.steerRun(args.runId, args.instruction, ctx.emit);
        return `Directriz de steering registrada (${note.id}) para el workflow ${args.runId}: "${note.text}".`;
      },
    });

    this.register({
      descriptor: {
        name: "workflow_list_templates",
        description:
          "List reusable workflow templates saved in ~/.glados/workflows/, .glados/workflows/, ~/.claude/workflows/, and .claude/workflows/.",
        category: "workflows",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async (_args, ctx) => {
        if (!this.workflowEngine) return "WorkflowEngine not initialized.";
        const templates = this.workflowEngine.listTemplates(ctx.workspaceRoot);
        if (templates.length === 0) return "No workflow templates available.";
        return templates
          .map(
            (t) =>
              `- \`${t.id}\` (${t.scope}/${t.origin}) — **${t.name}**: ${t.description} [maxConcurrency=${t.maxConcurrency}, maxBudgetUsd=$${t.maxBudgetUsd}]`
          )
          .join("\n");
      },
    });

    this.register({
      descriptor: {
        name: "workflow_save_template",
        description:
          "Save a reusable workflow orchestration script as a template in .glados/workflows/ (project) or ~/.glados/workflows/ (global).",
        category: "workflows",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        id: z.string().optional(),
        name: z.string().min(1).max(120),
        description: z.string().optional(),
        script: z.string().min(1),
        maxConcurrency: z.number().int().min(1).max(16).optional(),
        maxBudgetUsd: z.number().min(0).max(50).optional(),
        scope: z.enum(["global", "project"]).optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.workflowEngine) {
          throw new Error("WorkflowEngine not initialized.");
        }
        const saved = this.workflowEngine.saveTemplate(args, ctx.workspaceRoot);
        return `Saved workflow template "${saved.name}" (id: ${saved.id}, scope: ${saved.scope}) at ${saved.filePath}.`;
      },
    });

    // ---- Interactive User Questions & Multi-Page Forms (`ask_user` — Phase 24) ----

    const RawOptionSchema = z.union([
      z.string().min(1),
      z.object({
        value: z.string().min(1).optional(),
        label: z.string().min(1),
        description: z.string().optional(),
        recommended: z.boolean().optional(),
      }),
    ]);

    const RawFieldSchema = z.object({
      id: z.string().min(1).optional().describe("Unique field key (auto-generated if omitted)"),
      type: AskUserFieldTypeSchema.default("single_select").describe(
        "Field type: single_select, multi_select, text, textarea, select, boolean, or number"
      ),
      label: z.string().min(1).describe("Question or field label shown to the user"),
      description: z.string().optional().describe("Optional helper text explaining the choice"),
      required: z.boolean().optional(),
      placeholder: z.string().optional(),
      defaultValue: z.union([z.string(), z.array(z.string()), z.boolean(), z.number()]).optional(),
      options: z.array(RawOptionSchema).optional().describe("Choices for single_select, multi_select, or select"),
      allowOther: z
        .boolean()
        .optional()
        .describe("Include free-text 'Other' option (defaults to true for single_select/multi_select)"),
      otherPlaceholder: z.string().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().optional(),
    });

    const RawPageSchema = z.object({
      id: z.string().optional(),
      title: z.string().min(1),
      description: z.string().optional(),
      fields: z.array(RawFieldSchema).min(1),
    });

    this.register({
      descriptor: {
        name: "ask_user",
        description:
          "Display an interactive form or multi-page wizard inside the chat to ask the user structured questions (single_select, multi_select, text, textarea, select, boolean, number) with automatic free-text 'Other' option and a built-in universal `additionalContext` notes box (no need to add your own 'additional notes' field). Works in both normal chat and Plan Mode. Returns `{ status, answers, otherTexts, additionalContext, summary }`. Provide either `fields` (single page) or `pages` (multi-page wizard).",
        category: "session",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        title: z.string().min(1).max(160).describe("Form title shown in the card header"),
        description: z.string().max(400).optional().describe("Brief context explaining why you are asking"),
        submitLabel: z.string().max(60).optional().describe("Custom submit button label"),
        allowSkip: z.boolean().optional().describe("Allow the user to skip/cancel (default true)"),
        fields: z
          .array(RawFieldSchema)
          .min(1)
          .optional()
          .describe("Fields for a single-page form (alternative to `pages`)"),
        pages: z
          .array(RawPageSchema)
          .min(1)
          .optional()
          .describe("Pages for a multi-step wizard form (alternative to `fields`)"),
      }),
      execute: async (args, ctx) => {
        const rawPages =
          args.pages && args.pages.length > 0
            ? args.pages
            : args.fields && args.fields.length > 0
              ? [{ title: args.title, description: args.description, fields: args.fields }]
              : [];
        if (rawPages.length === 0) {
          throw new Error("ask_user requires at least one field in `fields` or `pages`.");
        }

        let fieldCounter = 0;
        const normalizedPages: AskUserPage[] = rawPages.map((p, pIdx) => ({
          id: p.id?.trim() || `page-${pIdx + 1}`,
          title: p.title.trim(),
          description: p.description?.trim() || undefined,
          fields: p.fields.map((f) => {
            fieldCounter += 1;
            const fieldId = f.id?.trim() || `q${fieldCounter}`;
            const fieldType = f.type ?? "single_select";
            const options: AskUserOption[] | undefined = f.options?.map((opt) =>
              typeof opt === "string"
                ? { value: opt, label: opt }
                : {
                    value: (opt.value?.trim() || opt.label.trim()),
                    label: opt.label.trim(),
                    description: opt.description?.trim() || undefined,
                    recommended: opt.recommended,
                  }
            );
            const allowOther =
              f.allowOther !== undefined
                ? f.allowOther
                : fieldType === "single_select" || fieldType === "multi_select";
            const normalizedField: AskUserField = {
              id: fieldId,
              type: fieldType,
              label: f.label.trim(),
              description: f.description?.trim() || undefined,
              required: f.required,
              placeholder: f.placeholder,
              defaultValue: f.defaultValue,
              options,
              allowOther,
              otherPlaceholder: f.otherPlaceholder,
              min: f.min,
              max: f.max,
              step: f.step,
            };
            return normalizedField;
          }),
        }));

        if (
          !this.userInputGate ||
          ctx.supportsInteractiveQuestions === false ||
          ctx.depth > 0
        ) {
          return JSON.stringify({
            status: "unavailable_interactive_ui",
            title: args.title,
            message:
              "Interactive form UI is not available in this headless/subagent channel. Ask the user these questions clearly in numbered plain text in your reply instead.",
            pages: normalizedPages,
          });
        }

        const response = await this.userInputGate.requestInput({
          sessionId: ctx.sessionId,
          title: args.title.trim(),
          description: args.description?.trim() || undefined,
          submitLabel: args.submitLabel?.trim() || undefined,
          allowSkip: args.allowSkip ?? true,
          pages: normalizedPages,
          emit: ctx.emit,
          signal: ctx.signal,
        });

        const summary = normalizedPages.flatMap((page) =>
          page.fields.map((field) => {
            const rawVal = response.answers[field.id];
            const otherText = response.otherTexts?.[field.id];
            let display = "";
            if (Array.isArray(rawVal)) {
              const labels = rawVal.map((v) => {
                if (v === "__other__") return otherText ? `Otro: ${otherText}` : "Otro";
                return field.options?.find((o) => o.value === v)?.label ?? String(v);
              });
              display = labels.join(", ");
            } else if (rawVal === "__other__") {
              display = otherText ? `Otro: ${otherText}` : "Otro";
            } else if (typeof rawVal === "boolean") {
              display = rawVal ? "Sí" : "No";
            } else if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== "") {
              display =
                field.options?.find((o) => o.value === String(rawVal))?.label ?? String(rawVal);
            }
            return {
              id: field.id,
              pageTitle: page.title,
              label: field.label,
              value: rawVal ?? null,
              display: display || "(sin respuesta)",
              ...(otherText ? { otherText } : {}),
            };
          })
        );

        if (response.additionalContext) {
          summary.push({
            id: "__additional_context__",
            pageTitle: "Contexto adicional",
            label: "Contexto adicional del usuario",
            value: response.additionalContext,
            display: response.additionalContext,
          });
        }

        return JSON.stringify({
          requestId: response.requestId,
          status: response.status,
          title: args.title.trim(),
          answers: response.answers,
          otherTexts: response.otherTexts,
          additionalContext: response.additionalContext,
          summary,
        });
      },
    });

    // ---- Native Tool Forge (Phase 25: Agent-forged sandboxed tools + Hermes write_approval) ----

    this.register({
      descriptor: {
        name: "tool_forge_list",
        description:
          "List all forged tools (global ~/.glados/tools/ and current project .glados/tools/), including their status (draft/approved/disabled), granted capabilities, and last sandbox test summary.",
        category: "forged",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async (_args, ctx) => {
        if (!this.toolForge) return "Tool Forge service not initialized.";
        const tools = this.toolForge.listTools(ctx.workspaceRoot);
        if (tools.length === 0) return "No hay herramientas forjadas todavía.";
        return JSON.stringify(
          tools.map((t) => ({
            name: t.name,
            fullName: t.fullName,
            description: t.description,
            status: t.status,
            scope: t.scope,
            capabilities: t.capabilities,
            readOnly: t.readOnly,
            requiresApproval: t.requiresApproval,
            testCasesCount: t.testCases.length,
            lastTestSummary: t.lastTestSummary
              ? {
                  passed: t.lastTestSummary.passed,
                  total: t.lastTestSummary.total,
                  allPassed: t.lastTestSummary.allPassed,
                  ranAt: t.lastTestSummary.ranAt,
                }
              : null,
          })),
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "tool_forge_create",
        description:
          "Create or update a reusable custom JS tool (`forge_<name>`) running inside GLaDOS's capability-restricted `node:vm` sandbox. IMPORTANT: Agent-created tools ALWAYS start in `draft` status (Hermes write_approval) and CANNOT be executed until the human approves them in the Tool Forge UI. Always include `testCases` and verify them with `tool_forge_test` right after creating. Inside `code` (an async function body receiving `(args, ctx)`), you have standard JS + `URL`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, and ONLY the `ctx.*` helpers matching declared `capabilities` (`ctx.crypto`, `ctx.fs`, `ctx.http`, `ctx.vault`, `ctx.log`).",
        category: "forged",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(2).max(48).describe("Short slug name (e.g. 'csv_pivot', 'invoice_parser') — registered as `forge_<name>`"),
        description: z.string().min(4).max(400).describe("Clear description of what the forged tool does"),
        parametersSchema: z
          .record(z.unknown())
          .describe("JSON Schema object for `args` (e.g. { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] })"),
        code: z
          .string()
          .min(10)
          .max(24_000)
          .describe("Async JS function body receiving `(args, ctx)` and returning a string or JSON-serializable object"),
        capabilities: z
          .array(ForgedToolCapabilitySchema)
          .default([])
          .describe("Minimal required sandbox capabilities: crypto, fs_read, fs_write, http_get, http_post, vault_read, vault_write"),
        readOnly: z.boolean().optional().describe("True if the tool does not mutate files/network/vault (auto-forced false if write caps are requested)"),
        scope: z.enum(["global", "project"]).default("global"),
        testCases: z
          .array(ForgedToolTestCaseSchema)
          .max(12)
          .optional()
          .describe("Automated test cases to verify the tool inside the sandbox before human approval"),
      }),
      execute: async (args, ctx) => {
        if (!this.toolForge) {
          throw new Error("Tool Forge service not initialized.");
        }
        const saved = this.toolForge.saveTool(
          {
            name: args.name,
            description: args.description,
            parametersSchema: args.parametersSchema,
            code: args.code,
            capabilities: args.capabilities,
            readOnly: args.readOnly,
            scope: args.scope,
            testCases: args.testCases,
            createdBy: "agent",
          },
          ctx.workspaceRoot,
          { enforceDraftForAgents: true }
        );
        return JSON.stringify({
          action: "forged_tool_draft_saved",
          name: saved.name,
          fullName: saved.fullName,
          status: saved.status,
          scope: saved.scope,
          capabilities: saved.capabilities,
          readOnly: saved.readOnly,
          requiresApproval: saved.requiresApproval,
          filePath: saved.filePath,
          testCasesCount: saved.testCases.length,
          message: `Herramienta "${saved.fullName}" guardada en estado DRAFT (pendiente de aprobación humana). Ejecuta ahora \`tool_forge_test({ name: "${saved.name}" })\` para validar sus tests en el sandbox y luego pide al usuario que la revise y apruebe en el panel Tool Forge.`,
        });
      },
    });

    this.register({
      descriptor: {
        name: "tool_forge_test",
        description:
          "Run a forged tool's automated `testCases` (or a single `customArgs` payload) inside the isolated Tool Forge sandbox (dry-run mode) to verify correctness before requesting human approval.",
        category: "forged",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(1).describe("Forged tool slug or `forge_<name>`"),
        customArgs: z
          .record(z.unknown())
          .optional()
          .describe("Optional ad-hoc arguments object to test instead of stored testCases"),
      }),
      execute: async (args, ctx) => {
        if (!this.toolForge) {
          throw new Error("Tool Forge service not initialized.");
        }
        const { tool, summary } = await this.toolForge.testTool(args.name, {
          workspaceRoot: ctx.workspaceRoot,
          projectRoot: ctx.workspaceRoot,
          customArgs: args.customArgs,
        });
        return JSON.stringify(
          {
            name: tool.name,
            fullName: tool.fullName,
            status: tool.status,
            passed: summary.passed,
            total: summary.total,
            allPassed: summary.allPassed,
            results: summary.results,
          },
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "tool_forge_toggle",
        description:
          "Disable a forged tool (`disabled`) or move it back to `draft`. Security policy: agents CANNOT self-approve tools (`approved` is reserved exclusively for the human user in the Tool Forge UI).",
        category: "forged",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        name: z.string().min(1),
        status: z.enum(["draft", "disabled", "approved"]),
        scope: z.enum(["global", "project"]).optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.toolForge) {
          throw new Error("Tool Forge service not initialized.");
        }
        if (args.status === "approved") {
          throw new Error(
            "Política de seguridad (Hermes write_approval): los agentes no pueden auto-aprobar herramientas forjadas. Pide al usuario que la apruebe desde el panel Tool Forge."
          );
        }
        const updated = this.toolForge.setStatus(
          args.name,
          args.status,
          args.scope,
          ctx.workspaceRoot
        );
        return JSON.stringify({
          name: updated.name,
          fullName: updated.fullName,
          status: updated.status,
          scope: updated.scope,
        });
      },
    });

    // ---- OmniDoc Universal Markdown Converter (Phase 26) ----

    this.register({
      descriptor: {
        name: "doc_convert_to_markdown",
        description:
          "Convert any local document or URL into clean structured Markdown (PDF with page markers, Word DOCX, Excel XLSX/XLS/ODS/CSV, PowerPoint PPTX + speaker notes, EPUB, HTML/web articles via Readability, YouTube transcripts + chapters, GitHub repos/issues/PRs, Reddit threads, X/Twitter posts, Bluesky threads, Hacker News, Wikipedia, local Audio/Video via Whisper STT, and Images). Optionally save the resulting note straight into the Obsidian Vault (`saveToVault: true`).",
        category: "documents",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        source: z
          .string()
          .min(1)
          .describe("Local file path (absolute or relative to workspace) OR http(s) URL (web, YouTube, GitHub, Reddit, X, Bluesky, HN, Wikipedia)"),
        saveToVault: z
          .boolean()
          .optional()
          .describe("If true, save the converted Markdown note into the Obsidian Vault"),
        vaultFolder: z
          .string()
          .optional()
          .describe("Optional Vault subfolder when saveToVault=true (default: 'Inbox/OmniDoc')"),
        title: z.string().optional().describe("Optional custom title for the converted document/note"),
        language: z
          .string()
          .optional()
          .describe("Preferred subtitle/transcription language (default: 'es')"),
        describeImages: z
          .boolean()
          .optional()
          .describe("For image files, call the active multimodal model to describe and OCR the image"),
        indexPageIndex: z
          .boolean()
          .optional()
          .describe("If true, also index the converted document into PageIndex (hierarchical tree RAG)"),
        maxChars: z
          .number()
          .int()
          .min(500)
          .max(120_000)
          .optional()
          .describe("Max Markdown characters returned inline (default 32000; full version is still saved to Vault when saveToVault=true)"),
      }),
      execute: async (args, ctx) => {
        if (!this.omniDoc) {
          throw new Error("OmniDocService not initialized.");
        }
        if (ctx.planMode && (args.saveToVault || args.indexPageIndex)) {
          throw new Error(
            "MODO PLAN (solo lectura) está activo: puedes convertir y leer con `doc_convert_to_markdown` sin `saveToVault` ni `indexPageIndex`, pero no persistir hasta aprobar el plan."
          );
        }
        const res = await this.omniDoc.convert({
          source: args.source,
          workspaceRoot: ctx.workspaceRoot,
          saveToVault: Boolean(args.saveToVault),
          vaultFolder: args.vaultFolder,
          titleOverride: args.title,
          language: args.language,
          describeImages: Boolean(args.describeImages),
          signal: ctx.signal,
        });

        let pageIndexDocId: string | null = null;
        if (args.indexPageIndex && this.pageIndex) {
          const indexed = await this.pageIndex.indexDocument({
            markdown: res.bodyMarkdown,
            title: res.metadata.title,
            source: res.metadata.source,
            format: res.metadata.format,
            projectId: ctx.projectId ?? null,
            signal: ctx.signal,
          });
          pageIndexDocId = indexed.doc.id;
        }

        const maxChars = args.maxChars ?? 32_000;
        const truncated = res.markdown.length > maxChars;
        const preview = truncated
          ? `${res.markdown.slice(0, maxChars)}\n\n… [Markdown truncado a ${maxChars} caracteres de ${res.markdown.length} totales${res.savedVaultPath ? `; versión completa guardada en Vault: ${res.savedVaultPath}` : ""}]`
          : res.markdown;

        return JSON.stringify({
          title: res.metadata.title,
          format: res.metadata.format,
          source: res.metadata.source,
          pageCount: res.metadata.pageCount,
          durationSeconds: res.metadata.durationSeconds,
          sheetNames: res.metadata.sheetNames,
          wordCount: res.metadata.wordCount,
          tokenEstimate: res.metadata.tokenEstimate,
          warnings: res.metadata.warnings,
          savedVaultPath: res.savedVaultPath,
          pageIndexDocId,
          truncated,
          markdown: preview,
        });
      },
    });

    // ---- PageIndex: Native Vectorless Reasoning-Based Tree RAG (Phase 27) ----

    this.register({
      descriptor: {
        name: "pageindex_list_docs",
        description:
          "List all documents indexed in PageIndex (vectorless hierarchical tree RAG) with their docId, title, format, pageCount, nodeCount, tokenEstimate, and overview summary.",
        category: "documents",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        projectOnly: z.boolean().optional().describe("If true, filter to documents attached to the current project"),
      }),
      execute: async (args, ctx) => {
        if (!this.pageIndex) throw new Error("PageIndexService not initialized.");
        const docs = this.pageIndex.listDocs(
          args.projectOnly && ctx.projectId ? { projectId: ctx.projectId } : undefined
        );
        if (docs.length === 0) {
          return "No hay documentos indexados en PageIndex todavía. Usa `pageindex_index_doc` para indexar un PDF, DOCX, PPTX, XLSX, YouTube, URL o nota del Vault.";
        }
        return JSON.stringify(
          docs.map((d) => ({
            docId: d.id,
            title: d.title,
            format: d.format,
            source: d.source,
            pageCount: d.pageCount,
            nodeCount: d.nodeCount,
            tokenEstimate: d.tokenEstimate,
            summarizerMode: d.summarizerMode,
            vaultPath: d.vaultPath,
            summary: d.summary,
          })),
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "pageindex_index_doc",
        description:
          "Ingest and index a long document (local PDF/DOCX/XLSX/PPTX/EPUB/Markdown, URL/YouTube/web, or existing Vault note) into a hierarchical PageIndex tree (zero chunking loss, preserves tables and page numbers) for reasoning-based RAG.",
        category: "documents",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        source: z.string().optional().describe("Local file path or http(s) URL (converted automatically via OmniDoc)"),
        vaultNotePath: z.string().optional().describe("Alternative: relative path of an existing Vault note to index"),
        title: z.string().optional().describe("Optional custom title"),
        saveToVault: z.boolean().optional().describe("Also save the converted Markdown into Vault"),
        vaultFolder: z.string().optional().describe("Optional Vault folder when saveToVault=true"),
        useLlmSummaries: z
          .boolean()
          .optional()
          .describe("Use `system-indexer` LLM to generate richer node summaries (slower, default false = instant extractive)"),
        language: z.string().optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.pageIndex) throw new Error("PageIndexService not initialized.");
        if (!args.source?.trim() && !args.vaultNotePath?.trim()) {
          throw new Error("Debes proporcionar `source` (archivo/URL) o `vaultNotePath`.");
        }
        const { doc, flatNodes } = await this.pageIndex.indexDocument({
          source: args.source,
          vaultNotePath: args.vaultNotePath,
          title: args.title,
          workspaceRoot: ctx.workspaceRoot,
          projectId: ctx.projectId ?? null,
          saveToVault: Boolean(args.saveToVault),
          vaultFolder: args.vaultFolder,
          useLlmSummaries: Boolean(args.useLlmSummaries),
          language: args.language,
          signal: ctx.signal,
        });
        return JSON.stringify({
          docId: doc.id,
          title: doc.title,
          format: doc.format,
          pageCount: doc.pageCount,
          nodeCount: doc.nodeCount,
          tokenEstimate: doc.tokenEstimate,
          summarizerMode: doc.summarizerMode,
          vaultPath: doc.vaultPath,
          treePreview: formatTreeOutlineForPrompt(doc, flatNodes.slice(0, 40)),
        });
      },
    });

    this.register({
      descriptor: {
        name: "pageindex_get_tree",
        description:
          "Retrieve the compact hierarchical Table of Contents (nodeId, title, page range, token estimate, and summary — without full body text) of an indexed PageIndex document so you can reason over which exact sections to read next with `pageindex_read_nodes`.",
        category: "documents",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        docId: z.string().min(1).describe("PageIndex document ID (e.g. pidx-...)"),
      }),
      execute: async (args) => {
        if (!this.pageIndex) throw new Error("PageIndexService not initialized.");
        const res = this.pageIndex.getTree(args.docId);
        if (!res) throw new Error(`Documento PageIndex no encontrado: ${args.docId}`);
        return formatTreeOutlineForPrompt(res.doc, res.flatNodes);
      },
    });

    this.register({
      descriptor: {
        name: "pageindex_read_nodes",
        description:
          "Read the exact, intact Markdown content (tables, code, figures, and page markers preserved) of one or more specific `nodeIds` from a PageIndex document.",
        category: "documents",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        docId: z.string().min(1),
        nodeIds: z.array(z.string().min(1)).min(1).max(12).describe("Node IDs from pageindex_get_tree (e.g. ['0001.02', '0003'])"),
      }),
      execute: async (args) => {
        if (!this.pageIndex) throw new Error("PageIndexService not initialized.");
        const doc = this.pageIndex.getDoc(args.docId);
        if (!doc) throw new Error(`Documento PageIndex no encontrado: ${args.docId}`);
        const nodes = this.pageIndex.readNodes(args.docId, args.nodeIds);
        if (nodes.length === 0) {
          return `No se encontraron nodos [${args.nodeIds.join(", ")}] en ${args.docId}.`;
        }
        return nodes
          .map((n) => {
            const pages =
              n.pageStart !== null
                ? n.pageEnd && n.pageEnd !== n.pageStart
                  ? `pág. ${n.pageStart}–${n.pageEnd}`
                  : `pág. ${n.pageStart}`
                : "sin página";
            return `## [${n.nodeId} · ${pages}] ${n.title}\n_(Documento: ${doc.title})_\n\n${n.content || n.summary}`;
          })
          .join("\n\n---\n\n");
      },
    });

    this.register({
      descriptor: {
        name: "pageindex_query",
        description:
          "Run a 2-stage vectorless tree-reasoning query across a PageIndex document (or the entire library when `docId` is omitted), returning a grounded answer, tree navigation trace, and exact `[nodeId · pág. X-Y]` citations.",
        category: "documents",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        query: z.string().min(2).describe("Question or information need to locate in the indexed document tree"),
        docId: z.string().optional().describe("Optional specific docId; omit to search across all indexed documents"),
        maxNodes: z.number().int().min(1).max(10).optional().describe("Max sections to retrieve (default 5)"),
        useLlm: z.boolean().optional().describe("Use system-indexer LLM for tree navigation & synthesis (default true, falls back cleanly offline)"),
      }),
      execute: async (args, ctx) => {
        if (!this.pageIndex) throw new Error("PageIndexService not initialized.");
        const result = await this.pageIndex.query({
          query: args.query,
          docId: args.docId,
          maxNodes: args.maxNodes,
          useLlm: args.useLlm,
          signal: ctx.signal,
        });
        return JSON.stringify(result, null, 2);
      },
    });

    // ---- Auto-Learning (/learn) & Auto-Memory over Vault (Phase 28) ----

    this.register({
      descriptor: {
        name: "learn_distill_skill",
        description:
          "Crystallize a solved workflow from this conversation, a topic, or an OmniDoc source (URL, YouTube video, PDF, DOCX) into a reusable SKILL.md skill. Respects Hermes write_approval: queues the skill in the Auto-Memory Pending Review Inbox unless the user enabled auto-approval.",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        topic: z.string().optional().describe("Short topic/focus for the distilled skill (e.g. 'desplegar-docker-windows')"),
        source: z
          .string()
          .optional()
          .describe("Optional URL (YouTube/web/GitHub/Reddit) or local file path to ingest via OmniDoc before distilling"),
        includeConversation: z
          .boolean()
          .optional()
          .describe("Include recent turns from the current conversation (default true)"),
      }),
      execute: async (args, ctx) => {
        if (!this.autoMemory) throw new Error("AutoMemoryService not initialized.");
        const res = await this.autoMemory.distillSkill({
          sessionId: args.includeConversation === false ? undefined : ctx.sessionId,
          topic: args.topic,
          source: args.source,
          workspaceRoot: ctx.workspaceRoot,
          signal: ctx.signal,
        });
        return JSON.stringify({
          proposalId: res.proposal.id,
          skillName: res.proposal.targetPath,
          description: res.proposal.summary,
          status: res.proposal.status,
          autoApproved: res.autoApproved,
          mode: res.mode,
          message: res.autoApproved
            ? `Skill "/${res.proposal.targetPath}" guardada y activada automáticamente en Skills.`
            : `Skill "/${res.proposal.targetPath}" propuesta en la bandeja Auto-Memory (Vault → Auto-Memory) pendiente de tu revisión y aprobación.`,
        });
      },
    });

    this.register({
      descriptor: {
        name: "memory_propose",
        description:
          "Propose a durable atomic memory note to be stored in the Vault and linked from `_memory/MEMORY.md` (preferences, technical decisions, recurring corrections, or stable context). Respects Hermes write_approval: lands in the Pending Review Inbox unless auto-approval is enabled.",
        category: "vault",
        readOnly: false,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        title: z.string().min(2).max(120),
        summary: z.string().min(4).max(240).describe("Concise 1-line summary for _memory/MEMORY.md"),
        content: z.string().min(4).describe("Atomic Markdown content for the Vault note"),
        category: MemoryProposalCategorySchema.default("context"),
        targetPath: z.string().optional().describe("Optional relative Vault note path (auto-placed under _memory/<category>/ if omitted)"),
        tags: z.array(z.string()).optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.autoMemory) throw new Error("AutoMemoryService not initialized.");
        const { proposal, autoApproved } = this.autoMemory.proposeMemory({
          title: args.title,
          summary: args.summary,
          content: args.content,
          category: args.category,
          targetPath: args.targetPath,
          tags: args.tags,
          sourceSessionId: ctx.sessionId,
          sourceRef: `session://${ctx.sessionId}`,
        });
        return JSON.stringify({
          proposalId: proposal.id,
          title: proposal.title,
          targetPath: proposal.targetPath,
          category: proposal.category,
          status: proposal.status,
          autoApproved,
          message: autoApproved
            ? `Recuerdo guardado directamente en ${proposal.targetPath} e indexado en _memory/MEMORY.md.`
            : `Propuesta de memoria "${proposal.title}" añadida a la bandeja de revisión (Vault → Auto-Memory) pendiente de aprobación.`,
        });
      },
    });

    this.register({
      descriptor: {
        name: "memory_pending_list",
        description:
          "List pending Auto-Memory notes and `/learn` skill proposals waiting in the human review inbox (`write_approval`).",
        category: "vault",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({}),
      execute: async () => {
        if (!this.autoMemory) throw new Error("AutoMemoryService not initialized.");
        const status = this.autoMemory.getStatus();
        const pending = this.autoMemory.listProposals({ status: "pending", limit: 30 });
        return JSON.stringify(
          {
            status,
            pending: pending.map((p) => ({
              id: p.id,
              kind: p.kind,
              category: p.category,
              title: p.title,
              summary: p.summary,
              targetPath: p.targetPath,
              createdAt: p.createdAt,
            })),
          },
          null,
          2
        );
      },
    });

    // ---- Native CDP Browser Engine (Phase 29 — Local Chrome/Edge, @e1/@e2 Refs) ----

    this.register({
      descriptor: {
        name: "browser_open",
        description:
          "Open or navigate an isolated local Chrome/Edge CDP browser session (headless by default, never touches your physical mouse) to a URL. Respects configured domain allowlist/blocklist and SSRF protections.",
        category: "browser",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        url: z.string().min(4).describe("Target http(s) URL to open"),
        sessionId: z.string().optional().describe("Optional logical browser session ID (default 'default')"),
        headless: z.boolean().optional().describe("Run headless without visible window (default true)"),
        waitMs: z.number().int().min(0).max(5000).optional().describe("Extra settle wait after load event (default 350ms)"),
      }),
      execute: async (args) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const info = await this.browserService.open(args);
        return JSON.stringify(info, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "browser_snapshot",
        description:
          "Capture a compact interactive accessibility tree of the current browser page assigning stable `@e1`, `@e2`, … references to buttons, links, inputs, selects, checkboxes, and tabs, plus a visible text summary.",
        category: "browser",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        sessionId: z.string().optional(),
        maxElements: z.number().int().min(10).max(250).optional(),
      }),
      execute: async (args) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const snap = await this.browserService.snapshot(args.sessionId, args.maxElements ?? 120);
        return formatSnapshotMarkdown(snap);
      },
    });

    this.register({
      descriptor: {
        name: "browser_click",
        description:
          "Click an interactive element in the active CDP browser session using its `@eN` ref from `browser_snapshot` (or a CSS selector). Requires HITL approval.",
        category: "browser",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      summarizeApproval: (args) => `Browser CDP: clic en "${args.target}"`,
      parameters: z.object({
        target: z.string().min(1).describe("Element ref (e.g. '@e3') or CSS selector"),
        sessionId: z.string().optional(),
        waitMs: z.number().int().min(0).max(4000).optional(),
      }),
      execute: async (args) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const res = await this.browserService.click(args);
        return JSON.stringify(res, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "browser_fill",
        description:
          "Fill text into an input or textarea in the active CDP browser session using its `@eN` ref or CSS selector. Set `submit: true` to press Enter / submit form. Requires HITL approval.",
        category: "browser",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "high",
      summarizeApproval: (args) =>
        `Browser CDP: escribir en "${args.target}"${args.submit ? " y enviar formulario" : ""}`,
      parameters: z.object({
        target: z.string().min(1).describe("Input ref (e.g. '@e2') or CSS selector"),
        value: z.string().describe("Text value to enter"),
        submit: z.boolean().optional().describe("Press Enter / submit enclosing form after filling"),
        sessionId: z.string().optional(),
      }),
      execute: async (args) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const res = await this.browserService.fill(args);
        return JSON.stringify(res, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "browser_select",
        description:
          "Select an option by value or visible label in a `<select>` dropdown using its `@eN` ref or CSS selector. Requires HITL approval.",
        category: "browser",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      summarizeApproval: (args) => `Browser CDP: seleccionar "${args.value}" en "${args.target}"`,
      parameters: z.object({
        target: z.string().min(1).describe("Select ref (e.g. '@e5') or CSS selector"),
        value: z.string().min(1).describe("Option value or visible text"),
        sessionId: z.string().optional(),
      }),
      execute: async (args) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const res = await this.browserService.select(args);
        return JSON.stringify(res, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "browser_extract_markdown",
        description:
          "Extract clean GFM Markdown from the live JS-rendered DOM of the active CDP browser page via OmniDoc Readability (ideal for SPAs/React/dynamic apps). Optionally save into Vault (`saveToVault: true`).",
        category: "browser",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        sessionId: z.string().optional(),
        saveToVault: z.boolean().optional(),
        vaultFolder: z.string().optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        if (ctx.planMode && args.saveToVault) {
          throw new Error(
            "MODO PLAN (solo lectura) está activo: puedes extraer Markdown del navegador sin `saveToVault`, pero no escribir al Vault hasta aprobar el plan."
          );
        }
        const extracted = await this.browserService.extractMarkdown(args.sessionId);
        let savedVaultPath: string | null = null;
        if (args.saveToVault && this.vault) {
          const folder = (args.vaultFolder?.trim() || "Inbox/OmniDoc")
            .replace(/\\/g, "/")
            .replace(/^\/+|\/+$/g, "");
          if (folder) {
            try {
              this.vault.createFolder(folder);
            } catch {
              // already exists
            }
          }
          const slug =
            extracted.title
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .replace(/[^a-zA-Z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, 64) || `web-${Date.now()}`;
          const notePath = folder ? `${folder}/${slug}.md` : `${slug}.md`;
          const noteContent = `---\ntitle: "${extracted.title.replace(/"/g, '\\"')}"\nsource: "${extracted.url}"\ntags: [browser, omnidoc]\n---\n\n${extracted.markdown}\n`;
          savedVaultPath = this.vault.writeNote(notePath, noteContent).path;
        }
        return JSON.stringify({
          url: extracted.url,
          title: extracted.title,
          savedVaultPath,
          markdown: extracted.markdown.slice(0, 32_000),
        });
      },
    });

    this.register({
      descriptor: {
        name: "browser_screenshot",
        description:
          "Capture a PNG screenshot of the active CDP browser page and attach it visually to your next turn so you can inspect the rendered UI.",
        category: "browser",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        sessionId: z.string().optional(),
        fullPage: z.boolean().optional().describe("Capture full scrollable page instead of viewport"),
      }),
      execute: async (args, ctx) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const shot = await this.browserService.screenshot(args);
        if (ctx.pendingImages) {
          ctx.pendingImages.push({
            path: shot.filePath,
            mimeType: "image/png",
            label: `browser:${shot.title || shot.url}`,
          });
        }
        return JSON.stringify(shot, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "browser_close",
        description:
          "Close an active CDP browser session and cleanly terminate its isolated Chrome/Edge process. Always close browser sessions when finished.",
        category: "browser",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        sessionId: z.string().optional(),
      }),
      execute: async (args) => {
        if (!this.browserService) throw new Error("BrowserService not initialized.");
        const closed = await this.browserService.closeSession(args.sessionId);
        return closed
          ? `Sesión de navegador ${args.sessionId ?? "(activa)"} cerrada limpiamente.`
          : "No había ninguna sesión de navegador activa para cerrar.";
      },
    });

    // ========================================================================
    // Phase 30: Reactive Automations — Webhooks (Global & Project), File Watchers, Heartbeat
    // ========================================================================

    this.register({
      descriptor: {
        name: "automation_list",
        description:
          "List configured reactive automations: authenticated Webhooks (global & project-scoped), File Watchers, Heartbeat (`HEARTBEAT.md`) status/rules, and recent execution logs.",
        category: "cron",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        projectId: z.string().optional().describe("Optional projectId to filter project-scoped webhooks/watchers"),
      }),
      execute: async (args, ctx) => {
        if (!this.reactiveAutomation) throw new Error("ReactiveAutomationService not initialized.");
        const pid = args.projectId ?? undefined;
        const webhooks = this.reactiveAutomation.listWebhooks(pid ? { projectId: pid } : undefined);
        const watchers = this.reactiveAutomation.listFileWatchers(pid ? { projectId: pid } : undefined);
        const heartbeat = this.reactiveAutomation.getHeartbeatStatus();
        const runs = this.reactiveAutomation.listRuns({ projectId: pid, limit: 15 });
        return JSON.stringify(
          {
            activeProjectId: ctx.projectId ?? null,
            webhooks,
            watchers,
            heartbeat: {
              enabled: heartbeat.enabled,
              intervalMinutes: heartbeat.intervalMinutes,
              activeStart: heartbeat.activeStart,
              activeEnd: heartbeat.activeEnd,
              withinActiveHours: heartbeat.withinActiveHours,
              filePath: heartbeat.filePath,
              rulesCount: heartbeat.rules.length,
              enabledRulesCount: heartbeat.rules.filter((r) => r.enabled).length,
              lastRunAt: heartbeat.lastRunAt,
              lastTriggeredCount: heartbeat.lastTriggeredCount,
            },
            recentRuns: runs,
          },
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "webhook_create",
        description:
          "Create an authenticated local Webhook endpoint (`POST /api/webhooks/:slug` globally or `POST /api/projects/:projectId/webhooks/:slug` for a specific project) that runs an agent, Workflow template, or saves payload to Vault.",
        category: "cron",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      summarizeApproval: (args) =>
        `Crear webhook "${args.name}" (${args.projectId ? `proyecto ${args.projectId}` : "global"})`,
      parameters: z.object({
        name: z.string().min(1),
        slug: z.string().optional().describe("URL slug (auto-generated from name if omitted)"),
        description: z.string().optional(),
        projectId: z
          .string()
          .nullable()
          .optional()
          .describe("Project ID for a project-scoped webhook, or null/omitted for global"),
        actionMode: z.enum(["agent", "workflow", "vault_note"]).optional(),
        promptTemplate: z.string().optional(),
        agentName: z.string().optional(),
        workflowTemplateId: z.string().nullable().optional(),
        vaultFolder: z.string().optional(),
        indexPageIndex: z.boolean().optional(),
        allowMutations: z.boolean().optional(),
        notifyChannels: z.boolean().optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.reactiveAutomation) throw new Error("ReactiveAutomationService not initialized.");
        const targetProjectId =
          args.projectId !== undefined ? args.projectId : ctx.projectId ?? null;
        const { webhook } = this.reactiveAutomation.createWebhook({
          ...args,
          projectId: targetProjectId,
        });
        const endpoint = webhook.projectId
          ? `/api/projects/${webhook.projectId}/webhooks/${webhook.slug}`
          : `/api/webhooks/${webhook.slug}`;
        return JSON.stringify(
          {
            webhook,
            endpoint,
            note: "Secreto generado automáticamente (visible/copiable en la interfaz de Rutinas → Webhooks o en el panel Webhooks del proyecto).",
          },
          null,
          2
        );
      },
    });

    this.register({
      descriptor: {
        name: "watcher_create",
        description:
          "Create a reactive File Watcher on a local folder (global or project-scoped) to auto-convert new files with OmniDoc + optional PageIndex, invoke an agent, or trigger a Workflow.",
        category: "cron",
        readOnly: false,
        requiresApproval: true,
      },
      risk: "medium",
      summarizeApproval: (args) => `Crear File Watcher "${args.name}" en "${args.watchPath}"`,
      parameters: z.object({
        name: z.string().min(1),
        watchPath: z.string().min(1).describe("Absolute directory path or relative to project/Vault"),
        projectId: z.string().nullable().optional(),
        recursive: z.boolean().optional(),
        extensions: z.array(z.string()).optional(),
        actionMode: z.enum(["omnidoc_vault", "agent", "workflow"]).optional(),
        vaultFolder: z.string().optional(),
        indexPageIndex: z.boolean().optional(),
        promptTemplate: z.string().optional(),
        agentName: z.string().optional(),
        workflowTemplateId: z.string().nullable().optional(),
      }),
      execute: async (args, ctx) => {
        if (!this.reactiveAutomation) throw new Error("ReactiveAutomationService not initialized.");
        const targetProjectId =
          args.projectId !== undefined ? args.projectId : ctx.projectId ?? null;
        const watcher = this.reactiveAutomation.createFileWatcher({
          ...args,
          projectId: targetProjectId,
        });
        return JSON.stringify(watcher, null, 2);
      },
    });

    this.register({
      descriptor: {
        name: "heartbeat_run",
        description:
          "Run an on-demand conditional environmental Heartbeat cycle (`HEARTBEAT.md`), evaluating deterministic checks first (0 LLM tokens when clean) and suppressing non-urgent outputs (`HEARTBEAT_OK`).",
        category: "cron",
        readOnly: true,
        requiresApproval: false,
      },
      risk: "medium",
      parameters: z.object({
        force: z.boolean().optional().describe("Run even outside active hours (default true)"),
      }),
      execute: async (args) => {
        if (!this.reactiveAutomation) throw new Error("ReactiveAutomationService not initialized.");
        const res = await this.reactiveAutomation.runHeartbeatCycle({
          force: args.force ?? true,
        });
        return JSON.stringify(res, null, 2);
      },
    });
  }
}
