import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Coins,
  Compass,
  Cpu,
  FileCode2,
  GitBranch,
  Layers,
  Loader2,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  Workflow,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import type {
  WorkflowRun,
  WorkflowStageRecord,
  WorkflowTemplate,
  WorkflowWorkerRecord,
} from "@glados/shared";
import { api } from "../api.js";
import { RichMarkdown } from "./RichMarkdown.js";

interface WorkflowsPanelProps {
  runs: WorkflowRun[];
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
  onRefreshRuns: () => Promise<void>;
  onClose: () => void;
  projectId?: string | null;
  onLaunchTemplate?: (template: WorkflowTemplate) => void;
  widthPx?: number;
  embedded?: boolean;
}

const DEFAULT_NEW_SCRIPT = `// Script sandboxed de GLaDOS Workflow Pro (JS async)
// Primitivas: phase/stage, parallel({ concurrency, onError }), pipeline,
// agent/spawnAgent({ role, goal, schema?, worktree?, retries?, maxSteps? }),
// approve({ id?, title, summary?, preview?, risk? }), callTool, aggregate, inputs

const targets = Array.isArray(inputs.targets) && inputs.targets.length > 0
  ? inputs.targets
  : ["arquitectura", "calidad", "seguridad"];

const findings = await phase("Análisis paralelo", () =>
  parallel(targets, async (focus) => {
    const text = await agent({
      role: "Especialista en " + focus,
      goal: "Analiza el aspecto de " + focus + " y devuelve hallazgos concretos y accionables.",
      agentName: "researcher",
    });
    return { label: focus, text };
  }, { concurrency: 3, onError: "continue" })
);

return aggregate(findings, { header: "Síntesis del Workflow" });
`;

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.0000";
  if (usd >= 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(5)}`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatDuration(startedAt?: string, finishedAt?: string): string {
  if (!startedAt) return "";
  const start = Date.parse(startedAt);
  const end = finishedAt ? Date.parse(finishedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const ms = Math.max(0, end - start);
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

function statusMeta(
  status: WorkflowRun["status"] | WorkflowStageRecord["status"] | WorkflowWorkerRecord["status"]
) {
  switch (status) {
    case "running":
      return {
        label: "Ejecutando",
        badge: "bg-cyan-950/70 border-cyan-500/70 text-cyan-200",
        icon: <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00c8ff] shrink-0" />,
      };
    case "paused_approval":
      return {
        label: "Esperando aprobación",
        badge: "bg-amber-950/70 border-[#ff8c1a] text-amber-200",
        icon: <PauseCircle className="w-3.5 h-3.5 text-[#ff8c1a] animate-pulse shrink-0" />,
      };
    case "completed":
      return {
        label: "Completado",
        badge: "bg-emerald-950/60 border-emerald-600/60 text-emerald-200",
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
      };
    case "failed":
      return {
        label: "Fallido",
        badge: "bg-red-950/60 border-red-600/60 text-red-200",
        icon: <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />,
      };
    case "cancelled":
      return {
        label: "Cancelado",
        badge: "bg-amber-950/60 border-amber-600/60 text-amber-200",
        icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
      };
    default:
      return {
        label: "En cola",
        badge: "bg-slate-900 border-slate-700 text-slate-300",
        icon: <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />,
      };
  }
}

function WorkerCard({
  runId,
  worker,
  onPatchApplied,
}: {
  runId: string;
  worker: WorkflowWorkerRecord;
  onPatchApplied: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(
    worker.status === "failed" || Boolean(worker.worktreePatch?.trim())
  );
  const [showDiff, setShowDiff] = useState(false);
  const [applyingPatch, setApplyingPatch] = useState(false);
  const [patchMsg, setPatchMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const meta = statusMeta(worker.status);
  const totalTok = (worker.inputTokens ?? 0) + (worker.outputTokens ?? 0);

  const handleApplyWorktreePatch = async () => {
    if (applyingPatch || !worker.worktreePatch?.trim()) return;
    setApplyingPatch(true);
    setPatchMsg(null);
    try {
      const res = await api.applyWorkflowWorkerPatch(runId, worker.id);
      setPatchMsg({
        ok: true,
        text: `Aplicado a ${res.applied.length} archivo(s): ${res.applied.map((a) => a.path).join(", ")}`,
      });
      await onPatchApplied();
    } catch (err) {
      setPatchMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setApplyingPatch(false);
    }
  };

  return (
    <div
      className={`rounded-xl border text-xs overflow-hidden transition ${
        worker.status === "running"
          ? "border-cyan-500/60 bg-[#0d1624]"
          : worker.status === "failed"
            ? "border-red-700/60 bg-[#180f14]"
            : worker.status === "completed"
              ? "border-[#233149] bg-[#0e131d]"
              : "border-[#1d2536] bg-[#0b0f17]"
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-2 flex items-start justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
      >
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <div className="mt-0.5">{meta.icon}</div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-semibold text-slate-100 truncate">{worker.role}</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#161e2e] border border-[#26324a] text-cyan-300">
                @{worker.agentName}
              </span>
              {worker.structuredOutput !== undefined && (
                <span
                  title="Salida validada con JSON Schema"
                  className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-violet-950/60 border border-violet-600/50 text-violet-200 inline-flex items-center gap-0.5"
                >
                  <Braces className="w-2.5 h-2.5" />
                  JSON
                </span>
              )}
              {worker.worktreeUsed && (
                <span
                  title="Ejecutado en git worktree aislado"
                  className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-600/50 text-emerald-200 inline-flex items-center gap-0.5"
                >
                  <GitBranch className="w-2.5 h-2.5" />
                  worktree
                </span>
              )}
              {worker.attempts && worker.attempts > 1 && (
                <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-amber-950/50 text-amber-200">
                  {worker.attempts} intentos
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">{worker.goal}</div>
            <div className="flex items-center gap-2.5 flex-wrap mt-1.5 text-[10px] font-mono text-slate-500">
              <span className="flex items-center gap-1 text-slate-400">
                <Cpu className="w-2.5 h-2.5 text-[#00c8ff]" />
                {worker.model}
              </span>
              {worker.toolCallsCount > 0 && (
                <span className="flex items-center gap-1 text-amber-300/90">
                  <Wrench className="w-2.5 h-2.5" />
                  {worker.toolCallsCount} tools
                </span>
              )}
              {totalTok > 0 && <span>{formatTokens(totalTok)} tok</span>}
              {worker.durationMs !== undefined && (
                <span>
                  {worker.durationMs >= 1000
                    ? `${(worker.durationMs / 1000).toFixed(1)}s`
                    : `${worker.durationMs}ms`}
                </span>
              )}
              {worker.estimatedCostUsd > 0 && (
                <span className="text-emerald-300/90">{formatUsd(worker.estimatedCostUsd)}</span>
              )}
            </div>
          </div>
        </div>
        <div className="mt-0.5 text-slate-500 shrink-0">
          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </div>
      </button>

      {expanded && (
        <div className="px-3 py-2.5 border-t border-[#1d2738] bg-[#080b11] space-y-2">
          {/* Isolated Git Worktree Diff & 1-Click Apply */}
          {worker.worktreeUsed && worker.worktreePatch && worker.worktreePatch.trim() && (
            <div className="p-2.5 rounded-lg bg-emerald-950/25 border border-emerald-700/50 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-[11px] text-emerald-200 flex items-center gap-1.5 font-medium">
                  <GitBranch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    Cambios aislados ({worker.worktreeFiles?.length ?? 0} archivo(s))
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowDiff((v) => !v)}
                    className="px-2 py-1 rounded bg-[#14202b] hover:bg-[#1b2c3b] border border-emerald-700/50 text-[10px] text-emerald-200 cursor-pointer"
                  >
                    {showDiff ? "Ocultar diff" : "Ver diff"}
                  </button>
                  <button
                    type="button"
                    disabled={applyingPatch || worker.worktreePatchApplied}
                    onClick={() => void handleApplyWorktreePatch()}
                    className={`px-2.5 py-1 rounded text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-60 ${
                      worker.worktreePatchApplied
                        ? "bg-emerald-800/60 text-emerald-100"
                        : "bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11]"
                    }`}
                  >
                    {applyingPatch ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Check className="w-3 h-3" />
                    )}
                    {worker.worktreePatchApplied ? "Diff aplicado" : "Aplicar Diff"}
                  </button>
                </div>
              </div>
              {worker.worktreeFiles && worker.worktreeFiles.length > 0 && (
                <div className="text-[10px] font-mono text-slate-400 truncate">
                  {worker.worktreeFiles.join(", ")}
                </div>
              )}
              {patchMsg && (
                <div
                  className={`text-[10px] px-2 py-1 rounded ${
                    patchMsg.ok
                      ? "bg-emerald-950/60 text-emerald-200"
                      : "bg-red-950/60 text-red-200"
                  }`}
                >
                  {patchMsg.text}
                </div>
              )}
              {showDiff && (
                <pre className="p-2 rounded bg-[#06090e] border border-[#1d2738] text-[10px] font-mono text-slate-200 overflow-x-auto max-h-56 whitespace-pre">
                  {worker.worktreePatch}
                </pre>
              )}
            </div>
          )}

          {worker.error && (
            <div className="p-2 rounded-lg bg-red-950/50 border border-red-800/60 text-[11px] text-red-200 font-mono whitespace-pre-wrap">
              {worker.error}
            </div>
          )}
          {worker.output ? (
            <div className="max-h-60 overflow-y-auto pr-1 text-[11px] text-slate-200">
              {worker.structuredOutput !== undefined ? (
                <pre className="p-2 rounded bg-[#070a10] border border-violet-900/50 text-[10px] font-mono text-violet-100 overflow-x-auto whitespace-pre-wrap">
                  {worker.output}
                </pre>
              ) : (
                <RichMarkdown className="text-[11px]">{worker.output}</RichMarkdown>
              )}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 italic">
              {worker.status === "running"
                ? "Worker trabajando en paralelo…"
                : "Sin salida textual registrada."}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkflowsPanel({
  runs,
  selectedRunId,
  onSelectRun,
  onRefreshRuns,
  onClose,
  projectId,
  onLaunchTemplate,
  widthPx = 560,
  embedded = false,
}: WorkflowsPanelProps) {
  const [tab, setTab] = useState<"runs" | "templates">("runs");
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [resumingDecision, setResumingDecision] = useState<"approve" | "reject" | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [steerInput, setSteerInput] = useState("");
  const [steeringBusy, setSteeringBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [finalOutputOpen, setFinalOutputOpen] = useState(true);
  const [expandedScripts, setExpandedScripts] = useState<Record<string, boolean>>({});

  // New template form
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [tplName, setTplName] = useState("");
  const [tplDescription, setTplDescription] = useState("");
  const [tplScope, setTplScope] = useState<"global" | "project">(projectId ? "project" : "global");
  const [tplConcurrency, setTplConcurrency] = useState(4);
  const [tplBudget, setTplBudget] = useState(1);
  const [tplScript, setTplScript] = useState(DEFAULT_NEW_SCRIPT);
  const [savingTpl, setSavingTpl] = useState(false);
  const [tplError, setTplError] = useState<string | null>(null);

  const hasRunning = useMemo(() => runs.some((r) => r.status === "running"), [runs]);
  const hasPaused = useMemo(() => runs.some((r) => r.status === "paused_approval"), [runs]);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!hasRunning) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [hasRunning]);

  const loadTemplates = async () => {
    setLoadingTemplates(true);
    try {
      const res = await api.listWorkflowTemplates(projectId ?? undefined);
      setTemplates(res.templates);
    } catch {
      // ignore transient error
    } finally {
      setLoadingTemplates(false);
    }
  };

  useEffect(() => {
    void loadTemplates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const activeRun = useMemo(() => {
    if (runs.length === 0) return null;
    if (selectedRunId) {
      const found = runs.find((r) => r.id === selectedRunId);
      if (found) return found;
    }
    return runs[0]!;
  }, [runs, selectedRunId]);

  const workersByStage = useMemo(() => {
    const map = new Map<string, WorkflowWorkerRecord[]>();
    if (!activeRun) return map;
    for (const w of activeRun.workers) {
      const arr = map.get(w.stageId) ?? [];
      arr.push(w);
      map.set(w.stageId, arr);
    }
    return map;
  }, [activeRun]);

  const orphanWorkers = useMemo(() => {
    if (!activeRun) return [];
    const stageIds = new Set(activeRun.stages.map((s) => s.id));
    return activeRun.workers.filter((w) => !stageIds.has(w.stageId));
  }, [activeRun]);

  const handleRefreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.all([onRefreshRuns(), loadTemplates()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    setCancellingId(runId);
    setActionError(null);
    try {
      await api.cancelWorkflowRun(runId);
      await onRefreshRuns();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCancellingId(null);
    }
  };

  const handleResumeApproval = async (decision: "approve" | "reject") => {
    if (!activeRun?.pendingApproval || resumingDecision) return;
    setResumingDecision(decision);
    setActionError(null);
    try {
      await api.resumeWorkflowRun(activeRun.id, {
        resumeToken: activeRun.pendingApproval.resumeToken,
        decision,
        note: approvalNote.trim() || undefined,
      });
      setApprovalNote("");
      await onRefreshRuns();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setResumingDecision(null);
    }
  };

  const handleSteerSubmit = async () => {
    if (!activeRun || !steerInput.trim() || steeringBusy) return;
    setSteeringBusy(true);
    setActionError(null);
    try {
      await api.steerWorkflowRun(activeRun.id, steerInput.trim());
      setSteerInput("");
      await onRefreshRuns();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSteeringBusy(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (!tplName.trim() || !tplScript.trim() || savingTpl) return;
    setSavingTpl(true);
    setTplError(null);
    try {
      await api.saveWorkflowTemplate({
        name: tplName.trim(),
        description: tplDescription.trim(),
        script: tplScript,
        maxConcurrency: tplConcurrency,
        maxBudgetUsd: tplBudget,
        scope: projectId ? tplScope : "global",
        projectId: projectId ?? undefined,
      });
      setTplName("");
      setTplDescription("");
      setTplScript(DEFAULT_NEW_SCRIPT);
      setCreatingTemplate(false);
      await loadTemplates();
    } catch (err) {
      setTplError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingTpl(false);
    }
  };

  const handleDeleteTemplate = async (tpl: WorkflowTemplate) => {
    try {
      await api.deleteWorkflowTemplate(tpl.id, tpl.scope, projectId ?? undefined);
      await loadTemplates();
    } catch {
      // ignore
    }
  };

  const budgetPercent = activeRun
    ? activeRun.maxBudgetUsd > 0
      ? Math.min(100, Math.round((activeRun.totalCostUsd / activeRun.maxBudgetUsd) * 100))
      : 0
    : 0;

  return (
    <aside
      style={embedded ? undefined : { width: `${widthPx}px` }}
      className={`${
        embedded ? "flex-1 h-full" : "shrink-0 h-full"
      } bg-[#0b0e15] flex flex-col min-h-0 border-l border-[#252e40]`}
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#101521] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Workflow
            className={`w-4 h-4 shrink-0 ${
              hasPaused
                ? "text-[#ff8c1a] animate-pulse"
                : hasRunning
                  ? "text-[#00c8ff] animate-pulse"
                  : "text-[#ff8c1a]"
            }`}
          />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white truncate">
              Workflows Pro · UltraCode
            </div>
            <div className="text-[10px] text-slate-400 truncate">
              Subagentes paralelos, Worktrees, Schema JSON y Approval Gates
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshAll()}
            title="Refrescar ejecuciones y plantillas"
            className="p-1.5 rounded-lg bg-[#161d2b] hover:bg-[#1f293d] text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Cerrar panel de Workflows"
            className="p-1.5 rounded-lg bg-[#161d2b] hover:bg-[#1f293d] text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="px-3 pt-2.5 pb-2 border-b border-[#1c2436] bg-[#0d111a] flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setTab("runs")}
          className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
            tab === "runs"
              ? "bg-[#1a2438] text-white border border-[#00c8ff]/50"
              : "bg-[#121722] text-slate-400 hover:text-slate-200 border border-transparent"
          }`}
        >
          <Layers className="w-3.5 h-3.5 text-[#00c8ff]" />
          Ejecuciones ({runs.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("templates")}
          className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
            tab === "templates"
              ? "bg-[#1f1b14] text-amber-100 border border-[#ff8c1a]/60"
              : "bg-[#121722] text-slate-400 hover:text-slate-200 border border-transparent"
          }`}
        >
          <FileCode2 className="w-3.5 h-3.5 text-[#ff8c1a]" />
          Plantillas ({templates.length})
        </button>
      </div>

      {/* TAB 1: Live & Historical Runs */}
      {tab === "runs" && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 min-h-0">
          {actionError && (
            <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-700/60 text-xs text-red-200 flex items-center justify-between gap-2">
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-red-300 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {runs.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-3 rounded-2xl border border-dashed border-[#253047] bg-[#0e131e]">
              <Workflow className="w-8 h-8 text-[#00c8ff] mx-auto opacity-80" />
              <div className="text-sm font-medium text-white">
                Aún no hay workflows ejecutados aquí
              </div>
              <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                Activa el interruptor <strong className="text-cyan-200">Workflows</strong> en la barra del chat o escribe{" "}
                <code className="text-[#ff8c1a]">/workflow</code> para orquestar subagentes en paralelo, worktrees aislados o Approval Gates.
              </p>
              <button
                type="button"
                onClick={() => setTab("templates")}
                className="px-3 py-1.5 rounded-lg bg-[#172235] hover:bg-[#1f304b] border border-cyan-700/50 text-xs text-cyan-200 font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                Explorar plantillas reutilizables
              </button>
            </div>
          ) : (
            <>
              {/* Run Selector */}
              {runs.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {runs.map((r) => {
                    const selected = activeRun?.id === r.id;
                    const sm = statusMeta(r.status);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => onSelectRun(r.id)}
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                          selected
                            ? "bg-[#182236] border-[#00c8ff] text-white"
                            : "bg-[#111622] border-[#222c40] text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {sm.icon}
                        <span className="max-w-36 truncate">{r.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {activeRun && (
                <div className="space-y-3.5">
                  {/* OpenClaw Lobster Durable Approval Gate Banner */}
                  {activeRun.status === "paused_approval" && activeRun.pendingApproval && (
                    <div className="p-3.5 rounded-xl bg-[#1b140d] border-2 border-[#ff8c1a] shadow-[0_0_20px_rgba(255,140,26,0.16)] space-y-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          <ShieldAlert className="w-4 h-4 text-[#ff8c1a] shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <div className="font-semibold text-amber-100">
                              Aprobación requerida: {activeRun.pendingApproval.title}
                            </div>
                            {activeRun.pendingApproval.summary && (
                              <p className="text-[11px] text-amber-200/80 mt-0.5 leading-relaxed">
                                {activeRun.pendingApproval.summary}
                              </p>
                            )}
                          </div>
                        </div>
                        <span
                          className={`px-1.5 py-0.5 rounded font-mono text-[9px] uppercase shrink-0 border ${
                            activeRun.pendingApproval.risk === "high"
                              ? "bg-red-950/70 border-red-500/70 text-red-200"
                              : activeRun.pendingApproval.risk === "low"
                                ? "bg-emerald-950/70 border-emerald-600/60 text-emerald-200"
                                : "bg-amber-950/70 border-amber-500/70 text-amber-200"
                          }`}
                        >
                          riesgo: {activeRun.pendingApproval.risk}
                        </span>
                      </div>

                      {activeRun.pendingApproval.preview && (
                        <pre className="p-2.5 rounded-lg bg-[#090b10] border border-[#2a231c] text-[10px] font-mono text-slate-200 overflow-x-auto max-h-44 whitespace-pre-wrap">
                          {activeRun.pendingApproval.preview}
                        </pre>
                      )}

                      <input
                        type="text"
                        value={approvalNote}
                        onChange={(e) => setApprovalNote(e.target.value)}
                        placeholder="Nota opcional al aprobar o rechazar…"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#2e2720] focus:border-[#ff8c1a] text-[11px] text-white focus:outline-none"
                      />

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[10px] text-amber-200/70">
                          Reanuda desde este checkpoint sin re-ejecutar fases previas.
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={resumingDecision !== null}
                            onClick={() => void handleResumeApproval("reject")}
                            className="px-2.5 py-1.5 rounded-lg bg-[#1a202e] hover:bg-red-950/70 border border-[#2d374c] hover:border-red-500 text-[11px] text-slate-200 cursor-pointer disabled:opacity-50"
                          >
                            Rechazar
                          </button>
                          <button
                            type="button"
                            disabled={resumingDecision !== null}
                            onClick={() => void handleResumeApproval("approve")}
                            className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {resumingDecision === "approve" ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Play className="w-3.5 h-3.5" />
                            )}
                            Aprobar y Reanudar
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Active Run Summary & FinOps Telemetry Card */}
                  <div className="p-3.5 rounded-xl bg-[#101624] border border-[#24314a] space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-semibold text-white truncate">
                            {activeRun.name}
                          </h3>
                          <span
                            className={`px-2 py-0.5 rounded-full border text-[10px] font-medium inline-flex items-center gap-1 ${
                              statusMeta(activeRun.status).badge
                            }`}
                          >
                            {statusMeta(activeRun.status).icon}
                            {statusMeta(activeRun.status).label}
                          </span>
                          {activeRun.background && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-950/60 border border-indigo-600/50 text-[9px] font-mono text-indigo-200">
                              2º plano
                            </span>
                          )}
                        </div>
                        {activeRun.description && (
                          <p className="text-[11px] text-slate-400 mt-1">{activeRun.description}</p>
                        )}
                      </div>

                      {(activeRun.status === "running" ||
                        activeRun.status === "paused_approval") && (
                        <button
                          type="button"
                          disabled={cancellingId === activeRun.id}
                          onClick={() => void handleCancelRun(activeRun.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-red-600/90 hover:bg-red-500 text-white text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          {cancellingId === activeRun.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Square className="w-3 h-3" />
                          )}
                          Cancelar
                        </button>
                      )}
                    </div>

                    {/* FinOps Metrics Row */}
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div className="p-2 rounded-lg bg-[#0a0e17] border border-[#1d273b]">
                        <div className="text-[9px] uppercase tracking-wider text-slate-500 flex items-center gap-1">
                          <Bot className="w-2.5 h-2.5 text-[#00c8ff]" />
                          Workers
                        </div>
                        <div className="font-mono text-white font-semibold mt-0.5">
                          {activeRun.workers.filter((w) => w.status === "completed").length}/
                          {activeRun.workers.length}
                          <span className="text-[10px] text-slate-500 font-normal ml-1">
                            (max {activeRun.maxConcurrency})
                          </span>
                        </div>
                      </div>

                      <div className="p-2 rounded-lg bg-[#0a0e17] border border-[#1d273b]">
                        <div className="text-[9px] uppercase tracking-wider text-slate-500 flex items-center gap-1">
                          <Clock className="w-2.5 h-2.5 text-[#ff8c1a]" />
                          Tokens · Tiempo
                        </div>
                        <div className="font-mono text-slate-100 font-semibold mt-0.5 truncate">
                          {formatTokens(
                            activeRun.totalInputTokens + activeRun.totalOutputTokens
                          )}{" "}
                          <span className="text-[10px] text-slate-400 font-normal">
                            · {formatDuration(activeRun.createdAt, activeRun.finishedAt)}
                          </span>
                        </div>
                      </div>

                      <div className="p-2 rounded-lg bg-[#0a0e17] border border-[#1d273b]">
                        <div className="text-[9px] uppercase tracking-wider text-slate-500 flex items-center gap-1">
                          <Coins className="w-2.5 h-2.5 text-emerald-400" />
                          Coste FinOps
                        </div>
                        <div className="font-mono text-emerald-300 font-semibold mt-0.5 truncate">
                          {formatUsd(activeRun.totalCostUsd)}
                          <span className="text-[10px] text-slate-500 font-normal">
                            {" "}
                            / ${activeRun.maxBudgetUsd.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Budget Bar */}
                    {activeRun.maxBudgetUsd > 0 && (
                      <div className="w-full h-1.5 rounded-full bg-[#090c12] overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            budgetPercent >= 90
                              ? "bg-red-500"
                              : budgetPercent >= 65
                                ? "bg-amber-400"
                                : "bg-emerald-400"
                          }`}
                          style={{ width: `${Math.max(2, budgetPercent)}%` }}
                        />
                      </div>
                    )}

                    {/* Hermes-style Live Steering Bar */}
                    {(activeRun.status === "running" ||
                      activeRun.status === "paused_approval") && (
                      <div className="pt-1 border-t border-[#1c263a] space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <Compass className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
                          <input
                            type="text"
                            value={steerInput}
                            onChange={(e) => setSteerInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSteerSubmit();
                              }
                            }}
                            placeholder="Redirigir en vivo (Steer): ej. Prioriza errores de auth…"
                            className="flex-1 min-w-0 px-2.5 py-1 rounded-lg bg-[#090c12] border border-[#24314a] focus:border-[#00c8ff] text-[11px] text-white placeholder-slate-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={steeringBusy || !steerInput.trim()}
                            onClick={() => void handleSteerSubmit()}
                            className="px-2.5 py-1 rounded-lg bg-[#00c8ff]/20 hover:bg-[#00c8ff]/30 border border-[#00c8ff]/50 text-cyan-200 text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            {steeringBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Send className="w-3 h-3" />
                            )}
                            Steer
                          </button>
                        </div>
                      </div>
                    )}

                    {activeRun.steeringNotes && activeRun.steeringNotes.length > 0 && (
                      <div className="space-y-1 pt-1">
                        <div className="text-[9px] uppercase tracking-wider text-cyan-400/80">
                          Directrices Steering aplicadas ({activeRun.steeringNotes.length})
                        </div>
                        {activeRun.steeringNotes.map((n) => (
                          <div
                            key={n.id}
                            className="px-2 py-1 rounded bg-cyan-950/35 border border-cyan-800/40 text-[10px] text-cyan-100 flex items-center gap-1.5"
                          >
                            <Compass className="w-3 h-3 text-[#00c8ff] shrink-0" />
                            <span className="truncate">{n.text}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {activeRun.error && (
                      <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-700/60 text-[11px] text-red-200 font-mono whitespace-pre-wrap">
                        {activeRun.error}
                      </div>
                    )}
                  </div>

                  {/* Stages Timeline & Nested Live Workers */}
                  <div className="space-y-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                      Fases y Subagentes en vivo ({activeRun.stages.length} fases)
                    </div>

                    {activeRun.stages.length === 0 && orphanWorkers.length === 0 ? (
                      <div className="p-3 rounded-xl bg-[#0e131d] border border-[#1f283a] text-xs text-slate-400 flex items-center gap-2">
                        {activeRun.status === "running" && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00c8ff]" />
                        )}
                        Iniciando script del workflow…
                      </div>
                    ) : (
                      <>
                        {activeRun.stages.map((stage, idx) => {
                          const stageWorkers = workersByStage.get(stage.id) ?? [];
                          const sm = statusMeta(stage.status);
                          return (
                            <div
                              key={stage.id}
                              className="rounded-xl border border-[#222d43] bg-[#0d121c] overflow-hidden"
                            >
                              <div className="px-3 py-2 bg-[#111726] border-b border-[#1d2638] flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  {sm.icon}
                                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                                    #{idx + 1}
                                  </span>
                                  <span className="text-xs font-semibold text-slate-100 truncate">
                                    {stage.name}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400 shrink-0">
                                  {stageWorkers.length > 0 && (
                                    <span>
                                      {stageWorkers.filter((w) => w.status === "completed").length}/
                                      {stageWorkers.length} workers
                                    </span>
                                  )}
                                  {stage.startedAt && (
                                    <span>{formatDuration(stage.startedAt, stage.finishedAt)}</span>
                                  )}
                                </div>
                              </div>

                              <div className="p-2.5 space-y-2">
                                {stageWorkers.length > 0 ? (
                                  stageWorkers.map((w) => (
                                    <WorkerCard
                                      key={w.id}
                                      runId={activeRun.id}
                                      worker={w}
                                      onPatchApplied={onRefreshRuns}
                                    />
                                  ))
                                ) : (
                                  <div className="text-[11px] text-slate-500 italic px-1">
                                    {stage.summary ||
                                      (stage.status === "running"
                                        ? "Ejecutando lógica determinista / tools de fase…"
                                        : "Fase completada sin subagentes adicionales.")}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {orphanWorkers.length > 0 && (
                          <div className="rounded-xl border border-[#222d43] bg-[#0d121c] p-2.5 space-y-2">
                            <div className="text-[10px] uppercase tracking-wider text-slate-500">
                              Workers directos
                            </div>
                            {orphanWorkers.map((w) => (
                              <WorkerCard
                                key={w.id}
                                runId={activeRun.id}
                                worker={w}
                                onPatchApplied={onRefreshRuns}
                              />
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Final Aggregated Output */}
                  {activeRun.finalOutput && (
                    <div className="rounded-xl border border-emerald-700/50 bg-[#0c1419] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setFinalOutputOpen((v) => !v)}
                        className="w-full px-3 py-2 bg-[#101c22] border-b border-emerald-900/50 flex items-center justify-between text-xs font-semibold text-emerald-200 cursor-pointer"
                      >
                        <span className="flex items-center gap-1.5">
                          {finalOutputOpen ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                          Resultado agregado del Workflow
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {activeRun.finalOutput.length.toLocaleString()} car.
                        </span>
                      </button>
                      {finalOutputOpen && (
                        <div className="p-3 max-h-80 overflow-y-auto text-xs text-slate-200">
                          <RichMarkdown className="text-xs">{activeRun.finalOutput}</RichMarkdown>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: Reusable Templates (.glados/workflows + .claude/workflows) */}
      {tab === "templates" && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">
              <code className="text-cyan-300">.glados/workflows/</code> &{" "}
              <code className="text-amber-300">.claude/workflows/</code>
            </span>
            <button
              type="button"
              onClick={() => {
                setCreatingTemplate((v) => !v);
                setTplError(null);
              }}
              className="px-2.5 py-1 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Nueva plantilla
            </button>
          </div>

          {creatingTemplate && (
            <div className="p-3 rounded-xl bg-[#101623] border border-[#ff8c1a]/60 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-amber-200">Crear plantilla de Workflow</span>
                <button
                  type="button"
                  onClick={() => setCreatingTemplate(false)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {tplError && (
                <div className="p-2 rounded bg-red-950/50 border border-red-700/60 text-[11px] text-red-200">
                  {tplError}
                </div>
              )}
              <input
                type="text"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder="Nombre (ej. Auditoría de Seguridad Paralela)"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#090c12] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
              />
              <input
                type="text"
                value={tplDescription}
                onChange={(e) => setTplDescription(e.target.value)}
                placeholder="Descripción breve de cuándo usar este workflow…"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#090c12] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
              />
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-0.5">Ámbito</label>
                  <select
                    value={projectId ? tplScope : "global"}
                    disabled={!projectId}
                    onChange={(e) => setTplScope(e.target.value as "global" | "project")}
                    className="w-full px-2 py-1 rounded-lg bg-[#090c12] border border-[#252e40] text-[11px] text-slate-200"
                  >
                    <option value="global">Global</option>
                    {projectId && <option value="project">Proyecto</option>}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-0.5">Concurrencia</label>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={tplConcurrency}
                    onChange={(e) =>
                      setTplConcurrency(Math.max(1, Math.min(16, Number(e.target.value) || 4)))
                    }
                    className="w-full px-2 py-1 rounded-lg bg-[#090c12] border border-[#252e40] text-[11px] font-mono text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-0.5">Tope USD</label>
                  <input
                    type="number"
                    min={0.05}
                    max={50}
                    step={0.1}
                    value={tplBudget}
                    onChange={(e) => setTplBudget(Math.max(0.05, Number(e.target.value) || 1))}
                    className="w-full px-2 py-1 rounded-lg bg-[#090c12] border border-[#252e40] text-[11px] font-mono text-slate-200"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-1">
                  Script async JS (phase, parallel, pipeline, agent, approve, callTool, aggregate)
                </label>
                <textarea
                  rows={8}
                  value={tplScript}
                  onChange={(e) => setTplScript(e.target.value)}
                  className="w-full p-2.5 rounded-lg bg-[#070a0f] border border-[#252e40] focus:border-[#00c8ff] text-[11px] font-mono text-cyan-100 resize-y focus:outline-none leading-relaxed"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreatingTemplate(false)}
                  className="px-3 py-1.5 rounded-lg bg-[#171c28] text-slate-300 hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={savingTpl || !tplName.trim() || !tplScript.trim()}
                  onClick={() => void handleSaveTemplate()}
                  className="px-3.5 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  {savingTpl && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Guardar plantilla
                </button>
              </div>
            </div>
          )}

          {loadingTemplates && templates.length === 0 ? (
            <div className="py-8 flex items-center justify-center text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" /> Cargando plantillas…
            </div>
          ) : templates.length === 0 ? (
            <div className="text-center py-8 text-xs text-slate-500">
              No hay plantillas guardadas todavía.
            </div>
          ) : (
            <div className="space-y-2.5">
              {templates.map((tpl) => {
                const scriptOpen = Boolean(expandedScripts[tpl.id]);
                return (
                  <div
                    key={`${tpl.scope}:${tpl.origin}:${tpl.id}`}
                    className="rounded-xl border border-[#222d43] bg-[#0e131e] overflow-hidden text-xs"
                  >
                    <div className="p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-white">{tpl.name}</span>
                            <span
                              className={`text-[9px] px-1.5 py-0.5 rounded font-mono ${
                                tpl.scope === "project"
                                  ? "bg-emerald-950/60 border border-emerald-700/50 text-emerald-200"
                                  : "bg-cyan-950/60 border border-cyan-700/50 text-cyan-200"
                              }`}
                            >
                              {tpl.scope === "project" ? "proyecto" : "global"}
                            </span>
                            {tpl.origin === "claude" && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded font-mono bg-amber-950/60 border border-amber-700/50 text-amber-200">
                                .claude
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                            id: {tpl.id} · max {tpl.maxConcurrency} workers · tope $
                            {tpl.maxBudgetUsd.toFixed(2)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {onLaunchTemplate && (
                            <button
                              type="button"
                              onClick={() => onLaunchTemplate(tpl)}
                              className="px-2.5 py-1 rounded-lg bg-[#00c8ff]/20 hover:bg-[#00c8ff]/30 border border-[#00c8ff]/60 text-cyan-200 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                              title="Lanzar esta plantilla en el chat activo"
                            >
                              <Play className="w-3 h-3" />
                              Ejecutar
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedScripts((prev) => ({ ...prev, [tpl.id]: !prev[tpl.id] }))
                            }
                            className="p-1.5 rounded-lg bg-[#161e2e] text-slate-400 hover:text-white cursor-pointer"
                            title="Ver script del workflow"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                          </button>
                          {tpl.origin !== "claude" && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteTemplate(tpl)}
                              className="p-1.5 rounded-lg bg-[#161e2e] text-slate-400 hover:text-red-400 cursor-pointer"
                              title="Eliminar plantilla"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {tpl.description && (
                        <p className="text-[11px] text-slate-300 leading-relaxed">
                          {tpl.description}
                        </p>
                      )}
                    </div>
                    {scriptOpen && (
                      <pre className="px-3 py-2.5 border-t border-[#1d2638] bg-[#070a0f] text-[10px] font-mono text-cyan-100/90 overflow-x-auto max-h-56 whitespace-pre-wrap">
                        {tpl.script}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
