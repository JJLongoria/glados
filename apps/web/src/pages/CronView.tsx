import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Clock,
  FolderSearch,
  HeartPulse,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  Volume2,
  Webhook,
  Workflow,
  XCircle,
} from "lucide-react";
import type {
  AgentDefinition,
  CronJob,
  CronRun,
  CronScheduleType,
  GladosConfig,
  ProjectDefinition,
  PublicProviderStatus,
  WorkflowTemplate,
} from "@glados/shared";
import { api } from "../api.js";
import {
  ReactiveAutomationsPanel,
  type ReactivePanelMode,
} from "../components/ReactiveAutomationsPanel.js";

interface CronViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  agents: AgentDefinition[];
}

interface CronPreset {
  id: string;
  label: string;
  hint: string;
  name: string;
  prompt: string;
  scheduleType: CronScheduleType;
  cronExpr?: string;
  delayMinutes?: number;
  speakResult: boolean;
  openHud: boolean;
  appendToDaily: boolean;
}

const CRON_PRESETS: CronPreset[] = [
  {
    id: "morning-briefing",
    label: "Briefing diario (09:00)",
    hint: "Revisa el Vault y actualiza tu nota diaria cada mañana",
    name: "Briefing de la mañana",
    prompt: "/daily-briefing Resume mis prioridades de hoy y pendientes del Vault en 5 líneas.",
    scheduleType: "cron",
    cronExpr: "0 9 * * 1-5",
    speakResult: false,
    openHud: false,
    appendToDaily: true,
  },
  {
    id: "quick-reminder",
    label: "Recordatorio en 15 min",
    hint: "Aviso puntual con voz y notificación",
    name: "Recordatorio rápido",
    prompt: "Recuérdame de forma breve hacer una pausa y revisar lo que tenía pendiente.",
    scheduleType: "once",
    delayMinutes: 15,
    speakResult: true,
    openHud: true,
    appendToDaily: false,
  },
  {
    id: "weekly-review",
    label: "Revisión semanal (Lunes 09:00)",
    hint: "Resumen de notas recientes y próximos objetivos",
    name: "Revisión semanal",
    prompt: "Busca en el Vault las notas de la última semana y dame un resumen con 3 focos para esta semana.",
    scheduleType: "cron",
    cronExpr: "0 9 * * 1",
    speakResult: false,
    openHud: false,
    appendToDaily: true,
  },
  {
    id: "hourly-check",
    label: "Chequeo cada hora",
    hint: "Rutina periódica cada hora en punto",
    name: "Chequeo horario",
    prompt: "Comprueba si tengo algún pendiente urgente anotado hoy en el Vault.",
    scheduleType: "cron",
    cronExpr: "0 * * * *",
    speakResult: false,
    openHud: false,
    appendToDaily: false,
  },
];

const QUICK_CRON_EXPRESSIONS = [
  { label: "Cada 30 min", expr: "*/30 * * * *" },
  { label: "Cada hora", expr: "0 * * * *" },
  { label: "Diario 09:00", expr: "0 9 * * *" },
  { label: "L–V 08:30", expr: "30 8 * * 1-5" },
  { label: "L–V 18:00", expr: "0 18 * * 1-5" },
  { label: "Lunes 09:00", expr: "0 9 * * 1" },
];

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("es-ES", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function CronView({ config, providers, agents }: CronViewProps) {
  const [section, setSection] = useState<"cron" | ReactivePanelMode>("cron");
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [runs, setRuns] = useState<CronRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "create">("edit");

  // Form fields
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [scheduleType, setScheduleType] = useState<CronScheduleType>("cron");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [onceMode, setOnceMode] = useState<"delay" | "datetime">("delay");
  const [delayMinutes, setDelayMinutes] = useState(15);
  const [runAtLocal, setRunAtLocal] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [agentName, setAgentName] = useState("glados");
  const [modelOverride, setModelOverride] = useState("");
  const [allowMutations, setAllowMutations] = useState(false);
  const [speakResult, setSpeakResult] = useState(false);
  const [openHud, setOpenHud] = useState(false);
  const [appendToDaily, setAppendToDaily] = useState(false);
  const [workflowTemplateId, setWorkflowTemplateId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [workflowTemplates, setWorkflowTemplates] = useState<WorkflowTemplate[]>([]);
  const [projects, setProjects] = useState<ProjectDefinition[]>([]);

  const [busy, setBusy] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const modelSuggestions = useMemo(() => {
    const list = new Set<string>([config.defaultModel]);
    if (config.fastModel) list.add(config.fastModel);
    for (const p of providers) {
      for (const m of p.defaultModels) {
        list.add(`${p.id}/${m}`);
      }
    }
    return [...list];
  }, [config.defaultModel, config.fastModel, providers]);

  const populateForm = useCallback((job: CronJob) => {
    setName(job.name);
    setPrompt(job.prompt);
    setScheduleType(job.scheduleType);
    setCronExpr(job.cronExpr ?? "0 9 * * 1-5");
    setOnceMode("datetime");
    setRunAtLocal(toDatetimeLocalValue(job.runAt));
    setDelayMinutes(15);
    setEnabled(job.enabled);
    setAgentName(job.agentName);
    setModelOverride(job.modelOverride ?? "");
    setAllowMutations(job.allowMutations);
    setSpeakResult(job.speakResult);
    setOpenHud(job.openHud);
    setAppendToDaily(job.appendToDaily);
    setWorkflowTemplateId(job.workflowTemplateId ?? "");
    setProjectId(job.projectId ?? "");
  }, []);

  const loadCronData = useCallback(
    async (selectAfter?: string) => {
      try {
        const res = await api.listCronJobs();
        setJobs(res.jobs);
        setRuns(res.runs);
        const targetId = selectAfter ?? selectedId ?? res.jobs[0]?.id ?? null;
        const found = targetId
          ? res.jobs.find((j) => j.id === targetId) ?? res.jobs[0]
          : res.jobs[0];
        if (found) {
          setSelectedId(found.id);
          if (selectAfter || !selectedId) {
            populateForm(found);
          }
        } else {
          setSelectedId(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [populateForm, selectedId]
  );

  useEffect(() => {
    void loadCronData();
    void api
      .listWorkflowTemplates()
      .then((res) => setWorkflowTemplates(res.templates))
      .catch(() => {});
    void api
      .listProjects()
      .then((res) => setProjects(res.projects))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedJob = jobs.find((j) => j.id === selectedId) ?? null;

  const startCreate = (preset?: CronPreset) => {
    setMode("create");
    setError(null);
    setFeedback(null);
    if (preset) {
      setName(preset.name);
      setPrompt(preset.prompt);
      setScheduleType(preset.scheduleType);
      setCronExpr(preset.cronExpr ?? "0 9 * * 1-5");
      setOnceMode("delay");
      setDelayMinutes(preset.delayMinutes ?? 15);
      setRunAtLocal(toDatetimeLocalValue(new Date(Date.now() + 30 * 60_000).toISOString()));
      setEnabled(true);
      setAgentName("glados");
      setModelOverride("");
      setAllowMutations(false);
      setSpeakResult(preset.speakResult);
      setOpenHud(preset.openHud);
      setAppendToDaily(preset.appendToDaily);
      setWorkflowTemplateId("");
      setProjectId("");
    } else {
      setName("Nueva rutina");
      setPrompt("");
      setScheduleType("cron");
      setCronExpr("0 9 * * 1-5");
      setOnceMode("delay");
      setDelayMinutes(15);
      setRunAtLocal(toDatetimeLocalValue(new Date(Date.now() + 30 * 60_000).toISOString()));
      setEnabled(true);
      setAgentName("glados");
      setModelOverride("");
      setAllowMutations(false);
      setSpeakResult(false);
      setOpenHud(false);
      setAppendToDaily(false);
      setWorkflowTemplateId("");
      setProjectId("");
    }
  };

  const handleSave = async () => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const payload = {
        name: name.trim(),
        prompt: prompt.trim(),
        scheduleType,
        cronExpr: scheduleType === "cron" ? cronExpr.trim() : null,
        delayMinutes: scheduleType === "once" && onceMode === "delay" ? Number(delayMinutes) : undefined,
        runAt:
          scheduleType === "once" && onceMode === "datetime" && runAtLocal
            ? new Date(runAtLocal).toISOString()
            : null,
        enabled,
        agentName,
        modelOverride: modelOverride.trim() || null,
        allowMutations,
        speakResult,
        openHud,
        appendToDaily,
        workflowTemplateId: workflowTemplateId.trim() || null,
        projectId: projectId.trim() || null,
      };

      const res =
        mode === "create" || !selectedJob
          ? await api.createCronJob(payload)
          : await api.updateCronJob(selectedJob.id, payload);

      setMode("edit");
      await loadCronData(res.job.id);
      populateForm(res.job);
      setFeedback(
        `Rutina "${res.job.name}" guardada. Próxima ejecución: ${formatDateTime(res.job.nextRunAt)}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (job: CronJob) => {
    setError(null);
    try {
      const res = await api.toggleCronJob(job.id, !job.enabled);
      await loadCronData(res.job.id);
      if (selectedJob?.id === job.id) setEnabled(res.job.enabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunNow = async (job: CronJob, saveFormFirst = false) => {
    setRunningId(job.id);
    setError(null);
    setFeedback(null);
    try {
      if (saveFormFirst && mode === "edit" && selectedJob?.id === job.id) {
        await api.updateCronJob(job.id, {
          name: name.trim(),
          prompt: prompt.trim(),
          scheduleType,
          cronExpr: scheduleType === "cron" ? cronExpr.trim() : null,
          delayMinutes:
            scheduleType === "once" && onceMode === "delay" ? Number(delayMinutes) : undefined,
          runAt:
            scheduleType === "once" && onceMode === "datetime" && runAtLocal
              ? new Date(runAtLocal).toISOString()
              : null,
          enabled,
          agentName,
          modelOverride: modelOverride.trim() || null,
          allowMutations,
          speakResult,
          openHud,
          appendToDaily,
          workflowTemplateId: workflowTemplateId.trim() || null,
          projectId: projectId.trim() || null,
        });
      }
      const res = await api.runCronJobNow(job.id);
      await loadCronData(job.id);
      setExpandedRunId(res.run.id);
      if (res.run.status === "ok") {
        setFeedback(`Rutina "${job.name}" ejecutada en ${(res.run.durationMs / 1000).toFixed(1)}s.`);
      } else {
        setError(res.run.error ?? "La rutina terminó con error.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async (job: CronJob) => {
    if (!window.confirm(`¿Eliminar la rutina "${job.name}" y su historial?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteCronJob(job.id);
      setSelectedId(null);
      await loadCronData();
      setFeedback(`Rutina "${job.name}" eliminada.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const visibleRuns = useMemo(() => {
    if (mode === "edit" && selectedJob) {
      const jobRuns = runs.filter((r) => r.jobId === selectedJob.id);
      return jobRuns.length > 0 ? jobRuns : runs.slice(0, 10);
    }
    return runs.slice(0, 10);
  }, [mode, runs, selectedJob]);

  return (
    <div className="flex flex-col h-full bg-[#0b0d11] overflow-hidden">
      {/* Top Automation Mode Switcher (Cron | Webhooks | File Watchers | Heartbeat) */}
      <div className="px-4 py-2 border-b border-[#252e40] bg-[#0d1119] flex items-center justify-between gap-3 shrink-0 flex-wrap">
        <div className="flex items-center gap-1.5">
          {(
            [
              { id: "cron", label: "Cron y Recordatorios", icon: CalendarClock },
              { id: "webhooks", label: "Webhooks", icon: Webhook },
              { id: "watchers", label: "File Watchers", icon: FolderSearch },
              { id: "heartbeat", label: "Heartbeat (HEARTBEAT.md)", icon: HeartPulse },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                  active
                    ? "bg-[#1a2232] text-[#ff8c1a] border border-[#ff8c1a]/50"
                    : "text-slate-400 hover:text-white hover:bg-[#141a26] border border-transparent"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-slate-500 hidden md:inline">
          Autonomía proactiva y reactiva local
        </span>
      </div>

      {section !== "cron" ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <ReactiveAutomationsPanel
            mode={section}
            onChangeMode={(m) => setSection(m)}
            agents={agents}
            projects={projects}
            workflowTemplates={workflowTemplates}
          />
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 overflow-hidden bg-[#0b0d11]">
      {/* Left Sidebar: Scheduled Jobs & Reminders */}
      <aside className="w-80 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-4 border-b border-[#252e40] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#ff8c1a]" />
              Rutinas y Cron
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadCronData()}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Refrescar"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => startCreate()}
                className="px-2.5 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Nueva
              </button>
            </div>
          </div>

          <p className="text-[11px] text-slate-400">
            También puedes pedir recordatorios y rutinas por voz o chat a GLaDOS.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {jobs.map((job) => {
            const isSelected = mode === "edit" && selectedId === job.id;
            const isRunning = runningId === job.id;
            return (
              <div
                key={job.id}
                onClick={() => {
                  setMode("edit");
                  setSelectedId(job.id);
                  populateForm(job);
                  setError(null);
                  setFeedback(null);
                }}
                className={`p-3 rounded-xl border transition cursor-pointer ${
                  isSelected
                    ? "bg-[#1a2232] border-[#ff8c1a]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                } ${!job.enabled ? "opacity-60" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white truncate">{job.name}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRunNow(job);
                      }}
                      className="p-1 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-cyan-300 cursor-pointer disabled:opacity-40"
                      title="Ejecutar ahora"
                    >
                      {isRunning ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Play className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggle(job);
                      }}
                      className={`w-7 h-4 rounded-full transition relative cursor-pointer ${
                        job.enabled ? "bg-emerald-500" : "bg-slate-700"
                      }`}
                      title={job.enabled ? "Pausar rutina" : "Activar rutina"}
                    >
                      <span
                        className={`block w-3 h-3 rounded-full bg-white transition-transform ${
                          job.enabled ? "translate-x-3.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-[#090b10] border border-[#252e40] text-amber-300">
                    {job.scheduleType === "cron" ? job.cronExpr : "Puntual"}
                  </span>
                  <span className="text-slate-400">
                    {job.enabled ? `Próx: ${formatDateTime(job.nextRunAt)}` : "Pausada"}
                  </span>
                </div>

                <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                  {job.speakResult && <Volume2 className="w-3 h-3 text-emerald-400" />}
                  {job.openHud && <Layers className="w-3 h-3 text-cyan-400" />}
                  {job.appendToDaily && <BookOpen className="w-3 h-3 text-amber-400" />}
                  {job.lastStatus === "ok" && <CheckCircle2 className="w-3 h-3 text-emerald-400 ml-auto" />}
                  {job.lastStatus === "error" && <XCircle className="w-3 h-3 text-red-400 ml-auto" />}
                </div>
              </div>
            );
          })}

          {jobs.length === 0 && (
            <div className="text-center text-xs text-slate-500 py-8 px-4 space-y-2">
              <p>Aún no hay rutinas ni recordatorios programados.</p>
              <p className="text-[11px]">
                Elige una plantilla rápida a la derecha o dile a GLaDOS{" "}
                <em>"recuérdame en 15 minutos..."</em>.
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Main Editor & Runs History */}
      <section className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
              {error}
            </div>
          )}
          {feedback && (
            <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs">
              {feedback}
            </div>
          )}

          {/* Quick Presets */}
          <div className="p-4 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Plantillas rápidas (1 clic)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {CRON_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => startCreate(preset)}
                  className="p-2.5 rounded-xl bg-[#090b10] border border-[#252e40] hover:border-[#ff8c1a] text-left transition cursor-pointer"
                >
                  <div className="text-xs font-semibold text-white">{preset.label}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">
                    {preset.hint}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Job Editor */}
          {(mode === "create" || selectedJob) && (
            <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    {mode === "create" ? "Nueva rutina / recordatorio" : selectedJob?.name}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {mode === "edit" && selectedJob
                      ? `Próxima ejecución: ${formatDateTime(selectedJob.nextRunAt)} · Última: ${formatDateTime(selectedJob.lastRunAt)}`
                      : "Corre en segundo plano con el motor ReAct, tus Skills (/skill), Vault y MCP."}
                  </p>
                </div>

                {mode === "edit" && selectedJob && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={runningId === selectedJob.id}
                      onClick={() => void handleRunNow(selectedJob, true)}
                      className="px-3 py-1.5 rounded-lg bg-cyan-950/60 hover:bg-cyan-900/60 border border-[#00c8ff]/60 text-cyan-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {runningId === selectedJob.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      Probar ahora
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(selectedJob)}
                      className="p-1.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-700/60 text-red-200 cursor-pointer"
                      title="Eliminar rutina"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Nombre</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Briefing de la mañana"
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Tipo</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setScheduleType("cron")}
                      className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        scheduleType === "cron"
                          ? "bg-[#1a2232] border-[#ff8c1a] text-white"
                          : "bg-[#090b10] border-[#252e40] text-slate-400"
                      }`}
                    >
                      Recurrente (Cron)
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduleType("once")}
                      className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        scheduleType === "once"
                          ? "bg-[#1a2232] border-[#00c8ff] text-white"
                          : "bg-[#090b10] border-[#252e40] text-slate-400"
                      }`}
                    >
                      Puntual / Recordatorio
                    </button>
                  </div>
                </div>
              </div>

              {scheduleType === "cron" ? (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Expresión Cron (5 campos en hora local: <code>min hora día mes díaSem</code>)
                  </label>
                  <input
                    type="text"
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    placeholder="0 9 * * 1-5"
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_CRON_EXPRESSIONS.map((q) => (
                      <button
                        key={q.expr}
                        type="button"
                        onClick={() => setCronExpr(q.expr)}
                        className="text-[10px] px-2 py-1 rounded-md bg-[#171c28] hover:bg-[#1e2638] border border-[#252e40] text-slate-300 cursor-pointer"
                      >
                        {q.label} <span className="font-mono text-amber-300">({q.expr})</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      ¿Cuándo avisar?
                    </label>
                    <select
                      value={onceMode}
                      onChange={(e) => setOnceMode(e.target.value as "delay" | "datetime")}
                      className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none"
                    >
                      <option value="delay">Dentro de N minutos</option>
                      <option value="datetime">Fecha y hora exacta</option>
                    </select>
                  </div>

                  {onceMode === "delay" ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Minutos desde ahora
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={43200}
                        value={delayMinutes}
                        onChange={(e) => setDelayMinutes(Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Fecha y hora local
                      </label>
                      <input
                        type="datetime-local"
                        value={runAtLocal}
                        onChange={(e) => setRunAtLocal(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Instrucción para GLaDOS (puedes usar <code>/nombre-skill</code>)
                </label>
                <textarea
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="/daily-briefing Resume mis prioridades de hoy..."
                  className="w-full px-3 py-2.5 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-slate-100 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3.5 rounded-xl bg-[#0b111b] border border-[#1e2d44]">
                <div>
                  <label className="block text-xs font-medium text-cyan-200 mb-1 flex items-center gap-1.5">
                    <Workflow className="w-3.5 h-3.5 text-[#00c8ff]" />
                    Plantilla de Workflow (opcional · OpenClaw style)
                  </label>
                  <select
                    value={workflowTemplateId}
                    onChange={(e) => setWorkflowTemplateId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                  >
                    <option value="">Ejecución estándar (prompt a agente)</option>
                    {workflowTemplates.map((tpl) => (
                      <option key={`${tpl.scope}:${tpl.id}`} value={tpl.id}>
                        {tpl.name} ({tpl.id})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Proyecto objetivo (opcional)
                  </label>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                  >
                    <option value="">Workspace global</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Agente</label>
                  <select
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none"
                  >
                    {agents.map((a) => (
                      <option key={a.name} value={a.name}>
                        {a.displayName} ({a.name})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Modelo específico (opcional)
                  </label>
                  <input
                    type="text"
                    list="cron-model-suggestions"
                    value={modelOverride}
                    onChange={(e) => setModelOverride(e.target.value)}
                    placeholder={`Por defecto (${config.defaultModel})`}
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                  />
                  <datalist id="cron-model-suggestions">
                    {modelSuggestions.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* Proactivity & Safety Options */}
              <div className="p-3.5 rounded-xl bg-[#090b10] border border-[#252e40] space-y-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-[#00c8ff]" />
                  Proactividad y seguridad
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-300">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={speakResult}
                      onChange={(e) => setSpeakResult(e.target.checked)}
                      className="accent-emerald-400"
                    />
                    Leer aviso en voz alta (TTS)
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={openHud}
                      onChange={(e) => setOpenHud(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Abrir el Overlay HUD automáticamente
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={appendToDaily}
                      onChange={(e) => setAppendToDaily(e.target.checked)}
                      className="accent-[#ff8c1a]"
                    />
                    Anotar resumen en Daily Note del Vault
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                      className="accent-emerald-400"
                    />
                    Rutina activa
                  </label>
                </div>

                <label className="flex items-start gap-2 pt-2 border-t border-[#1c2231] text-xs text-amber-200/90 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowMutations}
                    onChange={(e) => setAllowMutations(e.target.checked)}
                    className="accent-[#ff8c1a] mt-0.5"
                  />
                  <span>
                    <strong className="inline-flex items-center gap-1 text-amber-300">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Permitir herramientas mutantes sin HITL
                    </strong>{" "}
                    — Desactivado por defecto (solo lectura, web, Vault y MCP read-only; bloquea
                    shell/escritura de archivos).
                  </span>
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy || !name.trim() || !prompt.trim()}
                  onClick={() => void handleSave()}
                  className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Guardar rutina
                </button>
              </div>
            </div>
          )}

          {/* Execution History */}
          <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
            <h4 className="text-sm font-semibold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#00c8ff]" />
              Historial de ejecuciones ({visibleRuns.length})
            </h4>

            {visibleRuns.length > 0 ? (
              <div className="space-y-2">
                {visibleRuns.map((run) => {
                  const expanded = expandedRunId === run.id;
                  return (
                    <div
                      key={run.id}
                      className="rounded-xl bg-[#090b10] border border-[#252e40] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedRunId(expanded ? null : run.id)}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[#101520] cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {run.status === "ok" ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                          )}
                          <span className="text-xs font-medium text-white truncate">
                            {run.jobName}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 text-[10px] font-mono text-slate-400 shrink-0">
                          <span>{(run.durationMs / 1000).toFixed(1)}s</span>
                          <span>{formatDateTime(run.finishedAt)}</span>
                        </div>
                      </button>
                      {expanded && (
                        <div className="px-3.5 pb-3 pt-2 border-t border-[#1c2231] text-xs text-slate-300 whitespace-pre-wrap font-mono leading-relaxed max-h-60 overflow-y-auto">
                          {run.output}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-slate-500 text-center py-4">
                Todavía no se ha ejecutado ninguna rutina. Pulsa <strong>Probar ahora</strong> en
                cualquier tarea para ver su resultado aquí.
              </div>
            )}
          </div>
        </div>
      </section>
        </div>
      )}
    </div>
  );
}

