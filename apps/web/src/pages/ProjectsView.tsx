import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpFromLine,
  AtSign,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  Eye,
  File,
  FileCode2,
  FilePlus,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  Link2,
  Loader2,
  MessageSquare,
  Minus,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Webhook,
  Workflow,
  X,
} from "lucide-react";
import type {
  AgentDefinition,
  ChatSession,
  CodeDiagnostic,
  CodeGraphSnapshot,
  GladosConfig,
  ProjectDefinition,
  ProjectFilePreview,
  ProjectGitDiff,
  ProjectGitSummary,
  ProjectStandardsSnapshot,
  ProjectTreeEntry,
  ProjectType,
  PublicProviderStatus,
  ServerWsMessage,
  WorkflowRun,
  WorkflowTemplate,
} from "@glados/shared";
import { api } from "../api.js";
import { ChatView } from "./ChatView.js";
import { RichMarkdown } from "../components/RichMarkdown.js";
import { CodeFileEditor } from "../components/CodeFileEditor.js";
import { GitDiffViewer } from "../components/GitDiffViewer.js";
import { CodeGraphCanvas } from "../components/CodeGraphCanvas.js";
import { WorkflowsPanel } from "../components/WorkflowsPanel.js";
import {
  ReactiveAutomationsPanel,
  type ReactivePanelMode,
} from "../components/ReactiveAutomationsPanel.js";
import type { ProjectExplorerTab } from "../router.js";

interface ProjectsViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  agents: AgentDefinition[];
  projects: ProjectDefinition[];
  onRefreshProjects: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
  onOpenToolForge?: (toolName?: string) => void;
  sendWs: (payload: unknown) => void;
  subscribeWs: (handler: (msg: ServerWsMessage) => void) => () => void;
  wsConnected: boolean;
  externalOpenProject?: {
    id: string | null;
    sessionId?: string;
    tab?: ProjectExplorerTab;
    nonce: number;
  } | null;
  onProjectRouteChange?: (
    info: { projectId: string | null; sessionId?: string; tab?: ProjectExplorerTab },
    mode: "push" | "replace"
  ) => void;
}

const TYPE_LABELS: Record<ProjectType, { label: string; color: string }> = {
  software: {
    label: "Software",
    color: "bg-cyan-950/60 border-cyan-700/60 text-cyan-200",
  },
  personal: {
    label: "Personal",
    color: "bg-amber-950/60 border-amber-700/60 text-amber-200",
  },
  research: {
    label: "Investigación",
    color: "bg-purple-950/60 border-purple-700/60 text-purple-200",
  },
};

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes < 1024) return `${bytes ?? 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildStarterGladosMd(project: ProjectDefinition): string {
  const stackLines: string[] = [];
  if (project.stack?.languages.length) {
    stackLines.push(`- Lenguajes: ${project.stack.languages.join(", ")}`);
  }
  if (project.stack?.frameworks.length) {
    stackLines.push(`- Frameworks: ${project.stack.frameworks.join(", ")}`);
  }
  if (project.stack?.packageManager) {
    stackLines.push(`- Gestor de paquetes: ${project.stack.packageManager}`);
  }
  return `# ${project.name} — Instrucciones para GLaDOS

${project.description ? `${project.description}\n` : ""}
## Stack del proyecto
${stackLines.length > 0 ? stackLines.join("\n") : "- (Añade aquí las tecnologías clave del proyecto)"}

## Convenciones y reglas
- Mantén los cambios enfocados, limpios y verificados con build/tests antes de dar una tarea por cerrada.
- No modifiques archivos sensibles ni secretos sin confirmación explícita.
- Documenta decisiones arquitectónicas relevantes si cambias la estructura principal.
`;
}

export function ProjectsView({
  config,
  providers,
  agents,
  projects,
  onRefreshProjects,
  onRefreshConfig,
  onOpenToolForge,
  sendWs,
  subscribeWs,
  wsConnected,
  externalOpenProject,
  onProjectRouteChange,
}: ProjectsViewProps) {
  const [activeProjectId, setActiveProjectId] = useState<string | null>(
    () => externalOpenProject?.id ?? null
  );
  const [allSessions, setAllSessions] = useState<ChatSession[]>([]);

  // Modal state for creating/editing a project
  const [modalOpen, setModalOpen] = useState(false);
  const [createSource, setCreateSource] = useState<"local" | "git">("local");
  const [repoUrl, setRepoUrl] = useState("");
  const [cloneParentDir, setCloneParentDir] = useState("");
  const [cloneBranch, setCloneBranch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<ProjectType>("software");
  const [defaultAgent, setDefaultAgent] = useState<string>("");
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [pickingFolder, setPickingFolder] = useState(false);
  const [pickingWorkspaceRoot, setPickingWorkspaceRoot] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Active Project Workspace Explorer state (VSCode-style Activity Bar + single drawer)
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [explorerTab, setExplorerTab] = useState<ProjectExplorerTab>("files");
  const [projectSessions, setProjectSessions] = useState<ChatSession[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [selectThreadReq, setSelectThreadReq] = useState<{ id: string; nonce: number } | null>(null);
  const [newThreadNonce, setNewThreadNonce] = useState(0);
  const [refreshThreadsNonce, setRefreshThreadsNonce] = useState(0);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameThreadDraft, setRenameThreadDraft] = useState("");

  const [treeCache, setTreeCache] = useState<Record<string, ProjectTreeEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [fileFilter, setFileFilter] = useState("");
  const [previewFile, setPreviewFile] = useState<ProjectFilePreview | null>(null);
  const [fileDraft, setFileDraft] = useState("");
  const [savingFile, setSavingFile] = useState(false);
  const [fileSaveMsg, setFileSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [previewAsMarkdown, setPreviewAsMarkdown] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  // Explorer file/folder CRUD state (create, rename, delete)
  const [creatingEntry, setCreatingEntry] = useState<{
    parentPath: string;
    kind: "file" | "dir";
  } | null>(null);
  const [createEntryName, setCreateEntryName] = useState("");
  const [renamingEntryPath, setRenamingEntryPath] = useState<string | null>(null);
  const [renameEntryDraft, setRenameEntryDraft] = useState("");
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [fsBusy, setFsBusy] = useState(false);
  const [fsError, setFsError] = useState<string | null>(null);

  // Right-hand Git Diff & Resizable Drawer state
  const [activeDiff, setActiveDiff] = useState<ProjectGitDiff | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [stagingBusy, setStagingBusy] = useState(false);
  const [drawerWidthPx, setDrawerWidthPx] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("glados.projectDrawerWidthPx"));
      if (Number.isFinite(saved) && saved >= 360 && saved <= 1200) return saved;
    } catch {
      // ignore storage errors
    }
    return 540;
  });
  const [isResizingDrawer, setIsResizingDrawer] = useState(false);
  const workspaceBodyRef = useRef<HTMLDivElement>(null);

  // Instructions (GLADOS.md / CLAUDE.md) editor state
  const [instrFileName, setInstrFileName] = useState("GLADOS.md");
  const [instrExists, setInstrExists] = useState(false);
  const [instrContent, setInstrContent] = useState("");
  const [instrLoading, setInstrLoading] = useState(false);
  const [instrSaving, setInstrSaving] = useState(false);
  const [instrSavedMsg, setInstrSavedMsg] = useState<string | null>(null);

  // Git panel state
  const [gitSummary, setGitSummary] = useState<ProjectGitSummary | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [gitBusy, setGitBusy] = useState<
    "init" | "remote" | "commit" | "push" | "pull" | "branch" | null
  >(null);
  const [gitActionMsg, setGitActionMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [initRemoteUrl, setInitRemoteUrl] = useState("");
  const [editingRemote, setEditingRemote] = useState(false);
  const [remoteUrlDraft, setRemoteUrlDraft] = useState("");
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [newBranchDraft, setNewBranchDraft] = useState("");

  // Phase 16: Open Agentic Standards panel state
  const [standards, setStandards] = useState<ProjectStandardsSnapshot | null>(null);
  const [standardsLoading, setStandardsLoading] = useState(false);
  const [togglingTrust, setTogglingTrust] = useState(false);
  const [importingMcp, setImportingMcp] = useState(false);
  const [permAllowDraft, setPermAllowDraft] = useState("");
  const [permAskDraft, setPermAskDraft] = useState("");
  const [permDenyDraft, setPermDenyDraft] = useState("");
  const [savingPerms, setSavingPerms] = useState(false);
  const [standardsMsg, setStandardsMsg] = useState<string | null>(null);

  // Phase 20: Code Graph & Diagnostics state
  const [codeGraph, setCodeGraph] = useState<CodeGraphSnapshot | null>(null);
  const [codeGraphLoading, setCodeGraphLoading] = useState(false);
  const [codeGraphView, setCodeGraphView] = useState<"files" | "symbols">("files");
  const [codeGraphOpen, setCodeGraphOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<CodeDiagnostic[] | null>(null);
  const [diagnosticsRunner, setDiagnosticsRunner] = useState<string>("");
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);

  // Phase 21: Project Workflows state
  const [projectWorkflowRuns, setProjectWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [selectedProjectWorkflowId, setSelectedProjectWorkflowId] = useState<string | null>(null);
  const [projectWorkflowTemplates, setProjectWorkflowTemplates] = useState<WorkflowTemplate[]>([]);
  const [workflowsDrawerOpen, setWorkflowsDrawerOpen] = useState(false);

  // Phase 30: Project-Scoped Webhooks & File Watchers drawer state
  const [automationsDrawerOpen, setAutomationsDrawerOpen] = useState(false);
  const [automationsDrawerMode, setAutomationsDrawerMode] =
    useState<ReactivePanelMode>("webhooks");
  const [loadingProjectWorkflows, setLoadingProjectWorkflows] = useState(false);

  // Inject file mentions / prompts into the embedded project ChatView
  const [injectTextReq, setInjectTextReq] = useState<{ text: string; nonce: number } | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId]
  );

  const userAgents = useMemo(
    () => agents.filter((a) => a.kind !== "system_worker"),
    [agents]
  );

  const availableModels = useMemo(() => {
    const set = new Set<string>([config.defaultModel]);
    if (config.fastModel) set.add(config.fastModel);
    for (const p of providers) {
      for (const m of p.defaultModels) {
        set.add(`${p.id}/${m}`);
      }
    }
    return [...set];
  }, [config.defaultModel, config.fastModel, providers]);

  const sessionCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of allSessions) {
      if (s.projectId) {
        map.set(s.projectId, (map.get(s.projectId) ?? 0) + 1);
      }
    }
    return map;
  }, [allSessions]);

  // Refresh session counts when returning to the Hub
  useEffect(() => {
    if (activeProjectId !== null) return;
    void api
      .listSessions()
      .then((res) => setAllSessions(res.sessions))
      .catch(() => {});
  }, [activeProjectId, projects]);

  // Honor external request to open/close a specific project (e.g. URL deep-link, Back/Forward, or Console badge)
  useEffect(() => {
    if (!externalOpenProject) return;
    setActiveProjectId(externalOpenProject.id);
    if (externalOpenProject.id) {
      if (externalOpenProject.tab) {
        setExplorerTab(externalOpenProject.tab);
        setExplorerOpen(true);
      }
      if (externalOpenProject.sessionId) {
        setSelectThreadReq({
          id: externalOpenProject.sessionId,
          nonce: externalOpenProject.nonce,
        });
      }
    }
  }, [externalOpenProject]);

  // Load directory entries for the active project
  const loadDir = useCallback(async (projectId: string, relPath = "") => {
    setLoadingDirs((prev) => ({ ...prev, [relPath]: true }));
    try {
      const res = await api.getProjectTree(projectId, relPath);
      setTreeCache((prev) => ({ ...prev, [relPath]: res.entries }));
    } catch {
      // ignore unreadable directory
    } finally {
      setLoadingDirs((prev) => ({ ...prev, [relPath]: false }));
    }
  }, []);

  const loadInstructions = useCallback(async (projectId: string) => {
    setInstrLoading(true);
    try {
      const res = await api.getProjectInstructions(projectId);
      setInstrFileName(res.fileName);
      setInstrExists(res.exists);
      setInstrContent(res.content);
    } catch {
      setInstrExists(false);
      setInstrContent("");
    } finally {
      setInstrLoading(false);
    }
  }, []);

  const loadGit = useCallback(async (projectId: string) => {
    setGitLoading(true);
    try {
      const res = await api.getProjectGit(projectId);
      setGitSummary(res.git);
    } catch {
      setGitSummary(null);
    } finally {
      setGitLoading(false);
    }
  }, []);

  const loadStandards = useCallback(async (projectId: string) => {
    setStandardsLoading(true);
    try {
      const res = await api.getProjectStandards(projectId);
      setStandards(res.standards);
      setPermAllowDraft(res.standards.permissions.allow.join("\n"));
      setPermAskDraft(res.standards.permissions.ask.join("\n"));
      setPermDenyDraft(res.standards.permissions.deny.join("\n"));
    } catch {
      setStandards(null);
    } finally {
      setStandardsLoading(false);
    }
  }, []);

  const loadCodeGraph = useCallback(
    async (projectId: string, opts?: { refresh?: boolean; view?: "files" | "symbols" }) => {
      const view = opts?.view ?? codeGraphView;
      setCodeGraphLoading(true);
      try {
        const res = await api.getProjectCodeGraph(projectId, {
          refresh: opts?.refresh,
          view,
        });
        setCodeGraph(res.graph);
      } catch {
        setCodeGraph(null);
      } finally {
        setCodeGraphLoading(false);
      }
    },
    [codeGraphView]
  );

  const loadProjectWorkflows = useCallback(async (projectId: string) => {
    setLoadingProjectWorkflows(true);
    try {
      const [runsRes, tplRes] = await Promise.all([
        api.listWorkflowRuns({ projectId, limit: 30 }),
        api.listWorkflowTemplates(projectId),
      ]);
      setProjectWorkflowRuns(runsRes.runs);
      setProjectWorkflowTemplates(tplRes.templates);
      setSelectedProjectWorkflowId((prev) =>
        prev && runsRes.runs.some((r) => r.id === prev) ? prev : (runsRes.runs[0]?.id ?? null)
      );
    } catch {
      // ignore
    } finally {
      setLoadingProjectWorkflows(false);
    }
  }, []);

  const handleRunDiagnostics = async () => {
    if (!activeProject || diagnosticsLoading) return;
    setDiagnosticsLoading(true);
    try {
      const res = await api.getProjectDiagnostics(activeProject.id);
      setDiagnostics(res.diagnostics);
      setDiagnosticsRunner(res.runner);
    } catch {
      setDiagnostics([]);
    } finally {
      setDiagnosticsLoading(false);
    }
  };

  const handleToggleTrust = async () => {
    if (!activeProject || !standards || togglingTrust) return;
    setTogglingTrust(true);
    setStandardsMsg(null);
    try {
      const res = await api.setProjectTrust(activeProject.id, !standards.trusted);
      setStandards(res.standards);
      setStandardsMsg(
        res.standards.trusted
          ? "Proyecto marcado como confiable: los Hooks y .mcp.json quedan habilitados."
          : "Confianza revocada: los Hooks y .mcp.json de este repositorio quedan bloqueados."
      );
    } finally {
      setTogglingTrust(false);
    }
  };

  const handleSavePermissions = async () => {
    if (!activeProject || savingPerms) return;
    setSavingPerms(true);
    setStandardsMsg(null);
    try {
      const toLines = (s: string) =>
        s
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);
      const res = await api.saveProjectPermissions(activeProject.id, {
        allow: toLines(permAllowDraft),
        ask: toLines(permAskDraft),
        deny: toLines(permDenyDraft),
        scope: "local",
      });
      setStandards(res.standards);
      setStandardsMsg(`Permisos guardados en ${res.filePath}.`);
    } catch (err) {
      setStandardsMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPerms(false);
    }
  };

  const handleImportProjectMcp = async () => {
    if (!activeProject || importingMcp) return;
    setImportingMcp(true);
    setStandardsMsg(null);
    try {
      const res = await api.importProjectMcpServers(activeProject.id);
      setStandardsMsg(
        res.count > 0
          ? `Importados ${res.count} servidor(es) MCP: ${res.imported.join(", ")}.`
          : "No había servidores MCP nuevos para importar."
      );
    } catch (err) {
      setStandardsMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingMcp(false);
    }
  };

  // Reset & hydrate explorer whenever entering a project
  useEffect(() => {
    if (!activeProject) return;
    setTreeCache({});
    setExpandedDirs({});
    setPreviewFile(null);
    setFileDraft("");
    setFileSaveMsg(null);
    setActiveDiff(null);
    setFileFilter("");
    setInstrSavedMsg(null);
    setStandardsMsg(null);
    setRenamingThreadId(null);
    setCreatingEntry(null);
    setCreateEntryName("");
    setRenamingEntryPath(null);
    setConfirmDeletePath(null);
    setFsError(null);
    setCommitMsg("");
    setGitActionMsg(null);
    setInitRemoteUrl("");
    setEditingRemote(false);
    setRemoteUrlDraft("");
    setCreatingBranch(false);
    setNewBranchDraft("");
    setCodeGraph(null);
    setCodeGraphOpen(false);
    setDiagnostics(null);
    setWorkflowsDrawerOpen(false);
    setProjectWorkflowRuns([]);
    setSelectedProjectWorkflowId(null);
    void loadDir(activeProject.id, "");
    void loadInstructions(activeProject.id);
    void loadGit(activeProject.id);
    void loadStandards(activeProject.id);
    void loadProjectWorkflows(activeProject.id);
  }, [activeProject?.id, loadDir, loadInstructions, loadGit, loadStandards, loadProjectWorkflows]);

  // Keep project workflows live via WS
  useEffect(() => {
    if (!activeProject) return;
    return subscribeWs((msg) => {
      if (msg.type === "workflow.started") {
        if (msg.run.projectId === activeProject.id) {
          setProjectWorkflowRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)]);
          setSelectedProjectWorkflowId(msg.run.id);
        }
      } else if (msg.type === "workflow.stage") {
        setProjectWorkflowRuns((prev) =>
          prev.map((r) => {
            if (r.id !== msg.runId) return r;
            const idx = r.stages.findIndex((s) => s.id === msg.stage.id);
            const nextStages =
              idx >= 0 ? r.stages.map((s, i) => (i === idx ? msg.stage : s)) : [...r.stages, msg.stage];
            return { ...r, stages: nextStages };
          })
        );
      } else if (msg.type === "workflow.worker_update") {
        setProjectWorkflowRuns((prev) =>
          prev.map((r) => {
            if (r.id !== msg.runId) return r;
            const idx = r.workers.findIndex((w) => w.id === msg.worker.id);
            const nextWorkers =
              idx >= 0 ? r.workers.map((w, i) => (i === idx ? msg.worker : w)) : [...r.workers, msg.worker];
            return {
              ...r,
              workers: nextWorkers,
              totalInputTokens: nextWorkers.reduce((s, w) => s + (w.inputTokens ?? 0), 0),
              totalOutputTokens: nextWorkers.reduce((s, w) => s + (w.outputTokens ?? 0), 0),
              totalCostUsd: nextWorkers.reduce((s, w) => s + (w.estimatedCostUsd ?? 0), 0),
            };
          })
        );
      } else if (msg.type === "workflow.paused") {
        if (msg.run.projectId === activeProject.id) {
          setProjectWorkflowRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)]);
          setSelectedProjectWorkflowId(msg.run.id);
        }
      } else if (msg.type === "workflow.steered") {
        setProjectWorkflowRuns((prev) =>
          prev.map((r) =>
            r.id === msg.runId
              ? {
                  ...r,
                  steeringNotes: [
                    ...(r.steeringNotes ?? []).filter((n) => n.id !== msg.note.id),
                    msg.note,
                  ],
                }
              : r
          )
        );
      } else if (msg.type === "workflow.completed") {
        if (msg.run.projectId === activeProject.id) {
          setProjectWorkflowRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)]);
        }
      }
    });
  }, [activeProject?.id, subscribeWs]);

  // Interactive drag-resize handler for the right-hand File Editor / Git Diff drawer
  useEffect(() => {
    if (!isResizingDrawer) return;
    const onMove = (e: MouseEvent) => {
      const root = workspaceBodyRef.current;
      if (!root) return;
      const rect = root.getBoundingClientRect();
      const maxWidth = Math.max(420, Math.floor(rect.width * 0.72));
      const next = Math.max(360, Math.min(maxWidth, Math.round(rect.right - e.clientX)));
      setDrawerWidthPx(next);
    };
    const onUp = () => {
      setIsResizingDrawer(false);
      try {
        localStorage.setItem("glados.projectDrawerWidthPx", String(drawerWidthPx));
      } catch {
        // ignore
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isResizingDrawer, drawerWidthPx]);

  const handleSessionsSync = useCallback((list: ChatSession[], activeId: string | null) => {
    setProjectSessions(list);
    setActiveThreadId(activeId);
  }, []);

  const handleCommitRenameThread = async (sessionId: string) => {
    const trimmed = renameThreadDraft.trim();
    setRenamingThreadId(null);
    if (!trimmed) return;
    try {
      await api.updateSession(sessionId, { title: trimmed });
      setRefreshThreadsNonce((n) => n + 1);
    } catch {
      // ignore
    }
  };

  const handleDeleteThread = async (sessionId: string) => {
    try {
      await api.deleteSession(sessionId);
      setRefreshThreadsNonce((n) => n + 1);
    } catch {
      // ignore
    }
  };

  const toggleDir = async (dirPath: string) => {
    if (!activeProject) return;
    const willOpen = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: willOpen }));
    if (willOpen && !treeCache[dirPath]) {
      await loadDir(activeProject.id, dirPath);
    }
  };

  const getParentDir = (relPath: string): string => {
    const clean = relPath.replace(/\\/g, "/").replace(/\/+$/, "");
    const idx = clean.lastIndexOf("/");
    return idx === -1 ? "" : clean.slice(0, idx);
  };

  const startCreateEntry = async (parentPath: string, kind: "file" | "dir") => {
    if (!activeProject) return;
    setFsError(null);
    setRenamingEntryPath(null);
    setConfirmDeletePath(null);
    if (parentPath) {
      setExpandedDirs((prev) => ({ ...prev, [parentPath]: true }));
      if (!treeCache[parentPath]) {
        await loadDir(activeProject.id, parentPath);
      }
    }
    setCreatingEntry({ parentPath, kind });
    setCreateEntryName("");
  };

  const handleCommitCreateEntry = async () => {
    if (!activeProject || !creatingEntry || fsBusy) return;
    const rawName = createEntryName.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!rawName) {
      setCreatingEntry(null);
      return;
    }
    const targetPath = creatingEntry.parentPath
      ? `${creatingEntry.parentPath}/${rawName}`
      : rawName;
    const kind = creatingEntry.kind;
    const parentPath = creatingEntry.parentPath;

    setFsBusy(true);
    setFsError(null);
    try {
      const res = await api.createProjectEntry(activeProject.id, {
        path: targetPath,
        kind,
      });
      setCreatingEntry(null);
      setCreateEntryName("");

      // Refresh parent directory and any nested parent directories created along the way
      const dirsToRefresh = new Set<string>([parentPath, res.entry.parentPath]);
      for (const d of dirsToRefresh) {
        await loadDir(activeProject.id, d);
        if (d) {
          setExpandedDirs((prev) => ({ ...prev, [d]: true }));
        }
      }
      if (kind === "dir") {
        setExpandedDirs((prev) => ({ ...prev, [res.entry.path]: true }));
        await loadDir(activeProject.id, res.entry.path);
      } else {
        await handleOpenFile(res.entry.path);
      }
      void loadGit(activeProject.id);
    } catch (err) {
      setFsError(err instanceof Error ? err.message : String(err));
    } finally {
      setFsBusy(false);
    }
  };

  const handleCommitRenameEntry = async (entry: ProjectTreeEntry) => {
    if (!activeProject || fsBusy) return;
    const nextName = renameEntryDraft.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    setRenamingEntryPath(null);
    if (!nextName || nextName === entry.name) return;

    const parent = getParentDir(entry.path);
    const toPath = parent ? `${parent}/${nextName}` : nextName;

    setFsBusy(true);
    setFsError(null);
    try {
      const res = await api.renameProjectEntry(activeProject.id, {
        fromPath: entry.path,
        toPath,
      });
      await loadDir(activeProject.id, parent);
      if (entry.kind === "dir") {
        // Clear stale cached entries under the renamed directory
        setTreeCache((prev) => {
          const next: Record<string, ProjectTreeEntry[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (k !== entry.path && !k.startsWith(`${entry.path}/`)) {
              next[k] = v;
            }
          }
          return next;
        });
        if (previewFile && previewFile.path.startsWith(`${entry.path}/`)) {
          const updatedOpenPath = `${res.entry.toPath}${previewFile.path.slice(entry.path.length)}`;
          await handleOpenFile(updatedOpenPath);
        }
      } else if (previewFile?.path === entry.path) {
        await handleOpenFile(res.entry.toPath);
      }
      void loadGit(activeProject.id);
    } catch (err) {
      setFsError(err instanceof Error ? err.message : String(err));
    } finally {
      setFsBusy(false);
    }
  };

  const handleConfirmDeleteEntry = async (entry: ProjectTreeEntry) => {
    if (!activeProject || fsBusy) return;
    setFsBusy(true);
    setFsError(null);
    try {
      await api.deleteProjectEntry(activeProject.id, entry.path);
      setConfirmDeletePath(null);
      const parent = getParentDir(entry.path);
      await loadDir(activeProject.id, parent);

      if (entry.kind === "dir") {
        setTreeCache((prev) => {
          const next: Record<string, ProjectTreeEntry[]> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (k !== entry.path && !k.startsWith(`${entry.path}/`)) {
              next[k] = v;
            }
          }
          return next;
        });
        if (previewFile && (previewFile.path === entry.path || previewFile.path.startsWith(`${entry.path}/`))) {
          setPreviewFile(null);
          setFileDraft("");
        }
        if (activeDiff && (activeDiff.path === entry.path || activeDiff.path.startsWith(`${entry.path}/`))) {
          setActiveDiff(null);
        }
      } else {
        if (previewFile?.path === entry.path) {
          setPreviewFile(null);
          setFileDraft("");
        }
        if (activeDiff?.path === entry.path) {
          setActiveDiff(null);
        }
      }
      void loadGit(activeProject.id);
    } catch (err) {
      setFsError(err instanceof Error ? err.message : String(err));
    } finally {
      setFsBusy(false);
    }
  };

  const handleOpenFile = async (relPath: string) => {
    if (!activeProject) return;
    setLoadingFile(true);
    setActiveDiff(null);
    setCodeGraphOpen(false);
    setWorkflowsDrawerOpen(false);
    setFileSaveMsg(null);
    try {
      const res = await api.readProjectFile(activeProject.id, relPath);
      setPreviewFile(res.file);
      setFileDraft(res.file.content);
      setPreviewAsMarkdown(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFile(false);
    }
  };

  const handleSaveOpenFile = async () => {
    if (!activeProject || !previewFile || previewFile.isBinary || previewFile.truncated || savingFile) {
      return;
    }
    setSavingFile(true);
    setFileSaveMsg(null);
    try {
      const res = await api.writeProjectFile(activeProject.id, {
        path: previewFile.path,
        content: fileDraft,
        expectedMtimeMs: previewFile.mtimeMs,
      });
      setPreviewFile(res.file);
      setFileDraft(res.file.content);
      setFileSaveMsg({ ok: true, text: "Guardado" });
      setTimeout(() => setFileSaveMsg(null), 2200);
      void loadGit(activeProject.id);
    } catch (err) {
      setFileSaveMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingFile(false);
    }
  };

  const handleOpenGitDiff = async (relPath: string, staged: boolean) => {
    if (!activeProject) return;
    setLoadingDiff(true);
    setPreviewFile(null);
    setCodeGraphOpen(false);
    setWorkflowsDrawerOpen(false);
    setFileSaveMsg(null);
    try {
      const res = await api.getProjectGitDiff(activeProject.id, relPath, staged);
      setActiveDiff(res.diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDiff(false);
    }
  };

  const handleStageGitFile = async (relPath: string, action: "stage" | "unstage") => {
    if (!activeProject || stagingBusy) return;
    setStagingBusy(true);
    try {
      const res = await api.stageProjectGitFile(activeProject.id, relPath, action);
      setGitSummary(res.git);
      if (activeDiff && (relPath === "*" || activeDiff.path === relPath)) {
        const nextStaged = action === "stage";
        const diffRes = await api.getProjectGitDiff(activeProject.id, activeDiff.path, nextStaged);
        setActiveDiff(diffRes.diff);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStagingBusy(false);
    }
  };

  const handleInitGit = async () => {
    if (!activeProject || gitBusy) return;
    setGitBusy("init");
    setGitActionMsg(null);
    try {
      const res = await api.initProjectGit(activeProject.id, {
        defaultBranch: "main",
        remoteUrl: initRemoteUrl.trim() || undefined,
      });
      setGitSummary(res.git);
      setInitRemoteUrl("");
      setGitActionMsg({ ok: true, text: res.message });
      await onRefreshProjects();
    } catch (err) {
      setGitActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGitBusy(null);
    }
  };

  const handleSaveGitRemote = async () => {
    if (!activeProject || gitBusy || !remoteUrlDraft.trim()) return;
    setGitBusy("remote");
    setGitActionMsg(null);
    try {
      const res = await api.setProjectGitRemote(activeProject.id, {
        url: remoteUrlDraft.trim(),
      });
      setGitSummary(res.git);
      setEditingRemote(false);
      setRemoteUrlDraft("");
      setGitActionMsg({ ok: true, text: `Remoto vinculado: ${res.remoteUrl}` });
    } catch (err) {
      setGitActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGitBusy(null);
    }
  };

  const handleCommitGit = async (stageAll: boolean) => {
    if (!activeProject || gitBusy || !commitMsg.trim()) return;
    setGitBusy("commit");
    setGitActionMsg(null);
    try {
      const res = await api.commitProjectGit(activeProject.id, {
        message: commitMsg.trim(),
        stageAll,
      });
      setGitSummary(res.git);
      setCommitMsg("");
      if (activeDiff && !res.git.changes.some((c) => c.path === activeDiff.path)) {
        setActiveDiff(null);
      }
      setGitActionMsg({ ok: true, text: "Commit creado correctamente." });
      await onRefreshProjects();
    } catch (err) {
      setGitActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGitBusy(null);
    }
  };

  const handlePushGit = async () => {
    if (!activeProject || gitBusy) return;
    setGitBusy("push");
    setGitActionMsg(null);
    try {
      const res = await api.pushProjectGit(activeProject.id);
      setGitSummary(res.git);
      setGitActionMsg({
        ok: true,
        text: res.git.upstream ? `Cambios subidos a ${res.git.upstream}.` : "Push completado.",
      });
    } catch (err) {
      setGitActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGitBusy(null);
    }
  };

  const handlePullGit = async () => {
    if (!activeProject || gitBusy) return;
    if (!gitSummary?.remoteUrl) {
      setRemoteUrlDraft("");
      setEditingRemote(true);
      setGitActionMsg({
        ok: false,
        text: "Vincula primero la URL del repositorio remoto (ej. GitHub) para poder hacer pull.",
      });
      return;
    }
    setGitBusy("pull");
    setGitActionMsg(null);
    try {
      const res = await api.pullProjectGit(activeProject.id);
      setGitSummary(res.git);
      setGitActionMsg({ ok: true, text: "Cambios descargados del remoto." });
      void loadDir(activeProject.id, "");
      if (previewFile) {
        void handleOpenFile(previewFile.path);
      }
    } catch (err) {
      setGitActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGitBusy(null);
    }
  };

  const handlePushGitOrPromptRemote = async () => {
    if (!activeProject || gitBusy) return;
    if (!gitSummary?.remoteUrl) {
      setRemoteUrlDraft("");
      setEditingRemote(true);
      setGitActionMsg({
        ok: false,
        text: "Vincula primero la URL del repositorio remoto (ej. GitHub) para subir o publicar esta rama.",
      });
      return;
    }
    await handlePushGit();
  };

  const handleCheckoutBranch = async (branchName: string, create = false) => {
    if (!activeProject || gitBusy || !branchName.trim()) return;
    setGitBusy("branch");
    setGitActionMsg(null);
    try {
      const res = await api.checkoutProjectGitBranch(activeProject.id, {
        name: branchName.trim(),
        create,
      });
      setGitSummary(res.git);
      setCreatingBranch(false);
      setNewBranchDraft("");
      setActiveDiff(null);
      setGitActionMsg({
        ok: true,
        text: create
          ? `Rama "${res.branch}" creada y activada.`
          : `Cambiado a la rama "${res.branch}".`,
      });
      await onRefreshProjects();
      void loadDir(activeProject.id, "");
      if (previewFile) {
        void handleOpenFile(previewFile.path);
      }
    } catch (err) {
      setGitActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGitBusy(null);
    }
  };

  const injectIntoChat = (text: string) => {
    setInjectTextReq({ text, nonce: Date.now() });
  };

  const handleSaveInstructions = async () => {
    if (!activeProject || instrSaving) return;
    setInstrSaving(true);
    setInstrSavedMsg(null);
    try {
      const saved = await api.saveProjectInstructions(
        activeProject.id,
        instrContent,
        instrFileName
      );
      setInstrFileName(saved.fileName);
      setInstrExists(true);
      setInstrSavedMsg(`Guardado en ${saved.fileName}`);
      await onRefreshProjects();
      setTimeout(() => setInstrSavedMsg(null), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstrSaving(false);
    }
  };

  // Modal helpers
  const projectsBaseDir = useMemo(() => {
    if (config.projectsRootPath?.trim()) return config.projectsRootPath.trim();
    const ws = config.workspacePath?.trim() || "";
    if (!ws) return "";
    const cleaned = ws.replace(/[\\/]+$/, "");
    const idx = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
    return idx > 2 ? cleaned.slice(0, idx) : cleaned;
  }, [config.projectsRootPath, config.workspacePath]);

  const handleChangeProjectsWorkspace = async () => {
    setPickingWorkspaceRoot(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.pickProjectFolder(projectsBaseDir || undefined);
      if (res.error) {
        setError(`No se pudo abrir el selector de carpetas: ${res.error}`);
        return;
      }
      if (res.path) {
        await api.updateConfig({ projectsRootPath: res.path });
        await onRefreshConfig();
        setNotice(`Workspace base de proyectos actualizado a: ${res.path}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingWorkspaceRoot(false);
    }
  };

  const inferRepoName = (url: string) => {
    const cleaned = url
      .trim()
      .replace(/[?#].*$/, "")
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "");
    const seg = cleaned.split(/[/:]/).filter(Boolean).pop() ?? "";
    return seg.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  };

  const openCreateModal = () => {
    setEditingId(null);
    setCreateSource("local");
    setName("");
    setRootPath("");
    setRepoUrl("");
    setCloneParentDir("");
    setCloneBranch("");
    setDescription("");
    setType("software");
    setDefaultAgent("");
    setDefaultModel("");
    setError(null);
    setModalOpen(true);
  };

  const openEditModal = (project: ProjectDefinition) => {
    setEditingId(project.id);
    setCreateSource("local");
    setName(project.name);
    setRootPath(project.rootPath);
    setDescription(project.description);
    setType(project.type);
    setDefaultAgent(project.defaultAgent ?? "");
    setDefaultModel(project.defaultModel ?? "");
    setError(null);
    setModalOpen(true);
  };

  const handlePickFolder = async () => {
    setPickingFolder(true);
    setError(null);
    try {
      const initial =
        createSource === "git"
          ? cloneParentDir.trim() || projectsBaseDir || undefined
          : rootPath.trim() || projectsBaseDir || undefined;
      const res = await api.pickProjectFolder(initial);
      if (res.error) {
        setError(`No se pudo abrir el selector de carpetas: ${res.error}`);
        return;
      }
      if (res.path) {
        if (createSource === "git") {
          setCloneParentDir(res.path);
        } else {
          setRootPath(res.path);
          if (!name.trim()) {
            const parts = res.path.replace(/[\\/]+$/, "").split(/[\\/]/);
            const folderName = parts[parts.length - 1];
            if (folderName) setName(folderName);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFolder(false);
    }
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!editingId && createSource === "git") {
      if (!repoUrl.trim()) {
        setError("Indica la URL del repositorio Git (GitHub, GitLab, Bitbucket, SSH o usuario/repo).");
        return;
      }
      setSaving(true);
      try {
        const res = await api.cloneProjectFromGit({
          repoUrl: repoUrl.trim(),
          parentDir: cloneParentDir.trim() || undefined,
          folderName: name.trim() || undefined,
          branch: cloneBranch.trim() || undefined,
          name: name.trim() || undefined,
          description: description.trim() || undefined,
          type,
          defaultAgent: defaultAgent || null,
          defaultModel: defaultModel || null,
        });
        await onRefreshProjects();
        setModalOpen(false);
        setNotice(`Repositorio clonado y abierto: "${res.project.name}".`);
        setActiveProjectId(res.project.id);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!editingId && !rootPath.trim() && !name.trim()) {
      setError("Indica un nombre para crear el proyecto en tu Workspace, o elige una carpeta existente.");
      return;
    }
    if (editingId && !rootPath.trim()) {
      setError("Indica o selecciona la carpeta raíz del proyecto.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name:
          name.trim() ||
          rootPath.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ||
          "Proyecto",
        rootPath: rootPath.trim() || undefined,
        description: description.trim(),
        type,
        defaultAgent: defaultAgent || null,
        defaultModel: defaultModel || null,
      };
      let savedProject: ProjectDefinition;
      if (editingId) {
        const res = await api.updateProject(editingId, payload);
        savedProject = res.project;
        setNotice(`Proyecto "${payload.name}" actualizado.`);
      } else {
        const res = await api.createProject(payload);
        savedProject = res.project;
        setNotice(`Proyecto "${payload.name}" creado.`);
      }
      await onRefreshProjects();
      setModalOpen(false);
      if (!editingId) {
        setActiveProjectId(savedProject.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProject = async (project: ProjectDefinition) => {
    setError(null);
    setNotice(null);
    try {
      await api.deleteProject(project.id);
      if (activeProjectId === project.id) setActiveProjectId(null);
      await onRefreshProjects();
      setNotice(
        `Proyecto "${project.name}" quitado del registro (tus archivos en disco siguen intactos).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshAll = async () => {
    setRefreshing(true);
    try {
      await onRefreshProjects();
      if (activeProject) {
        await Promise.all([
          loadDir(activeProject.id, ""),
          loadInstructions(activeProject.id),
          loadGit(activeProject.id),
        ]);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const renderTreeEntries = (dirPath: string, depth: number) => {
    const entries = treeCache[dirPath] ?? [];
    const q = fileFilter.trim().toLowerCase();
    const filtered = q
      ? entries.filter(
          (entry) =>
            entry.name.toLowerCase().includes(q) ||
            entry.path.toLowerCase().includes(q) ||
            entry.kind === "dir"
        )
      : entries;

    const showInlineCreate = creatingEntry !== null && creatingEntry.parentPath === dirPath;

    const inlineCreateRow = showInlineCreate ? (
      <div
        key={`__create__${dirPath}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        className="flex items-center gap-1 pr-1.5 py-1 rounded-md bg-[#121a29] border border-[#00c8ff]/60"
      >
        {creatingEntry.kind === "dir" ? (
          <FolderPlus className="w-3.5 h-3.5 text-[#ff8c1a] shrink-0" />
        ) : (
          <FilePlus className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
        )}
        <input
          type="text"
          autoFocus
          disabled={fsBusy}
          value={createEntryName}
          onChange={(e) => setCreateEntryName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleCommitCreateEntry();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setCreatingEntry(null);
              setCreateEntryName("");
            }
          }}
          placeholder={creatingEntry.kind === "dir" ? "nueva-carpeta" : "archivo.ts"}
          className="flex-1 min-w-0 px-1 py-0.5 rounded bg-[#090b10] text-[11px] font-mono text-white placeholder-slate-500 focus:outline-none"
        />
        <button
          type="button"
          disabled={fsBusy}
          onClick={() => void handleCommitCreateEntry()}
          title="Crear (Enter)"
          className="p-0.5 rounded text-emerald-300 hover:bg-emerald-950/60 cursor-pointer shrink-0"
        >
          <Check className="w-3 h-3" />
        </button>
        <button
          type="button"
          disabled={fsBusy}
          onClick={() => {
            setCreatingEntry(null);
            setCreateEntryName("");
          }}
          title="Cancelar (Esc)"
          className="p-0.5 rounded text-slate-400 hover:text-white cursor-pointer shrink-0"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    ) : null;

    if (filtered.length === 0 && depth === 0 && !showInlineCreate) {
      return (
        <div className="px-3 py-4 text-[11px] text-slate-500 text-center">
          {loadingDirs[""] ? "Leyendo estructura…" : "Carpeta vacía"}
        </div>
      );
    }

    return (
      <>
        {inlineCreateRow}
        {filtered.map((entry) => {
          const isDir = entry.kind === "dir";
          const isOpen = Boolean(expandedDirs[entry.path]);
          const isSelected = previewFile?.path === entry.path;
          const isRenaming = renamingEntryPath === entry.path;
          const isConfirmingDelete = confirmDeletePath === entry.path;

          return (
            <div key={entry.path}>
              <div
                onClick={() => {
                  if (isRenaming || isConfirmingDelete) return;
                  if (isDir) {
                    void toggleDir(entry.path);
                  } else {
                    void handleOpenFile(entry.path);
                  }
                }}
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                className={`group flex items-center justify-between gap-1 pr-1.5 py-1 rounded-md text-xs cursor-pointer transition ${
                  isSelected
                    ? "bg-[#1b2436] text-cyan-200 border border-cyan-700/50"
                    : "text-slate-300 hover:bg-[#151c29] border border-transparent"
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  {isDir ? (
                    <>
                      {loadingDirs[entry.path] ? (
                        <Loader2 className="w-3 h-3 animate-spin text-slate-400 shrink-0" />
                      ) : isOpen ? (
                        <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3 h-3 text-slate-400 shrink-0" />
                      )}
                      {isOpen ? (
                        <FolderOpen className="w-3.5 h-3.5 text-[#ff8c1a] shrink-0" />
                      ) : (
                        <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                      )}
                    </>
                  ) : (
                    <>
                      <span className="w-3 shrink-0" />
                      <File className="w-3.5 h-3.5 text-cyan-400/80 shrink-0" />
                    </>
                  )}
                  {isRenaming ? (
                    <input
                      type="text"
                      autoFocus
                      value={renameEntryDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameEntryDraft(e.target.value)}
                      onBlur={() => void handleCommitRenameEntry(entry)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCommitRenameEntry(entry);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingEntryPath(null);
                        }
                      }}
                      className="flex-1 min-w-0 px-1 py-0.5 rounded bg-[#090b10] border border-[#00c8ff] font-mono text-[11px] text-white focus:outline-none"
                    />
                  ) : (
                    <span className="truncate font-mono text-[11px]">{entry.name}</span>
                  )}
                </div>

                {!isRenaming && isConfirmingDelete ? (
                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={fsBusy}
                      onClick={() => void handleConfirmDeleteEntry(entry)}
                      className="px-1.5 py-0.5 rounded bg-red-600/85 hover:bg-red-500 text-white text-[10px] font-medium cursor-pointer"
                    >
                      Eliminar
                    </button>
                    <button
                      type="button"
                      disabled={fsBusy}
                      onClick={() => setConfirmDeletePath(null)}
                      className="px-1 py-0.5 rounded bg-[#182030] hover:bg-[#222d42] text-slate-300 text-[10px] cursor-pointer"
                    >
                      No
                    </button>
                  </div>
                ) : !isRenaming ? (
                  <div
                    className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 transition"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isDir ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void startCreateEntry(entry.path, "file")}
                          title={`Nuevo archivo en ${entry.path}`}
                          className="p-0.5 rounded bg-[#0c1018] hover:bg-[#1e2c42] text-slate-400 hover:text-[#00c8ff] cursor-pointer"
                        >
                          <FilePlus className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void startCreateEntry(entry.path, "dir")}
                          title={`Nueva carpeta en ${entry.path}`}
                          className="p-0.5 rounded bg-[#0c1018] hover:bg-[#1e2c42] text-slate-400 hover:text-[#ff8c1a] cursor-pointer"
                        >
                          <FolderPlus className="w-3 h-3" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => injectIntoChat(`@${entry.path}`)}
                        title={`Citar @${entry.path} en el chat`}
                        className="p-0.5 rounded bg-[#0c1018] hover:bg-[#ff8c1a] text-slate-400 hover:text-[#0b0d11] cursor-pointer"
                      >
                        <AtSign className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeletePath(null);
                        setCreatingEntry(null);
                        setRenamingEntryPath(entry.path);
                        setRenameEntryDraft(entry.name);
                      }}
                      title={`Renombrar ${entry.name}`}
                      className="p-0.5 rounded bg-[#0c1018] hover:bg-[#1e2c42] text-slate-400 hover:text-cyan-200 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingEntryPath(null);
                        setCreatingEntry(null);
                        setConfirmDeletePath(entry.path);
                      }}
                      title={`Eliminar ${entry.name}`}
                      className="p-0.5 rounded bg-[#0c1018] hover:bg-red-950/80 text-slate-400 hover:text-red-300 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ) : null}
              </div>

              {isDir && isOpen && renderTreeEntries(entry.path, depth + 1)}
            </div>
          );
        })}
      </>
    );
  };

  // ============================================================================
  // Project Create / Edit Modal (shared by both Hub and Workspace)
  // ============================================================================
  const projectModal = modalOpen && (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => !saving && setModalOpen(false)}
    >
      <form
        onSubmit={(e) => void handleSaveProject(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-[#11151e] border border-[#2c3850] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[#252e40] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <FolderKanban className="w-4 h-4 text-[#ff8c1a]" />
            {editingId ? "Configuración del proyecto" : "Nuevo espacio de proyecto"}
          </h2>
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {!editingId && (
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#090b10] border border-[#222b3e] text-xs">
              <button
                type="button"
                onClick={() => {
                  setCreateSource("local");
                  setError(null);
                }}
                className={`py-1.5 rounded-lg font-medium flex items-center justify-center gap-1.5 cursor-pointer transition ${
                  createSource === "local"
                    ? "bg-[#1a2232] text-white border border-[#ff8c1a]/50"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#ff8c1a]" />
                Carpeta local
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreateSource("git");
                  setError(null);
                }}
                className={`py-1.5 rounded-lg font-medium flex items-center justify-center gap-1.5 cursor-pointer transition ${
                  createSource === "git"
                    ? "bg-[#1a2232] text-white border border-[#00c8ff]/50"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                <GitBranch className="w-3.5 h-3.5 text-[#00c8ff]" />
                Clonar desde Git
              </button>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
              {error}
            </div>
          )}

          {!editingId && createSource === "git" ? (
            <>
              <div className="space-y-1.5">
                <label className="block text-[11px] text-slate-400">
                  URL del repositorio (GitHub, GitLab, Bitbucket, SSH o <code className="text-cyan-300">usuario/repo</code>)
                </label>
                <input
                  type="text"
                  value={repoUrl}
                  onChange={(e) => {
                    const next = e.target.value;
                    setRepoUrl(next);
                    const inferred = inferRepoName(next);
                    if (inferred && (!name.trim() || name === inferRepoName(repoUrl))) {
                      setName(inferred);
                    }
                  }}
                  placeholder="https://github.com/usuario/mi-repo.git"
                  className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] text-slate-400">
                  Carpeta padre personalizada (opcional — por defecto en tu Workspace)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={cloneParentDir}
                    onChange={(e) => setCloneParentDir(e.target.value)}
                    placeholder={`Por defecto: ${projectsBaseDir || "Workspace de proyectos"}`}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                  />
                  <button
                    type="button"
                    disabled={pickingFolder}
                    onClick={() => void handlePickFolder()}
                    className="px-3 py-2 rounded-lg bg-[#171c28] hover:bg-[#1f283b] border border-[#252e40] hover:border-[#00c8ff] text-xs text-cyan-200 flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {pickingFolder ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FolderOpen className="w-3.5 h-3.5" />
                    )}
                    Elegir otra…
                  </button>
                </div>
                {(cloneParentDir.trim() || projectsBaseDir) && (name.trim() || inferRepoName(repoUrl)) && (
                  <div className="text-[10px] font-mono text-emerald-300/80 truncate">
                    Se clonará en:{" "}
                    {(cloneParentDir.trim() || projectsBaseDir).replace(/[\\/]+$/, "")}\
                    {name.trim() || inferRepoName(repoUrl)}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] text-slate-400">
                  Rama específica (opcional, por defecto la principal)
                </label>
                <input
                  type="text"
                  value={cloneBranch}
                  onChange={(e) => setCloneBranch(e.target.value)}
                  placeholder="main / develop…"
                  className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                />
              </div>
            </>
          ) : (
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">
                {editingId
                  ? "Carpeta raíz en disco"
                  : "Carpeta personalizada (opcional — déjalo vacío para crearla dentro de tu Workspace)"}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={rootPath}
                  onChange={(e) => setRootPath(e.target.value)}
                  placeholder={
                    editingId
                      ? "C:\\Users\\Juanjo\\Development\\Projects\\MiApp"
                      : `Por defecto: ${projectsBaseDir || "Workspace"}\\${name.trim() || "<nombre>"}`
                  }
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                />
                <button
                  type="button"
                  disabled={pickingFolder}
                  onClick={() => void handlePickFolder()}
                  className="px-3 py-2 rounded-lg bg-[#171c28] hover:bg-[#1f283b] border border-[#252e40] hover:border-[#00c8ff] text-xs text-cyan-200 flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {pickingFolder ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="w-3.5 h-3.5" />
                  )}
                  Elegir…
                </button>
              </div>
              {!editingId && !rootPath.trim() && projectsBaseDir && name.trim() && (
                <div className="text-[10px] font-mono text-emerald-300/80 truncate">
                  Se creará automáticamente en: {projectsBaseDir.replace(/[\\/]+$/, "")}\{name.trim()}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Nombre</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. GLaDOS"
                className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a]"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Tipo</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as ProjectType)}
                className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a]"
              >
                <option value="software">Software / Código</option>
                <option value="personal">Personal / Notas</option>
                <option value="research">Investigación</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] text-slate-400">Descripción (opcional)</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Breve contexto del proyecto…"
              className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a] resize-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Agente por defecto</label>
              <select
                value={defaultAgent}
                onChange={(e) => setDefaultAgent(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a]"
              >
                <option value="">Global (GLaDOS)</option>
                {userAgents.map((a) => (
                  <option key={a.name} value={a.name}>
                    @{a.name} — {a.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Modelo por defecto</label>
              <select
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
              >
                <option value="">Global ({config.defaultModel})</option>
                {availableModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 bg-[#0e121a] border-t border-[#252e40] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="px-3.5 py-2 rounded-lg bg-[#171c28] text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {editingId
              ? "Guardar cambios"
              : createSource === "git"
                ? saving
                  ? "Clonando repositorio…"
                  : "Clonar y abrir espacio"
                : "Crear y abrir espacio"}
          </button>
        </div>
      </form>
    </div>
  );

  // ============================================================================
  // LEVEL 2: DEDICATED PROJECT WORKSPACE (Threads + Folder Tree + GLADOS.md + Git)
  // ============================================================================
  if (activeProject) {
    const badge = TYPE_LABELS[activeProject.type];
    const stack = activeProject.stack;
    const changesCount = gitSummary?.changes.length ?? 0;

    return (
      <div className="h-full flex flex-col bg-[#0b0d11] overflow-hidden">
        {/* Top Project Workspace Header Bar */}
        <div className="px-4 py-2.5 border-b border-[#252e40] bg-[#0d1119] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                setActiveProjectId(null);
                onProjectRouteChange?.({ projectId: null }, "push");
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#151b27] hover:bg-[#1d2638] border border-[#252e40] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer shrink-0"
              title="Volver a la lista de proyectos"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#ff8c1a]" />
              Proyectos
            </button>

            <button
              type="button"
              onClick={() => setExplorerOpen((v) => !v)}
              className="p-1.5 rounded-lg bg-[#151b27] hover:bg-[#1d2638] border border-[#252e40] text-slate-300 hover:text-white cursor-pointer shrink-0"
              title={explorerOpen ? "Ocultar explorador del proyecto" : "Mostrar explorador del proyecto"}
            >
              {explorerOpen ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white truncate">
                  {activeProject.name}
                </span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded-full border ${badge.color}`}>
                  {badge.label}
                </span>
                {stack?.isGitRepo && stack.gitBranch && (
                  <button
                    type="button"
                    onClick={() => {
                      setExplorerOpen(true);
                      setExplorerTab("git");
                    }}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 font-mono flex items-center gap-1 cursor-pointer hover:border-emerald-400"
                  >
                    <GitBranch className="w-3 h-3" />
                    {stack.gitBranch}
                    {changesCount > 0 && (
                      <span className="text-amber-300 font-semibold">· {changesCount}</span>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setExplorerOpen(true);
                    setExplorerTab("instructions");
                  }}
                  className={`text-[10px] px-2 py-0.5 rounded-full border font-mono flex items-center gap-1 cursor-pointer ${
                    instrExists
                      ? "bg-[#152133] border-cyan-700/60 text-cyan-200 hover:border-cyan-400"
                      : "bg-[#151a25] border-[#252e40] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <FileCode2 className="w-3 h-3" />
                  {instrExists ? instrFileName : "+ GLADOS.md"}
                </button>
              </div>
              <div className="text-[10px] font-mono text-slate-500 truncate">
                {activeProject.rootPath}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {stack?.languages.slice(0, 3).map((lang) => (
              <span
                key={lang}
                className="hidden md:inline px-2 py-0.5 rounded bg-[#141a26] border border-[#252e40] text-[10px] font-mono text-slate-300"
              >
                {lang}
              </span>
            ))}
            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshing}
              className="p-1.5 rounded-lg bg-[#151b27] hover:bg-[#1d2638] border border-[#252e40] text-slate-300 hover:text-white cursor-pointer"
              title="Refrescar archivos, Git y contexto del proyecto"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => openEditModal(activeProject)}
              className="px-2.5 py-1.5 rounded-lg bg-[#151b27] hover:bg-[#1d2638] border border-[#252e40] text-xs text-slate-300 hover:text-white flex items-center gap-1.5 cursor-pointer"
              title="Editar ajustes de este proyecto"
            >
              <Pencil className="w-3.5 h-3.5" />
              Ajustes
            </button>
          </div>
        </div>

        {/* Workspace Split Body: VSCode Activity Bar + Single Sidebar | Scoped Chat | Resizable File Editor / Git Diff */}
        <div ref={workspaceBodyRef} className="flex-1 flex min-h-0 overflow-hidden">
          {/* VSCode-style Vertical Activity Bar */}
          <nav
            aria-label="Barra lateral del proyecto"
            className="w-11 shrink-0 border-r border-[#1f2738] bg-[#090c12] flex flex-col items-center py-2 gap-1.5"
          >
            {(
              [
                {
                  id: "threads",
                  label: `Hilos de ${activeProject.name}`,
                  icon: MessageSquare,
                  badgeCount: projectSessions.length,
                },
                {
                  id: "files",
                  label: "Explorador de archivos",
                  icon: Folder,
                  badgeCount: 0,
                },
                {
                  id: "instructions",
                  label: `Contexto (${instrFileName})`,
                  icon: FileCode2,
                  badgeCount: 0,
                },
                {
                  id: "git",
                  label: "Control de código fuente (Git)",
                  icon: GitBranch,
                  badgeCount: changesCount,
                },
                {
                  id: "graph",
                  label: "Grafo de Código y Diagnósticos AST",
                  icon: Network,
                  badgeCount: codeGraph?.overview.fileCount ?? 0,
                },
                {
                  id: "workflows",
                  label: "Workflows / UltraCode (Subagentes paralelos)",
                  icon: Workflow,
                  badgeCount: projectWorkflowRuns.length,
                },
                {
                  id: "automations",
                  label: "Webhooks y File Watchers del proyecto",
                  icon: Webhook,
                  badgeCount: 0,
                },
                {
                  id: "standards",
                  label: "Estándares agénticos, Permisos y Hooks",
                  icon: ShieldCheck,
                  badgeCount: standards?.hooks.length ?? 0,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = explorerOpen && explorerTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    if (explorerOpen && explorerTab === item.id) {
                      setExplorerOpen(false);
                    } else {
                      setExplorerTab(item.id);
                      setExplorerOpen(true);
                      onProjectRouteChange?.(
                        {
                          projectId: activeProject.id,
                          sessionId: activeThreadId ?? undefined,
                          tab: item.id,
                        },
                        "push"
                      );
                      if (item.id === "standards") {
                        void loadStandards(activeProject.id);
                      } else if (item.id === "git") {
                        void loadGit(activeProject.id);
                      } else if (item.id === "graph") {
                        setPreviewFile(null);
                        setActiveDiff(null);
                        setWorkflowsDrawerOpen(false);
                        setAutomationsDrawerOpen(false);
                        setCodeGraphOpen(true);
                        if (!codeGraph) {
                          void loadCodeGraph(activeProject.id);
                        }
                      } else if (item.id === "workflows") {
                        setPreviewFile(null);
                        setActiveDiff(null);
                        setCodeGraphOpen(false);
                        setAutomationsDrawerOpen(false);
                        setWorkflowsDrawerOpen(true);
                        void loadProjectWorkflows(activeProject.id);
                      } else if (item.id === "automations") {
                        setPreviewFile(null);
                        setActiveDiff(null);
                        setCodeGraphOpen(false);
                        setWorkflowsDrawerOpen(false);
                        setAutomationsDrawerOpen(true);
                        void loadProjectWorkflows(activeProject.id);
                      }
                    }
                  }}
                  className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition cursor-pointer ${
                    isActive
                      ? "bg-[#1a2232] text-[#ff8c1a] shadow-inner before:content-[''] before:absolute before:-left-1 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-[#ff8c1a]"
                      : "text-slate-400 hover:text-slate-100 hover:bg-[#131926]"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.badgeCount > 0 && (
                    <span
                      className={`absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full text-[9px] font-mono font-bold flex items-center justify-center ${
                        item.id === "git"
                          ? "bg-[#ff8c1a] text-[#0b0d11]"
                          : "bg-[#1e293d] text-cyan-200 border border-cyan-700/50"
                      }`}
                    >
                      {item.badgeCount > 99 ? "99+" : item.badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Single Unified Collapsible Sidebar Drawer */}
          {explorerOpen && (
            <aside className="w-68 shrink-0 border-r border-[#252e40] bg-[#0c1017] flex flex-col min-h-0">
              {/* Drawer Section Header */}
              <div className="px-3 py-2 border-b border-[#252e40] bg-[#0a0d14] flex items-center justify-between gap-2 shrink-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 truncate">
                  {explorerTab === "threads"
                    ? "Hilos del proyecto"
                    : explorerTab === "files"
                      ? "Explorador"
                      : explorerTab === "instructions"
                        ? "Contexto"
                        : explorerTab === "git"
                          ? "Control de código (Git)"
                          : explorerTab === "graph"
                            ? "Grafo de Código"
                            : explorerTab === "workflows"
                              ? "Workflows · UltraCode"
                              : explorerTab === "automations"
                                ? "Webhooks y Watchers"
                                : "Estándares agénticos"}
                </span>
                <div className="flex items-center gap-0.5 shrink-0">
                  {explorerTab === "files" && (
                    <>
                      <button
                        type="button"
                        onClick={() => void startCreateEntry("", "file")}
                        title="Nuevo archivo en la raíz"
                        className="p-1 rounded text-slate-400 hover:text-[#00c8ff] hover:bg-[#171e2d] cursor-pointer"
                      >
                        <FilePlus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void startCreateEntry("", "dir")}
                        title="Nueva carpeta en la raíz"
                        className="p-1 rounded text-slate-400 hover:text-[#ff8c1a] hover:bg-[#171e2d] cursor-pointer"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => activeProject && void loadDir(activeProject.id, "")}
                        title="Refrescar árbol de archivos"
                        className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-[#171e2d] cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  {explorerTab === "git" && (
                    <button
                      type="button"
                      onClick={() => activeProject && void loadGit(activeProject.id)}
                      title="Refrescar estado de Git"
                      className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-[#171e2d] cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${gitLoading ? "animate-spin" : ""}`} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExplorerOpen(false)}
                    title="Plegar panel lateral"
                    className="p-1 rounded text-slate-500 hover:text-slate-200 hover:bg-[#171e2d] cursor-pointer"
                  >
                    <PanelLeftClose className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Tab 0: Unified Project Threads */}
              {explorerTab === "threads" && (
                <div className="flex-1 flex flex-col min-h-0">
                  <div className="p-2.5 border-b border-[#1c2333]">
                    <button
                      type="button"
                      onClick={() => setNewThreadNonce((n) => n + 1)}
                      className="w-full py-2 px-3 rounded-lg bg-[#171c28] hover:bg-[#1e2636] border border-[#252e40] hover:border-[#ff8c1a]/70 text-xs font-medium text-slate-200 flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#ff8c1a]" />
                      Nuevo hilo
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {projectSessions.map((session) => {
                      const active = session.id === activeThreadId;
                      return (
                        <div
                          key={session.id}
                          onClick={() => {
                            setSelectThreadReq({ id: session.id, nonce: Date.now() });
                            onProjectRouteChange?.(
                              {
                                projectId: activeProject.id,
                                sessionId: session.id,
                                tab: explorerTab,
                              },
                              "push"
                            );
                          }}
                          className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition ${
                            active
                              ? "bg-[#1a2232] border border-[#ff8c1a]/60 text-white"
                              : "text-slate-400 hover:text-slate-200 hover:bg-[#151a25] border border-transparent"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            {renamingThreadId === session.id ? (
                              <input
                                type="text"
                                autoFocus
                                value={renameThreadDraft}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setRenameThreadDraft(e.target.value)}
                                onBlur={() => void handleCommitRenameThread(session.id)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleCommitRenameThread(session.id);
                                  } else if (e.key === "Escape") {
                                    setRenamingThreadId(null);
                                  }
                                }}
                                className="w-full px-1.5 py-0.5 rounded bg-[#090b10] border border-[#00c8ff] text-xs text-white focus:outline-none"
                              />
                            ) : (
                              <div
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  setRenamingThreadId(session.id);
                                  setRenameThreadDraft(session.title);
                                }}
                                title="Doble clic para renombrar"
                                className="truncate"
                              >
                                {session.title}
                              </div>
                            )}
                          </div>
                          {renamingThreadId !== session.id && (
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRenamingThreadId(session.id);
                                  setRenameThreadDraft(session.title);
                                }}
                                className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-[#00c8ff] p-0.5 cursor-pointer"
                                title="Renombrar hilo"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteThread(session.id);
                                }}
                                className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-red-400 p-0.5 cursor-pointer"
                                title="Eliminar hilo"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Tab 1: Interactive Folder & File Tree */}
              {explorerTab === "files" && (
                <div className="flex-1 flex flex-col min-h-0">
                  <div className="p-2 border-b border-[#1c2333] space-y-1.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
                      <input
                        type="text"
                        value={fileFilter}
                        onChange={(e) => setFileFilter(e.target.value)}
                        placeholder="Filtrar archivos…"
                        className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-[#00c8ff]"
                      />
                    </div>
                    {fsError && (
                      <div className="flex items-start justify-between gap-1.5 px-2 py-1.5 rounded-lg bg-red-950/60 border border-red-700/60 text-[10px] text-red-200">
                        <span className="leading-snug">{fsError}</span>
                        <button
                          type="button"
                          onClick={() => setFsError(null)}
                          className="text-red-300 hover:text-white shrink-0 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {renderTreeEntries("", 0)}
                  </div>
                  <div className="px-3 py-2 border-t border-[#1c2333] text-[10px] text-slate-500">
                    Clic para abrir · Hover para crear, renombrar, eliminar o <code className="text-slate-300">@</code> citar
                  </div>
                </div>
              )}

              {/* Tab 2: Local Instructions (GLADOS.md / CLAUDE.md) */}
              {explorerTab === "instructions" && (
                <div className="flex-1 flex flex-col min-h-0 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-semibold text-cyan-200">
                      {instrFileName}
                    </span>
                    {!instrExists && (
                      <button
                        type="button"
                        onClick={() => setInstrContent(buildStarterGladosMd(activeProject))}
                        className="text-[10px] px-2 py-0.5 rounded bg-[#182234] hover:bg-[#22304a] text-cyan-200 cursor-pointer"
                      >
                        Plantilla base
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Reglas y arquitectura que GLaDOS recibe automáticamente en cada hilo de este proyecto.
                  </p>
                  {instrLoading ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin mr-2" /> Cargando…
                    </div>
                  ) : (
                    <textarea
                      value={instrContent}
                      onChange={(e) => setInstrContent(e.target.value)}
                      placeholder="Escribe aquí las reglas, convenciones, comandos y arquitectura de este proyecto…"
                      className="flex-1 w-full p-2.5 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-200 resize-none focus:outline-none leading-relaxed"
                    />
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-emerald-300 truncate">
                      {instrSavedMsg ?? ""}
                    </span>
                    <button
                      type="button"
                      disabled={instrSaving}
                      onClick={() => void handleSaveInstructions()}
                      className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {instrSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      {instrExists ? "Guardar" : "Crear GLADOS.md"}
                    </button>
                  </div>
                </div>
              )}

              {/* Tab 3: Live Git Status, Commit, Push/Pull, Remote & Recent Commits */}
              {explorerTab === "git" && (
                <div className="flex-1 overflow-y-auto p-3 space-y-3.5 text-xs">
                  {gitActionMsg && (
                    <div
                      className={`flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg border text-[11px] leading-snug ${
                        gitActionMsg.ok
                          ? "bg-emerald-950/45 border-emerald-700/60 text-emerald-200"
                          : "bg-red-950/55 border-red-700/60 text-red-200"
                      }`}
                    >
                      <span className="break-words min-w-0">{gitActionMsg.text}</span>
                      <button
                        type="button"
                        onClick={() => setGitActionMsg(null)}
                        className="opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  {gitLoading && !gitSummary ? (
                    <div className="py-8 flex items-center justify-center text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin mr-2" /> Inspeccionando Git…
                    </div>
                  ) : !gitSummary?.isGitRepo ? (
                    <div className="p-3.5 rounded-xl bg-[#11151e] border border-[#252e40] space-y-3">
                      <div className="text-center space-y-1">
                        <GitBranch className="w-5 h-5 mx-auto text-[#ff8c1a]" />
                        <p className="text-xs font-medium text-white">
                          Esta carpeta aún no tiene repositorio Git
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Inicialízalo en un clic para controlar versiones y opcionalmente vincúlalo a GitHub, GitLab o Bitbucket.
                        </p>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[10px] text-slate-400">
                          URL remota (opcional)
                        </label>
                        <input
                          type="text"
                          value={initRemoteUrl}
                          onChange={(e) => setInitRemoteUrl(e.target.value)}
                          placeholder="usuario/repo o https://github.com/..."
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-[11px] font-mono text-white placeholder-slate-500 focus:outline-none"
                        />
                      </div>

                      <button
                        type="button"
                        disabled={gitBusy !== null}
                        onClick={() => void handleInitGit()}
                        className="w-full py-2 px-3 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {gitBusy === "init" ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <GitBranch className="w-3.5 h-3.5" />
                        )}
                        Inicializar repositorio Git
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* Branch Switcher, Create Branch & Push/Pull Sync Bar */}
                      <div className="p-2.5 rounded-xl bg-[#11151e] border border-[#222c40] space-y-2">
                        <div className="flex items-center gap-1.5">
                          <GitBranch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <select
                            value={gitSummary.branch ?? ""}
                            disabled={gitBusy !== null || (gitSummary.branches?.length ?? 0) === 0}
                            onChange={(e) => {
                              const next = e.target.value;
                              if (next && next !== gitSummary.branch) {
                                void handleCheckoutBranch(next, false);
                              }
                            }}
                            title="Cambiar de rama local"
                            className="flex-1 min-w-0 px-1.5 py-1 rounded-md bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] font-mono text-[11px] text-emerald-300 focus:outline-none cursor-pointer disabled:opacity-60"
                          >
                            {(gitSummary.branches?.length
                              ? gitSummary.branches
                              : gitSummary.branch
                                ? [gitSummary.branch]
                                : ["main"]
                            ).map((br) => (
                              <option key={br} value={br}>
                                {br}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={gitBusy !== null}
                            onClick={() => {
                              setCreatingBranch((v) => !v);
                              setNewBranchDraft("");
                            }}
                            title="Crear nueva rama desde la rama actual"
                            className="px-1.5 py-1 rounded-md bg-[#161e2e] hover:bg-[#1e2a40] border border-[#2a3650] text-[10px] text-slate-200 flex items-center gap-0.5 cursor-pointer shrink-0 disabled:opacity-40"
                          >
                            <Plus className="w-3 h-3 text-[#ff8c1a]" />
                            Rama
                          </button>
                        </div>

                        {creatingBranch && (
                          <div className="flex items-center gap-1 pt-1 border-t border-[#1e2738]">
                            <input
                              type="text"
                              autoFocus
                              value={newBranchDraft}
                              onChange={(e) => setNewBranchDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && newBranchDraft.trim()) {
                                  e.preventDefault();
                                  void handleCheckoutBranch(newBranchDraft, true);
                                } else if (e.key === "Escape") {
                                  setCreatingBranch(false);
                                }
                              }}
                              placeholder="feature/mi-rama"
                              className="flex-1 min-w-0 px-2 py-1 rounded-md bg-[#090b10] border border-[#00c8ff] text-[11px] font-mono text-white placeholder-slate-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={gitBusy !== null || !newBranchDraft.trim()}
                              onClick={() => void handleCheckoutBranch(newBranchDraft, true)}
                              title="Crear y cambiar a la nueva rama"
                              className="px-2 py-1 rounded-md bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[10px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                            >
                              {gitBusy === "branch" ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                "Crear"
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setCreatingBranch(false)}
                              className="p-1 rounded text-slate-400 hover:text-white cursor-pointer shrink-0"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        )}

                        {((gitSummary.ahead ?? 0) > 0 || (gitSummary.behind ?? 0) > 0) && (
                          <div className="flex items-center gap-1.5 text-[10px] font-mono">
                            {(gitSummary.behind ?? 0) > 0 && (
                              <span
                                title={`${gitSummary.behind} commit(s) por bajar`}
                                className="px-1.5 py-0.5 rounded bg-cyan-950/60 border border-cyan-700/50 text-cyan-200"
                              >
                                ↓ {gitSummary.behind} por bajar
                              </span>
                            )}
                            {(gitSummary.ahead ?? 0) > 0 && (
                              <span
                                title={`${gitSummary.ahead} commit(s) pendientes de subir`}
                                className="px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/50 text-amber-200"
                              >
                                ↑ {gitSummary.ahead} por subir
                              </span>
                            )}
                          </div>
                        )}

                        {/* Remote Link Display / Editor */}
                        {editingRemote ? (
                          <div className="space-y-1.5 pt-1 border-t border-[#1e2738]">
                            <input
                              type="text"
                              autoFocus
                              value={remoteUrlDraft}
                              onChange={(e) => setRemoteUrlDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void handleSaveGitRemote();
                                } else if (e.key === "Escape") {
                                  setEditingRemote(false);
                                }
                              }}
                              placeholder="usuario/repo o https://github.com/..."
                              className="w-full px-2 py-1 rounded-md bg-[#090b10] border border-[#00c8ff] text-[11px] font-mono text-white placeholder-slate-500 focus:outline-none"
                            />
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingRemote(false)}
                                className="px-2 py-1 rounded bg-[#171d2a] text-[10px] text-slate-300 hover:text-white cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={gitBusy !== null || !remoteUrlDraft.trim()}
                                onClick={() => void handleSaveGitRemote()}
                                className="px-2.5 py-1 rounded bg-[#00c8ff] hover:bg-[#33d4ff] text-[#090c12] text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                              >
                                {gitBusy === "remote" && (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                )}
                                Guardar remoto
                              </button>
                            </div>
                          </div>
                        ) : gitSummary.remoteUrl ? (
                          <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-[#1e2738]">
                            <span
                              title={gitSummary.remoteUrl}
                              className="text-[10px] font-mono text-slate-400 truncate flex items-center gap-1 min-w-0"
                            >
                              <Link2 className="w-3 h-3 text-cyan-400 shrink-0" />
                              <span className="truncate">{gitSummary.remoteUrl}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setRemoteUrlDraft(gitSummary.remoteUrl ?? "");
                                setEditingRemote(true);
                              }}
                              title="Cambiar URL del remoto"
                              className="text-[10px] text-slate-400 hover:text-cyan-200 shrink-0 cursor-pointer"
                            >
                              Cambiar
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setRemoteUrlDraft("");
                              setEditingRemote(true);
                            }}
                            className="w-full py-1.5 px-2 rounded-lg bg-[#151c29] hover:bg-[#1c2638] border border-dashed border-[#2f3d57] hover:border-[#00c8ff]/70 text-[11px] text-cyan-200 flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                            Vincular remoto (GitHub / GitLab…)
                          </button>
                        )}

                        {/* Pull & Push Actions — ALWAYS visible */}
                        <div className="grid grid-cols-2 gap-1.5 pt-1">
                          <button
                            type="button"
                            disabled={gitBusy !== null}
                            onClick={() => void handlePullGit()}
                            className="py-1.5 px-2 rounded-lg bg-[#161e2e] hover:bg-[#1e2a40] border border-[#2a3650] text-[11px] text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                            title={
                              gitSummary.remoteUrl
                                ? "Descargar cambios del remoto (git pull)"
                                : "Vincula un remoto para hacer pull"
                            }
                          >
                            {gitBusy === "pull" ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ArrowDownToLine className="w-3.5 h-3.5 text-cyan-300" />
                            )}
                            Pull
                          </button>
                          <button
                            type="button"
                            disabled={gitBusy !== null}
                            onClick={() => void handlePushGitOrPromptRemote()}
                            className="py-1.5 px-2 rounded-lg bg-[#162334] hover:bg-[#1d3048] border border-cyan-700/50 text-[11px] text-cyan-100 font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                            title={
                              !gitSummary.remoteUrl
                                ? "Vincula un remoto para publicar o hacer push"
                                : gitSummary.upstream
                                  ? `Subir commits a ${gitSummary.upstream}`
                                  : `Publicar rama ${gitSummary.branch ?? ""} en ${gitSummary.remoteName ?? "origin"}`
                            }
                          >
                            {gitBusy === "push" ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ArrowUpFromLine className="w-3.5 h-3.5 text-[#ff8c1a]" />
                            )}
                            {gitSummary.upstream ? "Push" : "Publicar"}
                          </button>
                        </div>
                      </div>

                      {/* Commit Box (VSCode-style) */}
                      {(() => {
                        const stagedCount = gitSummary.staged?.length ?? 0;
                        const unstagedCount = gitSummary.unstaged?.length ?? gitSummary.changes.length;
                        const hasAnyChanges = stagedCount > 0 || unstagedCount > 0;
                        const willAutoStageAll = stagedCount === 0 && unstagedCount > 0;

                        return (
                          <div className="space-y-1.5">
                            <textarea
                              rows={2}
                              value={commitMsg}
                              onChange={(e) => setCommitMsg(e.target.value)}
                              onKeyDown={(e) => {
                                if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && hasAnyChanges && commitMsg.trim()) {
                                  e.preventDefault();
                                  void handleCommitGit(willAutoStageAll);
                                }
                              }}
                              placeholder="Mensaje de commit… (Ctrl+Enter)"
                              className="w-full px-2.5 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-[11px] text-white placeholder-slate-500 resize-none focus:outline-none"
                            />
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={gitBusy !== null || !hasAnyChanges || !commitMsg.trim()}
                                onClick={() => void handleCommitGit(willAutoStageAll)}
                                className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                              >
                                {gitBusy === "commit" ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                {!hasAnyChanges
                                  ? "Sin cambios"
                                  : willAutoStageAll
                                    ? `Stage todo y Commit (${unstagedCount})`
                                    : `Commit (${stagedCount})`}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  injectIntoChat(
                                    "Revisa git_status y git_diff de este proyecto, resúmeme los cambios pendientes y sugiéreme un buen mensaje de commit."
                                  )
                                }
                                title="Pedir a GLaDOS que revise el diff y sugiera el mensaje de commit"
                                className="p-1.5 rounded-lg bg-[#162030] hover:bg-[#1d2c42] border border-cyan-700/50 text-cyan-200 cursor-pointer shrink-0"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Staged Changes (VSCode-style) */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-wider text-emerald-400/90">
                            Staged Changes ({gitSummary.staged?.length ?? 0})
                          </span>
                          {(gitSummary.staged?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              disabled={stagingBusy}
                              onClick={() => void handleStageGitFile("*", "unstage")}
                              className="text-[10px] text-slate-400 hover:text-amber-300 cursor-pointer disabled:opacity-40"
                              title="Quitar todos de stage"
                            >
                              Unstage todo
                            </button>
                          )}
                        </div>
                        {(gitSummary.staged?.length ?? 0) === 0 ? (
                          <div className="text-[11px] text-slate-500 italic">
                            Ningún archivo en stage.
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {(gitSummary.staged ?? []).map((ch) => {
                              const isSelected =
                                activeDiff?.path === ch.path && activeDiff.staged;
                              return (
                                <div
                                  key={`staged:${ch.status}:${ch.path}`}
                                  className={`group px-2 py-1 rounded-md border flex items-center gap-1.5 font-mono text-[11px] ${
                                    isSelected
                                      ? "bg-[#182538] border-[#00c8ff]/60"
                                      : "bg-[#11151e] hover:bg-[#182030] border-[#1f283a]"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenGitDiff(ch.path, true)}
                                    className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                                    title="Ver Git Diff (Staged)"
                                  >
                                    <span className="px-1 rounded text-[10px] font-bold shrink-0 text-emerald-300 bg-emerald-950/60">
                                      {ch.status}
                                    </span>
                                    <span className="truncate text-slate-200">{ch.path}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={stagingBusy}
                                    onClick={() => void handleStageGitFile(ch.path, "unstage")}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#253047] text-amber-300 cursor-pointer shrink-0"
                                    title="Quitar de stage (unstage)"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Unstaged / Working Tree Changes (VSCode-style) */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-wider text-amber-300/90">
                            Changes ({gitSummary.unstaged?.length ?? gitSummary.changes.length})
                          </span>
                          {(gitSummary.unstaged?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              disabled={stagingBusy}
                              onClick={() => void handleStageGitFile("*", "stage")}
                              className="text-[10px] text-slate-400 hover:text-emerald-300 cursor-pointer disabled:opacity-40"
                              title="Añadir todos los cambios a stage"
                            >
                              Stage todo
                            </button>
                          )}
                        </div>
                        {(gitSummary.unstaged ?? gitSummary.changes).length === 0 ? (
                          <div className="text-[11px] text-slate-500 italic">
                            Árbol de trabajo limpio.
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {(gitSummary.unstaged ?? gitSummary.changes).map((ch) => {
                              const isSelected =
                                activeDiff?.path === ch.path && !activeDiff.staged;
                              return (
                                <div
                                  key={`unstaged:${ch.status}:${ch.path}`}
                                  className={`group px-2 py-1 rounded-md border flex items-center gap-1.5 font-mono text-[11px] ${
                                    isSelected
                                      ? "bg-[#182538] border-[#00c8ff]/60"
                                      : "bg-[#11151e] hover:bg-[#182030] border-[#1f283a]"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenGitDiff(ch.path, false)}
                                    className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                                    title="Ver Git Diff"
                                  >
                                    <span
                                      className={`px-1 rounded text-[10px] font-bold shrink-0 ${
                                        ch.status.includes("?")
                                          ? "text-emerald-300 bg-emerald-950/60"
                                          : ch.status.includes("D")
                                            ? "text-red-300 bg-red-950/60"
                                            : "text-amber-300 bg-amber-950/60"
                                      }`}
                                    >
                                      {ch.status}
                                    </span>
                                    <span className="truncate text-slate-200">{ch.path}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={stagingBusy}
                                    onClick={() => void handleStageGitFile(ch.path, "stage")}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#253047] text-emerald-400 cursor-pointer shrink-0"
                                    title="Añadir a stage"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Últimos commits
                        </div>
                        <div className="space-y-1.5">
                          {gitSummary.commits.map((cm) => (
                            <div
                              key={cm.hash}
                              className="p-2 rounded-lg bg-[#11151e] border border-[#1d2536] space-y-0.5"
                            >
                              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                                <span className="text-cyan-300 flex items-center gap-1">
                                  <GitCommitHorizontal className="w-3 h-3" />
                                  {cm.hash}
                                </span>
                                <span>{cm.relativeDate}</span>
                              </div>
                              <div className="text-[11px] text-slate-200 line-clamp-2">
                                {cm.subject}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Tab 3.5: Code Graph Overview, Hubs & Diagnostics (Phase 20) */}
              {explorerTab === "graph" && (
                <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewFile(null);
                        setActiveDiff(null);
                        setCodeGraphOpen(true);
                        if (!codeGraph) void loadCodeGraph(activeProject.id);
                      }}
                      className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#162336] hover:bg-[#1e304a] border border-cyan-700/50 text-cyan-100 text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Network className="w-3.5 h-3.5 text-[#00c8ff]" />
                      {codeGraphOpen ? "Grafo abierto" : "Abrir Grafo visual"}
                    </button>
                    <button
                      type="button"
                      disabled={codeGraphLoading}
                      onClick={() => void loadCodeGraph(activeProject.id, { refresh: true })}
                      title="Re-indexar grafo completo"
                      className="p-1.5 rounded-lg bg-[#151c29] hover:bg-[#1e283b] border border-[#252e40] text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${codeGraphLoading ? "animate-spin" : ""}`} />
                    </button>
                  </div>

                  {codeGraphLoading && !codeGraph ? (
                    <div className="py-6 flex items-center justify-center text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" />
                      Indexando AST…
                    </div>
                  ) : codeGraph ? (
                    <>
                      <div className="grid grid-cols-3 gap-1.5 text-center">
                        <div className="p-2 rounded-lg bg-[#11151e] border border-[#1f283a]">
                          <div className="text-sm font-mono font-bold text-white">
                            {codeGraph.overview.fileCount}
                          </div>
                          <div className="text-[9px] text-slate-400 uppercase">Archivos</div>
                        </div>
                        <div className="p-2 rounded-lg bg-[#11151e] border border-[#1f283a]">
                          <div className="text-sm font-mono font-bold text-cyan-300">
                            {codeGraph.overview.symbolCount}
                          </div>
                          <div className="text-[9px] text-slate-400 uppercase">Símbolos</div>
                        </div>
                        <div className="p-2 rounded-lg bg-[#11151e] border border-[#1f283a]">
                          <div className="text-sm font-mono font-bold text-[#ff8c1a]">
                            {codeGraph.overview.edgeCount}
                          </div>
                          <div className="text-[9px] text-slate-400 uppercase">Aristas</div>
                        </div>
                      </div>

                      {/* Architectural Hubs */}
                      <div className="space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-amber-300/90">
                          Hubs críticos (más importados)
                        </div>
                        <div className="space-y-1">
                          {codeGraph.overview.hubs.slice(0, 8).map((hub) => (
                            <button
                              key={hub.id}
                              type="button"
                              onClick={() => void handleOpenFile(hub.filePath)}
                              className="w-full px-2 py-1.5 rounded-md bg-[#11151e] hover:bg-[#192235] border border-[#1f283a] flex items-center justify-between gap-2 text-left cursor-pointer"
                              title={`Abrir ${hub.filePath} en el editor`}
                            >
                              <span className="font-mono text-[11px] text-slate-200 truncate">
                                {hub.filePath}
                              </span>
                              <span className="text-[10px] font-mono text-cyan-300 shrink-0">
                                ←{hub.inDegree}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Modules / Communities */}
                      <div className="space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Módulos ({codeGraph.overview.communities.length})
                        </div>
                        <div className="space-y-1">
                          {codeGraph.overview.communities.slice(0, 10).map((c) => (
                            <div
                              key={c.id}
                              className="px-2 py-1 rounded-md bg-[#0f141e] border border-[#1b2334] flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="font-mono text-slate-300 truncate">{c.label}</span>
                              <span className="text-[10px] font-mono text-slate-500 shrink-0">
                                {c.fileCount}f · {c.symbolCount}s
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  ) : null}

                  {/* Diagnostics Runner (tsc --noEmit) */}
                  <div className="pt-2 border-t border-[#1e2638] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400">
                        Diagnósticos de tipos
                      </span>
                      <button
                        type="button"
                        disabled={diagnosticsLoading}
                        onClick={() => void handleRunDiagnostics()}
                        className="px-2 py-1 rounded bg-[#161e2e] hover:bg-[#1f2c42] border border-[#2a3854] text-[10px] text-cyan-200 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        {diagnosticsLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                        Analizar
                      </button>
                    </div>
                    {diagnostics !== null && (
                      diagnostics.length === 0 ? (
                        <div className="px-2.5 py-2 rounded-lg bg-emerald-950/35 border border-emerald-700/50 text-[11px] text-emerald-200">
                          0 errores detectados ({diagnosticsRunner || "tsc"}).
                        </div>
                      ) : (
                        <div className="space-y-1 max-h-48 overflow-y-auto">
                          {diagnostics.slice(0, 20).map((d, i) => (
                            <button
                              key={`${d.filePath}:${d.line}:${i}`}
                              type="button"
                              onClick={() => void handleOpenFile(d.filePath)}
                              className="w-full p-2 rounded-lg bg-red-950/30 hover:bg-red-950/50 border border-red-800/50 text-left space-y-0.5 cursor-pointer"
                            >
                              <div className="font-mono text-[10px] text-red-200 truncate">
                                {d.filePath}:{d.line} {d.code ? `(${d.code})` : ""}
                              </div>
                              <div className="text-[10px] text-slate-300 line-clamp-2">
                                {d.message}
                              </div>
                            </button>
                          ))}
                        </div>
                      )
                    )}
                  </div>
                </div>
              )}

              {/* Tab 3.75: Project Workflows & Reusable Templates (Phase 21) */}
              {explorerTab === "workflows" && (
                <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewFile(null);
                        setActiveDiff(null);
                        setCodeGraphOpen(false);
                        setWorkflowsDrawerOpen(true);
                      }}
                      className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#162336] hover:bg-[#1e304a] border border-cyan-700/50 text-cyan-100 text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Workflow className="w-3.5 h-3.5 text-[#00c8ff]" />
                      {workflowsDrawerOpen ? "Panel abierto" : "Abrir Panel Workflows"}
                    </button>
                    <button
                      type="button"
                      disabled={loadingProjectWorkflows}
                      onClick={() => void loadProjectWorkflows(activeProject.id)}
                      title="Refrescar ejecuciones y plantillas"
                      className="p-1.5 rounded-lg bg-[#151c29] hover:bg-[#1e283b] border border-[#252e40] text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${loadingProjectWorkflows ? "animate-spin" : ""}`}
                      />
                    </button>
                  </div>

                  {/* Project Runs List */}
                  <div className="space-y-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">
                      Ejecuciones del proyecto ({projectWorkflowRuns.length})
                    </div>
                    {projectWorkflowRuns.length === 0 ? (
                      <div className="p-3 rounded-xl bg-[#0e131e] border border-dashed border-[#243047] text-[11px] text-slate-400">
                        Sin ejecuciones aún. Activa <strong>Workflows</strong> en el chat o lanza una plantilla abajo.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {projectWorkflowRuns.slice(0, 12).map((run) => (
                          <button
                            key={run.id}
                            type="button"
                            onClick={() => {
                              setSelectedProjectWorkflowId(run.id);
                              setPreviewFile(null);
                              setActiveDiff(null);
                              setCodeGraphOpen(false);
                              setWorkflowsDrawerOpen(true);
                            }}
                            className={`w-full p-2 rounded-lg border text-left space-y-0.5 cursor-pointer transition ${
                              selectedProjectWorkflowId === run.id && workflowsDrawerOpen
                                ? "bg-[#17243a] border-[#00c8ff]/60"
                                : "bg-[#11151e] hover:bg-[#171f2e] border-[#1f283a]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-medium text-slate-100 truncate">
                                {run.name}
                              </span>
                              <span
                                className={`text-[9px] px-1.5 py-0.5 rounded font-mono shrink-0 ${
                                  run.status === "running"
                                    ? "bg-cyan-950/70 text-cyan-200"
                                    : run.status === "completed"
                                      ? "bg-emerald-950/60 text-emerald-300"
                                      : run.status === "failed"
                                        ? "bg-red-950/60 text-red-300"
                                        : "bg-amber-950/60 text-amber-300"
                                }`}
                              >
                                {run.status}
                              </span>
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 flex items-center justify-between">
                              <span>
                                {run.stages.length} etapas · {run.workers.length} workers
                              </span>
                              <span className="text-emerald-300/80">
                                ${run.totalCostUsd.toFixed(4)}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Quick Template Launcher */}
                  <div className="space-y-1.5 pt-2 border-t border-[#1e2638]">
                    <div className="text-[10px] uppercase tracking-wider text-amber-300/90">
                      Plantillas disponibles ({projectWorkflowTemplates.length})
                    </div>
                    <div className="space-y-1.5">
                      {projectWorkflowTemplates.map((tpl) => (
                        <div
                          key={`${tpl.scope}:${tpl.id}`}
                          className="p-2 rounded-lg bg-[#11151e] border border-[#1f283a] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="font-medium text-slate-200 truncate">{tpl.name}</span>
                            <button
                              type="button"
                              onClick={() =>
                                injectIntoChat(
                                  `/workflow Usa la plantilla "${tpl.id}" (${tpl.name}) con workflow_run sobre este proyecto.`
                                )
                              }
                              className="px-2 py-0.5 rounded bg-[#00c8ff]/20 hover:bg-[#00c8ff]/30 border border-[#00c8ff]/50 text-[10px] text-cyan-200 shrink-0 cursor-pointer"
                            >
                              Lanzar
                            </button>
                          </div>
                          {tpl.description && (
                            <div className="text-[10px] text-slate-400 line-clamp-2">
                              {tpl.description}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Tab 3.9: Project-Scoped Webhooks & File Watchers (Phase 30) */}
              {explorerTab === "automations" && (
                <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
                  <div className="p-3 rounded-xl bg-[#11151e] border border-[#252e40] space-y-2">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Webhook className="w-3.5 h-3.5 text-[#ff8c1a]" />
                      Automatización de {activeProject.name}
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Los webhooks y watchers creados aquí operan automáticamente sobre la carpeta y contexto de este proyecto (
                      <code className="text-cyan-300">/api/projects/{activeProject.id}/webhooks/:slug</code>).
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewFile(null);
                          setActiveDiff(null);
                          setCodeGraphOpen(false);
                          setWorkflowsDrawerOpen(false);
                          setAutomationsDrawerMode("webhooks");
                          setAutomationsDrawerOpen(true);
                        }}
                        className={`py-1.5 px-2 rounded-lg border text-[11px] font-medium cursor-pointer ${
                          automationsDrawerOpen && automationsDrawerMode === "webhooks"
                            ? "bg-[#1e293d] border-[#ff8c1a]/60 text-[#ff8c1a]"
                            : "bg-[#151c29] border-[#252e40] text-slate-200 hover:border-[#ff8c1a]/50"
                        }`}
                      >
                        Webhooks
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewFile(null);
                          setActiveDiff(null);
                          setCodeGraphOpen(false);
                          setWorkflowsDrawerOpen(false);
                          setAutomationsDrawerMode("watchers");
                          setAutomationsDrawerOpen(true);
                        }}
                        className={`py-1.5 px-2 rounded-lg border text-[11px] font-medium cursor-pointer ${
                          automationsDrawerOpen && automationsDrawerMode === "watchers"
                            ? "bg-[#162336] border-[#00c8ff]/60 text-[#00c8ff]"
                            : "bg-[#151c29] border-[#252e40] text-slate-200 hover:border-[#00c8ff]/50"
                        }`}
                      >
                        File Watchers
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Tab 4: Open Agentic Standards (.glados, .claude, .agents, .gemini, .cursor, .mcp.json, Permissions & Hooks) */}
              {explorerTab === "standards" && (
                <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
                  {standardsLoading && !standards ? (
                    <div className="py-8 flex items-center justify-center text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin mr-2" /> Escaneando estándares…
                    </div>
                  ) : !standards ? (
                    <div className="text-slate-500 text-center py-6">
                      No se pudieron cargar los estándares del proyecto.
                    </div>
                  ) : (
                    <>
                      {/* Workspace Trust Gate */}
                      <div
                        className={`p-3 rounded-xl border space-y-2 ${
                          standards.trusted
                            ? "bg-emerald-950/30 border-emerald-700/50"
                            : "bg-amber-950/30 border-amber-700/60"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-white flex items-center gap-1.5 text-[11px]">
                            {standards.trusted ? (
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                            )}
                            {standards.trusted ? "Proyecto confiable" : "Modo seguro (sin confiar)"}
                          </span>
                          <button
                            type="button"
                            disabled={togglingTrust}
                            onClick={() => void handleToggleTrust()}
                            className={`px-2 py-1 rounded-md text-[10px] font-semibold cursor-pointer disabled:opacity-50 ${
                              standards.trusted
                                ? "bg-[#1a2232] hover:bg-red-950/60 text-slate-200"
                                : "bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11]"
                            }`}
                          >
                            {standards.trusted ? "Revocar" : "Confiar"}
                          </button>
                        </div>
                        <p className="text-[10px] text-slate-300/80 leading-relaxed">
                          {standards.trusted
                            ? "Los Hooks de ciclo de vida y servidores .mcp.json de este repositorio están autorizados."
                            : "Por seguridad, los Hooks y .mcp.json de repositorios externos no se ejecutan hasta que confíes en esta carpeta."}
                        </p>
                      </div>

                      {standardsMsg && (
                        <div className="p-2 rounded-lg bg-cyan-950/40 border border-cyan-700/50 text-[11px] text-cyan-200">
                          {standardsMsg}
                        </div>
                      )}

                      {/* Detected Standards Badges */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] uppercase tracking-wider text-slate-500">
                            Estándares detectados
                          </span>
                          <button
                            type="button"
                            onClick={() => void loadStandards(activeProject.id)}
                            className="text-[10px] text-cyan-300 hover:text-cyan-200 cursor-pointer flex items-center gap-1"
                          >
                            <RefreshCw className={`w-3 h-3 ${standardsLoading ? "animate-spin" : ""}`} />
                            Reescanear
                          </button>
                        </div>
                        {standards.detectedStandards.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {standards.detectedStandards.map((tag) => (
                              <span
                                key={tag}
                                className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${
                                  tag.toLowerCase().includes("glados")
                                    ? "bg-amber-950/50 border-[#ff8c1a]/60 text-amber-200"
                                    : "bg-[#141a26] border-[#252e40] text-cyan-200"
                                }`}
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500 italic">
                            Sin archivos de estándares aún (soporta GLADOS.md, CLAUDE.md, AGENTS.md, GEMINI.md, .glados/, .claude/, .agents/, .cursor/, .mcp.json).
                          </div>
                        )}
                      </div>

                      {/* Instructions Cascade */}
                      {standards.instructions.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Cascada de instrucciones ({standards.instructions.length})
                          </div>
                          <div className="space-y-1">
                            {standards.instructions.map((layer) => (
                              <button
                                key={layer.relativePath}
                                type="button"
                                disabled={layer.scope === "global"}
                                onClick={() => {
                                  if (layer.scope !== "global") {
                                    void handleOpenFile(layer.relativePath);
                                  }
                                }}
                                className="w-full p-2 rounded-lg bg-[#11151e] hover:bg-[#171e2d] border border-[#1f283a] text-left flex items-center justify-between gap-2 cursor-pointer disabled:cursor-default"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono text-[11px] text-slate-200 truncate">
                                    {layer.relativePath}
                                  </div>
                                  {layer.importsResolved.length > 0 && (
                                    <div className="text-[9px] text-cyan-300/80">
                                      +{layer.importsResolved.length} @import(s)
                                    </div>
                                  )}
                                </div>
                                <span
                                  className={`text-[9px] px-1.5 py-0.5 rounded font-mono shrink-0 ${
                                    layer.origin === "glados"
                                      ? "bg-amber-950/60 text-amber-200"
                                      : "bg-slate-800 text-slate-300"
                                  }`}
                                >
                                  {layer.scope === "global" ? `global:${layer.origin}` : layer.origin}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Modular Rules */}
                      {standards.rules.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Reglas modulares ({standards.rules.length})
                          </div>
                          <div className="space-y-1">
                            {standards.rules.map((r) => (
                              <button
                                key={r.id}
                                type="button"
                                onClick={() => void handleOpenFile(r.relativePath)}
                                className="w-full p-2 rounded-lg bg-[#11151e] hover:bg-[#171e2d] border border-[#1f283a] text-left space-y-0.5 cursor-pointer"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-mono text-[11px] text-slate-200 truncate">
                                    {r.name}
                                  </span>
                                  <span className="text-[9px] text-cyan-300 shrink-0">
                                    {r.alwaysApply ? "siempre" : `${r.globs.length} glob(s)`}
                                  </span>
                                </div>
                                {r.globs.length > 0 && (
                                  <div className="text-[9px] font-mono text-slate-500 truncate">
                                    {r.globs.join(", ")}
                                  </div>
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Custom Slash Commands */}
                      {standards.commands.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500 flex items-center gap-1">
                            <Terminal className="w-3 h-3" />
                            Comandos slash ({standards.commands.length})
                          </div>
                          <div className="space-y-1">
                            {standards.commands.map((cmd) => (
                              <button
                                key={cmd.name}
                                type="button"
                                onClick={() => injectIntoChat(`/${cmd.name} `)}
                                className="w-full p-2 rounded-lg bg-[#11151e] hover:bg-[#182235] border border-[#1f283a] text-left space-y-0.5 cursor-pointer"
                                title="Insertar comando en el chat"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-mono text-[11px] text-[#00c8ff] font-semibold">
                                    /{cmd.name}
                                  </span>
                                  <span className="text-[9px] text-slate-500 font-mono">
                                    {cmd.origin}
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-400 line-clamp-2">
                                  {cmd.description}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Project Skills & Agents */}
                      {(standards.skills.length > 0 || standards.agents.length > 0) && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Skills ({standards.skills.length}) y Subagentes ({standards.agents.length})
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {standards.skills.map((s) => (
                              <button
                                key={s.name}
                                type="button"
                                onClick={() => injectIntoChat(`/${s.name} `)}
                                className="px-2 py-0.5 rounded-md bg-purple-950/50 border border-purple-700/50 text-[10px] font-mono text-purple-200 cursor-pointer hover:border-purple-400"
                                title={s.description}
                              >
                                /{s.name}
                              </button>
                            ))}
                            {standards.agents.map((a) => (
                              <button
                                key={a.name}
                                type="button"
                                onClick={() => injectIntoChat(`@${a.name} `)}
                                className="px-2 py-0.5 rounded-md bg-amber-950/50 border border-amber-700/50 text-[10px] font-mono text-amber-200 cursor-pointer hover:border-amber-400"
                                title={a.description}
                              >
                                @{a.name}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Output Styles (.glados/output-styles & .claude/output-styles) */}
                      {standards.outputStyles && standards.outputStyles.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Estilos de salida ({standards.outputStyles.length})
                          </div>
                          <select
                            value={config.activeOutputStyle ?? ""}
                            onChange={async (e) => {
                              await api.updateConfig({
                                activeOutputStyle: e.target.value || null,
                              });
                              await onRefreshConfig();
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-[11px] text-slate-200 focus:outline-none focus:border-[#00c8ff]"
                          >
                            <option value="">Por defecto (GLaDOS estándar)</option>
                            {standards.outputStyles.map((st) => (
                              <option key={st.name} value={st.name}>
                                {st.name} ({st.scope === "global" ? "global" : st.origin}) — {st.description.slice(0, 48)}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Project .mcp.json Servers */}
                      {standards.mcpServers.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase tracking-wider text-slate-500">
                              MCP detectados ({standards.mcpServers.length})
                            </span>
                            <button
                              type="button"
                              disabled={!standards.trusted || importingMcp}
                              onClick={() => void handleImportProjectMcp()}
                              className="px-2 py-0.5 rounded bg-[#162336] hover:bg-[#1f314a] border border-cyan-700/60 text-[10px] text-cyan-200 cursor-pointer disabled:opacity-40"
                            >
                              {importingMcp ? "Importando…" : "Importar y conectar"}
                            </button>
                          </div>
                          <div className="space-y-1">
                            {standards.mcpServers.map((m) => (
                              <div
                                key={m.name}
                                className="p-2 rounded-lg bg-[#11151e] border border-[#1f283a] text-[10px] font-mono"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-white font-semibold">{m.name}</span>
                                  <span className="text-[9px] text-slate-500">{m.sourceFile}</span>
                                </div>
                                <div className="text-slate-400 truncate">
                                  {m.transport}: {m.command ?? m.url}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Granular Permissions Editor (.glados/settings.local.json) */}
                      <div className="space-y-2 pt-2 border-t border-[#1e2638]">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Permisos granulares (deny &gt; ask &gt; allow)
                        </div>
                        <div className="space-y-1.5">
                          <div>
                            <label className="block text-[10px] text-emerald-300 mb-0.5">
                              Allow (auto-aprobar, 1 por línea)
                            </label>
                            <textarea
                              rows={2}
                              value={permAllowDraft}
                              onChange={(e) => setPermAllowDraft(e.target.value)}
                              placeholder={"Bash(npm test *)\nBash(git status *)"}
                              className="w-full p-2 rounded-lg bg-[#090b10] border border-[#252e40] text-[10px] font-mono text-slate-200 resize-none focus:outline-none focus:border-emerald-500"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-amber-300 mb-0.5">
                              Ask (pedir HITL siempre)
                            </label>
                            <textarea
                              rows={2}
                              value={permAskDraft}
                              onChange={(e) => setPermAskDraft(e.target.value)}
                              placeholder="Bash(git push *)"
                              className="w-full p-2 rounded-lg bg-[#090b10] border border-[#252e40] text-[10px] font-mono text-slate-200 resize-none focus:outline-none focus:border-amber-500"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-red-300 mb-0.5">
                              Deny (bloquear siempre)
                            </label>
                            <textarea
                              rows={2}
                              value={permDenyDraft}
                              onChange={(e) => setPermDenyDraft(e.target.value)}
                              placeholder={"Read(.env)\nBash(rm -rf *)"}
                              className="w-full p-2 rounded-lg bg-[#090b10] border border-[#252e40] text-[10px] font-mono text-slate-200 resize-none focus:outline-none focus:border-red-500"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={savingPerms}
                            onClick={() => void handleSavePermissions()}
                            className="w-full py-1.5 rounded-lg bg-[#171c28] hover:bg-[#222b3e] border border-[#2e3a52] text-[11px] font-medium text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {savingPerms ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Save className="w-3 h-3 text-[#ff8c1a]" />
                            )}
                            Guardar en .glados/settings.local.json
                          </button>
                        </div>
                      </div>

                      {/* Lifecycle Hooks & Execution Logs */}
                      <div className="space-y-2 pt-2 border-t border-[#1e2638]">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500 flex items-center gap-1">
                          <Webhook className="w-3 h-3" />
                          Hooks ({standards.hooks.length}) · Log ({standards.hookLogs.length})
                        </div>
                        {standards.hooks.length === 0 ? (
                          <div className="text-[10px] text-slate-500 italic">
                            Sin hooks declarados en .glados/settings.json ni .claude/settings.json.
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {standards.hooks.map((h, i) => (
                              <div
                                key={`${h.event}-${h.matcher}-${i}`}
                                className="p-2 rounded-lg bg-[#11151e] border border-[#1f283a] text-[10px] font-mono space-y-0.5"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[#ff8c1a] font-semibold">{h.event}</span>
                                  <span className="text-cyan-300">{h.matcher}</span>
                                </div>
                                <div className="text-slate-400 truncate" title={h.command}>
                                  {h.command}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {standards.hookLogs.length > 0 && (
                          <div className="space-y-1">
                            {standards.hookLogs.slice(0, 8).map((log) => (
                              <div
                                key={log.id}
                                className={`p-2 rounded-lg border text-[10px] font-mono space-y-0.5 ${
                                  log.blocked
                                    ? "bg-red-950/35 border-red-700/60 text-red-200"
                                    : "bg-[#0e131d] border-[#1f283a] text-slate-300"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span>
                                    {log.event}
                                    {log.toolName ? ` (${log.toolName})` : ""}
                                  </span>
                                  <span>
                                    {log.blocked ? "BLOCK" : `exit ${log.exitCode ?? "?"}`} ·{" "}
                                    {log.durationMs}ms
                                  </span>
                                </div>
                                {(log.blockReason || log.stdout || log.stderr) && (
                                  <div className="text-[9px] text-slate-400 truncate">
                                    {log.blockReason || log.stderr || log.stdout}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </aside>
          )}

          {/* Center: Project-Scoped Chat (threads hosted cleanly in the single VSCode sidebar!) */}
          <div className="flex-1 min-w-0 h-full overflow-hidden">
            <ChatView
              key={activeProject.id}
              config={config}
              providers={providers}
              agents={agents}
              projects={projects}
              projectScope={activeProject}
              hideSessionsSidebar={true}
              externalSelectSession={selectThreadReq}
              externalNewSessionNonce={newThreadNonce}
              externalRefreshSessionsNonce={refreshThreadsNonce}
              onSessionsSync={handleSessionsSync}
              onActiveSessionChange={(sid, mode) => {
                onProjectRouteChange?.(
                  {
                    projectId: activeProject.id,
                    sessionId: sid,
                    tab: explorerTab,
                  },
                  mode
                );
              }}
              onRefreshConfig={onRefreshConfig}
              onOpenToolForge={onOpenToolForge}
              sendWs={sendWs}
              subscribeWs={subscribeWs}
              wsConnected={wsConnected}
              externalInjectText={injectTextReq}
              onCanvasOpenChange={(open) => {
                if (open) {
                  setPreviewFile(null);
                  setActiveDiff(null);
                  setCodeGraphOpen(false);
                  setWorkflowsDrawerOpen(false);
                  setAutomationsDrawerOpen(false);
                }
              }}
            />
          </div>

          {/* Right Resizable Inspector Drawer: CodeMirror 6 File Editor, Git Diff Viewer, Code Graph, Workflows OR Project Automations */}
          {(previewFile || loadingFile || activeDiff || loadingDiff || codeGraphOpen || workflowsDrawerOpen || automationsDrawerOpen) && (
            <>
              <div
                onMouseDown={(e) => {
                  e.preventDefault();
                  setIsResizingDrawer(true);
                }}
                title="Arrastra para redimensionar el panel de archivo / diff"
                className={`w-1.5 shrink-0 cursor-col-resize relative group transition-colors ${
                  isResizingDrawer
                    ? "bg-[#ff8c1a]"
                    : "bg-[#252e40] hover:bg-[#00c8ff]"
                }`}
              >
                <div className="absolute inset-y-0 -left-1 -right-1" />
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-10 rounded-full bg-slate-400/50 group-hover:bg-white transition-colors" />
              </div>

              <aside
                style={{ width: `${drawerWidthPx}px` }}
                className="shrink-0 bg-[#0a0d13] flex flex-col min-h-0"
              >
                {loadingFile || loadingDiff ? (
                  <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" />
                    {loadingDiff ? "Calculando Git Diff…" : "Abriendo archivo…"}
                  </div>
                ) : automationsDrawerOpen ? (
                  <ReactiveAutomationsPanel
                    mode={automationsDrawerMode}
                    onChangeMode={(m) => setAutomationsDrawerMode(m)}
                    agents={agents}
                    projects={projects}
                    workflowTemplates={projectWorkflowTemplates}
                    projectId={activeProject.id}
                    projectName={activeProject.name}
                    onClose={() => setAutomationsDrawerOpen(false)}
                  />
                ) : workflowsDrawerOpen ? (
                  <WorkflowsPanel
                    runs={projectWorkflowRuns}
                    selectedRunId={selectedProjectWorkflowId}
                    onSelectRun={(id) => setSelectedProjectWorkflowId(id)}
                    onRefreshRuns={() => loadProjectWorkflows(activeProject.id)}
                    onClose={() => setWorkflowsDrawerOpen(false)}
                    projectId={activeProject.id}
                    onLaunchTemplate={(tpl) =>
                      injectIntoChat(
                        `/workflow Usa la plantilla "${tpl.id}" (${tpl.name}) con workflow_run sobre este proyecto.`
                      )
                    }
                    embedded={true}
                  />
                ) : codeGraphOpen && codeGraph ? (
                  <CodeGraphCanvas
                    graph={codeGraph}
                    loading={codeGraphLoading}
                    viewMode={codeGraphView}
                    onChangeViewMode={(nextView) => {
                      setCodeGraphView(nextView);
                      void loadCodeGraph(activeProject.id, { view: nextView });
                    }}
                    onRefresh={(force) =>
                      void loadCodeGraph(activeProject.id, { refresh: force })
                    }
                    onOpenFile={(relPath) => void handleOpenFile(relPath)}
                    onAskImpact={(target) =>
                      injectIntoChat(
                        `Usa code_impact sobre "${target}" para analizar su blast radius y explicarme qué módulos o archivos se verían afectados si lo modifico.`
                      )
                    }
                    onClose={() => setCodeGraphOpen(false)}
                  />
                ) : codeGraphOpen ? (
                  <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" />
                    Indexando Grafo de Código…
                  </div>
                ) : activeDiff ? (
                  <>
                    <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#101520] flex items-center justify-between gap-2 shrink-0">
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-cyan-200 truncate flex items-center gap-1.5">
                          <GitCompareArrows className="w-3.5 h-3.5 text-[#ff8c1a] shrink-0" />
                          {activeDiff.path.split("/").pop()}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 truncate">
                          {activeDiff.path}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveDiff(null)}
                        className="p-1.5 rounded-md bg-[#171c28] text-slate-400 hover:text-white cursor-pointer"
                        title="Cerrar diff"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex-1 min-h-0">
                      <GitDiffViewer
                        diff={activeDiff}
                        stagingBusy={stagingBusy}
                        onToggleStage={() =>
                          void handleStageGitFile(
                            activeDiff.path,
                            activeDiff.staged ? "unstage" : "stage"
                          )
                        }
                        onOpenFile={() => void handleOpenFile(activeDiff.path)}
                      />
                    </div>
                  </>
                ) : (
                  previewFile && (
                    <>
                      <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#101520] flex items-center justify-between gap-2 shrink-0">
                        <div className="min-w-0">
                          <div className="text-xs font-mono font-semibold text-cyan-200 truncate flex items-center gap-1.5">
                            <span>{previewFile.name}</span>
                            {fileDraft !== previewFile.content && (
                              <span
                                className="w-2 h-2 rounded-full bg-[#ff8c1a] shrink-0"
                                title="Cambios sin guardar (Ctrl+S)"
                              />
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 truncate">
                            {previewFile.path} · {formatFileSize(previewFile.size)}
                            {previewFile.truncated ? " (solo lectura: >512 KB)" : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!previewFile.isBinary &&
                            !previewFile.truncated &&
                            fileDraft !== previewFile.content && (
                              <button
                                type="button"
                                disabled={savingFile}
                                onClick={() => void handleSaveOpenFile()}
                                className="px-2 py-1 rounded-md bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                title="Guardar cambios (Ctrl+S)"
                              >
                                {savingFile ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Save className="w-3 h-3" />
                                )}
                                Guardar
                              </button>
                            )}
                          {/\.(md|mdx|markdown)$/i.test(previewFile.name) && (
                            <button
                              type="button"
                              onClick={() => setPreviewAsMarkdown((v) => !v)}
                              className="px-2 py-1 rounded-md bg-[#171c28] hover:bg-[#222b3e] border border-[#252e40] text-[10px] text-slate-200 flex items-center gap-1 cursor-pointer"
                              title="Alternar entre Editor de código y Vista previa Markdown"
                            >
                              {previewAsMarkdown ? (
                                <>
                                  <Code2 className="w-3 h-3 text-[#ff8c1a]" />
                                  Editor
                                </>
                              ) : (
                                <>
                                  <Eye className="w-3 h-3 text-[#00c8ff]" />
                                  Vista
                                </>
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleOpenFile(previewFile.path)}
                            className="p-1.5 rounded-md bg-[#171c28] text-slate-400 hover:text-white cursor-pointer"
                            title="Recargar archivo desde disco"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => injectIntoChat(`@${previewFile.path}`)}
                            className="px-2 py-1 rounded-md bg-[#172133] hover:bg-[#ff8c1a] border border-cyan-700/50 hover:border-[#ff8c1a] text-[10px] font-medium text-cyan-200 hover:text-[#0b0d11] flex items-center gap-1 cursor-pointer"
                            title="Citar este archivo en el chat"
                          >
                            <AtSign className="w-3 h-3" />
                            Citar
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(previewFile.path);
                              setCopiedPath(true);
                              setTimeout(() => setCopiedPath(false), 1500);
                            }}
                            className="p-1.5 rounded-md bg-[#171c28] text-slate-400 hover:text-white cursor-pointer"
                            title="Copiar ruta relativa"
                          >
                            {copiedPath ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPreviewFile(null);
                              setFileSaveMsg(null);
                            }}
                            className="p-1.5 rounded-md bg-[#171c28] text-slate-400 hover:text-white cursor-pointer"
                            title="Cerrar editor"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {fileSaveMsg && (
                        <div
                          className={`px-3.5 py-1.5 text-[11px] border-b shrink-0 ${
                            fileSaveMsg.ok
                              ? "bg-emerald-950/40 border-emerald-800/50 text-emerald-300"
                              : "bg-red-950/50 border-red-800/60 text-red-200"
                          }`}
                        >
                          {fileSaveMsg.text}
                        </div>
                      )}

                      <div className="flex-1 min-h-0 overflow-hidden">
                        {previewFile.isBinary ? (
                          <div className="h-full flex items-center justify-center text-xs text-slate-500">
                            Archivo binario ({formatFileSize(previewFile.size)}) — sin vista previa de texto.
                          </div>
                        ) : previewAsMarkdown && /\.(md|mdx|markdown)$/i.test(previewFile.name) ? (
                          <div className="h-full overflow-auto p-4 text-sm text-slate-200">
                            <RichMarkdown>{fileDraft}</RichMarkdown>
                          </div>
                        ) : (
                          <CodeFileEditor
                            filePath={previewFile.path}
                            value={fileDraft}
                            readOnly={previewFile.truncated}
                            onChange={setFileDraft}
                            onSave={() => void handleSaveOpenFile()}
                          />
                        )}
                      </div>
                    </>
                  )
                )}
              </aside>
            </>
          )}
        </div>

        {projectModal}
      </div>
    );
  }

  // ============================================================================
  // LEVEL 1: PROJECTS HUB (Clean Full-Width Gallery)
  // ============================================================================
  return (
    <div className="h-full overflow-y-auto bg-[#0b0d11] p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#252e40] pb-4">
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold text-white flex items-center gap-2.5">
              <FolderKanban className="w-5 h-5 text-[#ff8c1a]" />
              Espacios de Proyectos
            </h1>
            <p className="text-xs text-slate-400">
              Cada proyecto tiene su propio espacio con sus hilos dedicados, explorador de carpetas y archivos, <code className="text-cyan-300">GLADOS.md</code> y estado Git en vivo.
            </p>
            <div className="flex items-center gap-2 pt-0.5 flex-wrap">
              <span className="text-[11px] text-slate-500">Workspace de proyectos:</span>
              <code className="px-2 py-0.5 rounded-md bg-[#11151e] border border-[#252e40] text-[11px] font-mono text-cyan-200 max-w-md truncate">
                {projectsBaseDir || "(sin configurar)"}
              </code>
              <button
                type="button"
                disabled={pickingWorkspaceRoot}
                onClick={() => void handleChangeProjectsWorkspace()}
                className="px-2 py-0.5 rounded-md bg-[#151c29] hover:bg-[#1d273a] border border-[#252e40] hover:border-[#00c8ff]/60 text-[11px] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer disabled:opacity-50"
                title="Cambiar la carpeta raíz donde se crean y clonan los proyectos por defecto"
              >
                {pickingWorkspaceRoot ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <FolderOpen className="w-3 h-3 text-[#00c8ff]" />
                )}
                Cambiar…
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshing}
              className="px-3 py-2 rounded-xl bg-[#151a25] hover:bg-[#1c2333] border border-[#252e40] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Actualizar
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="px-4 py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Nuevo proyecto
            </button>
          </div>
        </div>

        {notice && (
          <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-700/60 text-emerald-200 text-xs flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              {notice}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-emerald-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {error && !modalOpen && (
          <div className="p-3 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-red-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {projects.length === 0 ? (
          <div className="p-12 rounded-2xl bg-[#11151e] border border-[#252e40] text-center space-y-3">
            <FolderKanban className="w-10 h-10 text-[#ff8c1a] mx-auto opacity-80" />
            <h2 className="text-base font-semibold text-white">
              Crea tu primer espacio de proyecto
            </h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Elige una carpeta de tu ordenador para tener sus propios hilos de chat, árbol de archivos, contexto <code className="text-cyan-300">GLADOS.md</code> y checkpoints de Rewind aislados.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-2 px-4 py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Añadir proyecto
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {projects.map((project) => {
              const badge = TYPE_LABELS[project.type];
              const stack = project.stack;
              const threads = sessionCountByProject.get(project.id) ?? 0;

              return (
                <div
                  key={project.id}
                  onClick={() => {
                    setActiveProjectId(project.id);
                    onProjectRouteChange?.(
                      { projectId: project.id, tab: explorerTab },
                      "push"
                    );
                  }}
                  className="group p-5 rounded-2xl bg-[#11151e] border border-[#252e40] hover:border-[#ff8c1a]/70 hover:bg-[#141a26] transition flex flex-col justify-between gap-4 cursor-pointer"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-sm font-semibold text-white group-hover:text-[#ff8c1a] transition truncate">
                            {project.name}
                          </h2>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${badge.color}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate mt-1">
                          {project.rootPath}
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => openEditModal(project)}
                          className="p-1.5 rounded-lg bg-[#171c28] hover:bg-[#222b3e] border border-[#252e40] text-slate-400 hover:text-white cursor-pointer"
                          title="Editar configuración"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteProject(project)}
                          className="p-1.5 rounded-lg bg-[#171c28] hover:bg-red-950/60 border border-[#252e40] hover:border-red-600/60 text-slate-400 hover:text-red-300 cursor-pointer"
                          title="Quitar proyecto"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {project.description && (
                      <p className="text-xs text-slate-400 line-clamp-2">{project.description}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      {stack?.isGitRepo && stack.gitBranch && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 font-mono flex items-center gap-1">
                          <GitBranch className="w-3 h-3" />
                          {stack.gitBranch}
                        </span>
                      )}
                      {stack?.instructionsFile && (
                        <span className="px-2 py-0.5 rounded-full bg-[#152133] border border-cyan-700/60 text-cyan-200 font-mono flex items-center gap-1">
                          <FileCode2 className="w-3 h-3" />
                          {stack.instructionsFile}
                        </span>
                      )}
                      {stack?.languages.map((lang) => (
                        <span
                          key={lang}
                          className="px-2 py-0.5 rounded bg-[#161d2b] border border-[#252e40] text-slate-300 font-mono"
                        >
                          {lang}
                        </span>
                      ))}
                      {stack?.frameworks.slice(0, 3).map((fw) => (
                        <span
                          key={fw}
                          className="px-2 py-0.5 rounded bg-[#121c29] border border-cyan-900/60 text-cyan-200 font-mono"
                        >
                          {fw}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#1e2637] flex items-center justify-between text-xs">
                    <div className="flex items-center gap-3 text-[11px] text-slate-400">
                      <span className="flex items-center gap-1">
                        <MessageSquare className="w-3.5 h-3.5 text-[#00c8ff]" />
                        {threads} {threads === 1 ? "hilo" : "hilos"}
                      </span>
                      {project.defaultAgent && (
                        <span className="flex items-center gap-1">
                          <Bot className="w-3 h-3 text-[#ff8c1a]" />@{project.defaultAgent}
                        </span>
                      )}
                      {project.defaultModel && (
                        <span className="flex items-center gap-1 font-mono truncate max-w-28">
                          <Cpu className="w-3 h-3 text-cyan-400" />
                          {project.defaultModel.split("/").pop()}
                        </span>
                      )}
                    </div>

                    <span className="text-xs font-semibold text-[#ff8c1a] flex items-center gap-1 group-hover:translate-x-0.5 transition">
                      Entrar
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {projectModal}
    </div>
  );
}
