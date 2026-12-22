import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  AutomationRun,
  AutomationRunStatus,
  FileWatcherActionMode,
  FileWatcherDefinition,
  HeartbeatCheckType,
  HeartbeatRule,
  HeartbeatRuleEvaluation,
  HeartbeatStatus,
  ProjectDefinition,
  ServerWsMessage,
  WebhookActionMode,
  WebhookDefinition,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "../memory/vault.js";
import type { ProjectManager } from "../projects/manager.js";
import type { ReactEngine } from "../engine/react-loop.js";
import type { WorkflowEngine } from "../workflows/engine.js";
import type { OmniDocService } from "../docs/omnidoc.js";
import type { PageIndexService } from "../docs/pageindex.js";
import type { ChannelManager } from "../channels/manager.js";

const execFileAsync = promisify(execFile);

const IGNORED_WATCH_BASENAMES = new Set([
  ".git",
  "node_modules",
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
]);

const IGNORED_TEMP_EXTENSIONS = new Set([
  ".tmp",
  ".temp",
  ".crdownload",
  ".part",
  ".download",
  ".swp",
  ".swo",
  ".lock",
]);

export const DEFAULT_HEARTBEAT_TEMPLATE = `# GLaDOS Heartbeat (Chequeos Ambientales Condicionales)

> Cada sección \`## Nombre\` define una regla ligera que GLaDOS evalúa periódicamente.
> Las condiciones deterministas (\`file_exists\`, \`dir_has_files\`, \`git_dirty\`, \`http_status\`, \`vault_contains\`, \`memory_pending\`) cuestan **0 tokens** si no se cumplen.
> Cuando una regla llama al agente, si no hay nada relevante que notificar, el agente responde \`HEARTBEAT_OK\` y no te interrumpe.

## Revisar propuestas de Auto-Memory pendientes
- check: memory_pending
- enabled: true
- notify: true
- daily: false

Hay propuestas de Auto-Memory pendientes de revisión. Si son 3 o más, prepara un resumen muy breve (2 líneas) invitando a revisar la pestaña Auto-Memory del Vault. Si son menos de 3, responde exactamente HEARTBEAT_OK.

## Bandeja de entrada del Vault
- check: dir_has_files
- target: Inbox
- enabled: false
- notify: true
- daily: true

Revisa los archivos recientes en la carpeta Inbox del Vault y resume si hay algún documento nuevo importante que requiera acción hoy. Si no hay nada relevante, responde HEARTBEAT_OK.

## Estado de un repositorio Git (ejemplo)
- check: git_dirty
- target: C:/ruta/a/tu/proyecto
- enabled: false
- notify: true

Comprueba los cambios sin commitear en el proyecto y recuérdame solo si parece haber trabajo importante pendiente de guardar. Si son cambios menores, responde HEARTBEAT_OK.
`;

export function slugifyWebhookName(raw: string): string {
  const clean = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return clean.length >= 2 ? clean : `hook-${crypto.randomBytes(3).toString("hex")}`;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies inbound webhook authentication using timing-safe checks:
 *  - `X-GLaDOS-Secret: <secret>`
 *  - `X-Gitlab-Token: <secret>`
 *  - `Authorization: Bearer <secret>`
 *  - `?secret=<secret>`
 *  - `X-Hub-Signature-256: sha256=<hmac-sha256(rawBody, secret)>` (GitHub/Stripe standard)
 */
export function verifyWebhookAuth(params: {
  secret: string;
  rawBody: string;
  headers: Record<string, string | undefined>;
  querySecret?: string | null;
}): { ok: boolean; method?: string; reason?: string } {
  const { secret, rawBody, headers, querySecret } = params;
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === "string") lowerHeaders[k.toLowerCase()] = v.trim();
  }

  const directHeader = lowerHeaders["x-glados-secret"];
  if (directHeader) {
    return timingSafeEqualStr(directHeader, secret)
      ? { ok: true, method: "x-glados-secret" }
      : { ok: false, reason: "Invalid X-GLaDOS-Secret header" };
  }

  const gitlabHeader = lowerHeaders["x-gitlab-token"];
  if (gitlabHeader) {
    return timingSafeEqualStr(gitlabHeader, secret)
      ? { ok: true, method: "x-gitlab-token" }
      : { ok: false, reason: "Invalid X-Gitlab-Token header" };
  }

  const authHeader = lowerHeaders["authorization"];
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    return timingSafeEqualStr(token, secret)
      ? { ok: true, method: "bearer" }
      : { ok: false, reason: "Invalid Bearer token" };
  }

  const sig256 = lowerHeaders["x-hub-signature-256"];
  if (sig256) {
    const expected =
      "sha256=" + crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    return timingSafeEqualStr(sig256.toLowerCase(), expected.toLowerCase())
      ? { ok: true, method: "hmac-sha256" }
      : { ok: false, reason: "Invalid X-Hub-Signature-256 HMAC signature" };
  }

  if (querySecret?.trim()) {
    return timingSafeEqualStr(querySecret.trim(), secret)
      ? { ok: true, method: "query" }
      : { ok: false, reason: "Invalid secret query parameter" };
  }

  return {
    ok: false,
    reason:
      "Missing webhook authentication (expected X-GLaDOS-Secret, X-Hub-Signature-256, X-Gitlab-Token, Authorization: Bearer, or ?secret=)",
  };
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => vars[key] ?? "");
}

function summarizeText(text: string): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, " [código] ")
    .replace(/[#*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Automatización completada.";
  return clean.length > 220 ? `${clean.slice(0, 217)}…` : clean;
}

function parseClockMinutes(hhmm: string, fallback: number): number {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return h * 60 + min;
}

export function isWithinActiveHours(start: string, end: string, now = new Date()): boolean {
  const s = parseClockMinutes(start, 8 * 60);
  const e = parseClockMinutes(end, 22 * 60);
  const cur = now.getHours() * 60 + now.getMinutes();
  if (s === e) return true;
  if (s < e) return cur >= s && cur <= e;
  // Wraps across midnight (e.g., 22:00 - 06:00)
  return cur >= s || cur <= e;
}

const VALID_HEARTBEAT_CHECKS = new Set<HeartbeatCheckType>([
  "always",
  "file_exists",
  "dir_has_files",
  "git_dirty",
  "http_status",
  "vault_contains",
  "memory_pending",
]);

export function parseHeartbeatMarkdown(
  content: string,
  sourceFile = "_memory/HEARTBEAT.md",
  defaultProjectId: string | null = null
): HeartbeatRule[] {
  const rules: HeartbeatRule[] = [];
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let currentTitle: string | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentTitle) return;
    let checkType: HeartbeatCheckType = "always";
    let checkTarget = "";
    let enabled = true;
    let projectId: string | null = defaultProjectId;
    let agentName = "glados";
    let notifyChannels = true;
    let speakResult = false;
    let appendToDaily = false;
    const promptLines: string[] = [];

    for (const rawLine of currentLines) {
      const metaMatch = rawLine.match(/^\s*[-*]?\s*([a-zA-Z_]+)\s*:\s*(.+?)\s*$/);
      if (metaMatch && promptLines.length === 0) {
        const key = metaMatch[1]!.toLowerCase();
        const val = metaMatch[2]!.trim();
        if (key === "check") {
          const normalized = val.toLowerCase() as HeartbeatCheckType;
          if (VALID_HEARTBEAT_CHECKS.has(normalized)) checkType = normalized;
          continue;
        }
        if (key === "target") {
          checkTarget = val;
          continue;
        }
        if (key === "enabled") {
          enabled = val.toLowerCase() !== "false" && val !== "0" && val.toLowerCase() !== "no";
          continue;
        }
        if (key === "project" || key === "project_id") {
          projectId = val || defaultProjectId;
          continue;
        }
        if (key === "agent") {
          agentName = val || "glados";
          continue;
        }
        if (key === "notify") {
          notifyChannels = val.toLowerCase() !== "false" && val !== "0";
          continue;
        }
        if (key === "speak") {
          speakResult = val.toLowerCase() === "true" || val === "1";
          continue;
        }
        if (key === "daily") {
          appendToDaily = val.toLowerCase() === "true" || val === "1";
          continue;
        }
      }
      promptLines.push(rawLine);
    }

    const id = `hb_${crypto
      .createHash("sha1")
      .update(`${sourceFile}::${currentTitle}`)
      .digest("hex")
      .slice(0, 10)}`;

    rules.push({
      id,
      title: currentTitle.trim(),
      checkType,
      checkTarget,
      prompt: promptLines.join("\n").trim(),
      projectId,
      agentName,
      enabled,
      notifyChannels,
      speakResult,
      appendToDaily,
      sourceFile,
    });
  };

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2?.[1]) {
      flush();
      currentTitle = h2[1].trim();
      currentLines = [];
    } else if (currentTitle !== null) {
      currentLines.push(line);
    }
  }
  flush();

  return rules;
}

export type ReactiveAgentExecutor = (params: {
  title: string;
  prompt: string;
  agentName: string;
  modelOverride?: string | null;
  projectId?: string | null;
  allowMutations: boolean;
}) => Promise<{ output: string; sessionId: string | null }>;

export interface ReactiveAutomationDeps {
  configStore: ConfigStore;
  database: GladosDatabase;
  vault: VaultService;
  projectManager?: ProjectManager;
  reactEngine?: ReactEngine;
  workflowEngine?: WorkflowEngine;
  omniDoc?: OmniDocService;
  pageIndex?: PageIndexService;
  channelManager?: ChannelManager;
  broadcast: (event: ServerWsMessage) => void;
  customAgentExecutor?: ReactiveAgentExecutor;
}

export class ReactiveAutomationService {
  private readonly activeWatchers = new Map<string, fs.FSWatcher>();
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly processedFingerprints = new Map<string, string>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatRunning = false;
  private lastHeartbeatRunAt: string | null = null;
  private lastHeartbeatTriggeredCount = 0;
  private lastHeartbeatEvaluations: HeartbeatRuleEvaluation[] = [];

  constructor(private readonly deps: ReactiveAutomationDeps) {}

  start(): void {
    this.syncFileWatchers();
    this.startHeartbeatScheduler();
  }

  stop(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    for (const watcher of this.activeWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.activeWatchers.clear();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private resolveProject(projectIdOrName?: string | null): ProjectDefinition | undefined {
    if (!projectIdOrName || !this.deps.projectManager) return undefined;
    const direct = this.deps.projectManager.get(projectIdOrName);
    if (direct) return direct;
    const lower = projectIdOrName.trim().toLowerCase();
    return this.deps.projectManager
      .list()
      .find((p) => p.name.toLowerCase() === lower || p.id.toLowerCase() === lower);
  }

  private async runAgentTurn(params: {
    title: string;
    prompt: string;
    agentName: string;
    modelOverride?: string | null;
    projectId?: string | null;
    allowMutations: boolean;
  }): Promise<{ output: string; sessionId: string | null }> {
    if (this.deps.customAgentExecutor) {
      return this.deps.customAgentExecutor(params);
    }
    if (!this.deps.reactEngine) {
      return { output: params.prompt, sessionId: null };
    }
    const session = this.deps.database.createSession({
      title: params.title,
      agentName: params.agentName || "glados",
      modelOverride: params.modelOverride ?? undefined,
      projectId: params.projectId ?? null,
    });
    const msg = await this.deps.reactEngine.runChatTurn({
      sessionId: session.id,
      userContent: params.prompt,
      agentOverride: params.agentName || "glados",
      modelOverride: params.modelOverride ?? undefined,
      permissionMode: params.allowMutations ? "auto" : "deny",
      desktopMode: "off",
      supportsInteractiveQuestions: false,
      emit: () => {},
    });
    return { output: msg.content, sessionId: session.id };
  }

  private async runWorkflowTemplate(params: {
    templateId: string;
    name: string;
    inputs: Record<string, unknown>;
    projectId?: string | null;
    modelOverride?: string | null;
    allowMutations: boolean;
  }): Promise<{ output: string; sessionId: string | null }> {
    if (!this.deps.workflowEngine || !this.deps.reactEngine) {
      throw new Error("WorkflowEngine no está disponible en este daemon.");
    }
    const project = this.resolveProject(params.projectId);
    const session = this.deps.database.createSession({
      title: params.name,
      agentName: "glados",
      modelOverride: params.modelOverride ?? undefined,
      projectId: project?.id ?? params.projectId ?? null,
    });
    const wfCtx = this.deps.reactEngine.createWorkflowExecutionContext({
      sessionId: session.id,
      projectId: project?.id ?? params.projectId ?? null,
      workspaceRoot: project?.rootPath,
      modelOverride: params.modelOverride ?? undefined,
      permissionMode: params.allowMutations ? "auto" : "deny",
      planMode: !params.allowMutations,
      emit: this.deps.broadcast,
    });
    const run = await this.deps.workflowEngine.executeWorkflow(
      {
        templateId: params.templateId,
        name: params.name,
        inputs: params.inputs,
      },
      wfCtx
    );
    if (run.status === "failed") {
      throw new Error(run.error || "El workflow reactivo falló.");
    }
    const output =
      run.status === "paused_approval"
        ? `Workflow "${run.name}" pausado esperando aprobación: ${run.pendingApproval?.title ?? ""}`
        : run.finalOutput || `Workflow "${run.name}" completado.`;
    return { output, sessionId: session.id };
  }

  private notifyResult(params: {
    sourceId: string;
    runId: string;
    title: string;
    status: AutomationRunStatus;
    output: string;
    sessionId: string | null;
    speakResult: boolean;
    notifyChannels: boolean;
    appendToDaily: boolean;
  }): void {
    const summary = summarizeText(params.output);
    if (params.appendToDaily && params.status === "ok") {
      try {
        this.deps.vault.appendDailyNote(`**[${params.title}]** ${summary}`);
      } catch {
        // ignore daily note write errors
      }
    }
    if (params.status !== "skipped") {
      this.deps.broadcast({
        type: "cron.notification",
        jobId: params.sourceId,
        runId: params.runId,
        jobName: params.title,
        status: params.status === "error" ? "error" : "ok",
        summary,
        fullText: params.output,
        speakResult: params.speakResult,
        openHud: false,
        sessionId: params.sessionId,
        createdAt: new Date().toISOString(),
      });
      if (params.notifyChannels && this.deps.channelManager) {
        void this.deps.channelManager
          .broadcastProactive(params.title, summary)
          .catch(() => {});
      }
    }
  }

  // ==========================================================================
  // 1. Webhooks (Global + Project-scoped)
  // ==========================================================================

  listWebhooks(filter?: { projectId?: string | null; scope?: "all" | "global" | "project" }): WebhookDefinition[] {
    return this.deps.database.listWebhooks(filter);
  }

  createWebhook(input: {
    name: string;
    slug?: string;
    description?: string;
    projectId?: string | null;
    enabled?: boolean;
    actionMode?: WebhookActionMode;
    promptTemplate?: string;
    agentName?: string;
    modelOverride?: string | null;
    workflowTemplateId?: string | null;
    vaultFolder?: string;
    indexPageIndex?: boolean;
    allowMutations?: boolean;
    notifyChannels?: boolean;
    speakResult?: boolean;
    appendToDaily?: boolean;
  }): { webhook: WebhookDefinition; secret: string } {
    const name = input.name.trim();
    if (!name) throw new Error("El nombre del webhook no puede estar vacío.");
    const slug = slugifyWebhookName(input.slug?.trim() || name);
    if (input.projectId) {
      const proj = this.resolveProject(input.projectId);
      if (!proj) throw new Error(`Proyecto no encontrado: ${input.projectId}`);
    }
    const existing = this.deps.database.findWebhookBySlug(slug, input.projectId ?? null);
    if (existing) {
      throw new Error(`Ya existe un webhook con el slug "${slug}" en este ámbito.`);
    }
    return this.deps.database.createWebhook({
      ...input,
      name,
      slug,
      promptTemplate:
        input.promptTemplate?.trim() ||
        "Has recibido el evento webhook '{{slug}}' ({{event}}). Analiza el payload y actúa según corresponda:\n\n```json\n{{payload}}\n```",
    });
  }

  updateWebhook(
    id: string,
    patch: Parameters<GladosDatabase["updateWebhook"]>[1]
  ): WebhookDefinition {
    const normalizedPatch = { ...patch };
    if (normalizedPatch.slug !== undefined) {
      normalizedPatch.slug = slugifyWebhookName(normalizedPatch.slug);
    }
    const updated = this.deps.database.updateWebhook(id, normalizedPatch);
    if (!updated) throw new Error(`Webhook no encontrado: ${id}`);
    return updated.webhook;
  }

  rotateWebhookSecret(id: string): { webhook: WebhookDefinition; secret: string } {
    const newSecret = `whsec_${crypto.randomBytes(24).toString("hex")}`;
    const updated = this.deps.database.updateWebhook(id, { secret: newSecret });
    if (!updated) throw new Error(`Webhook no encontrado: ${id}`);
    return updated;
  }

  revealWebhookSecret(id: string): { webhook: WebhookDefinition; secret: string } {
    const rec = this.deps.database.getWebhookWithSecret(id);
    if (!rec) throw new Error(`Webhook no encontrado: ${id}`);
    return rec;
  }

  deleteWebhook(id: string): boolean {
    return this.deps.database.deleteWebhook(id);
  }

  async triggerWebhook(params: {
    slug: string;
    projectId?: string | null;
    rawBody: string;
    headers?: Record<string, string | undefined>;
    querySecret?: string | null;
    skipAuth?: boolean;
  }): Promise<{
    httpStatus: number;
    ok: boolean;
    error?: string;
    webhook?: WebhookDefinition;
    run?: AutomationRun;
  }> {
    const rec = this.deps.database.findWebhookBySlug(params.slug, params.projectId);
    if (!rec) {
      return { httpStatus: 404, ok: false, error: `Webhook "${params.slug}" no encontrado.` };
    }
    const { webhook, secret } = rec;

    if (!params.skipAuth) {
      const auth = verifyWebhookAuth({
        secret,
        rawBody: params.rawBody,
        headers: params.headers ?? {},
        querySecret: params.querySecret,
      });
      if (!auth.ok) {
        return { httpStatus: 401, ok: false, error: auth.reason || "Unauthorized webhook request" };
      }
    }

    if (!webhook.enabled && !params.skipAuth) {
      return { httpStatus: 403, ok: false, error: `Webhook "${webhook.slug}" está desactivado.` };
    }

    const startedAt = Date.now();
    const project = this.resolveProject(webhook.projectId);
    const headersLower: Record<string, string> = {};
    for (const [k, v] of Object.entries(params.headers ?? {})) {
      if (typeof v === "string") headersLower[k.toLowerCase()] = v;
    }

    let parsedPayload: unknown = params.rawBody;
    try {
      parsedPayload = params.rawBody.trim() ? JSON.parse(params.rawBody) : {};
    } catch {
      parsedPayload = params.rawBody;
    }

    const eventName =
      headersLower["x-github-event"] ||
      headersLower["x-gitlab-event"] ||
      headersLower["x-event-type"] ||
      (typeof parsedPayload === "object" && parsedPayload && "event" in parsedPayload
        ? String((parsedPayload as Record<string, unknown>).event)
        : "webhook.event");

    const prettyPayload =
      typeof parsedPayload === "string"
        ? parsedPayload.slice(0, 12_000)
        : JSON.stringify(parsedPayload, null, 2).slice(0, 12_000);

    const triggerSummary = `${eventName} (${params.rawBody.length} bytes)${project ? ` · proyecto ${project.name}` : " · global"}`;

    let status: AutomationRunStatus = "ok";
    let output = "";
    let errorMsg: string | null = null;
    let sessionId: string | null = null;

    try {
      const vars = {
        slug: webhook.slug,
        name: webhook.name,
        event: eventName,
        payload: prettyPayload,
        project: project?.name ?? "global",
        projectPath: project?.rootPath ?? "",
        headers: JSON.stringify(
          Object.fromEntries(
            Object.entries(headersLower).filter(
              ([k]) => !k.includes("secret") && !k.includes("authorization") && !k.includes("token")
            )
          ),
          null,
          2
        ),
      };

      if (webhook.actionMode === "vault_note") {
        const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const folder = (webhook.vaultFolder || "Inbox/Webhooks").replace(/^\/+|\/+$/g, "");
        const notePath = `${folder}/${webhook.slug}-${ts}.md`;
        const md = [
          `# Webhook: ${webhook.name} (${eventName})`,
          "",
          `- **Slug:** \`${webhook.slug}\``,
          `- **Ámbito:** ${project ? `Proyecto \`${project.name}\`` : "Global"}`,
          `- **Recibido:** ${new Date().toISOString()}`,
          "",
          "## Payload",
          "",
          "```json",
          prettyPayload,
          "```",
          "",
        ].join("\n");
        this.deps.vault.writeNote(notePath, md);
        let indexedNote = "";
        if (webhook.indexPageIndex && this.deps.pageIndex) {
          const doc = await this.deps.pageIndex.indexDocument({
            vaultNotePath: notePath,
            title: `${webhook.name} · ${eventName}`,
            projectId: project?.id ?? null,
          });
          indexedNote = ` + indexado en PageIndex (${doc.doc.nodeCount} nodos)`;
        }
        output = `Payload guardado en el Vault en \`${notePath}\`${indexedNote}.`;
      } else if (webhook.actionMode === "workflow" && webhook.workflowTemplateId) {
        const renderedPrompt = renderTemplate(webhook.promptTemplate || "{{payload}}", vars);
        const res = await this.runWorkflowTemplate({
          templateId: webhook.workflowTemplateId,
          name: `[Webhook] ${webhook.name}`,
          inputs: {
            prompt: renderedPrompt,
            event: eventName,
            slug: webhook.slug,
            payload: parsedPayload,
            project: project?.name ?? null,
          },
          projectId: project?.id ?? webhook.projectId,
          modelOverride: webhook.modelOverride,
          allowMutations: webhook.allowMutations,
        });
        output = res.output;
        sessionId = res.sessionId;
      } else {
        const renderedPrompt = renderTemplate(
          webhook.promptTemplate ||
            "Has recibido un webhook '{{slug}}' ({{event}}):\n\n```json\n{{payload}}\n```",
          vars
        );
        const res = await this.runAgentTurn({
          title: `[Webhook] ${webhook.name}${project ? ` (${project.name})` : ""}`,
          prompt: renderedPrompt,
          agentName: webhook.agentName || "glados",
          modelOverride: webhook.modelOverride,
          projectId: project?.id ?? webhook.projectId,
          allowMutations: webhook.allowMutations,
        });
        output = res.output;
        sessionId = res.sessionId;
      }
    } catch (err) {
      status = "error";
      errorMsg = err instanceof Error ? err.message : String(err);
      output = `Error procesando webhook "${webhook.name}": ${errorMsg}`;
    }

    const durationMs = Date.now() - startedAt;
    const run = this.deps.database.recordAutomationRun({
      sourceType: "webhook",
      sourceId: webhook.id,
      sourceName: webhook.name,
      projectId: project?.id ?? webhook.projectId,
      triggerSummary,
      status,
      output,
      error: errorMsg,
      sessionId,
      durationMs,
    });

    const updated = this.deps.database.updateWebhook(webhook.id, {
      lastTriggeredAt: run.createdAt,
      lastStatus: status,
      lastError: errorMsg,
      incrementTriggerCount: true,
    });

    this.notifyResult({
      sourceId: webhook.id,
      runId: run.id,
      title: `Webhook: ${webhook.name}`,
      status,
      output,
      sessionId,
      speakResult: webhook.speakResult,
      notifyChannels: webhook.notifyChannels,
      appendToDaily: webhook.appendToDaily,
    });

    return {
      httpStatus: status === "error" ? 500 : 200,
      ok: status !== "error",
      error: errorMsg ?? undefined,
      webhook: updated?.webhook ?? webhook,
      run,
    };
  }

  // ==========================================================================
  // 2. Reactive File Watchers (Global + Project-scoped)
  // ==========================================================================

  listFileWatchers(filter?: { projectId?: string | null; scope?: "all" | "global" | "project" }): FileWatcherDefinition[] {
    return this.deps.database.listFileWatchers(filter);
  }

  resolveWatcherDirectory(watcher: Pick<FileWatcherDefinition, "watchPath" | "projectId">): string {
    const raw = watcher.watchPath.trim();
    if (path.isAbsolute(raw)) return path.resolve(raw);
    if (watcher.projectId) {
      const project = this.resolveProject(watcher.projectId);
      if (project) return path.resolve(project.rootPath, raw);
    }
    return path.resolve(this.deps.configStore.get().vaultPath, raw);
  }

  createFileWatcher(input: {
    name: string;
    watchPath: string;
    projectId?: string | null;
    recursive?: boolean;
    extensions?: string[];
    debounceMs?: number;
    enabled?: boolean;
    actionMode?: FileWatcherActionMode;
    vaultFolder?: string;
    indexPageIndex?: boolean;
    promptTemplate?: string;
    agentName?: string;
    modelOverride?: string | null;
    workflowTemplateId?: string | null;
    allowMutations?: boolean;
    notifyChannels?: boolean;
    speakResult?: boolean;
    appendToDaily?: boolean;
  }): FileWatcherDefinition {
    if (!input.name.trim()) throw new Error("El nombre del File Watcher no puede estar vacío.");
    if (!input.watchPath.trim()) throw new Error("La ruta a vigilar no puede estar vacía.");
    const created = this.deps.database.createFileWatcher(input);
    this.syncFileWatchers();
    return created;
  }

  updateFileWatcher(
    id: string,
    patch: Parameters<GladosDatabase["updateFileWatcher"]>[1]
  ): FileWatcherDefinition {
    const updated = this.deps.database.updateFileWatcher(id, patch);
    if (!updated) throw new Error(`File Watcher no encontrado: ${id}`);
    this.syncFileWatchers();
    return updated;
  }

  deleteFileWatcher(id: string): boolean {
    const deleted = this.deps.database.deleteFileWatcher(id);
    this.syncFileWatchers();
    return deleted;
  }

  syncFileWatchers(): void {
    const all = this.deps.database.listFileWatchers();
    const wantedIds = new Set(all.filter((w) => w.enabled).map((w) => w.id));

    for (const [id, handle] of this.activeWatchers.entries()) {
      if (!wantedIds.has(id)) {
        try {
          handle.close();
        } catch {
          // ignore
        }
        this.activeWatchers.delete(id);
      }
    }

    for (const watcher of all) {
      if (!watcher.enabled) continue;
      if (this.activeWatchers.has(watcher.id)) {
        // Re-bind in case watchPath/recursive changed
        try {
          this.activeWatchers.get(watcher.id)?.close();
        } catch {
          // ignore
        }
        this.activeWatchers.delete(watcher.id);
      }
      const dir = this.resolveWatcherDirectory(watcher);
      if (!fs.existsSync(dir)) {
        continue;
      }
      try {
        const fsWatcher = fs.watch(dir, { recursive: watcher.recursive }, (_eventType, filename) => {
          if (!filename) return;
          const relName = String(filename);
          const fullPath = path.resolve(dir, relName);
          this.scheduleWatchedFile(watcher.id, fullPath);
        });
        fsWatcher.on("error", () => {
          // Keep daemon resilient if folder is moved/unmounted
        });
        this.activeWatchers.set(watcher.id, fsWatcher);
      } catch {
        // Ignore folders that cannot be watched on this platform
      }
    }
  }

  private matchesWatcherFile(watcher: FileWatcherDefinition, filePath: string): boolean {
    const segments = filePath.split(/[\\/]/);
    if (segments.some((seg) => IGNORED_WATCH_BASENAMES.has(seg))) return false;
    const base = path.basename(filePath);
    if (!base || base.startsWith("~$") || base.startsWith(".")) return false;
    const ext = path.extname(base).toLowerCase();
    if (IGNORED_TEMP_EXTENSIONS.has(ext)) return false;
    if (watcher.extensions.length === 0 || watcher.extensions.includes("*")) return true;
    return watcher.extensions.includes(ext);
  }

  private scheduleWatchedFile(watcherId: string, filePath: string): void {
    const watcher = this.deps.database.getFileWatcher(watcherId);
    if (!watcher || !watcher.enabled) return;
    if (!this.matchesWatcherFile(watcher, filePath)) return;

    const timerKey = `${watcherId}::${filePath}`;
    const existing = this.debounceTimers.get(timerKey);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(timerKey);
      void this.processWatchedFile(watcherId, filePath).catch(() => {});
    }, Math.max(200, watcher.debounceMs));

    this.debounceTimers.set(timerKey, timer);
  }

  async processWatchedFile(
    watcherId: string,
    filePath: string,
    opts?: { force?: boolean }
  ): Promise<AutomationRun | null> {
    const watcher = this.deps.database.getFileWatcher(watcherId);
    if (!watcher) throw new Error(`File Watcher no encontrado: ${watcherId}`);
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    if (!this.matchesWatcherFile(watcher, filePath)) return null;

    const fingerprint = `${stat.mtimeMs}:${stat.size}`;
    const fpKey = `${watcherId}::${path.resolve(filePath)}`;
    if (!opts?.force && this.processedFingerprints.get(fpKey) === fingerprint) {
      return null;
    }
    this.processedFingerprints.set(fpKey, fingerprint);

    const startedAt = Date.now();
    const project = this.resolveProject(watcher.projectId);
    const fileName = path.basename(filePath);
    let status: AutomationRunStatus = "ok";
    let output = "";
    let errorMsg: string | null = null;
    let sessionId: string | null = null;

    try {
      if (watcher.actionMode === "omnidoc_vault") {
        if (!this.deps.omniDoc) {
          throw new Error("OmniDocService no está disponible.");
        }
        const converted = await this.deps.omniDoc.convert({
          source: filePath,
          saveToVault: true,
          vaultFolder: watcher.vaultFolder || "Inbox/Watched",
        });
        let pageIndexNote = "";
        if (watcher.indexPageIndex && this.deps.pageIndex) {
          const indexed = await this.deps.pageIndex.indexDocument({
            source: filePath,
            title: converted.metadata.title,
            projectId: project?.id ?? null,
            vaultNotePath: converted.savedVaultPath ?? undefined,
          });
          pageIndexNote = ` e indexado en PageIndex (${indexed.doc.nodeCount} nodos)`;
        }
        output = `Archivo \`${fileName}\` convertido (${converted.metadata.format}, ${converted.metadata.wordCount} palabras) → Vault \`${converted.savedVaultPath ?? ""}\`${pageIndexNote}.`;
      } else if (watcher.actionMode === "workflow" && watcher.workflowTemplateId) {
        const prompt = renderTemplate(
          watcher.promptTemplate || "Procesa el nuevo archivo detectado: {{filePath}}",
          {
            filePath,
            fileName,
            watchPath: watcher.watchPath,
            project: project?.name ?? "global",
          }
        );
        const res = await this.runWorkflowTemplate({
          templateId: watcher.workflowTemplateId,
          name: `[Watcher] ${watcher.name} · ${fileName}`,
          inputs: {
            prompt,
            filePath,
            fileName,
            project: project?.name ?? null,
          },
          projectId: project?.id ?? watcher.projectId,
          modelOverride: watcher.modelOverride,
          allowMutations: watcher.allowMutations,
        });
        output = res.output;
        sessionId = res.sessionId;
      } else {
        let previewMd = "";
        if (this.deps.omniDoc) {
          try {
            const conv = await this.deps.omniDoc.convert({
              source: filePath,
              saveToVault: false,
            });
            previewMd = conv.markdown.slice(0, 6000);
          } catch {
            // fallback without pre-conversion
          }
        }
        const prompt = renderTemplate(
          watcher.promptTemplate ||
            "Se detectó un nuevo archivo en `{{watchPath}}`: **{{fileName}}** (`{{filePath}}`). Analízalo y resume lo más relevante.\n\n{{markdown}}",
          {
            filePath,
            fileName,
            watchPath: watcher.watchPath,
            project: project?.name ?? "global",
            markdown: previewMd,
          }
        );
        const res = await this.runAgentTurn({
          title: `[Watcher] ${watcher.name} · ${fileName}`,
          prompt,
          agentName: watcher.agentName || "glados",
          modelOverride: watcher.modelOverride,
          projectId: project?.id ?? watcher.projectId,
          allowMutations: watcher.allowMutations,
        });
        output = res.output;
        sessionId = res.sessionId;
      }
    } catch (err) {
      status = "error";
      errorMsg = err instanceof Error ? err.message : String(err);
      output = `Error procesando "${fileName}" en watcher "${watcher.name}": ${errorMsg}`;
    }

    const durationMs = Date.now() - startedAt;
    const run = this.deps.database.recordAutomationRun({
      sourceType: "watcher",
      sourceId: watcher.id,
      sourceName: watcher.name,
      projectId: project?.id ?? watcher.projectId,
      triggerSummary: `${fileName} (${stat.size} bytes)`,
      status,
      output,
      error: errorMsg,
      sessionId,
      durationMs,
    });

    this.deps.database.updateFileWatcher(watcher.id, {
      lastTriggeredAt: run.createdAt,
      lastFile: fileName,
      lastStatus: status,
      lastError: errorMsg,
      incrementTriggerCount: true,
    });

    this.notifyResult({
      sourceId: watcher.id,
      runId: run.id,
      title: `Watcher: ${watcher.name}`,
      status,
      output,
      sessionId,
      speakResult: watcher.speakResult,
      notifyChannels: watcher.notifyChannels,
      appendToDaily: watcher.appendToDaily,
    });

    return run;
  }

  async scanWatcherNow(watcherId: string, maxFiles = 10): Promise<AutomationRun[]> {
    const watcher = this.deps.database.getFileWatcher(watcherId);
    if (!watcher) throw new Error(`File Watcher no encontrado: ${watcherId}`);
    const dir = this.resolveWatcherDirectory(watcher);
    if (!fs.existsSync(dir)) {
      throw new Error(`La carpeta vigilada no existe: ${dir}`);
    }

    const collected: string[] = [];
    const walk = (cur: string, depth: number) => {
      if (collected.length >= maxFiles || depth > 4) return;
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (IGNORED_WATCH_BASENAMES.has(entry.name)) continue;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          if (watcher.recursive) walk(full, depth + 1);
        } else if (entry.isFile() && this.matchesWatcherFile(watcher, full)) {
          collected.push(full);
          if (collected.length >= maxFiles) break;
        }
      }
    };
    walk(dir, 0);

    const runs: AutomationRun[] = [];
    for (const file of collected) {
      const r = await this.processWatchedFile(watcherId, file, { force: true });
      if (r) runs.push(r);
    }
    return runs;
  }

  // ==========================================================================
  // 3. Conditional Environmental Heartbeat (`HEARTBEAT.md`)
  // ==========================================================================

  private getHeartbeatVaultPath(): string {
    return this.deps.configStore.get().heartbeatFilePath || "_memory/HEARTBEAT.md";
  }

  ensureHeartbeatFile(): string {
    const rel = this.getHeartbeatVaultPath();
    const existing = this.deps.vault.readNote(rel);
    if (!existing) {
      this.deps.vault.writeNote(rel, DEFAULT_HEARTBEAT_TEMPLATE);
      return DEFAULT_HEARTBEAT_TEMPLATE;
    }
    return existing.content;
  }

  saveHeartbeatContent(content: string): HeartbeatStatus {
    const rel = this.getHeartbeatVaultPath();
    this.deps.vault.writeNote(rel, content);
    return this.getHeartbeatStatus();
  }

  updateHeartbeatConfig(patch: {
    enabled?: boolean;
    intervalMinutes?: number;
    activeStart?: string;
    activeEnd?: string;
    filePath?: string;
  }): HeartbeatStatus {
    const cfgPatch: Record<string, unknown> = {};
    if (patch.enabled !== undefined) cfgPatch.heartbeatEnabled = patch.enabled;
    if (patch.intervalMinutes !== undefined) {
      cfgPatch.heartbeatIntervalMinutes = Math.max(1, Math.min(1440, Math.round(patch.intervalMinutes)));
    }
    if (patch.activeStart !== undefined) cfgPatch.heartbeatActiveStart = patch.activeStart.trim();
    if (patch.activeEnd !== undefined) cfgPatch.heartbeatActiveEnd = patch.activeEnd.trim();
    if (patch.filePath !== undefined && patch.filePath.trim()) {
      cfgPatch.heartbeatFilePath = patch.filePath.trim();
    }
    this.deps.configStore.update(cfgPatch);
    if (patch.enabled) {
      this.ensureHeartbeatFile();
    }
    this.startHeartbeatScheduler();
    return this.getHeartbeatStatus();
  }

  private collectAllHeartbeatRules(): {
    fileExists: boolean;
    content: string;
    rules: HeartbeatRule[];
  } {
    const rel = this.getHeartbeatVaultPath();
    const note = this.deps.vault.readNote(rel);
    const fileExists = Boolean(note);
    const content = note?.content ?? DEFAULT_HEARTBEAT_TEMPLATE;
    const rules = parseHeartbeatMarkdown(content, rel, null);

    // Also discover optional per-project `<projectRoot>/.glados/HEARTBEAT.md`
    if (this.deps.projectManager) {
      for (const proj of this.deps.projectManager.list()) {
        const projHb = path.join(proj.rootPath, ".glados", "HEARTBEAT.md");
        if (fs.existsSync(projHb)) {
          try {
            const raw = fs.readFileSync(projHb, "utf8");
            rules.push(
              ...parseHeartbeatMarkdown(raw, `${proj.name}/.glados/HEARTBEAT.md`, proj.id)
            );
          } catch {
            // ignore unreadable project heartbeat
          }
        }
      }
    }

    return { fileExists, content, rules };
  }

  getHeartbeatStatus(): HeartbeatStatus {
    const cfg = this.deps.configStore.get();
    const { fileExists, content, rules } = this.collectAllHeartbeatRules();
    const within = isWithinActiveHours(cfg.heartbeatActiveStart, cfg.heartbeatActiveEnd);
    const nextRunAt =
      cfg.heartbeatEnabled && this.lastHeartbeatRunAt
        ? new Date(
            new Date(this.lastHeartbeatRunAt).getTime() + cfg.heartbeatIntervalMinutes * 60_000
          ).toISOString()
        : cfg.heartbeatEnabled
          ? new Date(Date.now() + cfg.heartbeatIntervalMinutes * 60_000).toISOString()
          : null;

    return {
      enabled: cfg.heartbeatEnabled,
      intervalMinutes: cfg.heartbeatIntervalMinutes,
      activeStart: cfg.heartbeatActiveStart,
      activeEnd: cfg.heartbeatActiveEnd,
      withinActiveHours: within,
      filePath: this.getHeartbeatVaultPath(),
      fileExists,
      content,
      rules,
      lastRunAt: this.lastHeartbeatRunAt,
      nextRunAt,
      lastTriggeredCount: this.lastHeartbeatTriggeredCount,
      lastEvaluations: this.lastHeartbeatEvaluations,
    };
  }

  private startHeartbeatScheduler(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    const cfg = this.deps.configStore.get();
    if (!cfg.heartbeatEnabled) return;
    const ms = Math.max(60_000, cfg.heartbeatIntervalMinutes * 60_000);
    this.heartbeatTimer = setInterval(() => {
      void this.runHeartbeatCycle({ force: false }).catch(() => {});
    }, ms);
  }

  private resolveRulePath(target: string, projectId: string | null): string {
    const raw = target.trim();
    if (path.isAbsolute(raw)) return path.resolve(raw);
    if (projectId) {
      const proj = this.resolveProject(projectId);
      if (proj) return path.resolve(proj.rootPath, raw);
    }
    return path.resolve(this.deps.configStore.get().vaultPath, raw);
  }

  private async evaluateHeartbeatCondition(
    rule: HeartbeatRule
  ): Promise<{ met: boolean; detail: string }> {
    switch (rule.checkType) {
      case "always":
        return { met: true, detail: "Chequeo periódico incondicional (sujeto a supresión HEARTBEAT_OK)" };

      case "memory_pending": {
        const counts = this.deps.database.countMemoryProposalsByStatus();
        return {
          met: counts.pending > 0,
          detail:
            counts.pending > 0
              ? `${counts.pending} propuesta(s) de Auto-Memory pendientes`
              : "0 propuestas pendientes",
        };
      }

      case "file_exists": {
        if (!rule.checkTarget) return { met: false, detail: "Sin ruta objetivo" };
        const full = this.resolveRulePath(rule.checkTarget, rule.projectId);
        const exists = fs.existsSync(full);
        return { met: exists, detail: exists ? `Archivo encontrado: ${full}` : `No existe: ${full}` };
      }

      case "dir_has_files": {
        if (!rule.checkTarget) return { met: false, detail: "Sin carpeta objetivo" };
        const full = this.resolveRulePath(rule.checkTarget, rule.projectId);
        if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
          return { met: false, detail: `Carpeta no encontrada: ${full}` };
        }
        const files = fs
          .readdirSync(full, { withFileTypes: true })
          .filter(
            (e) =>
              e.isFile() &&
              !e.name.startsWith(".") &&
              !e.name.startsWith("~$") &&
              !IGNORED_TEMP_EXTENSIONS.has(path.extname(e.name).toLowerCase())
          );
        return {
          met: files.length > 0,
          detail:
            files.length > 0
              ? `${files.length} archivo(s) en ${rule.checkTarget}: ${files
                  .slice(0, 5)
                  .map((f) => f.name)
                  .join(", ")}`
              : `Carpeta vacía (${rule.checkTarget})`,
        };
      }

      case "git_dirty": {
        const targetDir = rule.checkTarget
          ? this.resolveRulePath(rule.checkTarget, rule.projectId)
          : rule.projectId
            ? this.resolveProject(rule.projectId)?.rootPath
            : this.deps.configStore.get().workspacePath;
        if (!targetDir || !fs.existsSync(targetDir)) {
          return { met: false, detail: `Repositorio no encontrado: ${targetDir ?? "(vacío)"}` };
        }
        try {
          const { stdout } = await execFileAsync("git", ["status", "--porcelain"], {
            cwd: targetDir,
            timeout: 5000,
          });
          const changedLines = stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          return {
            met: changedLines.length > 0,
            detail:
              changedLines.length > 0
                ? `${changedLines.length} cambio(s) sin commitear en ${path.basename(targetDir)}`
                : `Árbol Git limpio en ${path.basename(targetDir)}`,
          };
        } catch (err) {
          return {
            met: false,
            detail: `No es un repositorio Git válido: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      case "http_status": {
        if (!rule.checkTarget) return { met: false, detail: "Sin URL objetivo" };
        try {
          const res = await fetch(rule.checkTarget, {
            method: "GET",
            signal: AbortSignal.timeout(5000),
          });
          const unhealthy = !res.ok;
          return {
            met: unhealthy,
            detail: unhealthy
              ? `HTTP ${res.status} en ${rule.checkTarget}`
              : `HTTP ${res.status} OK en ${rule.checkTarget}`,
          };
        } catch (err) {
          return {
            met: true,
            detail: `Error de conexión en ${rule.checkTarget}: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      case "vault_contains": {
        if (!rule.checkTarget) return { met: false, detail: "Sin término de búsqueda" };
        const hits = this.deps.vault.search(rule.checkTarget, 5);
        return {
          met: hits.length > 0,
          detail:
            hits.length > 0
              ? `${hits.length} nota(s) en el Vault coinciden con "${rule.checkTarget}": ${hits
                  .map((h) => h.path)
                  .join(", ")}`
              : `Sin coincidencias en el Vault para "${rule.checkTarget}"`,
        };
      }
    }
  }

  async runHeartbeatCycle(opts?: { force?: boolean }): Promise<{
    ranAt: string;
    skippedOutsideActiveHours: boolean;
    triggeredCount: number;
    evaluations: HeartbeatRuleEvaluation[];
    runs: AutomationRun[];
  }> {
    const cfg = this.deps.configStore.get();
    const now = new Date();
    const ranAt = now.toISOString();

    if (!opts?.force && !isWithinActiveHours(cfg.heartbeatActiveStart, cfg.heartbeatActiveEnd, now)) {
      return {
        ranAt,
        skippedOutsideActiveHours: true,
        triggeredCount: 0,
        evaluations: [],
        runs: [],
      };
    }

    if (this.heartbeatRunning) {
      throw new Error("Ya hay un ciclo de Heartbeat ejecutándose.");
    }
    this.heartbeatRunning = true;

    const evaluations: HeartbeatRuleEvaluation[] = [];
    const runs: AutomationRun[] = [];
    let triggeredCount = 0;

    try {
      const { rules } = this.collectAllHeartbeatRules();
      const enabledRules = rules.filter((r) => r.enabled);

      for (const rule of enabledRules) {
        const ruleStart = Date.now();
        try {
          const cond = await this.evaluateHeartbeatCondition(rule);
          if (!cond.met) {
            evaluations.push({
              ruleId: rule.id,
              title: rule.title,
              checkType: rule.checkType,
              checkTarget: rule.checkTarget,
              conditionMet: false,
              conditionDetail: cond.detail,
              status: "skipped",
              output: "",
              durationMs: Date.now() - ruleStart,
            });
            continue;
          }

          let output = cond.detail;
          let sessionId: string | null = null;
          let suppressed = false;

          if (rule.prompt.trim()) {
            const evalPrompt = [
              `[HEARTBEAT AMBIENTAL: ${rule.title}]`,
              `Condición activada (${rule.checkType}): ${cond.detail}`,
              "",
              "Instrucción de la regla:",
              rule.prompt,
              "",
              "REGLA DE SILENCIO: Si tras comprobarlo no hay nada urgente ni accionable que requiera interrumpir al usuario, responde EXACTAMENTE `HEARTBEAT_OK` y nada más.",
            ].join("\n");

            const res = await this.runAgentTurn({
              title: `[Heartbeat] ${rule.title}`,
              prompt: evalPrompt,
              agentName: rule.agentName || "glados",
              projectId: rule.projectId,
              allowMutations: false,
            });
            output = res.output.trim();
            sessionId = res.sessionId;
            if (/^HEARTBEAT_OK\b/i.test(output)) {
              suppressed = true;
            }
          }

          const durationMs = Date.now() - ruleStart;
          const runStatus: AutomationRunStatus = suppressed ? "skipped" : "ok";
          const run = this.deps.database.recordAutomationRun({
            sourceType: "heartbeat",
            sourceId: rule.id,
            sourceName: rule.title,
            projectId: rule.projectId,
            triggerSummary: `${rule.checkType}: ${cond.detail}`,
            status: runStatus,
            output: suppressed ? "HEARTBEAT_OK (suprimido sin molestar al usuario)" : output,
            error: null,
            sessionId,
            durationMs,
          });
          runs.push(run);

          if (!suppressed) {
            triggeredCount += 1;
            this.notifyResult({
              sourceId: rule.id,
              runId: run.id,
              title: `Heartbeat: ${rule.title}`,
              status: "ok",
              output,
              sessionId,
              speakResult: rule.speakResult,
              notifyChannels: rule.notifyChannels,
              appendToDaily: rule.appendToDaily,
            });
          }

          evaluations.push({
            ruleId: rule.id,
            title: rule.title,
            checkType: rule.checkType,
            checkTarget: rule.checkTarget,
            conditionMet: true,
            conditionDetail: cond.detail,
            status: suppressed ? "skipped" : "triggered",
            output: suppressed ? "HEARTBEAT_OK" : output,
            durationMs,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const durationMs = Date.now() - ruleStart;
          const run = this.deps.database.recordAutomationRun({
            sourceType: "heartbeat",
            sourceId: rule.id,
            sourceName: rule.title,
            projectId: rule.projectId,
            triggerSummary: `${rule.checkType}: error`,
            status: "error",
            output: `Error evaluando regla Heartbeat "${rule.title}": ${msg}`,
            error: msg,
            sessionId: null,
            durationMs,
          });
          runs.push(run);
          evaluations.push({
            ruleId: rule.id,
            title: rule.title,
            checkType: rule.checkType,
            checkTarget: rule.checkTarget,
            conditionMet: false,
            conditionDetail: msg,
            status: "error",
            output: msg,
            durationMs,
          });
        }
      }

      this.lastHeartbeatRunAt = ranAt;
      this.lastHeartbeatTriggeredCount = triggeredCount;
      this.lastHeartbeatEvaluations = evaluations;
      return {
        ranAt,
        skippedOutsideActiveHours: false,
        triggeredCount,
        evaluations,
        runs,
      };
    } finally {
      this.heartbeatRunning = false;
    }
  }

  listRuns(filter?: {
    sourceType?: "webhook" | "watcher" | "heartbeat";
    sourceId?: string;
    projectId?: string | null;
    limit?: number;
  }): AutomationRun[] {
    return this.deps.database.listAutomationRuns(filter);
  }
}
