import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {
  WorkflowTemplateSchema,
  type ServerWsMessage,
  type WorkflowApprovalGate,
  type WorkflowRun,
  type WorkflowStageRecord,
  type WorkflowSteeringNote,
  type WorkflowTemplate,
  type WorkflowWorkerRecord,
} from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";
import type { ModelCatalogService } from "../models/catalog.js";
import { applyUnifiedPatchAtomic, type AppliedFilePatchResult } from "../code/patch.js";

const SUBSCRIPTION_OR_LOCAL_PROVIDERS = new Set([
  "ollama",
  "lmstudio",
  "claude-cli",
  "gemini-cli",
  "openai-codex",
  "github-copilot",
]);

class WorkflowPausedError extends Error {
  constructor(public readonly gate: WorkflowApprovalGate) {
    super(`Workflow pausado esperando aprobación: ${gate.title}`);
    this.name = "WorkflowPausedError";
  }
}

const STARTER_TEMPLATES: Array<Omit<WorkflowTemplate, "scope" | "origin" | "filePath" | "updatedAt">> = [
  {
    id: "parallel-code-audit",
    name: "Auditoría Paralela de Código (3 ángulos)",
    description:
      "Inspecciona el Grafo de Código y lanza 3 subagentes en paralelo (Arquitectura, Seguridad/Edge Cases y Calidad/Tests) devolviendo un informe consolidado.",
    maxConcurrency: 3,
    maxBudgetUsd: 1.0,
    script: `const overview = await phase("Mapeo del repositorio", async () => {
  return await callTool("code_graph_overview", {});
});

const angles = [
  {
    role: "Revisor de Arquitectura",
    goal: "Analiza la arquitectura, acoplamiento y hubs críticos basándote en este mapa y leyendo los archivos clave:\\n" + overview,
    tools: ["code_symbols", "code_impact", "fs_read", "fs_glob"]
  },
  {
    role: "Auditor de Seguridad y Edge Cases",
    goal: "Busca posibles fallos de seguridad, fugas de secretos, rutas sin validar y casos borde en el proyecto:\\n" + overview,
    tools: ["fs_grep", "fs_read", "code_symbols"]
  },
  {
    role: "Revisor de Calidad y Tests",
    goal: "Evalúa cobertura de pruebas, deuda técnica y diagnósticos de tipos en el proyecto:\\n" + overview,
    tools: ["code_diagnostics", "fs_glob", "fs_read"]
  }
];

const findings = await phase("Revisión en paralelo (3 especialistas)", async () => {
  return await parallel(angles, async (angle) => {
    const text = await agent({
      role: angle.role,
      goal: angle.goal + (inputs.focus ? "\\nEnfoque adicional: " + inputs.focus : ""),
      tools: angle.tools
    });
    return { label: angle.role, text };
  }, { onError: "continue" });
});

return aggregate(findings, { header: "# Auditoría Paralela del Repositorio" });`,
  },
  {
    id: "multi-perspective-research",
    name: "Investigación Multi-Perspectiva en Paralelo",
    description:
      "Lanza en paralelo investigación web, revisión de memoria interna (Vault) y análisis local del proyecto para sintetizar una respuesta completa.",
    maxConcurrency: 3,
    maxBudgetUsd: 1.0,
    script: `const topic = inputs.topic || "Tema principal de investigación";

const tracks = [
  {
    role: "Investigador Web / Estado del Arte",
    goal: "Investiga en internet el estado del arte, mejores prácticas y referencias recientes sobre: " + topic,
    tools: ["web_search", "web_fetch"]
  },
  {
    role: "Analista de Memoria (Vault)",
    goal: "Busca en el Vault Obsidian preferencias, notas previas o decisiones relacionadas con: " + topic,
    tools: ["vault_search", "vault_read", "vault_graph"]
  },
  {
    role: "Analista de Workspace Local",
    goal: "Revisa si hay código, documentos o configuraciones locales relevantes para: " + topic,
    tools: ["fs_glob", "fs_grep", "fs_read", "code_graph_overview"]
  }
];

const reports = await phase("Recopilación paralela", async () => {
  return await parallel(tracks, async (t) => {
    const text = await agent({
      role: t.role,
      goal: t.goal,
      tools: t.tools
    });
    return { label: t.role, text };
  }, { onError: "continue" });
});

return aggregate(reports, { header: "# Síntesis de Investigación: " + topic });`,
  },
  {
    id: "gated-worktree-refactor",
    name: "Refactorización Aislada con Worktree + Aprobación",
    description:
      "Ejecuta propuestas en un git worktree aislado, pausa en un Approval Gate (estilo OpenClaw Lobster) con vista previa del plan y continúa solo si lo apruebas sin re-ejecutar el análisis.",
    maxConcurrency: 2,
    maxBudgetUsd: 1.5,
    script: `const target = inputs.target || "Mejora de calidad y tipado en los módulos principales";

const proposal = await phase("Análisis y propuesta estructurada", async () => {
  return await agent({
    role: "Arquitecto de Refactorización",
    goal: "Propón un cambio concreto y acotado para: " + target,
    tools: ["code_graph_overview", "code_symbols", "fs_read"],
    schema: {
      type: "object",
      required: ["summary", "files", "risk"],
      properties: {
        summary: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        risk: { type: "string", enum: ["low", "medium", "high"] }
      }
    }
  });
});

await approve({
  id: "confirm-worktree-edit",
  title: "Aprobar ejecución en Git Worktree aislado",
  summary: proposal.summary,
  preview: "Archivos objetivo:\\n- " + (proposal.files || []).join("\\n- "),
  risk: proposal.risk || "medium"
});

const impl = await phase("Implementación en Worktree aislado", async () => {
  return await agent({
    role: "Ingeniero en Worktree",
    goal: "Implementa en este worktree aislado: " + proposal.summary + ". Archivos: " + (proposal.files || []).join(", "),
    agentName: "coder",
    worktree: true
  });
});

return "# Refactorización completada (Worktree)\\n\\n" + impl;`,
  },
];

export interface WorkflowChildWorkerParams {
  role: string;
  goal: string;
  agentName?: string;
  model?: string;
  instructions?: string;
  tools?: string[];
  temperature?: number;
  maxSteps?: number;
  workspaceRoot?: string;
  signal: AbortSignal;
}

export interface WorkflowChildWorkerResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  toolCallsCount: number;
}

export interface WorkflowExecutionContext {
  sessionId: string;
  projectId: string | null;
  workspaceRoot: string;
  defaultModel: string;
  emit: (event: ServerWsMessage) => void;
  signal?: AbortSignal;
  runChildWorker: (params: WorkflowChildWorkerParams) => Promise<WorkflowChildWorkerResult>;
  callTool: (toolName: string, args: unknown) => Promise<{ output: string; isError: boolean }>;
}

export interface JsonSchemaLike {
  type?: string | string[];
  required?: string[];
  properties?: Record<string, JsonSchemaLike>;
  items?: JsonSchemaLike;
  enum?: unknown[];
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
}

function slugifyTemplateId(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!clean) throw new Error("Nombre de plantilla de workflow no válido.");
  return clean;
}

/**
 * Extracts a JSON object or array from an LLM response (handles ```json``` fences or prose wrappers).
 */
export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("La respuesta está vacía; se esperaba JSON.");

  // 1. Direct parse
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  // 2. Markdown code fence ```json ... ``` or ``` ... ```
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue
    }
  }

  // 3. Balanced slice from first { or [ to matching closing delimiter
  const firstObj = trimmed.indexOf("{");
  const firstArr = trimmed.indexOf("[");
  const candidates = [firstObj, firstArr].filter((i) => i >= 0).sort((a, b) => a - b);
  for (const start of candidates) {
    const open = trimmed[start];
    const close = open === "{" ? "}" : "]";
    const end = trimmed.lastIndexOf(close);
    if (end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        // continue
      }
    }
  }

  throw new Error("No se encontró un bloque JSON válido en la salida del worker.");
}

/**
 * Lightweight zero-dependency recursive JSON Schema validator for structured worker outputs.
 */
export function validateAgainstJsonSchema(
  value: unknown,
  schema: JsonSchemaLike,
  pathLabel = "$"
): string[] {
  const errors: string[] = [];
  if (!schema || typeof schema !== "object") return errors;

  const allowedTypes = Array.isArray(schema.type)
    ? schema.type
    : schema.type
      ? [schema.type]
      : [];

  const matchesType = (t: string): boolean => {
    switch (t) {
      case "null":
        return value === null;
      case "boolean":
        return typeof value === "boolean";
      case "string":
        return typeof value === "string";
      case "number":
        return typeof value === "number" && Number.isFinite(value);
      case "integer":
        return typeof value === "number" && Number.isInteger(value);
      case "array":
        return Array.isArray(value);
      case "object":
        return typeof value === "object" && value !== null && !Array.isArray(value);
      default:
        return true;
    }
  };

  if (allowedTypes.length > 0 && !allowedTypes.some(matchesType)) {
    errors.push(`${pathLabel}: se esperaba tipo ${allowedTypes.join("|")}, recibido ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`);
    return errors;
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((e) => Object.is(e, value))) {
    errors.push(`${pathLabel}: valor "${String(value)}" no está en enum [${schema.enum.map(String).join(", ")}]`);
  }

  if (typeof value === "string" && typeof schema.minLength === "number" && value.length < schema.minLength) {
    errors.push(`${pathLabel}: longitud mínima ${schema.minLength}`);
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${pathLabel}: debe ser >= ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${pathLabel}: debe ser <= ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${pathLabel}: se requieren al menos ${schema.minItems} elementos`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${pathLabel}: máximo ${schema.maxItems} elementos`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        errors.push(...validateAgainstJsonSchema(value[i], schema.items, `${pathLabel}[${i}]`));
      }
    }
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!(reqKey in rec) || rec[reqKey] === undefined) {
          errors.push(`${pathLabel}.${reqKey}: propiedad obligatoria ausente`);
        }
      }
    }
    if (schema.properties) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (key in rec && rec[key] !== undefined) {
          errors.push(...validateAgainstJsonSchema(rec[key], propSchema, `${pathLabel}.${key}`));
        }
      }
    }
  }

  return errors;
}

function buildUntrackedFileUnifiedDiff(relPath: string, content: string): string {
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  // Drop trailing empty split caused by terminal newline
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  const count = lines.length;
  const header = [
    `--- /dev/null`,
    `+++ b/${relPath.replace(/\\/g, "/")}`,
    `@@ -0,0 +1,${Math.max(1, count)} @@`,
  ];
  const body = count > 0 ? lines.map((l) => `+${l}`) : ["+"];
  return [...header, ...body].join("\n") + "\n";
}

function captureWorktreePatch(worktreeDir: string): { files: string[]; patch: string } {
  const statusOut = execFileSync("git", ["status", "--porcelain", "-uall"], {
    cwd: worktreeDir,
    encoding: "utf8",
    windowsHide: true,
  });

  const files: string[] = [];
  const untracked: string[] = [];
  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const code = rawLine.slice(0, 2);
    const rel = rawLine.slice(3).trim().replace(/^"|"$/g, "");
    if (!rel) continue;
    files.push(rel.replace(/\\/g, "/"));
    if (code === "??") {
      untracked.push(rel);
    }
  }

  let trackedDiff = "";
  try {
    trackedDiff = execFileSync("git", ["diff", "HEAD", "--no-color"], {
      cwd: worktreeDir,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
  } catch {
    trackedDiff = "";
  }

  const parts: string[] = [];
  if (trackedDiff.trim()) parts.push(trackedDiff.trimEnd() + "\n");

  for (const rel of untracked) {
    const abs = path.join(worktreeDir, rel);
    try {
      const stat = fs.statSync(abs);
      if (stat.isFile() && stat.size <= 512 * 1024) {
        const content = fs.readFileSync(abs, "utf8");
        if (!content.includes("\0")) {
          parts.push(buildUntrackedFileUnifiedDiff(rel, content));
        }
      }
    } catch {
      // skip unreadable untracked file
    }
  }

  return {
    files: [...new Set(files)],
    patch: parts.join(""),
  };
}

/**
 * Sandboxed Dynamic Workflow & Parallel Subagent Orchestration Engine (Phase 21 + 21.5 Pro).
 * Combines the best of Claude Code Workflows (`phase`, `agent`, `parallel`, `pipeline`, `schema`,
 * `worktree`, `.claude/workflows/`), Hermes Agent (`background`, `steer`, `retries`, `onError`),
 * and OpenClaw Lobster (durable `approve` gates with `resumeToken` + zero-token phase memoization).
 */
export class WorkflowEngine {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activeRuns = new Map<string, WorkflowRun>();
  private readonly globalTemplatesDir: string;
  private readonly worktreesRootDir: string;
  private readonly userHomeDir: string;
  private readonly includeExternalUserHomes: boolean;

  constructor(
    homeDir: string,
    private readonly database: GladosDatabase,
    private readonly modelCatalog?: ModelCatalogService,
    options?: { userHomeDir?: string; includeExternalUserHomes?: boolean }
  ) {
    this.globalTemplatesDir = path.join(homeDir, "workflows");
    this.worktreesRootDir = path.join(homeDir, "worktrees");
    this.userHomeDir = options?.userHomeDir ?? os.homedir();
    this.includeExternalUserHomes = options?.includeExternalUserHomes ?? true;
    this.seedStarterTemplatesOnce();
  }

  private seedStarterTemplatesOnce(): void {
    try {
      fs.mkdirSync(this.globalTemplatesDir, { recursive: true });
      const marker = path.join(this.globalTemplatesDir, ".seeded-v2");
      if (fs.existsSync(marker)) return;
      for (const tpl of STARTER_TEMPLATES) {
        const filePath = path.join(this.globalTemplatesDir, `${tpl.id}.json`);
        if (!fs.existsSync(filePath)) {
          fs.writeFileSync(
            filePath,
            JSON.stringify({ ...tpl, scope: "global", origin: "glados" }, null, 2) + "\n",
            "utf8"
          );
        }
      }
      fs.writeFileSync(marker, new Date().toISOString(), "utf8");
    } catch {
      // non-fatal
    }
  }

  listTemplates(projectRoot?: string): WorkflowTemplate[] {
    const map = new Map<string, WorkflowTemplate>();

    const loadDir = (
      dir: string,
      scope: "global" | "project",
      origin: "glados" | "claude"
    ) => {
      if (!fs.existsSync(dir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) {
          if (entry.name.toLowerCase() === "workflow.json") continue;
          try {
            const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
            const stat = fs.statSync(full);
            const id = slugifyTemplateId(
              typeof raw.id === "string" && raw.id.trim()
                ? raw.id
                : path.basename(entry.name, ".json")
            );
            const parsed = WorkflowTemplateSchema.parse({
              ...raw,
              id,
              scope,
              origin,
              filePath: full,
              updatedAt: stat.mtime.toISOString(),
            });
            map.set(parsed.id, parsed);
          } catch {
            // skip malformed JSON template
          }
        } else if (
          entry.isFile() &&
          (entry.name.toLowerCase().endsWith(".js") || entry.name.toLowerCase().endsWith(".mjs"))
        ) {
          // Interop with Claude Code `.claude/workflows/*.js` script files
          try {
            const script = fs.readFileSync(full, "utf8");
            const stat = fs.statSync(full);
            const base = entry.name.replace(/\.(m?js)$/i, "");
            const id = slugifyTemplateId(base);
            const descMatch = script.match(/^\s*\/\/\s*(.+)$/m);
            const parsed = WorkflowTemplateSchema.parse({
              id,
              name: base.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
              description: descMatch?.[1]?.trim() ?? `Workflow importado desde ${origin}`,
              script,
              maxConcurrency: 4,
              maxBudgetUsd: 1.0,
              scope,
              origin,
              filePath: full,
              updatedAt: stat.mtime.toISOString(),
            });
            map.set(parsed.id, parsed);
          } catch {
            // skip unreadable script
          }
        } else if (entry.isDirectory()) {
          // Folder-based workflow: `<dir>/<name>/workflow.json` + `index.js` or `workflow.js`
          const metaPath = path.join(full, "workflow.json");
          const scriptPath = fs.existsSync(path.join(full, "index.js"))
            ? path.join(full, "index.js")
            : fs.existsSync(path.join(full, "workflow.js"))
              ? path.join(full, "workflow.js")
              : null;
          if (!scriptPath) continue;
          try {
            const script = fs.readFileSync(scriptPath, "utf8");
            const meta = fs.existsSync(metaPath)
              ? (JSON.parse(fs.readFileSync(metaPath, "utf8")) as Record<string, unknown>)
              : {};
            const stat = fs.statSync(scriptPath);
            const id = slugifyTemplateId(
              typeof meta.id === "string" && meta.id.trim() ? meta.id : entry.name
            );
            const parsed = WorkflowTemplateSchema.parse({
              id,
              name:
                typeof meta.name === "string" && meta.name.trim()
                  ? meta.name.trim()
                  : entry.name,
              description: typeof meta.description === "string" ? meta.description : "",
              script,
              maxConcurrency:
                typeof meta.maxConcurrency === "number" ? meta.maxConcurrency : 4,
              maxBudgetUsd: typeof meta.maxBudgetUsd === "number" ? meta.maxBudgetUsd : 1.0,
              scope,
              origin,
              filePath: scriptPath,
              updatedAt: stat.mtime.toISOString(),
            });
            map.set(parsed.id, parsed);
          } catch {
            // skip malformed folder workflow
          }
        }
      }
    };

    // Precedence (lowest -> highest): global .claude -> global .glados -> project .claude -> project .glados
    if (this.includeExternalUserHomes) {
      loadDir(path.join(this.userHomeDir, ".claude", "workflows"), "global", "claude");
    }
    loadDir(this.globalTemplatesDir, "global", "glados");
    if (projectRoot) {
      loadDir(path.join(projectRoot, ".claude", "workflows"), "project", "claude");
      loadDir(path.join(projectRoot, ".glados", "workflows"), "project", "glados");
    }

    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  getTemplate(id: string, projectRoot?: string): WorkflowTemplate | undefined {
    const clean = id.trim().toLowerCase();
    return this.listTemplates(projectRoot).find(
      (t) => t.id.toLowerCase() === clean || t.name.toLowerCase() === clean
    );
  }

  saveTemplate(
    input: {
      id?: string;
      name: string;
      description?: string;
      script: string;
      maxConcurrency?: number;
      maxBudgetUsd?: number;
      scope?: "global" | "project";
    },
    projectRoot?: string
  ): WorkflowTemplate {
    const id = slugifyTemplateId(input.id?.trim() || input.name);
    const scope = input.scope === "project" && projectRoot ? "project" : "global";
    const targetDir =
      scope === "project" && projectRoot
        ? path.join(projectRoot, ".glados", "workflows")
        : this.globalTemplatesDir;
    fs.mkdirSync(targetDir, { recursive: true });

    const filePath = path.join(targetDir, `${id}.json`);
    const payload = WorkflowTemplateSchema.parse({
      id,
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      script: input.script,
      maxConcurrency: Math.min(16, Math.max(1, input.maxConcurrency ?? 4)),
      maxBudgetUsd: input.maxBudgetUsd ?? 1.0,
      scope,
      origin: "glados",
      filePath,
      updatedAt: new Date().toISOString(),
    });

    const { filePath: _fp, updatedAt: _ua, ...toDisk } = payload;
    fs.writeFileSync(filePath, JSON.stringify(toDisk, null, 2) + "\n", "utf8");
    return payload;
  }

  deleteTemplate(id: string, scope: "global" | "project", projectRoot?: string): boolean {
    const clean = slugifyTemplateId(id);
    const dir =
      scope === "project" && projectRoot
        ? path.join(projectRoot, ".glados", "workflows")
        : this.globalTemplatesDir;
    const filePath = path.join(dir, `${clean}.json`);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  }

  cancelRun(runId: string): boolean {
    const ctrl = this.activeControllers.get(runId);
    if (ctrl) {
      ctrl.abort(new Error("Workflow cancelado por el usuario."));
      return true;
    }
    // Also allow cancelling a paused_approval run cleanly
    const stored = this.database.getWorkflowRun(runId);
    if (stored && stored.status === "paused_approval") {
      stored.status = "cancelled";
      stored.pendingApproval = null;
      stored.error = "Workflow cancelado por el usuario mientras esperaba aprobación.";
      stored.finishedAt = new Date().toISOString();
      stored.updatedAt = stored.finishedAt;
      this.database.upsertWorkflowRun(stored);
      return true;
    }
    return false;
  }

  isRunning(runId: string): boolean {
    return this.activeControllers.has(runId);
  }

  /**
   * Injects a live steering directive (Hermes-style) into an active or paused workflow.
   * Subsequent workers automatically receive all steering notes in their instructions.
   */
  steerRun(
    runId: string,
    text: string,
    emit?: (event: ServerWsMessage) => void
  ): { note: WorkflowSteeringNote; run: WorkflowRun } {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error("La directriz de steering no puede estar vacía.");
    }
    const target = this.activeRuns.get(runId) ?? this.database.getWorkflowRun(runId);
    if (!target) {
      throw new Error(`Workflow no encontrado: ${runId}`);
    }
    if (target.status !== "running" && target.status !== "paused_approval") {
      throw new Error(`No se puede redirigir un workflow en estado "${target.status}".`);
    }
    const note: WorkflowSteeringNote = {
      id: crypto.randomUUID().slice(0, 8),
      text: trimmed,
      createdAt: new Date().toISOString(),
    };
    target.steeringNotes = [...(target.steeringNotes ?? []), note];
    target.updatedAt = new Date().toISOString();
    this.database.upsertWorkflowRun(target);
    emit?.({
      type: "workflow.steered",
      sessionId: target.sessionId,
      runId: target.id,
      note,
    });
    return { note, run: structuredClone(target) };
  }

  /**
   * Applies the unified diff produced by an isolated `git worktree` worker onto `workspaceRoot`.
   */
  applyWorkerPatch(
    runId: string,
    workerId: string,
    workspaceRoot: string
  ): { applied: AppliedFilePatchResult[]; run: WorkflowRun } {
    const run = this.database.getWorkflowRun(runId);
    if (!run) throw new Error(`Workflow no encontrado: ${runId}`);
    const worker = run.workers.find((w) => w.id === workerId);
    if (!worker) throw new Error(`Worker no encontrado: ${workerId}`);
    if (!worker.worktreePatch?.trim()) {
      throw new Error(`El worker "${worker.role}" no generó ningún parche aplicable.`);
    }
    const applied = applyUnifiedPatchAtomic(workspaceRoot, worker.worktreePatch);
    worker.worktreePatchApplied = true;
    run.updatedAt = new Date().toISOString();
    this.database.upsertWorkflowRun(run);
    return { applied, run };
  }

  private estimateCostUsd(modelId: string, inputTokens: number, outputTokens: number): number {
    const slashIdx = modelId.indexOf("/");
    const providerId = slashIdx > 0 ? modelId.slice(0, slashIdx).toLowerCase() : "unknown";
    if (SUBSCRIPTION_OR_LOCAL_PROVIDERS.has(providerId)) return 0;
    const spec = this.modelCatalog?.getSpec(modelId);
    if (!spec) return 0;
    return (
      (inputTokens * (spec.costInputPerMillion ?? 0) +
        outputTokens * (spec.costOutputPerMillion ?? 0)) /
      1_000_000
    );
  }

  /**
   * Launches a workflow in detached background mode (non-blocking) and resolves as soon as
   * `workflow.started` has been persisted with its `runId`.
   */
  async startBackgroundWorkflow(
    params: {
      name?: string;
      description?: string;
      script?: string;
      templateId?: string;
      inputs?: Record<string, unknown>;
      maxConcurrency?: number;
      maxBudgetUsd?: number;
    },
    ctx: WorkflowExecutionContext
  ): Promise<{ run: WorkflowRun; completion: Promise<WorkflowRun> }> {
    let resolveStarted!: (run: WorkflowRun) => void;
    let rejectStarted!: (err: unknown) => void;
    const startedPromise = new Promise<WorkflowRun>((res, rej) => {
      resolveStarted = res;
      rejectStarted = rej;
    });
    let settled = false;

    const detachedCtx: WorkflowExecutionContext = {
      ...ctx,
      signal: undefined, // detached from parent chat turn abort signal!
      emit: (ev) => {
        ctx.emit(ev);
        if (ev.type === "workflow.started" && !settled) {
          settled = true;
          resolveStarted(ev.run);
        }
      },
    };

    const completion = this.executeWorkflow({ ...params, background: true }, detachedCtx).catch(
      (err) => {
        if (!settled) {
          settled = true;
          rejectStarted(err);
        }
        throw err;
      }
    );

    const run = await startedPromise;
    return { run, completion };
  }

  /**
   * Resumes a `paused_approval` workflow after human approval or rejection (OpenClaw Lobster style).
   * Previously completed `stage()`/`phase()` blocks hit `run.phaseCache` with ZERO re-execution.
   */
  async resumeWorkflow(
    runId: string,
    decisionInput: {
      resumeToken: string;
      decision: "approve" | "reject";
      note?: string;
    },
    ctx: WorkflowExecutionContext
  ): Promise<WorkflowRun> {
    const existing = this.database.getWorkflowRun(runId);
    if (!existing) {
      throw new Error(`Workflow no encontrado: ${runId}`);
    }
    if (existing.status !== "paused_approval" || !existing.pendingApproval) {
      throw new Error(`El workflow "${existing.name}" no está pausado esperando aprobación.`);
    }
    if (existing.pendingApproval.resumeToken !== decisionInput.resumeToken) {
      throw new Error("resumeToken inválido o expirado.");
    }

    const now = new Date().toISOString();
    const resolvedGate: WorkflowApprovalGate = {
      ...existing.pendingApproval,
      status: decisionInput.decision === "approve" ? "approved" : "rejected",
      note: decisionInput.note?.trim() || undefined,
      decidedAt: now,
    };

    existing.approvals = [
      ...(existing.approvals ?? []).filter((g) => g.id !== resolvedGate.id),
      resolvedGate,
    ];
    existing.pendingApproval = null;

    if (decisionInput.decision === "reject") {
      existing.status = "cancelled";
      existing.error = resolvedGate.note
        ? `Rechazado en "${resolvedGate.title}": ${resolvedGate.note}`
        : `Rechazado en el punto de aprobación "${resolvedGate.title}".`;
      existing.finishedAt = now;
      existing.updatedAt = now;
      this.database.upsertWorkflowRun(existing);
      ctx.emit({
        type: "workflow.completed",
        sessionId: existing.sessionId,
        runId: existing.id,
        run: structuredClone(existing),
      });
      return existing;
    }

    if (!existing.script?.trim()) {
      throw new Error("Este workflow no conserva el script para reanudación.");
    }

    existing.status = "running";
    existing.error = undefined;
    existing.updatedAt = now;
    this.database.upsertWorkflowRun(existing);

    return this.runScriptEngine(existing, existing.script, ctx);
  }

  async executeWorkflow(
    params: {
      name?: string;
      description?: string;
      script?: string;
      templateId?: string;
      inputs?: Record<string, unknown>;
      maxConcurrency?: number;
      maxBudgetUsd?: number;
      background?: boolean;
    },
    ctx: WorkflowExecutionContext
  ): Promise<WorkflowRun> {
    let resolvedScript = params.script?.trim() ?? "";
    let resolvedName = params.name?.trim() ?? "";
    let resolvedDesc = params.description?.trim() ?? "";
    let mode: "script" | "template" = "script";
    let maxConcurrency = Math.min(16, Math.max(1, params.maxConcurrency ?? 4));
    let maxBudgetUsd = Math.max(0, params.maxBudgetUsd ?? 1.0);

    if (params.templateId?.trim()) {
      const tpl = this.getTemplate(params.templateId, ctx.workspaceRoot);
      if (!tpl) {
        throw new Error(`Plantilla de workflow no encontrada: "${params.templateId}"`);
      }
      resolvedScript = tpl.script;
      resolvedName = resolvedName || tpl.name;
      resolvedDesc = resolvedDesc || tpl.description;
      maxConcurrency = Math.min(16, Math.max(1, params.maxConcurrency ?? tpl.maxConcurrency));
      maxBudgetUsd = Math.max(0, params.maxBudgetUsd ?? tpl.maxBudgetUsd);
      mode = "template";
    }

    if (!resolvedScript) {
      throw new Error("Debes proporcionar un `script` de workflow o un `templateId` válido.");
    }

    const runId = crypto.randomUUID();
    const now = new Date().toISOString();
    const run: WorkflowRun = {
      id: runId,
      sessionId: ctx.sessionId,
      projectId: ctx.projectId,
      name: resolvedName || "Workflow dinámico",
      description: resolvedDesc,
      mode,
      status: "running",
      background: Boolean(params.background),
      maxConcurrency,
      maxBudgetUsd,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCostUsd: 0,
      stages: [],
      workers: [],
      script: resolvedScript,
      inputs: params.inputs ? structuredClone(params.inputs) : {},
      phaseCache: {},
      pendingApproval: null,
      approvals: [],
      steeringNotes: [],
      createdAt: now,
      updatedAt: now,
    };

    return this.runScriptEngine(run, resolvedScript, ctx);
  }

  private async runScriptEngine(
    run: WorkflowRun,
    resolvedScript: string,
    ctx: WorkflowExecutionContext
  ): Promise<WorkflowRun> {
    const runId = run.id;
    const maxConcurrency = run.maxConcurrency;
    const maxBudgetUsd = run.maxBudgetUsd;
    const phaseCache: Record<string, unknown> = run.phaseCache ?? {};
    run.phaseCache = phaseCache;

    const controller = new AbortController();
    this.activeControllers.set(runId, controller);
    this.activeRuns.set(runId, run);
    const onParentAbort = () => controller.abort(ctx.signal?.reason);
    ctx.signal?.addEventListener("abort", onParentAbort, { once: true });

    const persistRun = () => {
      run.updatedAt = new Date().toISOString();
      this.database.upsertWorkflowRun(run);
    };

    persistRun();
    ctx.emit({
      type: "workflow.started",
      sessionId: ctx.sessionId,
      run: structuredClone(run),
    });

    let activeStageId = "stage-root";
    let stageSeq = 0;
    let gateSeq = 0;

    const ensureDefaultStage = (): WorkflowStageRecord => {
      let existing = run.stages.find((s) => s.id === activeStageId);
      if (!existing) {
        existing = {
          id: activeStageId,
          name: "Ejecución principal",
          order: run.stages.length,
          status: "running",
          startedAt: new Date().toISOString(),
          workerIds: [],
        };
        run.stages.push(existing);
        persistRun();
        ctx.emit({
          type: "workflow.stage",
          sessionId: ctx.sessionId,
          runId,
          stage: structuredClone(existing),
        });
      }
      return existing;
    };

    const checkNotCancelledOrOverBudget = () => {
      if (controller.signal.aborted) {
        throw new Error("Workflow cancelado.");
      }
      if (maxBudgetUsd > 0 && run.totalCostUsd >= maxBudgetUsd) {
        throw new Error(
          `Presupuesto FinOps máximo alcanzado ($${run.totalCostUsd.toFixed(4)} / $${maxBudgetUsd.toFixed(2)} USD).`
        );
      }
    };

    // Durable Stage / Phase with zero-token memoization across pause/resume
    const stageFn = async <T>(name: string, fn: () => Promise<T> | T): Promise<T> => {
      checkNotCancelledOrOverBudget();
      stageSeq += 1;
      const stageName = String(name || `Fase ${stageSeq}`);
      const cacheKey = `stage:${stageSeq}:${stageName}`;

      // Zero-token resume hit!
      if (Object.prototype.hasOwnProperty.call(phaseCache, cacheKey)) {
        return structuredClone(phaseCache[cacheKey]) as T;
      }

      const stageId = `stage-${stageSeq}-${crypto.randomUUID().slice(0, 6)}`;
      const rec: WorkflowStageRecord = {
        id: stageId,
        name: stageName,
        order: run.stages.length,
        status: "running",
        startedAt: new Date().toISOString(),
        workerIds: [],
      };
      run.stages.push(rec);
      const prevStageId = activeStageId;
      activeStageId = stageId;
      persistRun();
      ctx.emit({
        type: "workflow.stage",
        sessionId: ctx.sessionId,
        runId,
        stage: structuredClone(rec),
      });

      try {
        const res = await fn();
        rec.status = controller.signal.aborted ? "cancelled" : "completed";
        rec.finishedAt = new Date().toISOString();
        if (typeof res === "string") {
          rec.summary = res.slice(0, 240);
        }
        try {
          phaseCache[cacheKey] = structuredClone(res);
        } catch {
          phaseCache[cacheKey] = JSON.parse(JSON.stringify(res ?? null));
        }
        persistRun();
        ctx.emit({
          type: "workflow.stage",
          sessionId: ctx.sessionId,
          runId,
          stage: structuredClone(rec),
        });
        return res;
      } catch (err) {
        if (err instanceof WorkflowPausedError) {
          rec.status = "pending";
          rec.summary = `Pausado esperando aprobación: ${err.gate.title}`;
          persistRun();
          ctx.emit({
            type: "workflow.stage",
            sessionId: ctx.sessionId,
            runId,
            stage: structuredClone(rec),
          });
          throw err;
        }
        rec.status = controller.signal.aborted ? "cancelled" : "failed";
        rec.finishedAt = new Date().toISOString();
        rec.summary = err instanceof Error ? err.message : String(err);
        persistRun();
        ctx.emit({
          type: "workflow.stage",
          sessionId: ctx.sessionId,
          runId,
          stage: structuredClone(rec),
        });
        throw err;
      } finally {
        activeStageId = prevStageId;
      }
    };

    // Bounded Parallel Fan-Out (up to 16 workers, optional onError: "continue")
    const parallelFn = async <T, R>(
      items: T[],
      mapper: (item: T, index: number) => Promise<R> | R,
      opts?: { concurrency?: number; onError?: "throw" | "continue" }
    ): Promise<R[]> => {
      if (!Array.isArray(items)) {
        throw new Error("parallel(items, fn) espera un array como primer argumento.");
      }
      const limit = Math.min(16, Math.max(1, opts?.concurrency ?? maxConcurrency));
      const onError = opts?.onError ?? "throw";
      const results: R[] = new Array(items.length);
      let nextIdx = 0;

      const workerLoop = async () => {
        while (true) {
          checkNotCancelledOrOverBudget();
          const idx = nextIdx++;
          if (idx >= items.length) return;
          try {
            results[idx] = await mapper(items[idx]!, idx);
          } catch (err) {
            if (err instanceof WorkflowPausedError || onError === "throw") {
              throw err;
            }
            results[idx] = {
              ok: false,
              index: idx,
              error: err instanceof Error ? err.message : String(err),
            } as unknown as R;
          }
        }
      };

      const slots = Math.min(limit, items.length);
      await Promise.all(Array.from({ length: slots }, () => workerLoop()));
      return results;
    };

    // Sequential Pipeline (Claude Code parity)
    const pipelineFn = async (
      steps: Array<(prev: unknown, index: number) => Promise<unknown> | unknown>,
      initialInput?: unknown
    ): Promise<unknown> => {
      if (!Array.isArray(steps)) {
        throw new Error("pipeline(steps, initialInput?) espera un array de funciones.");
      }
      let current = initialInput;
      for (let i = 0; i < steps.length; i++) {
        checkNotCancelledOrOverBudget();
        const step = steps[i];
        if (typeof step !== "function") {
          throw new Error(`pipeline: el paso #${i + 1} no es una función.`);
        }
        current = await step(current, i);
      }
      return current;
    };

    // OpenClaw Lobster Durable Approval Gate
    const approveFn = async (spec: {
      id?: string;
      title: string;
      summary?: string;
      preview?: string;
      risk?: "low" | "medium" | "high";
    }): Promise<{ approved: true; note?: string; decidedAt?: string }> => {
      checkNotCancelledOrOverBudget();
      gateSeq += 1;
      const gateId = String(spec?.id?.trim() || `gate-${gateSeq}`);
      const existing = (run.approvals ?? []).find((g) => g.id === gateId);
      if (existing) {
        if (existing.status === "approved") {
          return {
            approved: true,
            note: existing.note,
            decidedAt: existing.decidedAt,
          };
        }
        if (existing.status === "rejected") {
          throw new Error(
            existing.note
              ? `Aprobación rechazada (${existing.title}): ${existing.note}`
              : `Aprobación rechazada: ${existing.title}`
          );
        }
      }

      const gate: WorkflowApprovalGate = {
        id: gateId,
        resumeToken: crypto.randomBytes(16).toString("hex"),
        title: String(spec?.title?.trim() || "Confirmación requerida"),
        summary: String(spec?.summary ?? ""),
        preview: spec?.preview !== undefined ? String(spec.preview) : undefined,
        risk:
          spec?.risk === "low" || spec?.risk === "high" ? spec.risk : "medium",
        status: "pending",
        requestedAt: new Date().toISOString(),
      };

      run.status = "paused_approval";
      run.pendingApproval = gate;
      persistRun();
      ctx.emit({
        type: "workflow.paused",
        sessionId: ctx.sessionId,
        runId,
        approval: structuredClone(gate),
        run: structuredClone(run),
      });
      throw new WorkflowPausedError(gate);
    };

    // Isolated Worker Spawn (supports JSON `schema` validation + auto-retry, `retries`, `maxSteps`, `worktree: true`, live `steeringNotes`)
    const spawnAgentFn = async (
      specOrGoal:
        | string
        | {
            role?: string;
            goal: string;
            agentName?: string;
            model?: string;
            instructions?: string;
            tools?: string[];
            temperature?: number;
            maxSteps?: number;
            retries?: number;
            schema?: JsonSchemaLike;
            schemaRetries?: number;
            worktree?: boolean | string;
          },
      extraOpts?: {
        role?: string;
        agentName?: string;
        model?: string;
        instructions?: string;
        tools?: string[];
        temperature?: number;
        maxSteps?: number;
        retries?: number;
        schema?: JsonSchemaLike;
        schemaRetries?: number;
        worktree?: boolean | string;
      }
    ): Promise<unknown> => {
      checkNotCancelledOrOverBudget();
      const spec =
        typeof specOrGoal === "string"
          ? { ...(extraOpts ?? {}), goal: specOrGoal }
          : specOrGoal;

      const stageRec = ensureDefaultStage();
      const workerId = `w-${run.workers.length + 1}-${crypto.randomUUID().slice(0, 6)}`;
      const startedAtMs = Date.now();
      const useWorktree = Boolean(spec.worktree);
      const maxRetries = Math.min(3, Math.max(0, spec.retries ?? 0));
      const schemaRetries = Math.min(3, Math.max(0, spec.schemaRetries ?? 2));
      const maxAttempts = 1 + Math.max(maxRetries, spec.schema ? schemaRetries : 0);

      const worker: WorkflowWorkerRecord = {
        id: workerId,
        stageId: stageRec.id,
        role: String(spec.role?.trim() || spec.agentName?.trim() || `Worker ${run.workers.length + 1}`),
        agentName: String(spec.agentName?.trim() || "subagent"),
        goal: String(spec.goal || "").trim(),
        model: String(spec.model?.trim() || ctx.defaultModel),
        status: "running",
        startedAt: new Date(startedAtMs).toISOString(),
        toolCallsCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        worktreeUsed: useWorktree || undefined,
        attempts: 0,
      };

      run.workers.push(worker);
      stageRec.workerIds.push(workerId);
      persistRun();
      ctx.emit({
        type: "workflow.worker_update",
        sessionId: ctx.sessionId,
        runId,
        worker: structuredClone(worker),
      });

      // Provision isolated ephemeral git worktree if requested
      let worktreeDir: string | undefined;
      let gitRepoRoot: string | undefined;
      if (useWorktree) {
        try {
          gitRepoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: ctx.workspaceRoot,
            encoding: "utf8",
            windowsHide: true,
          }).trim();
          fs.mkdirSync(path.join(this.worktreesRootDir, runId), { recursive: true });
          worktreeDir = path.join(this.worktreesRootDir, runId, workerId);
          execFileSync("git", ["worktree", "add", "--detach", worktreeDir, "HEAD"], {
            cwd: gitRepoRoot,
            encoding: "utf8",
            windowsHide: true,
          });
        } catch (err) {
          const msg = `No se pudo crear git worktree aislado: ${err instanceof Error ? err.message : String(err)}`;
          worker.status = "failed";
          worker.finishedAt = new Date().toISOString();
          worker.durationMs = Date.now() - startedAtMs;
          worker.error = msg;
          persistRun();
          ctx.emit({
            type: "workflow.worker_update",
            sessionId: ctx.sessionId,
            runId,
            worker: structuredClone(worker),
          });
          throw new Error(msg);
        }
      }

      let lastErr: Error | null = null;
      let feedbackPrompt = "";

      try {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          checkNotCancelledOrOverBudget();
          worker.attempts = attempt;

          const steeringBlock =
            run.steeringNotes && run.steeringNotes.length > 0
              ? `\n\n## Directrices en vivo del usuario (Steering — prioridad máxima)\n${run.steeringNotes
                  .map((n) => `- ${n.text}`)
                  .join("\n")}`
              : "";

          const schemaBlock = spec.schema
            ? `\n\n## Formato de salida OBLIGATORIO (JSON Schema)\nDevuelve EXCLUSIVAMENTE un JSON válido (sin texto adicional fuera del JSON) que cumpla estrictamente este esquema:\n\`\`\`json\n${JSON.stringify(spec.schema, null, 2)}\n\`\`\``
            : "";

          const combinedInstructions = [spec.instructions?.trim(), steeringBlock, schemaBlock]
            .filter(Boolean)
            .join("\n");

          const effectiveGoal = feedbackPrompt
            ? `${worker.goal}\n\n[Corrección automática intento ${attempt}/${maxAttempts}]: ${feedbackPrompt}`
            : worker.goal;

          try {
            const res = await ctx.runChildWorker({
              role: worker.role,
              goal: effectiveGoal,
              agentName: worker.agentName,
              model: spec.model?.trim() || undefined,
              instructions: combinedInstructions || undefined,
              tools: Array.isArray(spec.tools) ? spec.tools.map(String) : undefined,
              temperature: typeof spec.temperature === "number" ? spec.temperature : undefined,
              maxSteps: typeof spec.maxSteps === "number" ? spec.maxSteps : undefined,
              workspaceRoot: worktreeDir,
              signal: controller.signal,
            });

            const cost = this.estimateCostUsd(res.model, res.inputTokens, res.outputTokens);
            worker.model = res.model;
            worker.toolCallsCount += res.toolCallsCount;
            worker.inputTokens += res.inputTokens;
            worker.outputTokens += res.outputTokens;
            worker.estimatedCostUsd += cost;
            run.totalInputTokens += res.inputTokens;
            run.totalOutputTokens += res.outputTokens;
            run.totalCostUsd += cost;

            // Validate structured JSON output when `schema` is provided
            let returnValue: unknown = res.text;
            if (spec.schema) {
              const parsed = extractJsonFromText(res.text);
              const validationErrors = validateAgainstJsonSchema(parsed, spec.schema);
              if (validationErrors.length > 0) {
                throw new Error(
                  `Salida JSON no cumple el schema: ${validationErrors.join("; ")}`
                );
              }
              worker.structuredOutput = parsed;
              worker.output = JSON.stringify(parsed, null, 2);
              returnValue = parsed;
            } else {
              worker.output = res.text;
            }

            // Capture worktree diff before cleanup
            if (worktreeDir) {
              const wt = captureWorktreePatch(worktreeDir);
              worker.worktreeFiles = wt.files;
              worker.worktreePatch = wt.patch;
            }

            worker.status = "completed";
            worker.finishedAt = new Date().toISOString();
            worker.durationMs = Date.now() - startedAtMs;
            persistRun();
            ctx.emit({
              type: "workflow.worker_update",
              sessionId: ctx.sessionId,
              runId,
              worker: structuredClone(worker),
            });
            return returnValue;
          } catch (err) {
            lastErr = err instanceof Error ? err : new Error(String(err));
            if (controller.signal.aborted || attempt >= maxAttempts) {
              throw lastErr;
            }
            feedbackPrompt = `El intento anterior falló (${lastErr.message}). Corrige el error y entrega una salida válida.`;
          }
        }
        throw lastErr ?? new Error("Worker falló tras reintentos.");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        worker.status = controller.signal.aborted ? "cancelled" : "failed";
        worker.finishedAt = new Date().toISOString();
        worker.durationMs = Date.now() - startedAtMs;
        worker.error = msg;
        persistRun();
        ctx.emit({
          type: "workflow.worker_update",
          sessionId: ctx.sessionId,
          runId,
          worker: structuredClone(worker),
        });
        throw err;
      } finally {
        if (worktreeDir && gitRepoRoot) {
          try {
            execFileSync("git", ["worktree", "remove", "--force", worktreeDir], {
              cwd: gitRepoRoot,
              stdio: "ignore",
              windowsHide: true,
            });
          } catch {
            // fallback cleanup
          }
          try {
            fs.rmSync(worktreeDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        }
      }
    };

    const callToolFn = async (toolName: string, args: unknown = {}): Promise<string> => {
      checkNotCancelledOrOverBudget();
      const res = await ctx.callTool(String(toolName), args);
      if (res.isError) {
        throw new Error(res.output);
      }
      return res.output;
    };

    const aggregateFn = (
      items: unknown[],
      opts?: { header?: string; separator?: string }
    ): string => {
      const sep = opts?.separator ?? "\n\n---\n\n";
      const body = (Array.isArray(items) ? items : [items])
        .map((item, idx) => {
          if (typeof item === "string") return item.trim();
          if (item && typeof item === "object") {
            const rec = item as Record<string, unknown>;
            if (rec.ok === false && typeof rec.error === "string") {
              return `### Resultado ${idx + 1} (error)\n${rec.error}`;
            }
            const heading =
              typeof rec.label === "string"
                ? rec.label
                : typeof rec.title === "string"
                  ? rec.title
                  : typeof rec.role === "string"
                    ? rec.role
                    : null;
            const content =
              typeof rec.text === "string"
                ? rec.text
                : typeof rec.output === "string"
                  ? rec.output
                  : typeof rec.content === "string"
                    ? rec.content
                    : null;
            if (heading && content !== null) {
              return `### ${heading}\n${content.trim()}`;
            }
          }
          return `### Resultado ${idx + 1}\n${JSON.stringify(item, null, 2)}`;
        })
        .filter(Boolean)
        .join(sep);
      return opts?.header ? `${opts.header}\n\n${body}` : body;
    };

    // Build null-prototype isolated VM sandbox (GLaDOS + Claude Code + Lobster primitives)
    const sandbox = Object.create(null) as Record<string, unknown>;
    sandbox.inputs = structuredClone(run.inputs ?? {});
    sandbox.stage = stageFn;
    sandbox.phase = stageFn; // Claude Code alias
    sandbox.parallel = parallelFn;
    sandbox.pipeline = pipelineFn; // Claude Code primitive
    sandbox.spawnAgent = spawnAgentFn;
    sandbox.agent = spawnAgentFn; // Claude Code alias
    sandbox.approve = approveFn; // OpenClaw Lobster approval gate
    sandbox.callTool = callToolFn;
    sandbox.aggregate = aggregateFn;
    sandbox.JSON = JSON;
    sandbox.Math = Math;
    sandbox.Date = Date;
    sandbox.Array = Array;
    sandbox.Object = Object;
    sandbox.Promise = Promise;
    sandbox.Set = Set;
    sandbox.Map = Map;

    try {
      const vmContext = vm.createContext(sandbox);
      const wrappedSource = `(async () => {\n${resolvedScript}\n})()`;
      const script = new vm.Script(wrappedSource, {
        filename: `glados-workflow-${runId.slice(0, 8)}.js`,
      });
      const resultPromise = script.runInContext(vmContext, { timeout: 10_000 }) as Promise<unknown>;
      const rawOutput = await resultPromise;

      const finalOutput =
        typeof rawOutput === "string"
          ? rawOutput
          : rawOutput === undefined
            ? aggregateFn(run.workers.map((w) => `### ${w.role}\n${w.output ?? w.error ?? ""}`))
            : JSON.stringify(rawOutput, null, 2);

      run.status = controller.signal.aborted ? "cancelled" : "completed";
      run.finalOutput = finalOutput;
      run.finishedAt = new Date().toISOString();
      persistRun();
    } catch (err) {
      if (err instanceof WorkflowPausedError) {
        // Clean durable pause — keep status === "paused_approval" and pendingApproval intact!
        run.status = "paused_approval";
        persistRun();
        return structuredClone(run);
      }
      run.status = controller.signal.aborted ? "cancelled" : "failed";
      run.error = err instanceof Error ? err.message : String(err);
      run.finishedAt = new Date().toISOString();
      persistRun();
    } finally {
      ctx.signal?.removeEventListener("abort", onParentAbort);
      this.activeControllers.delete(runId);
      this.activeRuns.delete(runId);
    }

    ctx.emit({
      type: "workflow.completed",
      sessionId: ctx.sessionId,
      runId,
      run: structuredClone(run),
    });

    return structuredClone(run);
  }
}
