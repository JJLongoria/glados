import type { CronJob, CronRun, CronScheduleType, ServerWsMessage } from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "../memory/vault.js";
import type { ReactEngine } from "../engine/react-loop.js";
import type { OverlayManager } from "../overlay/manager.js";
import type { ChannelManager } from "../channels/manager.js";
import type { WorkflowEngine } from "../workflows/engine.js";
import type { ProjectManager } from "../projects/manager.js";

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseCronField(
  field: string,
  min: number,
  max: number,
  normalize?: (v: number) => number
): { values: Set<number>; wildcard: boolean } {
  const trimmed = field.trim();
  if (!trimmed) throw new Error("Empty cron field.");

  const wildcard = trimmed === "*";
  const values = new Set<number>();

  for (const part of trimmed.split(",")) {
    const seg = part.trim();
    if (!seg) throw new Error(`Invalid cron segment in "${field}".`);

    const [rangePart, stepPart] = seg.split("/");
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${stepPart}" in "${field}".`);
    }

    let start = min;
    let end = max;

    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart!.includes("-")) {
      const [aStr, bStr] = rangePart!.split("-");
      start = Number(aStr);
      end = Number(bStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw new Error(`Invalid cron range "${rangePart}" in "${field}".`);
      }
    } else {
      const single = Number(rangePart);
      if (!Number.isInteger(single)) {
        throw new Error(`Invalid cron number "${rangePart}" in "${field}".`);
      }
      start = single;
      end = stepPart !== undefined ? max : single;
    }

    if (start < min || end > max) {
      throw new Error(`Cron value out of bounds (${min}-${max}) in "${field}".`);
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalize ? normalize(v) : v);
    }
  }

  if (values.size === 0) {
    throw new Error(`Cron field "${field}" matched no values.`);
  }
  return { values, wildcard };
}

export function parseCronExpression(expr: string): ParsedCron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(
      `Invalid cron expression "${expr}". Expected 5 fields: "minute hour day-of-month month day-of-week" (e.g. "0 9 * * 1-5").`
    );
  }
  const minF = parseCronField(parts[0]!, 0, 59);
  const hourF = parseCronField(parts[1]!, 0, 23);
  const domF = parseCronField(parts[2]!, 1, 31);
  const monF = parseCronField(parts[3]!, 1, 12);
  const dowF = parseCronField(parts[4]!, 0, 7, (v) => (v === 7 ? 0 : v));

  return {
    minutes: minF.values,
    hours: hourF.values,
    daysOfMonth: domF.values,
    months: monF.values,
    daysOfWeek: dowF.values,
    domWildcard: domF.wildcard,
    dowWildcard: dowF.wildcard,
  };
}

/**
 * Computes the next local-time execution timestamp (ISO string) strictly after `fromDate`.
 */
export function computeNextCronRun(expr: string, fromDate = new Date()): string {
  const parsed = parseCronExpression(expr);

  // Start at the next whole minute
  const cursor = new Date(fromDate.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  const maxDate = new Date(fromDate.getTime() + 1000 * 60 * 60 * 24 * 366 * 2);

  while (cursor <= maxDate) {
    const month = cursor.getMonth() + 1;
    if (!parsed.months.has(month)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getDate();
    const dow = cursor.getDay();
    const domMatch = parsed.daysOfMonth.has(dom);
    const dowMatch = parsed.daysOfWeek.has(dow);
    const dayMatches =
      parsed.domWildcard && parsed.dowWildcard
        ? true
        : parsed.domWildcard
          ? dowMatch
          : parsed.dowWildcard
            ? domMatch
            : domMatch || dowMatch;

    if (!dayMatches) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }

    const hour = cursor.getHours();
    if (!parsed.hours.has(hour)) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }

    const minute = cursor.getMinutes();
    if (!parsed.minutes.has(minute)) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }

    return cursor.toISOString();
  }

  throw new Error(`Could not find a next run within 2 years for cron "${expr}".`);
}

function summarizeOutput(text: string): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, " [código] ")
    .replace(/[#*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Tarea completada.";
  return clean.length > 220 ? `${clean.slice(0, 217)}…` : clean;
}

export interface CreateCronJobInput {
  name: string;
  prompt: string;
  scheduleType: CronScheduleType;
  cronExpr?: string | null;
  runAt?: string | null;
  delayMinutes?: number;
  enabled?: boolean;
  agentName?: string;
  modelOverride?: string | null;
  allowMutations?: boolean;
  speakResult?: boolean;
  openHud?: boolean;
  appendToDaily?: boolean;
  workflowTemplateId?: string | null;
  projectId?: string | null;
}

export type CronJobExecutor = (job: CronJob) => Promise<{
  output: string;
  sessionId: string | null;
}>;

/**
 * Lightweight SQLite-backed cron & one-shot reminder scheduler for GLaDOS.
 */
export class CronScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly runningJobIds = new Set<string>();
  private readonly executor: CronJobExecutor;
  private readonly overlayManager?: OverlayManager;
  private readonly channelManager?: ChannelManager;

  constructor(
    private readonly database: GladosDatabase,
    private readonly vault: VaultService,
    private readonly broadcast: (event: ServerWsMessage) => void,
    options?: {
      reactEngine?: ReactEngine;
      workflowEngine?: WorkflowEngine;
      projectManager?: ProjectManager;
      customExecutor?: CronJobExecutor;
      overlayManager?: OverlayManager;
      channelManager?: ChannelManager;
    }
  ) {
    this.overlayManager = options?.overlayManager;
    this.channelManager = options?.channelManager;
    if (options?.customExecutor) {
      this.executor = options.customExecutor;
    } else if (options?.reactEngine) {
      const engine = options.reactEngine;
      const wfEngine = options.workflowEngine;
      const projMgr = options.projectManager;
      this.executor = async (job) => {
        const session = this.database.createSession({
          title: `[Rutina] ${job.name}`,
          agentName: job.agentName || "glados",
          modelOverride: job.modelOverride ?? undefined,
          projectId: job.projectId ?? null,
        });

        // Phase 21.5: Direct Workflow Template Execution from Scheduled Cron Routines (OpenClaw style)
        if (job.workflowTemplateId && wfEngine) {
          const project = job.projectId ? projMgr?.get(job.projectId) : undefined;
          const wfCtx = engine.createWorkflowExecutionContext({
            sessionId: session.id,
            projectId: job.projectId ?? null,
            workspaceRoot: project?.rootPath,
            modelOverride: job.modelOverride ?? undefined,
            permissionMode: job.allowMutations ? "auto" : "deny",
            planMode: !job.allowMutations,
            emit: this.broadcast,
          });
          const run = await wfEngine.executeWorkflow(
            {
              templateId: job.workflowTemplateId,
              name: `[Rutina] ${job.name}`,
              inputs: {
                prompt: job.prompt,
                topic: job.prompt,
                focus: job.prompt,
                target: job.prompt,
              },
            },
            wfCtx
          );
          if (run.status === "failed") {
            throw new Error(run.error || "El workflow programado falló.");
          }
          const text =
            run.status === "paused_approval"
              ? `Workflow "${run.name}" pausado esperando tu aprobación: ${run.pendingApproval?.title ?? ""}`
              : run.finalOutput || `Workflow "${run.name}" completado.`;
          return {
            output: text,
            sessionId: session.id,
          };
        }

        const msg = await engine.runChatTurn({
          sessionId: session.id,
          userContent: job.prompt,
          agentOverride: job.agentName || "glados",
          modelOverride: job.modelOverride ?? undefined,
          permissionMode: job.allowMutations ? "auto" : "deny",
          desktopMode: "off",
          supportsInteractiveQuestions: false,
          emit: () => {
            // Keep background routine streaming isolated from active user chat
          },
        });
        return {
          output: msg.content,
          sessionId: session.id,
        };
      };
    } else {
      this.executor = async (job) => ({
        output: `Recordatorio: ${job.prompt}`,
        sessionId: null,
      });
    }
  }

  start(pollIntervalMs = 15_000): void {
    if (this.timer) return;
    // Normalize missing nextRunAt values for enabled jobs on boot
    const now = new Date();
    for (const job of this.database.listCronJobs()) {
      if (job.enabled && !job.nextRunAt) {
        try {
          const next = this.computeNextForJob(job, now);
          if (next) this.database.updateCronJob(job.id, { nextRunAt: next });
        } catch {
          // ignore malformed legacy job
        }
      }
    }

    this.timer = setInterval(() => {
      void this.tick();
    }, pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private computeNextForJob(
    job: Pick<CronJob, "scheduleType" | "cronExpr" | "runAt" | "enabled">,
    fromDate = new Date()
  ): string | null {
    if (!job.enabled) return null;
    if (job.scheduleType === "cron") {
      if (!job.cronExpr?.trim()) {
        throw new Error("Cron schedule requires a valid 5-field cronExpr.");
      }
      return computeNextCronRun(job.cronExpr, fromDate);
    }
    if (!job.runAt?.trim()) {
      throw new Error("One-shot schedule requires runAt (ISO timestamp) or delayMinutes.");
    }
    const parsed = new Date(job.runAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid runAt date "${job.runAt}".`);
    }
    return parsed.toISOString();
  }

  listJobs(): CronJob[] {
    return this.database.listCronJobs();
  }

  listRuns(jobId?: string, limit = 30): CronRun[] {
    return this.database.listCronRuns(jobId, limit);
  }

  findJob(idOrName: string): CronJob | undefined {
    const trimmed = idOrName.trim();
    const byId = this.database.getCronJob(trimmed);
    if (byId) return byId;
    const lower = trimmed.toLowerCase();
    return this.database
      .listCronJobs()
      .find((j) => j.name.toLowerCase() === lower || j.name.toLowerCase().includes(lower));
  }

  createJob(input: CreateCronJobInput): CronJob {
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    if (!name) throw new Error("Job name cannot be empty.");
    if (!prompt) throw new Error("Job prompt cannot be empty.");

    let runAt = input.runAt ?? null;
    if (input.scheduleType === "once" && typeof input.delayMinutes === "number" && input.delayMinutes > 0) {
      runAt = new Date(Date.now() + input.delayMinutes * 60_000).toISOString();
    }

    const enabled = input.enabled !== false;
    const nextRunAt = this.computeNextForJob({
      scheduleType: input.scheduleType,
      cronExpr: input.cronExpr ?? null,
      runAt,
      enabled,
    });

    return this.database.createCronJob({
      name,
      prompt,
      scheduleType: input.scheduleType,
      cronExpr: input.scheduleType === "cron" ? input.cronExpr?.trim() ?? null : null,
      runAt: input.scheduleType === "once" ? runAt : null,
      enabled,
      agentName: input.agentName?.trim() || "glados",
      modelOverride: input.modelOverride?.trim() || null,
      allowMutations: Boolean(input.allowMutations),
      speakResult: Boolean(input.speakResult),
      openHud: Boolean(input.openHud),
      appendToDaily: Boolean(input.appendToDaily),
      workflowTemplateId: input.workflowTemplateId?.trim() || null,
      projectId: input.projectId?.trim() || null,
      nextRunAt,
    });
  }

  updateJob(
    id: string,
    patch: Partial<CreateCronJobInput>
  ): CronJob {
    const existing = this.database.getCronJob(id);
    if (!existing) throw new Error(`Cron job not found: ${id}`);

    const scheduleType = patch.scheduleType ?? existing.scheduleType;
    const cronExpr =
      scheduleType === "cron"
        ? (patch.cronExpr !== undefined ? patch.cronExpr : existing.cronExpr)
        : null;
    let runAt =
      scheduleType === "once"
        ? (patch.runAt !== undefined ? patch.runAt : existing.runAt)
        : null;
    if (scheduleType === "once" && typeof patch.delayMinutes === "number" && patch.delayMinutes > 0) {
      runAt = new Date(Date.now() + patch.delayMinutes * 60_000).toISOString();
    }

    const enabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const nextRunAt = this.computeNextForJob({ scheduleType, cronExpr, runAt, enabled });

    const updated = this.database.updateCronJob(id, {
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      prompt: patch.prompt !== undefined ? patch.prompt.trim() : existing.prompt,
      scheduleType,
      cronExpr,
      runAt,
      enabled,
      agentName: patch.agentName !== undefined ? patch.agentName.trim() || "glados" : existing.agentName,
      modelOverride:
        patch.modelOverride !== undefined ? patch.modelOverride?.trim() || null : existing.modelOverride,
      allowMutations:
        patch.allowMutations !== undefined ? patch.allowMutations : existing.allowMutations,
      speakResult: patch.speakResult !== undefined ? patch.speakResult : existing.speakResult,
      openHud: patch.openHud !== undefined ? patch.openHud : existing.openHud,
      appendToDaily:
        patch.appendToDaily !== undefined ? patch.appendToDaily : existing.appendToDaily,
      workflowTemplateId:
        patch.workflowTemplateId !== undefined
          ? patch.workflowTemplateId?.trim() || null
          : existing.workflowTemplateId ?? null,
      projectId:
        patch.projectId !== undefined
          ? patch.projectId?.trim() || null
          : existing.projectId ?? null,
      nextRunAt,
    });
    return updated!;
  }

  toggleJob(id: string, enabled: boolean): CronJob {
    return this.updateJob(id, { enabled });
  }

  deleteJob(id: string): boolean {
    return this.database.deleteCronJob(id);
  }

  async tick(now = new Date()): Promise<void> {
    const jobs = this.database.listCronJobs();
    const nowMs = now.getTime();
    for (const job of jobs) {
      if (!job.enabled || !job.nextRunAt) continue;
      if (this.runningJobIds.has(job.id)) continue;
      const dueMs = new Date(job.nextRunAt).getTime();
      if (!Number.isNaN(dueMs) && dueMs <= nowMs) {
        void this.runJobNow(job.id, true);
      }
    }
  }

  async runJobNow(id: string, scheduledTrigger = false): Promise<CronRun> {
    const job = this.database.getCronJob(id);
    if (!job) throw new Error(`Cron job not found: ${id}`);
    if (this.runningJobIds.has(job.id)) {
      throw new Error(`Job "${job.name}" is already running.`);
    }

    this.runningJobIds.add(job.id);
    const startedAt = new Date();

    // Advance nextRunAt immediately so the next ticker cycle never double-fires
    if (scheduledTrigger) {
      if (job.scheduleType === "once") {
        this.database.updateCronJob(job.id, { enabled: false, nextRunAt: null });
      } else if (job.cronExpr) {
        try {
          const next = computeNextCronRun(job.cronExpr, startedAt);
          this.database.updateCronJob(job.id, { nextRunAt: next });
        } catch {
          this.database.updateCronJob(job.id, { nextRunAt: null });
        }
      }
    }

    let status: "ok" | "error" = "ok";
    let output = "";
    let errorMsg: string | null = null;
    let sessionId: string | null = null;

    try {
      const res = await this.executor(job);
      output = res.output;
      sessionId = res.sessionId;
    } catch (err) {
      status = "error";
      errorMsg = err instanceof Error ? err.message : String(err);
      output = `Error ejecutando rutina "${job.name}": ${errorMsg}`;
    } finally {
      this.runningJobIds.delete(job.id);
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();

    const run = this.database.recordCronRun({
      jobId: job.id,
      jobName: job.name,
      sessionId,
      status,
      output,
      error: errorMsg,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
    });

    this.database.updateCronJob(job.id, {
      lastRunAt: finishedAt.toISOString(),
      lastStatus: status,
      lastError: errorMsg,
    });

    const summary = summarizeOutput(output);

    if (job.appendToDaily && status === "ok") {
      try {
        this.vault.appendDailyNote(`**[Rutina: ${job.name}]** ${summary}`, finishedAt);
      } catch {
        // ignore vault write errors during cron
      }
    }

    // If job asks to open the Overlay HUD and Electron isn't running yet, launch it automatically
    if (job.openHud && this.overlayManager) {
      const ovStatus = this.overlayManager.getStatus();
      if (ovStatus.available && !ovStatus.running) {
        try {
          await this.overlayManager.start();
          // Give OverlayView a brief moment to connect its WebSocket before broadcasting
          await new Promise((r) => setTimeout(r, 1500));
        } catch {
          // fall back gracefully to web notification
        }
      }
    }

    this.broadcast({
      type: "cron.notification",
      jobId: job.id,
      runId: run.id,
      jobName: job.name,
      status,
      summary,
      fullText: output,
      speakResult: job.speakResult,
      openHud: job.openHud,
      sessionId,
      createdAt: finishedAt.toISOString(),
    });

    if (this.channelManager) {
      void this.channelManager.broadcastProactive(job.name, summary).catch(() => {});
    }

    return run;
  }
}

