import fs from "node:fs";
import path from "node:path";
import type {
  ChatMessage,
  ChatSession,
  CompactionTrigger,
  SessionCompaction,
  SessionContextStatus,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";
import type { GladosDatabase } from "../db/database.js";
import type { ModelCatalogService } from "../models/catalog.js";
import type { AgentRegistry } from "../agents/loader.js";
import type { ReactEngine } from "./react-loop.js";
import type { ProjectStandardsService } from "../standards/manager.js";

const SYSTEM_PROMPT_OVERHEAD_TOKENS = 1800;

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  // Standard heuristic for Spanish/English + code (~3.7 chars per token)
  return Math.ceil(text.length / 3.7);
}

export function estimateMessageTokens(msg: ChatMessage): number {
  let chars = msg.content.length + 24;
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      chars += tc.toolName.length + 40;
      if (tc.args !== undefined) {
        chars += Math.min(800, JSON.stringify(tc.args).length);
      }
      if (tc.result) {
        chars += Math.min(1200, tc.result.length);
      }
    }
  }
  return Math.ceil(chars / 3.7);
}

export function isContextOverflowError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("context length") ||
    msg.includes("maximum context") ||
    msg.includes("too many tokens") ||
    msg.includes("prompt is too long") ||
    msg.includes("request_too_large") ||
    msg.includes("token limit") ||
    msg.includes("exceeds the model") ||
    msg.includes("context_length_exceeded")
  );
}

export type CompactionSummarizer = (params: {
  instructions: string;
  userPrompt: string;
  modelId: string;
  signal?: AbortSignal;
}) => Promise<string>;

export interface CompactSessionResult {
  compaction: SessionCompaction;
  contextStatus: SessionContextStatus;
}

/**
 * Non-destructive 3-tier context compactor (Claude Code + OpenClaw + Hermes pattern).
 * - Never deletes messages from SQLite.
 * - Archives the full raw conversation to `~/.glados/transcripts/<sessionId>-<ts>.md`.
 * - Delegates summarization to the protected internal `system-compactor` agent.
 * - Stores checkpoints in `session_compactions` and provides safe transcript read/search helpers.
 */
export class SessionCompactor {
  private reactEngine?: ReactEngine;
  private standardsService?: ProjectStandardsService;

  constructor(
    private readonly transcriptsDir: string,
    private readonly configStore: ConfigStore,
    private readonly database: GladosDatabase,
    private readonly modelCatalog: ModelCatalogService,
    private readonly agentRegistry: AgentRegistry,
    private readonly options?: {
      customSummarizer?: CompactionSummarizer;
    }
  ) {}

  setReactEngine(engine: ReactEngine): void {
    this.reactEngine = engine;
  }

  setStandardsService(standards: ProjectStandardsService): void {
    this.standardsService = standards;
  }

  getModelContextWindow(modelId: string): number {
    return this.modelCatalog.getSpec(modelId).contextWindow;
  }

  /**
   * Returns the active 3-tier slice for a session: all messages, the latest compaction checkpoint
   * (if any), and only the unsummarized tail messages strictly after `cutoffMessageId`.
   */
  getActiveHistorySlice(sessionId: string): {
    allMessages: ChatMessage[];
    latestCompaction: SessionCompaction | null;
    activeMessages: ChatMessage[];
  } {
    const allMessages = this.database.getMessages(sessionId);
    const latestCompaction = this.database.getLatestCompaction(sessionId);

    if (!latestCompaction) {
      return { allMessages, latestCompaction: null, activeMessages: allMessages };
    }

    const cutoffIdx = allMessages.findIndex((m) => m.id === latestCompaction.cutoffMessageId);
    if (cutoffIdx === -1) {
      return { allMessages, latestCompaction, activeMessages: allMessages };
    }

    return {
      allMessages,
      latestCompaction,
      activeMessages: allMessages.slice(cutoffIdx + 1),
    };
  }

  async getContextStatus(sessionId: string, modelOverride?: string): Promise<SessionContextStatus> {
    const config = this.configStore.get();
    const session = this.database.getSession(sessionId);
    const effectiveModelId =
      modelOverride?.trim() || session?.modelOverride?.trim() || config.defaultModel;

    // Inspect live Ollama / LM Studio context window if applicable
    const slashIdx = effectiveModelId.indexOf("/");
    if (slashIdx > 0) {
      const providerId = effectiveModelId.slice(0, slashIdx).toLowerCase();
      const modelKey = effectiveModelId.slice(slashIdx + 1);
      if (providerId === "ollama" || providerId === "lmstudio") {
        const providerCfg = config.providers[providerId];
        if (providerCfg?.baseUrl) {
          await this.modelCatalog.inspectLocalModelContext(providerId, providerCfg.baseUrl, modelKey);
        }
      }
    }

    const spec = this.modelCatalog.getSpec(effectiveModelId);
    const { allMessages, latestCompaction, activeMessages } =
      this.getActiveHistorySlice(sessionId);

    let estimatedTokens = SYSTEM_PROMPT_OVERHEAD_TOKENS;
    if (latestCompaction) {
      estimatedTokens += estimateTextTokens(latestCompaction.summary) + 120;
    }
    for (const msg of activeMessages) {
      estimatedTokens += estimateMessageTokens(msg);
    }

    const percentUsed = Number(
      Math.min(100, (estimatedTokens / Math.max(1024, spec.contextWindow)) * 100).toFixed(1)
    );

    return {
      sessionId,
      modelId: effectiveModelId,
      contextWindow: spec.contextWindow,
      maxOutputTokens: spec.maxOutputTokens,
      specSource: spec.source,
      estimatedTokens,
      percentUsed,
      totalMessages: allMessages.length,
      activeMessages: activeMessages.length,
      autoCompactEnabled: config.autoCompactEnabled,
      autoCompactThresholdPercent: config.autoCompactThresholdPercent,
      latestCompaction,
    };
  }

  /**
   * Writes the complete, lossless Markdown transcript of the session to `~/.glados/transcripts/`.
   */
  writeTranscriptArchive(session: ChatSession, messages: ChatMessage[]): string {
    fs.mkdirSync(this.transcriptsDir, { recursive: true });
    const safeSession = session.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `${safeSession}-${stamp}.md`;
    const filePath = path.join(this.transcriptsDir, fileName);

    const lines: string[] = [
      `# Transcripción completa de sesión: ${session.title}`,
      `- Session ID: ${session.id}`,
      `- Agente: ${session.agentName}`,
      `- Archivada: ${new Date().toISOString()}`,
      `- Total de mensajes: ${messages.length}`,
      "",
      "---",
      "",
    ];

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]!;
      const roleLabel = m.role === "user" ? "USUARIO" : m.role === "assistant" ? "GLADOS" : "SISTEMA";
      lines.push(`## [${i + 1}] ${roleLabel} (${m.createdAt}) [id:${m.id}]`);
      lines.push("");
      lines.push(m.content);
      if (m.toolCalls && m.toolCalls.length > 0) {
        lines.push("");
        lines.push("### Tool Calls");
        for (const tc of m.toolCalls) {
          lines.push(`- \`${tc.toolName}\` (${tc.durationMs ?? 0}ms${tc.isError ? ", ERROR" : ""})`);
          if (tc.args !== undefined) {
            lines.push(`  - args: ${JSON.stringify(tc.args).slice(0, 800)}`);
          }
          if (tc.result) {
            lines.push(`  - result: ${tc.result.replace(/\r?\n/g, " ").slice(0, 1200)}`);
          }
        }
      }
      lines.push("");
    }

    fs.writeFileSync(filePath, lines.join("\n"), "utf8");
    return filePath;
  }

  /**
   * Compacts older messages of a session into a structured checkpoint using `system-compactor`,
   * preserving the full raw transcript on disk and keeping the recent tail intact.
   */
  async compactSession(params: {
    sessionId: string;
    modelId?: string;
    focus?: string;
    trigger: CompactionTrigger;
    keepRecentMessages?: number;
    force?: boolean;
    signal?: AbortSignal;
  }): Promise<CompactSessionResult> {
    const session = this.database.getSession(params.sessionId);
    if (!session) {
      throw new Error(`Sesión no encontrada: ${params.sessionId}`);
    }

    const config = this.configStore.get();
    if (this.standardsService) {
      const preCompactHook = await this.standardsService.runHooks({
        projectRoot: config.workspacePath,
        sessionId: params.sessionId,
        event: "PreCompact",
        prompt: params.focus ?? "",
        signal: params.signal,
      });
      if (preCompactHook.blocked) {
        throw new Error(
          `Compactación cancelada por hook PreCompact: ${preCompactHook.blockReason ?? "bloqueada"}`
        );
      }
    }
    const { allMessages, latestCompaction, activeMessages } = this.getActiveHistorySlice(
      params.sessionId
    );

    if (activeMessages.length < 2) {
      throw new Error(
        "La conversación aún es demasiado corta para compactar (hacen falta al menos 2 mensajes activos)."
      );
    }

    const desiredKeep = params.keepRecentMessages ?? config.keepRecentMessages ?? 8;
    // If manual/forced compaction on a medium chat, keep at most half the active tail (min 1)
    const keepCount = params.force
      ? Math.min(desiredKeep, Math.max(1, Math.floor(activeMessages.length / 2)))
      : Math.min(desiredKeep, Math.max(2, activeMessages.length - 2));

    const splitIndex = activeMessages.length - keepCount;
    if (splitIndex <= 0) {
      throw new Error("No hay suficientes mensajes antiguos para compactar todavía.");
    }

    const messagesToCompact = activeMessages.slice(0, splitIndex);
    const cutoffMessage = messagesToCompact[messagesToCompact.length - 1]!;
    const tailMessages = activeMessages.slice(splitIndex);

    const statusBefore = await this.getContextStatus(params.sessionId, params.modelId);
    const transcriptPath = this.writeTranscriptArchive(session, allMessages);

    const compactorAgent = this.agentRegistry.get("system-compactor")!;
    const compactorModelId = compactorAgent.model?.trim() || config.fastModel?.trim() || config.defaultModel;

    const historyText = messagesToCompact
      .map((m, idx) => {
        const who = m.role === "user" ? "Usuario" : m.role === "assistant" ? "GLaDOS" : "Sistema";
        const toolsPart =
          m.toolCalls && m.toolCalls.length > 0
            ? `\n  [Tools ejecutadas: ${m.toolCalls.map((t) => t.toolName).join(", ")}]`
            : "";
        return `[${idx + 1}] ${who}: ${m.content.slice(0, 3500)}${toolsPart}`;
      })
      .join("\n\n");

    const promptParts: string[] = [];
    if (latestCompaction) {
      promptParts.push(
        "### Resumen de compactación anterior (intégralo preservando todo lo vigente):",
        latestCompaction.summary,
        ""
      );
    }
    if (params.focus?.trim()) {
      promptParts.push(
        `### Enfoque prioritario pedido por el usuario:\n${params.focus.trim()}`,
        ""
      );
    }
    promptParts.push(
      `### Mensajes a compactar (${messagesToCompact.length} mensajes; los últimos ${tailMessages.length} mensajes recientes permanecerán intactos aparte):`,
      "",
      historyText.slice(0, 48_000)
    );

    const userPrompt = promptParts.join("\n");

    let summaryText: string;
    if (this.options?.customSummarizer) {
      summaryText = await this.options.customSummarizer({
        instructions: compactorAgent.instructions,
        userPrompt,
        modelId: compactorModelId,
        signal: params.signal,
      });
    } else if (this.reactEngine) {
      const res = await this.reactEngine.runIsolatedTask({
        name: compactorAgent.name,
        instructions: compactorAgent.instructions,
        userPrompt,
        tools: [],
        modelOverride: compactorModelId,
        temperature: compactorAgent.temperature ?? 0.15,
        maxTurns: 2,
        signal: params.signal,
      });
      summaryText = res.text.trim();
    } else {
      throw new Error("ReactEngine no conectado a SessionCompactor.");
    }

    if (!summaryText) {
      throw new Error("El agente system-compactor devolvió un resumen vacío.");
    }

    const tailTokens = tailMessages.reduce((acc, m) => acc + estimateMessageTokens(m), 0);
    const tokensAfter =
      SYSTEM_PROMPT_OVERHEAD_TOKENS + estimateTextTokens(summaryText) + 120 + tailTokens;

    const compaction = this.database.recordCompaction({
      sessionId: params.sessionId,
      cutoffMessageId: cutoffMessage.id,
      summary: summaryText,
      focus: params.focus?.trim() || null,
      transcriptPath,
      tokensBefore: statusBefore.estimatedTokens,
      tokensAfter,
      compactedCount: messagesToCompact.length,
      trigger: params.trigger,
      modelUsed: compactorModelId,
    });

    const contextStatus = await this.getContextStatus(params.sessionId, params.modelId);
    return { compaction, contextStatus };
  }

  /**
   * Builds the system/context injection block describing the latest compaction checkpoint
   * and telling GLaDOS how to inspect the archived lossless transcript if needed.
   */
  formatCompactionContextMessage(compaction: SessionCompaction): string {
    return [
      `[CHECKPOINT DE HISTORIAL COMPACTADO (${compaction.compactedCount} mensajes resumidos el ${compaction.createdAt})]`,
      `Transcripción completa original archivada en: ${compaction.transcriptPath}`,
      "Si necesitas un detalle literal, fragmento de código o dato exacto de la parte anterior de la conversación que no aparezca aquí, usa las herramientas de solo lectura `session_search_transcript` o `session_read_transcript`.",
      "",
      compaction.summary,
    ].join("\n");
  }

  private resolveSafeTranscriptPath(params: {
    transcriptPath?: string;
    sessionId?: string;
  }): string {
    const root = path.resolve(this.transcriptsDir);
    let candidate = params.transcriptPath?.trim();

    if (!candidate && params.sessionId) {
      const latest = this.database.getLatestCompaction(params.sessionId);
      candidate = latest?.transcriptPath;
    }

    if (!candidate) {
      throw new Error("No existe ninguna transcripción archivada para esta sesión.");
    }

    const resolved = path.isAbsolute(candidate)
      ? path.resolve(candidate)
      : path.resolve(root, candidate);
    const rel = path.relative(root, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("Acceso denegado: la ruta está fuera del directorio de transcripciones.");
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Archivo de transcripción no encontrado: ${path.basename(resolved)}`);
    }
    return resolved;
  }

  readTranscript(params: {
    transcriptPath?: string;
    sessionId?: string;
    offset?: number;
    limit?: number;
  }): { filePath: string; totalLines: number; content: string } {
    const filePath = this.resolveSafeTranscriptPath(params);
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split(/\r?\n/);
    const startLine = Math.max(1, params.offset ?? 1);
    const limit = Math.max(1, Math.min(500, params.limit ?? 180));
    const slice = lines.slice(startLine - 1, startLine - 1 + limit);
    const numbered = slice.map((l, i) => `${startLine + i}: ${l}`).join("\n");
    return {
      filePath,
      totalLines: lines.length,
      content: numbered,
    };
  }

  searchTranscript(params: {
    transcriptPath?: string;
    sessionId?: string;
    query: string;
    maxMatches?: number;
  }): { filePath: string; matches: string[] } {
    const filePath = this.resolveSafeTranscriptPath(params);
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split(/\r?\n/);

    let regex: RegExp;
    try {
      regex = new RegExp(params.query, "i");
    } catch {
      regex = new RegExp(params.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    }

    const maxMatches = Math.max(1, Math.min(100, params.maxMatches ?? 30));
    const matches: string[] = [];
    for (let i = 0; i < lines.length && matches.length < maxMatches; i++) {
      const line = lines[i]!;
      if (regex.test(line)) {
        matches.push(`L${i + 1}: ${line.slice(0, 260)}`);
      }
    }
    return { filePath, matches };
  }
}

