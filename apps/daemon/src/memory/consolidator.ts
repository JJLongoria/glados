import fs from "node:fs";
import path from "node:path";
import type { MemoryConsolidationStatus } from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "./vault.js";
import type { ReactEngine } from "../engine/react-loop.js";
import type { CronScheduler } from "../cron/scheduler.js";
import type { AgentRegistry } from "../agents/loader.js";

const NIGHTLY_JOB_NAME = "Consolidación nocturna de memoria";
const DEFAULT_NIGHTLY_CRON = "30 23 * * *";

const VAULT_CONSOLIDATION_TOOLS = [
  "vault_list_folders",
  "vault_create_folder",
  "vault_search",
  "vault_read",
  "vault_write",
  "vault_append_daily",
  "vault_graph",
];

interface PersistedConsolidationState {
  lastRunAt: string | null;
  lastSummary: string | null;
  notesTouched: string[];
  messagesAnalyzed: number;
  sessionsAnalyzed: number;
  lastError: string | null;
}

export type ConsolidationRunner = (params: {
  instructions: string;
  userPrompt: string;
  modelOverride?: string;
}) => Promise<string>;

export interface ConsolidateResult {
  status: MemoryConsolidationStatus;
  summary: string;
  notesTouched: string[];
  messagesAnalyzed: number;
  sessionsAnalyzed: number;
  skipped: boolean;
}

/**
 * Living Brain ("Cerebro Vivo") service.
 * Analyzes recent chat conversations from SQLite, extracts durable facts, preferences,
 * people, projects, decisions, and lessons, and organizes them into the Obsidian Vault
 * with folders and `[[wikilinks]]` so the neural knowledge graph grows organically.
 */
export class MemoryConsolidator {
  private running = false;
  private state: PersistedConsolidationState = {
    lastRunAt: null,
    lastSummary: null,
    notesTouched: [],
    messagesAnalyzed: 0,
    sessionsAnalyzed: 0,
    lastError: null,
  };
  private readonly stateFile: string;
  private cronScheduler?: CronScheduler;

  constructor(
    homeDir: string,
    private readonly database: GladosDatabase,
    private readonly vault: VaultService,
    private readonly options?: {
      reactEngine?: ReactEngine;
      agentRegistry?: AgentRegistry;
      customRunner?: ConsolidationRunner;
    }
  ) {
    this.stateFile = path.join(homeDir, "memory-consolidation.json");
    this.loadState();
  }

  setCronScheduler(scheduler: CronScheduler): void {
    this.cronScheduler = scheduler;
  }

  private loadState(): void {
    if (!fs.existsSync(this.stateFile)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as Partial<PersistedConsolidationState>;
      this.state = {
        lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : null,
        lastSummary: typeof parsed.lastSummary === "string" ? parsed.lastSummary : null,
        notesTouched: Array.isArray(parsed.notesTouched)
          ? parsed.notesTouched.filter((v): v is string => typeof v === "string")
          : [],
        messagesAnalyzed:
          typeof parsed.messagesAnalyzed === "number" ? parsed.messagesAnalyzed : 0,
        sessionsAnalyzed:
          typeof parsed.sessionsAnalyzed === "number" ? parsed.sessionsAnalyzed : 0,
        lastError: typeof parsed.lastError === "string" ? parsed.lastError : null,
      };
    } catch {
      // ignore corrupted state file
    }
  }

  private saveState(): void {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2) + "\n", "utf8");
  }

  private findNightlyJob() {
    if (!this.cronScheduler) return undefined;
    return this.cronScheduler
      .listJobs()
      .find(
        (j) =>
          j.name.toLowerCase() === NIGHTLY_JOB_NAME.toLowerCase() ||
          j.prompt.includes("vault_consolidate")
      );
  }

  getStatus(): MemoryConsolidationStatus {
    const pending = this.database.countMessagesSince(this.state.lastRunAt);
    const nightly = this.findNightlyJob();
    return {
      running: this.running,
      lastRunAt: this.state.lastRunAt,
      lastSummary: this.state.lastSummary,
      notesTouched: this.state.notesTouched,
      messagesAnalyzed: this.state.messagesAnalyzed,
      sessionsAnalyzed: this.state.sessionsAnalyzed,
      pendingMessages: pending.messagesCount,
      pendingSessions: pending.sessionsCount,
      lastError: this.state.lastError,
      nightlyJobId: nightly?.id ?? null,
      nightlyEnabled: Boolean(nightly?.enabled),
      nightlyCronExpr: nightly?.cronExpr ?? DEFAULT_NIGHTLY_CRON,
    };
  }

  configureNightlySchedule(params: {
    enabled: boolean;
    cronExpr?: string;
  }): MemoryConsolidationStatus {
    if (!this.cronScheduler) {
      throw new Error("Cron scheduler no inicializado.");
    }
    const expr = params.cronExpr?.trim() || DEFAULT_NIGHTLY_CRON;
    const existing = this.findNightlyJob();

    if (existing) {
      this.cronScheduler.updateJob(existing.id, {
        enabled: params.enabled,
        cronExpr: expr,
      });
    } else if (params.enabled) {
      this.cronScheduler.createJob({
        name: NIGHTLY_JOB_NAME,
        prompt:
          "Ejecuta `vault_consolidate` para analizar las conversaciones recientes del día, actualizar el Vault Obsidian con nuevas preferencias, personas, proyectos o decisiones usando `[[wikilinks]]`, y devuelve un breve resumen de los cambios.",
        scheduleType: "cron",
        cronExpr: expr,
        enabled: true,
        agentName: "glados",
        allowMutations: false,
        speakResult: false,
        openHud: false,
        appendToDaily: false,
      });
    }

    return this.getStatus();
  }

  async consolidate(options?: {
    hours?: number;
    modelOverride?: string;
    force?: boolean;
  }): Promise<ConsolidateResult> {
    if (this.running) {
      throw new Error("Ya hay una consolidación de memoria en curso. Espera unos segundos.");
    }

    this.running = true;
    try {
      const lookbackSince =
        options?.hours !== undefined
          ? new Date(Date.now() - Math.max(1, options.hours) * 3600_000).toISOString()
          : options?.force
            ? new Date(Date.now() - 48 * 3600_000).toISOString()
            : this.state.lastRunAt;

      const conversations = this.database.getRecentConversationsForConsolidation({
        sinceIso: lookbackSince,
        maxSessions: 12,
        maxMessagesPerSession: 24,
      });

      const totalMessages = conversations.reduce((acc, s) => acc + s.messages.length, 0);
      if (totalMessages === 0) {
        const msg = "No hay conversaciones nuevas desde la última consolidación.";
        return {
          status: this.getStatus(),
          summary: msg,
          notesTouched: [],
          messagesAnalyzed: 0,
          sessionsAnalyzed: 0,
          skipped: true,
        };
      }

      // Snapshot existing Vault notes + mtimes to measure exact notes created/updated
      const beforeNotes = new Map(
        this.vault.listNotes().map((n) => [n.path, `${n.updatedAt}:${n.size}`])
      );
      const existingFolders = this.vault.listFolders();
      const existingNoteList = this.vault
        .listNotes()
        .slice(0, 60)
        .map((n) => `- ${n.path} (${n.title})`)
        .join("\n");

      const transcriptBlocks = conversations.map((c) => {
        const lines = c.messages.map((m) => {
          const speaker = m.role === "user" ? "Usuario" : "GLaDOS";
          return `  [${speaker}]: ${m.content.replace(/\s+/g, " ").trim()}`;
        });
        return `### Sesión: ${c.title} (actualizada ${c.updatedAt})\n${lines.join("\n")}`;
      });

      const systemAgent = this.options?.agentRegistry?.get("system-memory-consolidator");
      const instructions =
        systemAgent?.instructions ??
        [
          "Eres el módulo de Consolidación de Memoria (Cerebro Vivo) de GLaDOS.",
          "Tu objetivo es revisar las conversaciones recientes del usuario y destilar SOLO conocimiento duradero, útil y verificable en el Vault Obsidian.",
          "Reglas estrictas:",
          "1. Ignora charlas triviales, saludos, pruebas puntuales sin valor a futuro o errores transitorios.",
          "2. Organiza las notas en carpetas claras (por ejemplo `Knowledge/`, `Proyectos/`, `Personas/`, `Empresa/`, `Lessons/`, `Flujos/`). Reutiliza carpetas y notas existentes antes de crear duplicados (`vault_search`, `vault_read`).",
          "3. Actualiza `USER.md` si aparecieron preferencias personales, datos clave o hábitos nuevos del usuario (preservando el contenido previo).",
          "4. Conecta siempre ideas relacionadas usando `[[wikilinks]]` y frontmatter YAML con `tags:` para enriquecer el grafo neuronal.",
          "5. Añade una línea breve de cierre en la Daily Note con `vault_append_daily` solo si consolidaste algo relevante.",
          "6. Al terminar, responde en español con un resumen breve (3-6 viñetas) indicando qué notas se crearon o actualizaron.",
        ].join("\n");

      const userPrompt = [
        `Carpetas actuales del Vault: ${existingFolders.length > 0 ? existingFolders.join(", ") : "(solo raíz)"}`,
        "",
        "Notas existentes en el Vault (muestra):",
        existingNoteList || "(ninguna)",
        "",
        `Conversaciones recientes a consolidar (${conversations.length} sesiones, ${totalMessages} mensajes):`,
        "",
        transcriptBlocks.join("\n\n").slice(0, 28_000),
      ].join("\n");

      let summary: string;
      if (this.options?.customRunner) {
        summary = await this.options.customRunner({
          instructions,
          userPrompt,
          modelOverride: options?.modelOverride ?? systemAgent?.model,
        });
      } else if (this.options?.reactEngine) {
        const res = await this.options.reactEngine.runIsolatedTask({
          name: systemAgent?.name ?? "system-memory-consolidator",
          instructions,
          userPrompt,
          tools: systemAgent?.tools.length ? systemAgent.tools : VAULT_CONSOLIDATION_TOOLS,
          modelOverride: options?.modelOverride ?? systemAgent?.model,
          temperature: systemAgent?.temperature ?? 0.2,
          maxTurns: 10,
        });
        summary = res.text || "Consolidación completada.";
      } else {
        throw new Error("No hay motor LLM configurado para consolidar memoria.");
      }

      // Compute exact notes created or modified during consolidation
      const afterNotes = this.vault.listNotes();
      const notesTouched: string[] = [];
      for (const note of afterNotes) {
        const prevSig = beforeNotes.get(note.path);
        const nextSig = `${note.updatedAt}:${note.size}`;
        if (prevSig !== nextSig) {
          notesTouched.push(note.path);
        }
      }

      this.state = {
        lastRunAt: new Date().toISOString(),
        lastSummary: summary.slice(0, 2000),
        notesTouched,
        messagesAnalyzed: totalMessages,
        sessionsAnalyzed: conversations.length,
        lastError: null,
      };
      this.saveState();

      return {
        status: this.getStatus(),
        summary: this.state.lastSummary ?? "",
        notesTouched,
        messagesAnalyzed: totalMessages,
        sessionsAnalyzed: conversations.length,
        skipped: false,
      };
    } catch (err) {
      this.state.lastError = err instanceof Error ? err.message : String(err);
      this.saveState();
      throw err;
    } finally {
      this.running = false;
    }
  }
}

