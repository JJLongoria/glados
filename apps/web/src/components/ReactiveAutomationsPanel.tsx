import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSearch,
  Globe,
  HeartPulse,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Send,
  Trash2,
  Webhook,
  X,
  XCircle,
} from "lucide-react";
import type {
  AgentDefinition,
  AutomationRun,
  FileWatcherActionMode,
  FileWatcherDefinition,
  HeartbeatStatus,
  ProjectDefinition,
  WebhookActionMode,
  WebhookDefinition,
  WorkflowTemplate,
} from "@glados/shared";
import { api } from "../api.js";

export type ReactivePanelMode = "webhooks" | "watchers" | "heartbeat";

interface ReactiveAutomationsPanelProps {
  mode: ReactivePanelMode;
  onChangeMode?: (mode: ReactivePanelMode) => void;
  agents: AgentDefinition[];
  projects: ProjectDefinition[];
  workflowTemplates: WorkflowTemplate[];
  /** When set, scopes the panel strictly to a single project (used inside ProjectsView). */
  projectId?: string;
  projectName?: string;
  onClose?: () => void;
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

function buildWebhookUrl(webhook: Pick<WebhookDefinition, "slug" | "projectId">): string {
  const origin =
    typeof window !== "undefined" && window.location.origin
      ? window.location.origin
      : "http://127.0.0.1:4242";
  if (webhook.projectId) {
    return `${origin}/api/projects/${webhook.projectId}/webhooks/${webhook.slug}`;
  }
  return `${origin}/api/webhooks/${webhook.slug}`;
}

export function ReactiveAutomationsPanel({
  mode,
  onChangeMode,
  agents,
  projects,
  workflowTemplates,
  projectId,
  projectName,
  onClose,
}: ReactiveAutomationsPanelProps) {
  const isProjectScoped = Boolean(projectId);
  const [scopeFilter, setScopeFilter] = useState<"all" | "global" | "project">("all");
  const [webhooks, setWebhooks] = useState<WebhookDefinition[]>([]);
  const [watchers, setWatchers] = useState<FileWatcherDefinition[]>([]);
  const [heartbeat, setHeartbeat] = useState<HeartbeatStatus | null>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Webhook creation / edit form
  const [showWebhookForm, setShowWebhookForm] = useState(false);
  const [editingWebhookId, setEditingWebhookId] = useState<string | null>(null);
  const [whName, setWhName] = useState("");
  const [whSlug, setWhSlug] = useState("");
  const [whDescription, setWhDescription] = useState("");
  const [whProjectId, setWhProjectId] = useState<string>(projectId ?? "");
  const [whActionMode, setWhActionMode] = useState<WebhookActionMode>("agent");
  const [whPrompt, setWhPrompt] = useState(
    "Has recibido el webhook '{{slug}}' ({{event}}). Analiza el payload y resume qué ha ocurrido:\n\n```json\n{{payload}}\n```"
  );
  const [whAgent, setWhAgent] = useState("glados");
  const [whWorkflowId, setWhWorkflowId] = useState("");
  const [whVaultFolder, setWhVaultFolder] = useState("Inbox/Webhooks");
  const [whIndexPageIndex, setWhIndexPageIndex] = useState(false);
  const [whAllowMutations, setWhAllowMutations] = useState(false);
  const [whNotifyChannels, setWhNotifyChannels] = useState(true);
  const [whAppendToDaily, setWhAppendToDaily] = useState(false);
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testingWebhookId, setTestingWebhookId] = useState<string | null>(null);
  const [testPayloadDraft, setTestPayloadDraft] = useState(
    '{\n  "event": "deploy.completed",\n  "service": "api-prod",\n  "status": "ok"\n}'
  );
  const [openTestWebhookId, setOpenTestWebhookId] = useState<string | null>(null);

  // File Watcher creation / edit form
  const [showWatcherForm, setShowWatcherForm] = useState(false);
  const [editingWatcherId, setEditingWatcherId] = useState<string | null>(null);
  const [fwName, setFwName] = useState("");
  const [fwPath, setFwPath] = useState("");
  const [fwProjectId, setFwProjectId] = useState<string>(projectId ?? "");
  const [fwRecursive, setFwRecursive] = useState(false);
  const [fwExtensions, setFwExtensions] = useState(".pdf, .docx, .xlsx, .pptx, .md, .txt");
  const [fwActionMode, setFwActionMode] = useState<FileWatcherActionMode>("omnidoc_vault");
  const [fwVaultFolder, setFwVaultFolder] = useState("Inbox/Watched");
  const [fwIndexPageIndex, setFwIndexPageIndex] = useState(true);
  const [fwPrompt, setFwPrompt] = useState(
    "Nuevo archivo detectado: {{fileName}} ({{filePath}}). Analiza su contenido y extrae lo clave.\n\n{{markdown}}"
  );
  const [fwAgent, setFwAgent] = useState("glados");
  const [fwWorkflowId, setFwWorkflowId] = useState("");
  const [fwNotifyChannels, setFwNotifyChannels] = useState(false);
  const [fwAppendToDaily, setFwAppendToDaily] = useState(true);
  const [scanningWatcherId, setScanningWatcherId] = useState<string | null>(null);

  // Heartbeat editor state
  const [hbEnabled, setHbEnabled] = useState(false);
  const [hbInterval, setHbInterval] = useState(30);
  const [hbStart, setHbStart] = useState("08:00");
  const [hbEnd, setHbEnd] = useState("22:00");
  const [hbContent, setHbContent] = useState("");
  const [runningHeartbeat, setRunningHeartbeat] = useState(false);

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectDefinition>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const filter = projectId ? { projectId } : { scope: scopeFilter };
      const [whRes, fwRes, runsRes] = await Promise.all([
        api.listWebhooks(filter),
        api.listFileWatchers(filter),
        api.listAutomationRuns({
          projectId: projectId || undefined,
          sourceType:
            mode === "webhooks" ? "webhook" : mode === "watchers" ? "watcher" : "heartbeat",
          limit: 30,
        }),
      ]);
      setWebhooks(whRes.webhooks);
      setWatchers(fwRes.watchers);
      setRuns(runsRes.runs);
      if (mode === "heartbeat") {
        const hbRes = await api.getHeartbeat();
        setHeartbeat(hbRes.heartbeat);
        setHbEnabled(hbRes.heartbeat.enabled);
        setHbInterval(hbRes.heartbeat.intervalMinutes);
        setHbStart(hbRes.heartbeat.activeStart);
        setHbEnd(hbRes.heartbeat.activeEnd);
        setHbContent(hbRes.heartbeat.content);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [mode, projectId, scopeFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  // --- Webhook handlers ---
  const resetWebhookForm = () => {
    setEditingWebhookId(null);
    setWhName("");
    setWhSlug("");
    setWhDescription("");
    setWhProjectId(projectId ?? "");
    setWhActionMode("agent");
    setWhPrompt(
      "Has recibido el webhook '{{slug}}' ({{event}}). Analiza el payload y resume qué ha ocurrido:\n\n```json\n{{payload}}\n```"
    );
    setWhAgent("glados");
    setWhWorkflowId("");
    setWhVaultFolder(projectName ? `Proyectos/${projectName}/Webhooks` : "Inbox/Webhooks");
    setWhIndexPageIndex(false);
    setWhAllowMutations(false);
    setWhNotifyChannels(true);
    setWhAppendToDaily(false);
  };

  const openEditWebhook = (w: WebhookDefinition) => {
    setEditingWebhookId(w.id);
    setWhName(w.name);
    setWhSlug(w.slug);
    setWhDescription(w.description);
    setWhProjectId(w.projectId ?? "");
    setWhActionMode(w.actionMode);
    setWhPrompt(w.promptTemplate);
    setWhAgent(w.agentName);
    setWhWorkflowId(w.workflowTemplateId ?? "");
    setWhVaultFolder(w.vaultFolder);
    setWhIndexPageIndex(w.indexPageIndex);
    setWhAllowMutations(w.allowMutations);
    setWhNotifyChannels(w.notifyChannels);
    setWhAppendToDaily(w.appendToDaily);
    setShowWebhookForm(true);
  };

  const handleSaveWebhook = async () => {
    if (!whName.trim()) {
      setError("Indica un nombre para el webhook.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const targetProjectId = isProjectScoped ? projectId! : whProjectId.trim() || null;
      if (editingWebhookId) {
        await api.updateWebhook(editingWebhookId, {
          name: whName.trim(),
          slug: whSlug.trim() || undefined,
          description: whDescription.trim(),
          projectId: targetProjectId,
          actionMode: whActionMode,
          promptTemplate: whPrompt,
          agentName: whAgent,
          workflowTemplateId: whWorkflowId.trim() || null,
          vaultFolder: whVaultFolder.trim() || "Inbox/Webhooks",
          indexPageIndex: whIndexPageIndex,
          allowMutations: whAllowMutations,
          notifyChannels: whNotifyChannels,
          appendToDaily: whAppendToDaily,
        });
        setNotice(`Webhook "${whName.trim()}" actualizado.`);
      } else {
        const res = await api.createWebhook({
          name: whName.trim(),
          slug: whSlug.trim() || undefined,
          description: whDescription.trim(),
          projectId: targetProjectId,
          actionMode: whActionMode,
          promptTemplate: whPrompt,
          agentName: whAgent,
          workflowTemplateId: whWorkflowId.trim() || null,
          vaultFolder: whVaultFolder.trim() || "Inbox/Webhooks",
          indexPageIndex: whIndexPageIndex,
          allowMutations: whAllowMutations,
          notifyChannels: whNotifyChannels,
          appendToDaily: whAppendToDaily,
        });
        setRevealedSecrets((prev) => ({ ...prev, [res.webhook.id]: res.secret }));
        setNotice(`Webhook "${res.webhook.name}" creado. Secreto generado y listo para copiar.`);
      }
      setShowWebhookForm(false);
      resetWebhookForm();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevealSecret = async (id: string) => {
    if (revealedSecrets[id]) {
      setRevealedSecrets((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
      return;
    }
    try {
      const res = await api.revealWebhookSecret(id);
      setRevealedSecrets((prev) => ({ ...prev, [id]: res.secret }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRotateSecret = async (w: WebhookDefinition) => {
    if (!window.confirm(`¿Rotar el secreto del webhook "${w.name}"? El anterior dejará de funcionar.`)) {
      return;
    }
    try {
      const res = await api.rotateWebhookSecret(w.id);
      setRevealedSecrets((prev) => ({ ...prev, [w.id]: res.secret }));
      setNotice(`Secreto rotado para "${w.name}".`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestWebhook = async (w: WebhookDefinition) => {
    setTestingWebhookId(w.id);
    setError(null);
    setNotice(null);
    try {
      let parsed: unknown = testPayloadDraft;
      try {
        parsed = JSON.parse(testPayloadDraft);
      } catch {
        // send as raw text
      }
      const res = await api.testWebhook(w.id, parsed, "manual.test");
      if (!res.ok) {
        setError(res.error || "La prueba del webhook terminó con error.");
      } else {
        setNotice(`Webhook "${w.name}" probado con éxito (${res.run?.durationMs ?? 0}ms).`);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingWebhookId(null);
    }
  };

  // --- Watcher handlers ---
  const resetWatcherForm = () => {
    setEditingWatcherId(null);
    setFwName("");
    setFwPath("");
    setFwProjectId(projectId ?? "");
    setFwRecursive(false);
    setFwExtensions(".pdf, .docx, .xlsx, .pptx, .md, .txt");
    setFwActionMode("omnidoc_vault");
    setFwVaultFolder(projectName ? `Proyectos/${projectName}/Watched` : "Inbox/Watched");
    setFwIndexPageIndex(true);
    setFwPrompt(
      "Nuevo archivo detectado: {{fileName}} ({{filePath}}). Analiza su contenido y extrae lo clave.\n\n{{markdown}}"
    );
    setFwAgent("glados");
    setFwWorkflowId("");
    setFwNotifyChannels(false);
    setFwAppendToDaily(true);
  };

  const openEditWatcher = (w: FileWatcherDefinition) => {
    setEditingWatcherId(w.id);
    setFwName(w.name);
    setFwPath(w.watchPath);
    setFwProjectId(w.projectId ?? "");
    setFwRecursive(w.recursive);
    setFwExtensions(w.extensions.join(", "));
    setFwActionMode(w.actionMode);
    setFwVaultFolder(w.vaultFolder);
    setFwIndexPageIndex(w.indexPageIndex);
    setFwPrompt(w.promptTemplate);
    setFwAgent(w.agentName);
    setFwWorkflowId(w.workflowTemplateId ?? "");
    setFwNotifyChannels(w.notifyChannels);
    setFwAppendToDaily(w.appendToDaily);
    setShowWatcherForm(true);
  };

  const handlePickWatchFolder = async () => {
    try {
      const res = await api.pickProjectFolder(fwPath || undefined);
      if (res.path) setFwPath(res.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveWatcher = async () => {
    if (!fwName.trim() || !fwPath.trim()) {
      setError("Indica nombre y carpeta a vigilar.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const exts = fwExtensions
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const targetProjectId = isProjectScoped ? projectId! : fwProjectId.trim() || null;
      const payload = {
        name: fwName.trim(),
        watchPath: fwPath.trim(),
        projectId: targetProjectId,
        recursive: fwRecursive,
        extensions: exts,
        actionMode: fwActionMode,
        vaultFolder: fwVaultFolder.trim() || "Inbox/Watched",
        indexPageIndex: fwIndexPageIndex,
        promptTemplate: fwPrompt,
        agentName: fwAgent,
        workflowTemplateId: fwWorkflowId.trim() || null,
        notifyChannels: fwNotifyChannels,
        appendToDaily: fwAppendToDaily,
      };
      if (editingWatcherId) {
        await api.updateFileWatcher(editingWatcherId, payload);
        setNotice(`File Watcher "${fwName.trim()}" actualizado.`);
      } else {
        await api.createFileWatcher(payload);
        setNotice(`File Watcher "${fwName.trim()}" creado y activo.`);
      }
      setShowWatcherForm(false);
      resetWatcherForm();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleScanWatcher = async (w: FileWatcherDefinition) => {
    setScanningWatcherId(w.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.scanFileWatcher(w.id);
      setNotice(`Escaneo completado en "${w.name}": ${res.count} archivo(s) procesado(s).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningWatcherId(null);
    }
  };

  // --- Heartbeat handlers ---
  const handleSaveHeartbeat = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.updateHeartbeat({
        enabled: hbEnabled,
        intervalMinutes: hbInterval,
        activeStart: hbStart,
        activeEnd: hbEnd,
        content: hbContent,
      });
      setHeartbeat(res.heartbeat);
      setNotice("Configuración y archivo HEARTBEAT.md guardados.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunHeartbeatNow = async () => {
    setRunningHeartbeat(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.runHeartbeatNow(true);
      setHeartbeat(res.heartbeat);
      setNotice(
        `Heartbeat evaluado: ${res.result.evaluations.length} regla(s), ${res.result.triggeredCount} alerta(s) relevantes.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningHeartbeat(false);
    }
  };

  const appendHeartbeatSnippet = (snippet: string) => {
    setHbContent((prev) => `${prev.trimEnd()}\n\n${snippet.trim()}\n`);
  };

  const userAgents = agents.filter((a) => a.kind !== "system_worker");

  return (
    <div className="h-full flex flex-col bg-[#0b0d11] overflow-hidden">
      {/* Compact Header (especially useful inside ProjectsView right drawer) */}
      {isProjectScoped && (
        <div className="px-4 py-2.5 border-b border-[#252e40] bg-[#101520] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Webhook className="w-4 h-4 text-[#ff8c1a] shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">
                Automatización · {projectName}
              </div>
              <div className="text-[10px] text-slate-400">
                Webhooks y File Watchers ligados a este proyecto
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {onChangeMode && (
              <div className="flex items-center bg-[#090b10] border border-[#252e40] rounded-lg p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => onChangeMode("webhooks")}
                  className={`px-2 py-1 rounded-md cursor-pointer ${
                    mode === "webhooks"
                      ? "bg-[#1a2232] text-[#ff8c1a] font-medium"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  Webhooks ({webhooks.length})
                </button>
                <button
                  type="button"
                  onClick={() => onChangeMode("watchers")}
                  className={`px-2 py-1 rounded-md cursor-pointer ${
                    mode === "watchers"
                      ? "bg-[#1a2232] text-[#00c8ff] font-medium"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  Watchers ({watchers.length})
                </button>
              </div>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-md bg-[#171c28] text-slate-400 hover:text-white cursor-pointer"
                title="Cerrar panel"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {notice && (
          <div className="px-3.5 py-2 rounded-lg bg-emerald-950/40 border border-emerald-700/60 text-xs text-emerald-200 flex items-center justify-between gap-2">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-emerald-300/70 hover:text-white cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {error && (
          <div className="px-3.5 py-2 rounded-lg bg-red-950/50 border border-red-700/60 text-xs text-red-200 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="text-red-300/70 hover:text-white cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB: WEBHOOKS (GLOBAL + PROJECT-SCOPED)                          */}
        {/* ================================================================ */}
        {mode === "webhooks" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Webhook className="w-4 h-4 text-[#ff8c1a]" />
                  {isProjectScoped
                    ? `Webhooks del proyecto ${projectName}`
                    : "Webhooks Locales Autenticados"}
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Recibe eventos desde GitHub, GitLab, n8n, Zapier, Home Assistant o <code className="text-cyan-300">curl</code> con secreto HMAC/Bearer y ejecuta un agente, Workflow o nota en Vault.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!isProjectScoped && (
                  <div className="flex items-center bg-[#0e121a] border border-[#252e40] rounded-lg p-0.5 text-[11px]">
                    {(
                      [
                        { id: "all", label: "Todos" },
                        { id: "global", label: "Globales" },
                        { id: "project", label: "Proyectos" },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setScopeFilter(f.id)}
                        className={`px-2.5 py-1 rounded-md cursor-pointer ${
                          scopeFilter === f.id
                            ? "bg-[#1a2232] text-white font-medium"
                            : "text-slate-400 hover:text-white"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] text-slate-300 hover:border-[#00c8ff] cursor-pointer"
                  title="Refrescar"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetWebhookForm();
                    setShowWebhookForm((v) => !v);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nuevo Webhook
                </button>
              </div>
            </div>

            {showWebhookForm && (
              <div className="p-4 rounded-xl bg-[#101520] border border-[#2b374d] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    {editingWebhookId ? "Editar Webhook" : "Crear Webhook"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowWebhookForm(false);
                      resetWebhookForm();
                    }}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Nombre</label>
                    <input
                      value={whName}
                      onChange={(e) => setWhName(e.target.value)}
                      placeholder="Ej. GitHub Push / Home Assistant"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Slug URL (opcional)</label>
                    <input
                      value={whSlug}
                      onChange={(e) => setWhSlug(e.target.value)}
                      placeholder="Ej. github-push"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-cyan-200 focus:outline-none focus:border-[#00c8ff]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {!isProjectScoped && (
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Ámbito</label>
                      <select
                        value={whProjectId}
                        onChange={(e) => setWhProjectId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
                      >
                        <option value="">Global (GLaDOS · /api/webhooks/:slug)</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            Proyecto: {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Acción al dispararse</label>
                    <select
                      value={whActionMode}
                      onChange={(e) => setWhActionMode(e.target.value as WebhookActionMode)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a]"
                    >
                      <option value="agent">Ejecutar Agente (ReAct)</option>
                      <option value="workflow">Ejecutar Plantilla de Workflow</option>
                      <option value="vault_note">Guardar en Vault (0 tokens LLM)</option>
                    </select>
                  </div>
                </div>

                {whActionMode === "agent" && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Agente</label>
                      <select
                        value={whAgent}
                        onChange={(e) => setWhAgent(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                      >
                        {userAgents.map((a) => (
                          <option key={a.name} value={a.name}>
                            @{a.name} — {a.displayName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Descripción breve</label>
                      <input
                        value={whDescription}
                        onChange={(e) => setWhDescription(e.target.value)}
                        placeholder="Para qué sirve este webhook…"
                        className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                      />
                    </div>
                  </div>
                )}

                {whActionMode === "workflow" && (
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Plantilla de Workflow</label>
                    <select
                      value={whWorkflowId}
                      onChange={(e) => setWhWorkflowId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                    >
                      <option value="">Selecciona una plantilla…</option>
                      {workflowTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.id})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {whActionMode === "vault_note" ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Carpeta en el Vault</label>
                      <input
                        value={whVaultFolder}
                        onChange={(e) => setWhVaultFolder(e.target.value)}
                        className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-300 pt-4 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={whIndexPageIndex}
                        onChange={(e) => setWhIndexPageIndex(e.target.checked)}
                        className="accent-[#00c8ff]"
                      />
                      Indexar también en PageIndex
                    </label>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">
                      Prompt / plantilla (variables: <code className="text-cyan-300">{"{{payload}}"}</code>,{" "}
                      <code className="text-cyan-300">{"{{event}}"}</code>,{" "}
                      <code className="text-cyan-300">{"{{slug}}"}</code>,{" "}
                      <code className="text-cyan-300">{"{{project}}"}</code>)
                    </label>
                    <textarea
                      rows={3}
                      value={whPrompt}
                      onChange={(e) => setWhPrompt(e.target.value)}
                      className="w-full p-2.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-slate-200 resize-y focus:outline-none focus:border-[#ff8c1a]"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={whNotifyChannels}
                      onChange={(e) => setWhNotifyChannels(e.target.checked)}
                      className="accent-[#ff8c1a]"
                    />
                    Notificar por canales activos
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={whAppendToDaily}
                      onChange={(e) => setWhAppendToDaily(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Registrar en Daily Note
                  </label>
                  {whActionMode !== "vault_note" && (
                    <label className="flex items-center gap-1.5 cursor-pointer text-amber-300">
                      <input
                        type="checkbox"
                        checked={whAllowMutations}
                        onChange={(e) => setWhAllowMutations(e.target.checked)}
                        className="accent-amber-500"
                      />
                      Permitir herramientas de escritura sin HITL
                    </label>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowWebhookForm(false);
                      resetWebhookForm();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#171c28] text-xs text-slate-300 hover:text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveWebhook()}
                    className="px-3.5 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {editingWebhookId ? "Guardar cambios" : "Crear Webhook"}
                  </button>
                </div>
              </div>
            )}

            {webhooks.length === 0 ? (
              <div className="p-6 rounded-xl bg-[#0f131c] border border-dashed border-[#252e40] text-center space-y-1.5">
                <Webhook className="w-6 h-6 text-slate-500 mx-auto" />
                <div className="text-xs text-slate-300 font-medium">
                  No hay webhooks configurados en este ámbito todavía
                </div>
                <div className="text-[11px] text-slate-500">
                  Crea uno para conectar GitHub, n8n, Home Assistant o tus scripts locales con GLaDOS.
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {webhooks.map((w) => {
                  const url = buildWebhookUrl(w);
                  const revealed = revealedSecrets[w.id];
                  const proj = w.projectId ? projectMap.get(w.projectId) : null;
                  const curlCmd = `curl -X POST "${url}" -H "Content-Type: application/json" -H "X-GLaDOS-Secret: ${revealed || "<TU_SECRETO>"}" -d '{"event":"ping","ok":true}'`;
                  return (
                    <div
                      key={w.id}
                      className="p-3.5 rounded-xl bg-[#11151e] border border-[#252e40] space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-white">{w.name}</span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${
                                w.projectId
                                  ? "bg-cyan-950/50 border-cyan-700/60 text-cyan-200"
                                  : "bg-amber-950/50 border-amber-700/60 text-amber-200"
                              }`}
                            >
                              {w.projectId ? `Proyecto: ${proj?.name ?? w.projectId}` : "Global"}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#171e2d] border border-[#283349] text-slate-300 font-mono">
                              {w.actionMode}
                            </span>
                            {w.triggerCount > 0 && (
                              <span className="text-[10px] text-slate-400 font-mono">
                                {w.triggerCount} disparo(s) · último {formatDateTime(w.lastTriggeredAt)}
                              </span>
                            )}
                          </div>
                          {w.description && (
                            <p className="text-[11px] text-slate-400">{w.description}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              await api.updateWebhook(w.id, { enabled: !w.enabled });
                              await loadAll();
                            }}
                            className={`px-2 py-1 rounded-md text-[10px] font-semibold border cursor-pointer ${
                              w.enabled
                                ? "bg-emerald-950/50 border-emerald-700/60 text-emerald-300"
                                : "bg-slate-900 border-slate-700 text-slate-400"
                            }`}
                          >
                            {w.enabled ? "Activo" : "Pausado"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOpenTestWebhookId((prev) => (prev === w.id ? null : w.id))
                            }
                            className="px-2 py-1 rounded-md bg-[#162336] hover:bg-[#1e314b] border border-cyan-700/50 text-[10px] text-cyan-200 flex items-center gap-1 cursor-pointer"
                            title="Enviar payload de prueba"
                          >
                            <Send className="w-3 h-3" />
                            Probar
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditWebhook(w)}
                            className="px-2 py-1 rounded-md bg-[#171c28] hover:bg-[#222b3e] border border-[#252e40] text-[10px] text-slate-300 cursor-pointer"
                          >
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`¿Eliminar webhook "${w.name}"?`)) return;
                              await api.deleteWebhook(w.id);
                              await loadAll();
                            }}
                            className="p-1 rounded-md bg-[#171c28] hover:bg-red-950/60 border border-[#252e40] text-slate-400 hover:text-red-300 cursor-pointer"
                            title="Eliminar webhook"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Endpoint URL + Secret bar */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 text-[11px] font-mono">
                        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#1e2638] min-w-0">
                          <span className="text-[10px] font-bold text-emerald-400 shrink-0">POST</span>
                          <span className="truncate text-cyan-200 flex-1" title={url}>
                            {url}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copyText(url, `url:${w.id}`)}
                            className="p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
                            title="Copiar URL"
                          >
                            {copiedId === `url:${w.id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#1e2638] min-w-0">
                          <KeyRound className="w-3 h-3 text-[#ff8c1a] shrink-0" />
                          <span className="truncate text-slate-300 flex-1">
                            {revealed || w.secretPreview}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleRevealSecret(w.id)}
                            className="p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
                            title={revealed ? "Ocultar secreto" : "Revelar secreto"}
                          >
                            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                          {revealed && (
                            <button
                              type="button"
                              onClick={() => void copyText(revealed, `sec:${w.id}`)}
                              className="p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
                              title="Copiar secreto"
                            >
                              {copiedId === `sec:${w.id}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleRotateSecret(w)}
                            className="p-1 text-slate-400 hover:text-amber-300 cursor-pointer shrink-0"
                            title="Rotar secreto"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void copyText(curlCmd, `curl:${w.id}`)}
                            className="px-1.5 py-0.5 rounded bg-[#151c29] border border-[#252e40] text-[10px] text-slate-300 hover:text-white cursor-pointer shrink-0"
                            title="Copiar comando curl de ejemplo"
                          >
                            {copiedId === `curl:${w.id}` ? "Copiado" : "curl"}
                          </button>
                        </div>
                      </div>

                      {openTestWebhookId === w.id && (
                        <div className="p-3 rounded-lg bg-[#090c12] border border-cyan-900/50 space-y-2">
                          <div className="text-[11px] text-cyan-200 font-medium">
                            Payload JSON de prueba (ejecuta el webhook localmente)
                          </div>
                          <textarea
                            rows={4}
                            value={testPayloadDraft}
                            onChange={(e) => setTestPayloadDraft(e.target.value)}
                            className="w-full p-2 rounded-lg bg-[#0d1119] border border-[#252e40] text-[11px] font-mono text-slate-200 resize-y"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setOpenTestWebhookId(null)}
                              className="px-2.5 py-1 rounded-md bg-[#171c28] text-[11px] text-slate-300 cursor-pointer"
                            >
                              Cerrar
                            </button>
                            <button
                              type="button"
                              disabled={testingWebhookId === w.id}
                              onClick={() => void handleTestWebhook(w)}
                              className="px-3 py-1 rounded-md bg-[#00c8ff] hover:bg-[#38d5ff] text-[#081018] text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              {testingWebhookId === w.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Play className="w-3 h-3" />
                              )}
                              Disparar prueba
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB: FILE WATCHERS (GLOBAL + PROJECT-SCOPED)                     */}
        {/* ================================================================ */}
        {mode === "watchers" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <FolderSearch className="w-4 h-4 text-[#00c8ff]" />
                  {isProjectScoped
                    ? `File Watchers de ${projectName}`
                    : "File Watchers Reactivos"}
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Vigila carpetas locales (ej. <code className="text-cyan-300">Descargas/Facturas</code> o <code className="text-cyan-300">docs/inbox</code>) para convertir archivos nuevos con OmniDoc + PageIndex o disparar un agente/Workflow automáticamente.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] text-slate-300 hover:border-[#00c8ff] cursor-pointer"
                  title="Refrescar"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetWatcherForm();
                    setShowWatcherForm((v) => !v);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#00c8ff] hover:bg-[#38d5ff] text-[#081018] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nuevo Watcher
                </button>
              </div>
            </div>

            {showWatcherForm && (
              <div className="p-4 rounded-xl bg-[#101520] border border-[#2b374d] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    {editingWatcherId ? "Editar File Watcher" : "Crear File Watcher"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowWatcherForm(false);
                      resetWatcherForm();
                    }}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Nombre</label>
                    <input
                      value={fwName}
                      onChange={(e) => setFwName(e.target.value)}
                      placeholder="Ej. Ingesta de Facturas PDF"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">
                      Carpeta a vigilar {isProjectScoped ? "(absoluta o relativa al proyecto)" : ""}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        value={fwPath}
                        onChange={(e) => setFwPath(e.target.value)}
                        placeholder={isProjectScoped ? "docs/inbox" : "C:\\Users\\Juanjo\\Downloads\\Facturas"}
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickWatchFolder()}
                        className="px-2.5 py-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-xs text-cyan-200 flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Elegir
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {!isProjectScoped && (
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Proyecto (opcional)</label>
                      <select
                        value={fwProjectId}
                        onChange={(e) => setFwProjectId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                      >
                        <option value="">Global</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Acción automática</label>
                    <select
                      value={fwActionMode}
                      onChange={(e) => setFwActionMode(e.target.value as FileWatcherActionMode)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                    >
                      <option value="omnidoc_vault">OmniDoc → Vault (+ PageIndex)</option>
                      <option value="agent">Ejecutar Agente con el archivo</option>
                      <option value="workflow">Ejecutar Plantilla de Workflow</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Extensiones (coma o *)</label>
                    <input
                      value={fwExtensions}
                      onChange={(e) => setFwExtensions(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-cyan-200"
                    />
                  </div>
                </div>

                {fwActionMode === "omnidoc_vault" ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Carpeta destino en Vault</label>
                      <input
                        value={fwVaultFolder}
                        onChange={(e) => setFwVaultFolder(e.target.value)}
                        className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-300 pt-4 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={fwIndexPageIndex}
                        onChange={(e) => setFwIndexPageIndex(e.target.checked)}
                        className="accent-[#00c8ff]"
                      />
                      Indexar automáticamente en PageIndex (RAG sin vectores)
                    </label>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {fwActionMode === "workflow" && (
                      <select
                        value={fwWorkflowId}
                        onChange={(e) => setFwWorkflowId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                      >
                        <option value="">Selecciona una plantilla de Workflow…</option>
                        {workflowTemplates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.id})
                          </option>
                        ))}
                      </select>
                    )}
                    {fwActionMode === "agent" && (
                      <select
                        value={fwAgent}
                        onChange={(e) => setFwAgent(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white"
                      >
                        {userAgents.map((a) => (
                          <option key={a.name} value={a.name}>
                            @{a.name} — {a.displayName}
                          </option>
                        ))}
                      </select>
                    )}
                    <textarea
                      rows={3}
                      value={fwPrompt}
                      onChange={(e) => setFwPrompt(e.target.value)}
                      className="w-full p-2.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-slate-200 resize-y"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fwRecursive}
                      onChange={(e) => setFwRecursive(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Incluir subcarpetas
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fwAppendToDaily}
                      onChange={(e) => setFwAppendToDaily(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Registrar en Daily Note
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fwNotifyChannels}
                      onChange={(e) => setFwNotifyChannels(e.target.checked)}
                      className="accent-[#ff8c1a]"
                    />
                    Notificar en canales
                  </label>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowWatcherForm(false);
                      resetWatcherForm();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#171c28] text-xs text-slate-300 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveWatcher()}
                    className="px-3.5 py-1.5 rounded-lg bg-[#00c8ff] hover:bg-[#38d5ff] text-[#081018] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {editingWatcherId ? "Guardar Watcher" : "Activar Watcher"}
                  </button>
                </div>
              </div>
            )}

            {watchers.length === 0 ? (
              <div className="p-6 rounded-xl bg-[#0f131c] border border-dashed border-[#252e40] text-center space-y-1.5">
                <FolderSearch className="w-6 h-6 text-slate-500 mx-auto" />
                <div className="text-xs text-slate-300 font-medium">
                  Sin carpetas vigiladas todavía
                </div>
                <div className="text-[11px] text-slate-500">
                  Añade una carpeta para que GLaDOS ingeste documentos nuevos en cuanto aparezcan.
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {watchers.map((w) => {
                  const proj = w.projectId ? projectMap.get(w.projectId) : null;
                  return (
                    <div
                      key={w.id}
                      className="p-3.5 rounded-xl bg-[#11151e] border border-[#252e40] space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-white">{w.name}</span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full border ${
                                w.projectId
                                  ? "bg-cyan-950/50 border-cyan-700/60 text-cyan-200"
                                  : "bg-amber-950/50 border-amber-700/60 text-amber-200"
                              }`}
                            >
                              {w.projectId ? `Proyecto: ${proj?.name ?? w.projectId}` : "Global"}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#171e2d] border border-[#283349] text-slate-300 font-mono">
                              {w.actionMode}
                            </span>
                            {w.indexPageIndex && w.actionMode === "omnidoc_vault" && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-950/50 border border-purple-700/60 text-purple-200">
                                + PageIndex
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-cyan-200 truncate">
                            {w.watchPath} {w.recursive ? "(recursivo)" : ""}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            Filtros: {w.extensions.join(", ") || "*"} · {w.triggerCount} evento(s)
                            {w.lastFile ? ` · último: ${w.lastFile}` : ""}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              await api.updateFileWatcher(w.id, { enabled: !w.enabled });
                              await loadAll();
                            }}
                            className={`px-2 py-1 rounded-md text-[10px] font-semibold border cursor-pointer ${
                              w.enabled
                                ? "bg-emerald-950/50 border-emerald-700/60 text-emerald-300"
                                : "bg-slate-900 border-slate-700 text-slate-400"
                            }`}
                          >
                            {w.enabled ? "Vigilando" : "Pausado"}
                          </button>
                          <button
                            type="button"
                            disabled={scanningWatcherId === w.id}
                            onClick={() => void handleScanWatcher(w)}
                            className="px-2 py-1 rounded-md bg-[#162336] hover:bg-[#1e314b] border border-cyan-700/50 text-[10px] text-cyan-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {scanningWatcherId === w.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3" />
                            )}
                            Escanear
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditWatcher(w)}
                            className="px-2 py-1 rounded-md bg-[#171c28] border border-[#252e40] text-[10px] text-slate-300 cursor-pointer"
                          >
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`¿Eliminar File Watcher "${w.name}"?`)) return;
                              await api.deleteFileWatcher(w.id);
                              await loadAll();
                            }}
                            className="p-1 rounded-md bg-[#171c28] hover:bg-red-950/60 border border-[#252e40] text-slate-400 hover:text-red-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB: HEARTBEAT (`HEARTBEAT.md`)                                  */}
        {/* ================================================================ */}
        {mode === "heartbeat" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <HeartPulse className="w-4 h-4 text-rose-400" />
                  Heartbeat Ambiental Condicional (<code className="text-cyan-300">HEARTBEAT.md</code>)
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Evalúa pre-condiciones locales con <strong>0 tokens LLM</strong> y suprime silenciosamente respuestas <code className="text-emerald-300">HEARTBEAT_OK</code> para avisarte solo cuando algo importa.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={runningHeartbeat}
                  onClick={() => void handleRunHeartbeatNow()}
                  className="px-3 py-1.5 rounded-lg bg-[#162336] hover:bg-[#1e314b] border border-cyan-700/60 text-xs text-cyan-200 font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {runningHeartbeat ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  Ejecutar Heartbeat ahora
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveHeartbeat()}
                  className="px-3.5 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Guardar Heartbeat
                </button>
              </div>
            </div>

            {/* Config Strip */}
            <div className="p-4 rounded-xl bg-[#11151e] border border-[#252e40] grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <label className="flex items-center gap-2 text-xs text-white cursor-pointer pb-1.5">
                <input
                  type="checkbox"
                  checked={hbEnabled}
                  onChange={(e) => setHbEnabled(e.target.checked)}
                  className="accent-[#ff8c1a]"
                />
                <span>Heartbeat automático activo</span>
              </label>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Intervalo (minutos)</label>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={hbInterval}
                  onChange={(e) => setHbInterval(Number(e.target.value) || 30)}
                  className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Horario activo desde</label>
                <input
                  type="time"
                  value={hbStart}
                  onChange={(e) => setHbStart(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Horario activo hasta</label>
                <input
                  type="time"
                  value={hbEnd}
                  onChange={(e) => setHbEnd(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white"
                />
              </div>
            </div>

            {/* Parsed Rules Summary */}
            {heartbeat && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="text-xs font-semibold text-slate-200 font-mono">
                      Vault/{heartbeat.filePath}
                    </span>
                    <div className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        onClick={() =>
                          appendHeartbeatSnippet(
                            `## Monitor web local\n- check: http_status\n- target: https://example.com\n- enabled: true\n- notify: true\n\nAvísame de forma breve que el servicio ha devuelto un error HTTP.`
                          )
                        }
                        className="px-2 py-0.5 rounded bg-[#171e2d] border border-[#283349] text-[10px] text-cyan-200 hover:border-[#00c8ff] cursor-pointer"
                      >
                        + Monitor HTTP
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          appendHeartbeatSnippet(
                            `## Cambios sin commitear\n- check: git_dirty\n- target: C:/ruta/proyecto\n- enabled: true\n- notify: true\n\nRevisa si hay cambios relevantes pendientes de commit. Si no es urgente, responde HEARTBEAT_OK.`
                          )
                        }
                        className="px-2 py-0.5 rounded bg-[#171e2d] border border-[#283349] text-[10px] text-amber-200 hover:border-[#ff8c1a] cursor-pointer"
                      >
                        + Git Dirty
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          appendHeartbeatSnippet(
                            `## Etiqueta urgente en Vault\n- check: vault_contains\n- target: #urgente\n- enabled: true\n- notify: true\n\nResume los puntos marcados como #urgente. Si ya están resueltos, responde HEARTBEAT_OK.`
                          )
                        }
                        className="px-2 py-0.5 rounded bg-[#171e2d] border border-[#283349] text-[10px] text-purple-200 hover:border-purple-400 cursor-pointer"
                      >
                        + Vault #urgente
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={16}
                    value={hbContent}
                    onChange={(e) => setHbContent(e.target.value)}
                    className="w-full p-3 rounded-xl bg-[#090b10] border border-[#252e40] text-xs font-mono text-slate-200 resize-y focus:outline-none focus:border-[#ff8c1a]"
                  />
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-200">
                      Reglas detectadas ({heartbeat.rules.length})
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Último pulso: {formatDateTime(heartbeat.lastRunAt)} ·{" "}
                      {heartbeat.withinActiveHours ? "En horario activo" : "Fuera de horario"}
                    </span>
                  </div>

                  <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                    {heartbeat.rules.map((rule) => {
                      const ev = heartbeat.lastEvaluations.find((e) => e.ruleId === rule.id);
                      return (
                        <div
                          key={rule.id}
                          className="p-3 rounded-xl bg-[#11151e] border border-[#252e40] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white">{rule.title}</span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full font-mono border ${
                                !rule.enabled
                                  ? "bg-slate-900 border-slate-700 text-slate-500"
                                  : ev?.status === "triggered"
                                    ? "bg-amber-950/60 border-amber-600/60 text-amber-200"
                                    : ev?.status === "error"
                                      ? "bg-red-950/60 border-red-600/60 text-red-200"
                                      : "bg-emerald-950/50 border-emerald-700/50 text-emerald-300"
                              }`}
                            >
                              {!rule.enabled ? "desactivada" : ev ? ev.status : rule.checkType}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-cyan-300">
                            check: {rule.checkType}
                            {rule.checkTarget ? ` · target: ${rule.checkTarget}` : ""} · {rule.sourceFile}
                          </div>
                          {ev?.conditionDetail && (
                            <div className="text-[11px] text-slate-400">{ev.conditionDetail}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* UNIFIED RECENT EXECUTION LOG                                     */}
        {/* ================================================================ */}
        <div className="space-y-2 pt-3 border-t border-[#1e2638]">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-[#00c8ff]" />
              Historial reciente ({runs.length})
            </h3>
            {!isProjectScoped && (
              <span className="text-[10px] text-slate-500 flex items-center gap-1">
                <Globe className="w-3 h-3" />
                Persistido en SQLite
              </span>
            )}
          </div>

          {runs.length === 0 ? (
            <div className="text-xs text-slate-500 italic">Sin ejecuciones registradas todavía.</div>
          ) : (
            <div className="space-y-1.5">
              {runs.slice(0, 15).map((r) => (
                <div
                  key={r.id}
                  className="p-2.5 rounded-lg bg-[#0f141e] border border-[#1f283a] space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      {r.status === "ok" ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : r.status === "error" ? (
                        <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      ) : (
                        <Activity className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-100 truncate">{r.sourceName}</span>
                      <span className="text-[10px] font-mono text-slate-400 truncate">
                        {r.triggerSummary}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {formatDateTime(r.createdAt)} · {r.durationMs}ms
                    </span>
                  </div>
                  {(r.output || r.error) && (
                    <div className="text-[11px] text-slate-300 line-clamp-3 whitespace-pre-wrap pl-5">
                      {r.error || r.output}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

