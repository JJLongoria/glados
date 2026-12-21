import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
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
  Folder,
  FolderKanban,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import type {
  AgentDefinition,
  ChatSession,
  GladosConfig,
  ProjectDefinition,
  ProjectFilePreview,
  ProjectGitSummary,
  ProjectStandardsSnapshot,
  ProjectTreeEntry,
  ProjectType,
  PublicProviderStatus,
  ServerWsMessage,
} from "@glados/shared";
import { api } from "../api.js";
import { ChatView } from "./ChatView.js";
import { RichMarkdown } from "../components/RichMarkdown.js";

interface ProjectsViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  agents: AgentDefinition[];
  projects: ProjectDefinition[];
  onRefreshProjects: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
  sendWs: (payload: unknown) => void;
  subscribeWs: (handler: (msg: ServerWsMessage) => void) => () => void;
  wsConnected: boolean;
  externalOpenProject?: { id: string; nonce: number } | null;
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
  sendWs,
  subscribeWs,
  wsConnected,
  externalOpenProject,
}: ProjectsViewProps) {
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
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

  // Active Project Workspace Explorer state
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [explorerTab, setExplorerTab] = useState<"files" | "instructions" | "git" | "standards">("files");
  const [treeCache, setTreeCache] = useState<Record<string, ProjectTreeEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [fileFilter, setFileFilter] = useState("");
  const [previewFile, setPreviewFile] = useState<ProjectFilePreview | null>(null);
  const [previewAsMarkdown, setPreviewAsMarkdown] = useState(true);
  const [loadingFile, setLoadingFile] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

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

  // Honor external request to open a specific project (e.g. clicking project badge in Console)
  useEffect(() => {
    if (externalOpenProject?.id) {
      setActiveProjectId(externalOpenProject.id);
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
    setFileFilter("");
    setInstrSavedMsg(null);
    setStandardsMsg(null);
    void loadDir(activeProject.id, "");
    void loadInstructions(activeProject.id);
    void loadGit(activeProject.id);
    void loadStandards(activeProject.id);
  }, [activeProject?.id, loadDir, loadInstructions, loadGit, loadStandards]);

  const toggleDir = async (dirPath: string) => {
    if (!activeProject) return;
    const willOpen = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: willOpen }));
    if (willOpen && !treeCache[dirPath]) {
      await loadDir(activeProject.id, dirPath);
    }
  };

  const handleOpenFile = async (relPath: string) => {
    if (!activeProject) return;
    setLoadingFile(true);
    try {
      const res = await api.readProjectFile(activeProject.id, relPath);
      setPreviewFile(res.file);
      setPreviewAsMarkdown(/\.(md|mdx|markdown)$/i.test(res.file.name));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFile(false);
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

    if (filtered.length === 0 && depth === 0) {
      return (
        <div className="px-3 py-4 text-[11px] text-slate-500 text-center">
          {loadingDirs[""] ? "Leyendo estructura…" : "Carpeta vacía"}
        </div>
      );
    }

    return filtered.map((entry) => {
      const isDir = entry.kind === "dir";
      const isOpen = Boolean(expandedDirs[entry.path]);
      const isSelected = previewFile?.path === entry.path;

      return (
        <div key={entry.path}>
          <div
            onClick={() => {
              if (isDir) {
                void toggleDir(entry.path);
              } else {
                void handleOpenFile(entry.path);
              }
            }}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`group flex items-center justify-between gap-1.5 pr-2 py-1 rounded-md text-xs cursor-pointer transition ${
              isSelected
                ? "bg-[#1b2436] text-cyan-200 border border-cyan-700/50"
                : "text-slate-300 hover:bg-[#151c29] border border-transparent"
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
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
              <span className="truncate font-mono text-[11px]">{entry.name}</span>
            </div>

            {!isDir && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  injectIntoChat(`@${entry.path}`);
                }}
                title={`Citar @${entry.path} en el chat`}
                className="opacity-0 group-hover:opacity-100 px-1 py-0.5 rounded bg-[#0c1018] hover:bg-[#ff8c1a] text-slate-400 hover:text-[#0b0d11] transition cursor-pointer shrink-0"
              >
                <AtSign className="w-3 h-3" />
              </button>
            )}
          </div>

          {isDir && isOpen && renderTreeEntries(entry.path, depth + 1)}
        </div>
      );
    });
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
              onClick={() => setActiveProjectId(null)}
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

        {/* Workspace Split Body: Project Explorer | Scoped Chat (with Threads) | Optional File Viewer */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Project Explorer Rail */}
          {explorerOpen && (
            <aside className="w-72 shrink-0 border-r border-[#252e40] bg-[#0c1017] flex flex-col min-h-0">
              {/* Explorer Mode Tabs */}
              <div className="p-2 border-b border-[#252e40] grid grid-cols-4 gap-1 bg-[#0a0d14]">
                {(
                  [
                    { id: "files", label: "Archivos", icon: Folder },
                    { id: "instructions", label: "Contexto", icon: FileCode2 },
                    { id: "git", label: "Git", icon: GitBranch },
                    { id: "standards", label: "Estándar", icon: ShieldCheck },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = explorerTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setExplorerTab(t.id);
                        if (t.id === "standards" && activeProject) {
                          void loadStandards(activeProject.id);
                        }
                      }}
                      className={`py-1.5 px-1.5 rounded-lg text-[10px] font-medium flex items-center justify-center gap-1 transition cursor-pointer ${
                        active
                          ? "bg-[#1a2232] text-[#ff8c1a] border border-[#ff8c1a]/40"
                          : "text-slate-400 hover:text-slate-200 hover:bg-[#131823] border border-transparent"
                      }`}
                    >
                      <Icon className="w-3 h-3 shrink-0" />
                      <span className="truncate">{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Tab 1: Interactive Folder & File Tree */}
              {explorerTab === "files" && (
                <div className="flex-1 flex flex-col min-h-0">
                  <div className="p-2 border-b border-[#1c2333]">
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
                  </div>
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {renderTreeEntries("", 0)}
                  </div>
                  <div className="px-3 py-2 border-t border-[#1c2333] text-[10px] text-slate-500">
                    Clic en archivo para previsualizar · <code className="text-slate-300">@</code> para citarlo en el chat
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

              {/* Tab 3: Live Git Status & Recent Commits */}
              {explorerTab === "git" && (
                <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
                  {gitLoading ? (
                    <div className="py-8 flex items-center justify-center text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin mr-2" /> Inspeccionando Git…
                    </div>
                  ) : !gitSummary?.isGitRepo ? (
                    <div className="p-4 rounded-xl bg-[#11151e] border border-[#252e40] text-slate-400 text-center space-y-1">
                      <GitBranch className="w-5 h-5 mx-auto text-slate-500" />
                      <p>Esta carpeta no es un repositorio Git.</p>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-emerald-300 flex items-center gap-1.5">
                          <GitBranch className="w-3.5 h-3.5" />
                          {gitSummary.branch ?? "HEAD"}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            injectIntoChat(
                              "Revisa git_status y git_diff de este proyecto y hazme un resumen de los cambios pendientes."
                            )
                          }
                          className="text-[10px] px-2 py-1 rounded-md bg-[#162030] hover:bg-[#1d2c42] border border-cyan-700/50 text-cyan-200 cursor-pointer"
                        >
                          Revisar diff con GLaDOS
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Cambios locales ({gitSummary.changes.length})
                        </div>
                        {gitSummary.changes.length === 0 ? (
                          <div className="text-[11px] text-slate-500 italic">
                            Árbol de trabajo limpio.
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {gitSummary.changes.map((ch) => (
                              <button
                                key={`${ch.status}:${ch.path}`}
                                type="button"
                                onClick={() => void handleOpenFile(ch.path)}
                                className="w-full px-2 py-1 rounded-md bg-[#11151e] hover:bg-[#182030] border border-[#1f283a] flex items-center gap-2 text-left font-mono text-[11px] cursor-pointer"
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
                            ))}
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

          {/* Center: Project-Scoped Chat (with its own Threads sidebar) */}
          <div className="flex-1 min-w-0 h-full overflow-hidden">
            <ChatView
              key={activeProject.id}
              config={config}
              providers={providers}
              agents={agents}
              projects={projects}
              projectScope={activeProject}
              onRefreshConfig={onRefreshConfig}
              sendWs={sendWs}
              subscribeWs={subscribeWs}
              wsConnected={wsConnected}
              externalInjectText={injectTextReq}
              onCanvasOpenChange={(open) => {
                if (open) setPreviewFile(null);
              }}
            />
          </div>

          {/* Right Split Drawer: File Preview */}
          {(previewFile || loadingFile) && (
            <aside className="w-[420px] xl:w-[500px] shrink-0 border-l border-[#252e40] bg-[#0b0e15] flex flex-col min-h-0">
              {loadingFile ? (
                <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" />
                  Abriendo archivo…
                </div>
              ) : (
                previewFile && (
                  <>
                    <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#101520] flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-cyan-200 truncate">
                          {previewFile.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 truncate">
                          {previewFile.path} · {formatFileSize(previewFile.size)}
                          {previewFile.truncated ? " (truncado a 200 KB)" : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {/\.(md|mdx|markdown)$/i.test(previewFile.name) && (
                          <button
                            type="button"
                            onClick={() => setPreviewAsMarkdown((v) => !v)}
                            className="px-2 py-1 rounded-md bg-[#171c28] hover:bg-[#222b3e] border border-[#252e40] text-[10px] text-slate-200 flex items-center gap-1 cursor-pointer"
                            title="Alternar entre Markdown renderizado y código fuente"
                          >
                            {previewAsMarkdown ? (
                              <>
                                <Code2 className="w-3 h-3 text-[#ff8c1a]" />
                                Código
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
                          onClick={() => setPreviewFile(null)}
                          className="p-1.5 rounded-md bg-[#171c28] text-slate-400 hover:text-white cursor-pointer"
                          title="Cerrar visor"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 overflow-auto p-3">
                      {previewFile.isBinary ? (
                        <div className="h-full flex items-center justify-center text-xs text-slate-500">
                          Archivo binario ({formatFileSize(previewFile.size)}) — sin vista previa de texto.
                        </div>
                      ) : previewAsMarkdown && /\.(md|mdx|markdown)$/i.test(previewFile.name) ? (
                        <div className="p-2 text-sm text-slate-200">
                          <RichMarkdown>{previewFile.content}</RichMarkdown>
                        </div>
                      ) : (
                        <pre className="text-[11px] font-mono text-slate-300 whitespace-pre leading-relaxed">
                          {previewFile.content}
                        </pre>
                      )}
                    </div>
                  </>
                )
              )}
            </aside>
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
                  onClick={() => setActiveProjectId(project.id)}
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
