import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Brain,
  ChevronDown,
  ChevronRight,
  Columns2,
  FilePlus,
  FileText,
  FileUp,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GraduationCap,
  Link2,
  Loader2,
  Moon,
  Network,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type {
  MemoryConsolidationStatus,
  VaultGraph,
  VaultGraphNode,
  VaultNote,
  VaultNoteSummary,
  VaultSearchResult,
  VaultSemanticStatus,
} from "@glados/shared";
import { api } from "../api.js";
import { VaultGraphCanvas } from "../components/VaultGraphCanvas.js";
import { OmniDocImportModal } from "../components/OmniDocImportModal.js";
import { PageIndexPanel } from "../components/PageIndexPanel.js";
import { AutoMemoryInboxPanel } from "../components/AutoMemoryInboxPanel.js";

type ViewMode = "editor" | "graph" | "split" | "library" | "memory";

interface VaultViewProps {
  externalNoteRequest?: { path: string; nonce: number } | null;
  externalViewMode?: { mode: ViewMode; nonce: number } | null;
  triggerConsolidateNonce?: number;
  onRouteChange?: (
    info: { notePath?: string; viewMode?: ViewMode },
    mode: "push" | "replace"
  ) => void;
}

interface TreeFolderNode {
  name: string;
  path: string;
  children: TreeFolderNode[];
  notes: VaultNoteSummary[];
}

function buildVaultTree(folders: string[], notes: VaultNoteSummary[]): {
  rootFolders: TreeFolderNode[];
  rootNotes: VaultNoteSummary[];
} {
  const folderMap = new Map<string, TreeFolderNode>();

  const ensureFolder = (folderPath: string): TreeFolderNode => {
    const clean = folderPath.replace(/^\/+|\/+$/g, "");
    const existing = folderMap.get(clean);
    if (existing) return existing;

    const parts = clean.split("/");
    const name = parts[parts.length - 1]!;
    const node: TreeFolderNode = { name, path: clean, children: [], notes: [] };
    folderMap.set(clean, node);

    if (parts.length > 1) {
      const parentPath = parts.slice(0, -1).join("/");
      const parent = ensureFolder(parentPath);
      if (!parent.children.some((c) => c.path === clean)) {
        parent.children.push(node);
      }
    }
    return node;
  };

  for (const f of folders) {
    if (f.trim()) ensureFolder(f);
  }

  const rootNotes: VaultNoteSummary[] = [];
  for (const note of notes) {
    const slashIdx = note.path.lastIndexOf("/");
    if (slashIdx === -1) {
      rootNotes.push(note);
    } else {
      const folderPath = note.path.slice(0, slashIdx);
      ensureFolder(folderPath).notes.push(note);
    }
  }

  const sortTree = (node: TreeFolderNode) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    node.notes.sort((a, b) => a.title.localeCompare(b.title));
    for (const child of node.children) sortTree(child);
  };

  const rootFolders = [...folderMap.values()]
    .filter((n) => !n.path.includes("/"))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const rf of rootFolders) sortTree(rf);
  rootNotes.sort((a, b) => a.path.localeCompare(b.path));

  return { rootFolders, rootNotes };
}

function countFolderNotes(node: TreeFolderNode): number {
  return node.notes.length + node.children.reduce((acc, c) => acc + countFolderNotes(c), 0);
}

export function VaultView({
  externalNoteRequest,
  externalViewMode,
  triggerConsolidateNonce,
  onRouteChange,
}: VaultViewProps = {}) {
  const [vaultPath, setVaultPath] = useState("");
  const [notes, setNotes] = useState<VaultNoteSummary[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [graph, setGraph] = useState<VaultGraph>({ nodes: [], edges: [], folders: [] });
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [includeTagEdges, setIncludeTagEdges] = useState(false);
  const [includePhantoms, setIncludePhantoms] = useState(true);

  const [consolidation, setConsolidation] = useState<MemoryConsolidationStatus | null>(null);
  const [consolidating, setConsolidating] = useState(false);
  const [togglingNightly, setTogglingNightly] = useState(false);
  const [showConsolidationReport, setShowConsolidationReport] = useState(false);
  const [semanticStatus, setSemanticStatus] = useState<VaultSemanticStatus | null>(null);
  const [indexingSemantic, setIndexingSemantic] = useState(false);

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    Knowledge: true,
    Daily: true,
    Lessons: true,
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<VaultSearchResult[] | null>(null);
  const [selectedNote, setSelectedNote] = useState<VaultNote | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create Note / Create Folder / Move Note inline panels
  const [creatingNote, setCreatingNote] = useState(false);
  const [newNotePath, setNewNotePath] = useState("");
  const [omniDocOpen, setOmniDocOpen] = useState(false);
  const [omniDocDroppedFile, setOmniDocDroppedFile] = useState<File | null>(null);
  const [vaultDragOver, setVaultDragOver] = useState(false);
  const [pageIndexCount, setPageIndexCount] = useState(0);
  const [pendingMemoryCount, setPendingMemoryCount] = useState(0);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderPath, setNewFolderPath] = useState("");
  const [movingNote, setMovingNote] = useState(false);
  const [moveTargetPath, setMoveTargetPath] = useState("");

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    setErrorMsg(null);
    setTimeout(() => setStatusMsg(null), 2600);
  };

  const refreshGraph = useCallback(
    async (opts?: { tags?: boolean; phantoms?: boolean }) => {
      const res = await api.getVaultGraph({
        tags: opts?.tags ?? includeTagEdges,
        phantoms: opts?.phantoms ?? includePhantoms,
      });
      setGraph(res.graph);
    },
    [includePhantoms, includeTagEdges]
  );

  const openNote = useCallback(
    async (notePath: string, pushHistory = false) => {
      try {
        const res = await api.readVaultNote(notePath);
        setSelectedNote(res.note);
        setDraftContent(res.note.content);
        setDirty(false);
        setMovingNote(false);
        setErrorMsg(null);
        onRouteChange?.({ notePath: res.note.path }, pushHistory ? "push" : "replace");
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [onRouteChange]
  );

  const loadVault = useCallback(
    async (selectPath?: string) => {
      try {
        const [notesRes, graphRes, pidxRes, autoMemRes] = await Promise.all([
          api.listVaultNotes(),
          api.getVaultGraph({ tags: includeTagEdges, phantoms: includePhantoms }),
          api.listPageIndexDocs().catch(() => ({ docs: [] })),
          api.getAutoMemoryStatus().catch(() => ({ status: null })),
        ]);
        setVaultPath(notesRes.vaultPath);
        setNotes(notesRes.notes);
        setFolders(notesRes.folders);
        setGraph(graphRes.graph);
        setPageIndexCount(pidxRes.docs.length);
        if (autoMemRes.status) setPendingMemoryCount(autoMemRes.status.pendingCount);

        if (selectPath) {
          await openNote(selectPath);
        } else if (!selectedNote && notesRes.notes.length > 0) {
          await openNote(notesRes.notes[0]!.path);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [includePhantoms, includeTagEdges, openNote, selectedNote]
  );

  const loadConsolidationStatus = useCallback(async () => {
    try {
      const [cRes, sRes] = await Promise.all([
        api.getConsolidationStatus(),
        api.getVaultSemanticStatus().catch(() => null),
      ]);
      setConsolidation(cRes.status);
      if (sRes) setSemanticStatus(sRes.status);
    } catch {
      // ignore
    }
  }, []);

  const handleIndexSemantic = async () => {
    if (indexingSemantic) return;
    setIndexingSemantic(true);
    setErrorMsg(null);
    try {
      const res = await api.indexVaultSemantic(false);
      setSemanticStatus(res.status);
      flashStatus(
        res.embedded > 0
          ? `Índice semántico actualizado: ${res.embedded} nota(s) vectorizadas (${res.status.indexedNotes}/${res.status.totalNotes}).`
          : `Índice semántico al día (${res.status.indexedNotes}/${res.status.totalNotes} notas).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIndexingSemantic(false);
    }
  };

  const handleConsolidateNow = useCallback(
    async (force = false) => {
      if (consolidating) return;
      setConsolidating(true);
      setErrorMsg(null);
      try {
        const res = await api.runMemoryConsolidation({ force });
        setConsolidation(res.status);
        setShowConsolidationReport(true);
        if (res.skipped) {
          flashStatus("Sin conversaciones nuevas desde la última consolidación.");
        } else {
          flashStatus(
            `Cerebro consolidado: ${res.notesTouched.length} nota(s) actualizadas de ${res.messagesAnalyzed} mensajes.`
          );
          await loadVault(res.notesTouched[0]);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setConsolidating(false);
      }
    },
    [consolidating, loadVault]
  );

  const handleToggleNightly = async () => {
    if (!consolidation || togglingNightly) return;
    setTogglingNightly(true);
    try {
      const res = await api.setNightlyConsolidation(!consolidation.nightlyEnabled);
      setConsolidation(res.status);
      flashStatus(
        res.status.nightlyEnabled
          ? "Consolidación nocturna activada (cada día a las 23:30)."
          : "Consolidación nocturna pausada."
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingNightly(false);
    }
  };

  useEffect(() => {
    void loadConsolidationStatus();
  }, [loadConsolidationStatus]);

  useEffect(() => {
    if (externalNoteRequest?.path) {
      void openNote(externalNoteRequest.path);
    }
  }, [externalNoteRequest, openNote]);

  useEffect(() => {
    if (externalViewMode?.mode) {
      setViewMode(externalViewMode.mode);
    }
  }, [externalViewMode]);

  useEffect(() => {
    if (triggerConsolidateNonce && triggerConsolidateNonce > 0) {
      void handleConsolidateNow(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggerConsolidateNonce]);

  useEffect(() => {
    void loadVault(externalNoteRequest?.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void refreshGraph();
  }, [includeTagEdges, includePhantoms, refreshGraph]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(() => {
      void api.searchVault(q).then((r) => setSearchResults(r.results));
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const tree = useMemo(() => buildVaultTree(folders, notes), [folders, notes]);

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderPath]: !(prev[folderPath] ?? true) }));
  };

  const handleSave = async () => {
    if (!selectedNote) return;
    try {
      const res = await api.writeVaultNote(selectedNote.path, draftContent);
      setSelectedNote(res.note);
      setDirty(false);
      flashStatus("Nota guardada e indexada en el grafo");
      await loadVault(res.note.path);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const createNoteAtPath = async (rawPath: string) => {
    const cleaned = rawPath.trim().replace(/^\/+/, "");
    if (!cleaned) return;
    const target = cleaned.endsWith(".md") ? cleaned : `${cleaned}.md`;
    const title = target.split("/").pop()?.replace(/\.md$/, "") ?? "Nueva Nota";
    const folder = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
    const tagHint = folder ? folder.split("/")[0]!.toLowerCase() : "knowledge";
    const initial = `---\ntitle: ${title}\ntags: [${tagHint}]\n---\n\n# ${title}\n\n`;
    try {
      const res = await api.writeVaultNote(target, initial);
      setNewNotePath("");
      setCreatingNote(false);
      if (folder) {
        setExpandedFolders((prev) => ({ ...prev, [folder]: true }));
      }
      await loadVault(res.note.path);
      flashStatus(`Nota "${res.note.path}" creada`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateFolder = async () => {
    const cleaned = newFolderPath.trim();
    if (!cleaned) return;
    try {
      const res = await api.createVaultFolder(cleaned);
      setNewFolderPath("");
      setCreatingFolder(false);
      setExpandedFolders((prev) => ({ ...prev, [res.folder]: true }));
      await loadVault();
      flashStatus(`Carpeta "${res.folder}" creada`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMoveNote = async () => {
    if (!selectedNote || !moveTargetPath.trim()) return;
    try {
      const res = await api.moveVaultNote(selectedNote.path, moveTargetPath.trim());
      setMovingNote(false);
      setMoveTargetPath("");
      await loadVault(res.note.path);
      flashStatus(`Movida a "${res.note.path}"`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async () => {
    if (!selectedNote) return;
    if (!window.confirm(`¿Eliminar permanentemente "${selectedNote.path}"?`)) return;
    try {
      await api.deleteVaultNote(selectedNote.path);
      setSelectedNote(null);
      setDraftContent("");
      setDirty(false);
      await loadVault();
      flashStatus("Nota eliminada");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleReindex = async () => {
    const res = await api.reindexVault();
    await loadVault();
    flashStatus(`Cerebro reindexado (${res.count} notas)`);
  };

  const handleSelectGraphNode = useCallback(
    (node: VaultGraphNode) => {
      if (node.phantom) {
        if (window.confirm(`La nota "${node.path}" aún no existe. ¿Quieres crearla ahora?`)) {
          void createNoteAtPath(node.path);
        }
        return;
      }
      void openNote(node.path);
      if (viewMode === "graph") {
        setViewMode("split");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openNote, viewMode]
  );

  const openOrCreateWikilink = async (target: string) => {
    const normalized = target.toLowerCase().replace(/\.md$/i, "");
    const match = notes.find((n) => {
      const full = n.path.toLowerCase().replace(/\.md$/i, "");
      const base = full.split("/").pop();
      return full === normalized || base === normalized;
    });
    if (match) {
      await openNote(match.path);
      return;
    }
    if (window.confirm(`No existe "${target}". ¿Crear la nota "${target}.md"?`)) {
      await createNoteAtPath(target);
    }
  };

  const renderFolderBranch = (folder: TreeFolderNode, depth = 0) => {
    const isExpanded = expandedFolders[folder.path] ?? true;
    const totalCount = countFolderNotes(folder);

    return (
      <div key={folder.path}>
        <div
          className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg hover:bg-[#151a25] text-xs text-slate-300 cursor-pointer"
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          onClick={() => toggleFolder(folder.path)}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {isExpanded ? (
              <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" />
            ) : (
              <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" />
            )}
            {isExpanded ? (
              <FolderOpen className="w-3.5 h-3.5 text-[#ff8c1a] shrink-0" />
            ) : (
              <Folder className="w-3.5 h-3.5 text-[#ff8c1a]/80 shrink-0" />
            )}
            <span className="truncate font-medium">{folder.name}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[10px] font-mono text-slate-500">{totalCount}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setCreatingFolder(false);
                setCreatingNote(true);
                setNewNotePath(`${folder.path}/`);
              }}
              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[#252e40] text-slate-400 hover:text-cyan-300 cursor-pointer"
              title={`Nueva nota dentro de ${folder.path}`}
            >
              <FilePlus className="w-3 h-3" />
            </button>
          </div>
        </div>

        {isExpanded && (
          <div>
            {folder.children.map((child) => renderFolderBranch(child, depth + 1))}
            {folder.notes.map((note) => {
              const active = selectedNote?.path === note.path;
              return (
                <button
                  key={note.path}
                  type="button"
                  onClick={() => void openNote(note.path, true)}
                  style={{ paddingLeft: `${24 + depth * 12}px` }}
                  className={`w-full text-left pr-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 transition cursor-pointer ${
                    active
                      ? "bg-[#1a2232] border border-[#ff8c1a]/60 text-white"
                      : "text-slate-400 hover:text-slate-200 hover:bg-[#141925] border border-transparent"
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="truncate">{note.title}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 bg-[#0b0d11]">
      {/* Left Sidebar: Folder Tree + FTS5 Search + OmniDoc Dropzone */}
      {viewMode !== "library" && viewMode !== "memory" && (
      <aside
        onDragOver={(e) => {
          e.preventDefault();
          setVaultDragOver(true);
        }}
        onDragLeave={() => setVaultDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setVaultDragOver(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) {
            setOmniDocDroppedFile(dropped);
            setOmniDocOpen(true);
          }
        }}
        className={`w-76 shrink-0 border-r bg-[#0e121a] flex flex-col transition ${
          vaultDragOver ? "border-[#00c8ff] ring-1 ring-inset ring-[#00c8ff]/60" : "border-[#252e40]"
        }`}
      >
        <div className="p-3 border-b border-[#252e40] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Cerebro / Vault
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setOmniDocDroppedFile(null);
                  setOmniDocOpen(true);
                }}
                className="p-1.5 rounded-md bg-cyan-950/60 border border-[#00c8ff]/50 hover:border-[#00c8ff] text-cyan-200 cursor-pointer"
                title="Importar documento o URL con OmniDoc (PDF, Word, Excel, PPTX, EPUB, YouTube, Redes, Audio/Vídeo)"
              >
                <FileUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingNote(false);
                  setCreatingFolder((v) => !v);
                }}
                className="p-1.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Nueva carpeta / subcarpeta (ej. Empresa/Clientes)"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingFolder(false);
                  setCreatingNote((v) => !v);
                }}
                className="p-1.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#ff8c1a] text-slate-300 cursor-pointer"
                title="Nueva nota Markdown"
              >
                <FilePlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleReindex()}
                className="p-1.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Reindexar FTS5 y grafo"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                semanticStatus?.indexedNotes
                  ? "Buscar por texto o significado (Híbrida)…"
                  : "Buscar en el cerebro (FTS5)…"
              }
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white placeholder-slate-500 focus:outline-none"
            />
          </div>

          {creatingFolder && (
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newFolderPath}
                onChange={(e) => setNewFolderPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreateFolder();
                }}
                placeholder="Empresa/Clientes"
                className="flex-1 px-2.5 py-1.5 rounded-md bg-[#090b10] border border-[#00c8ff]/60 text-xs text-white font-mono focus:outline-none"
                autoFocus
              />
              <button
                type="button"
                onClick={() => void handleCreateFolder()}
                className="px-2.5 py-1.5 rounded-md bg-[#00c8ff] text-[#0b0d11] text-xs font-semibold cursor-pointer"
              >
                Crear
              </button>
            </div>
          )}

          {creatingNote && (
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newNotePath}
                onChange={(e) => setNewNotePath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void createNoteAtPath(newNotePath);
                }}
                placeholder="Proyectos/GLaDOS.md"
                className="flex-1 px-2.5 py-1.5 rounded-md bg-[#090b10] border border-[#ff8c1a]/60 text-xs text-white font-mono focus:outline-none"
                autoFocus
              />
              <button
                type="button"
                onClick={() => void createNoteAtPath(newNotePath)}
                className="px-2.5 py-1.5 rounded-md bg-[#ff8c1a] text-[#0b0d11] text-xs font-semibold cursor-pointer"
              >
                Crear
              </button>
            </div>
          )}

          <div className="text-[10px] font-mono text-slate-500 truncate" title={vaultPath}>
            {vaultPath}
          </div>
        </div>

        {/* Folder Tree or FTS5 Results */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {searchResults ? (
            <>
              <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-[#00c8ff]">
                Resultados ({searchResults.length})
              </div>
              {searchResults.map((hit) => (
                <button
                  key={hit.path}
                  type="button"
                  onClick={() => void openNote(hit.path, true)}
                  className={`w-full text-left p-2.5 rounded-lg border transition cursor-pointer ${
                    selectedNote?.path === hit.path
                      ? "bg-[#1a2232] border-[#ff8c1a]/60"
                      : "bg-[#121621] border-transparent hover:border-[#252e40]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-white truncate">{hit.title}</div>
                    {hit.matchMode && (
                      <span
                        className={`text-[9px] px-1.5 py-0.5 rounded font-mono shrink-0 border ${
                          hit.matchMode === "hybrid"
                            ? "bg-emerald-950/60 border-emerald-700/60 text-emerald-300"
                            : hit.matchMode === "semantic"
                              ? "bg-purple-950/60 border-purple-700/60 text-purple-200"
                              : "bg-cyan-950/50 border-cyan-800/60 text-cyan-300"
                        }`}
                      >
                        {hit.matchMode === "hybrid"
                          ? "Híbrida"
                          : hit.matchMode === "semantic"
                            ? "Semántica"
                            : "FTS5"}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 truncate">{hit.path}</div>
                  <div className="text-[11px] text-slate-400 mt-1 line-clamp-2">{hit.snippet}</div>
                </button>
              ))}
              {searchResults.length === 0 && (
                <div className="text-xs text-slate-500 text-center py-6">Sin resultados.</div>
              )}
            </>
          ) : (
            <>
              {/* Root Notes (SOUL.md, USER.md, etc.) */}
              {tree.rootNotes.map((note) => {
                const active = selectedNote?.path === note.path;
                return (
                  <button
                    key={note.path}
                    type="button"
                    onClick={() => void openNote(note.path)}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 transition cursor-pointer ${
                      active
                        ? "bg-[#1a2232] border border-[#ff8c1a]/60 text-white"
                        : "text-slate-300 hover:bg-[#141925] border border-transparent"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
                      <span className="truncate font-medium">{note.title}</span>
                    </span>
                    <span className="text-[9px] font-mono text-slate-500 shrink-0">{note.path}</span>
                  </button>
                );
              })}

              {tree.rootNotes.length > 0 && tree.rootFolders.length > 0 && (
                <div className="my-1.5 border-t border-[#1d2433]" />
              )}

              {/* Hierarchical Folders */}
              {tree.rootFolders.map((folder) => renderFolderBranch(folder, 0))}
            </>
          )}
        </div>
      </aside>
      )}

      {/* Main Content Area: Top View Switcher + Editor / Graph / Split / Library */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Global Vault Top Bar */}
        <header className="px-4 py-2.5 border-b border-[#252e40] bg-[#0e121a] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1 bg-[#090b10] p-1 rounded-xl border border-[#252e40]">
            <button
              type="button"
              onClick={() => {
                setViewMode("editor");
                onRouteChange?.({ viewMode: "editor" }, "push");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                viewMode === "editor"
                  ? "bg-[#1a2232] text-[#ff8c1a]"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Editor
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("split");
                onRouteChange?.({ viewMode: "split" }, "push");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                viewMode === "split"
                  ? "bg-[#1a2232] text-[#00c8ff]"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Dividido
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("graph");
                onRouteChange?.({ viewMode: "graph" }, "push");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                viewMode === "graph"
                  ? "bg-[#1a2232] text-[#00c8ff]"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              Cerebro (Grafo)
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("library");
                onRouteChange?.({ viewMode: "library" }, "push");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                viewMode === "library"
                  ? "bg-[#1a2232] text-[#ff8c1a]"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FolderTree className="w-3.5 h-3.5" />
              Biblioteca (PageIndex)
              {pageIndexCount > 0 && (
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-[#ff8c1a]/20 text-[#ff9c38]">
                  {pageIndexCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("memory");
                onRouteChange?.({ viewMode: "memory" }, "push");
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                viewMode === "memory"
                  ? "bg-[#1a2232] text-[#ff8c1a]"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <GraduationCap className="w-3.5 h-3.5" />
              Auto-Memory
              {pendingMemoryCount > 0 && (
                <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-[#ff8c1a] text-[#0b0d11]">
                  {pendingMemoryCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs min-w-0">
            {errorMsg && <span className="text-red-300 truncate max-w-60">{errorMsg}</span>}
            {statusMsg && <span className="text-emerald-400 truncate max-w-60">{statusMsg}</span>}

            {semanticStatus && semanticStatus.enabled && (
              <button
                type="button"
                disabled={indexingSemantic}
                onClick={() => void handleIndexSemantic()}
                title={`Búsqueda por significado con IA local (${semanticStatus.model}) · ${semanticStatus.indexedNotes} de ${semanticStatus.totalNotes} notas indexadas. Haz clic para indexar o actualizar.`}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition cursor-pointer shrink-0 disabled:opacity-60 ${
                  semanticStatus.indexedNotes >= semanticStatus.totalNotes &&
                  semanticStatus.totalNotes > 0
                    ? "bg-purple-950/50 border-purple-600/50 text-purple-200 hover:bg-purple-900/50"
                    : "bg-[#151a25] border-[#252e40] text-slate-300 hover:border-purple-500/60 hover:text-purple-200"
                }`}
              >
                {indexingSemantic ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-300" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-purple-300" />
                )}
                <span>
                  {indexingSemantic
                    ? "Indexando búsqueda IA…"
                    : semanticStatus.indexedNotes === 0
                      ? `Activar búsqueda IA (0/${semanticStatus.totalNotes})`
                      : semanticStatus.indexedNotes >= semanticStatus.totalNotes
                        ? `Búsqueda IA lista (${semanticStatus.indexedNotes}/${semanticStatus.totalNotes})`
                        : `Actualizar búsqueda IA (${semanticStatus.indexedNotes}/${semanticStatus.totalNotes})`}
                </span>
              </button>
            )}

            {consolidation && (
              <button
                type="button"
                disabled={togglingNightly}
                onClick={() => void handleToggleNightly()}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition cursor-pointer shrink-0 ${
                  consolidation.nightlyEnabled
                    ? "bg-indigo-950/60 border-indigo-500/60 text-indigo-200"
                    : "bg-[#151a25] border-[#252e40] text-slate-400 hover:text-slate-200"
                }`}
                title="Consolidación automática cada noche a las 23:30 (Rutina Cron)"
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Auto 23:30</span>
              </button>
            )}

            <button
              type="button"
              disabled={consolidating}
              onClick={() => void handleConsolidateNow(false)}
              className="px-3 py-1.5 rounded-lg bg-[#171c28] hover:bg-[#1f2738] border border-[#00c8ff]/60 text-cyan-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              title="Analiza conversaciones recientes y destila conocimiento en el Vault con [[wikilinks]]"
            >
              {consolidating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff8c1a]" />
              ) : (
                <Brain className="w-3.5 h-3.5 text-[#00c8ff]" />
              )}
              <span>{consolidating ? "Consolidando…" : "Consolidar memoria"}</span>
              {consolidation && consolidation.pendingMessages > 0 && !consolidating && (
                <span className="px-1.5 py-0.2 rounded-full bg-[#ff8c1a] text-[#0b0d11] text-[10px] font-bold">
                  {consolidation.pendingMessages}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Optional Living Brain Consolidation Summary Banner */}
        {showConsolidationReport && consolidation?.lastSummary && (
          <div className="px-4 py-2.5 border-b border-[#252e40] bg-[#101824] flex items-start justify-between gap-3 text-xs shrink-0">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 text-cyan-200 font-semibold">
                <Brain className="w-3.5 h-3.5 shrink-0" />
                <span>Última consolidación ({consolidation.messagesAnalyzed} mensajes)</span>
                {consolidation.notesTouched.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {consolidation.notesTouched.slice(0, 5).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void openNote(p)}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#182436] border border-[#00c8ff]/40 text-cyan-200 hover:border-[#ff8c1a] cursor-pointer"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="text-[11px] text-slate-300 whitespace-pre-line line-clamp-3">
                {consolidation.lastSummary}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowConsolidationReport(false)}
              className="text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Main Workspace Split */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {viewMode === "library" && (
            <PageIndexPanel
              vaultNotes={notes}
              onDocCountChange={setPageIndexCount}
              onOpenVaultNote={(notePath) => {
                setViewMode("editor");
                onRouteChange?.({ viewMode: "editor", notePath }, "push");
                void openNote(notePath, false);
              }}
            />
          )}

          {viewMode === "memory" && (
            <AutoMemoryInboxPanel
              onPendingCountChange={setPendingMemoryCount}
              onOpenVaultNote={(notePath) => {
                setViewMode("editor");
                onRouteChange?.({ viewMode: "editor", notePath }, "push");
                void loadVault(notePath);
              }}
            />
          )}

          {/* Graph Pane */}
          {(viewMode === "graph" || viewMode === "split") && (
            <div
              className={`${
                viewMode === "split" ? "w-1/2 border-r border-[#252e40]" : "flex-1"
              } min-w-0 h-full`}
            >
              <VaultGraphCanvas
                graph={graph}
                activeNotePath={selectedNote?.path ?? null}
                includeTagEdges={includeTagEdges}
                includePhantoms={includePhantoms}
                onToggleTagEdges={() => setIncludeTagEdges((v) => !v)}
                onTogglePhantoms={() => setIncludePhantoms((v) => !v)}
                onSelectNode={handleSelectGraphNode}
              />
            </div>
          )}

          {/* Editor Pane */}
          {(viewMode === "editor" || viewMode === "split") && (
            <div className="flex-1 flex flex-col min-w-0 min-h-0">
              {selectedNote ? (
                <>
                  <div className="px-4 py-2.5 border-b border-[#252e40] bg-[#10141d] flex items-center justify-between gap-2 shrink-0">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-white truncate">
                        {selectedNote.title}
                      </h3>
                      <p className="text-[11px] font-mono text-slate-400 truncate">
                        {selectedNote.path}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setMovingNote((v) => !v);
                          setMoveTargetPath(selectedNote.path);
                        }}
                        className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                        title="Mover o renombrar nota a otra carpeta"
                      >
                        <FolderInput className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={!dirty}
                        onClick={() => void handleSave()}
                        className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        Guardar
                      </button>

                      {selectedNote.path !== "SOUL.md" && selectedNote.path !== "USER.md" && (
                        <button
                          type="button"
                          onClick={() => void handleDelete()}
                          className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-red-500 text-slate-400 hover:text-red-400 cursor-pointer"
                          title="Eliminar nota"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {movingNote && (
                    <div className="px-4 py-2 border-b border-[#252e40] bg-[#141a26] flex items-center gap-2 text-xs">
                      <span className="text-slate-400 shrink-0">Mover a:</span>
                      <input
                        type="text"
                        value={moveTargetPath}
                        onChange={(e) => setMoveTargetPath(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void handleMoveNote();
                        }}
                        className="flex-1 px-2.5 py-1 rounded-md bg-[#090b10] border border-[#00c8ff]/60 font-mono text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleMoveNote()}
                        className="px-2.5 py-1 rounded-md bg-[#00c8ff] text-[#0b0d11] font-semibold cursor-pointer"
                      >
                        Mover
                      </button>
                      <button
                        type="button"
                        onClick={() => setMovingNote(false)}
                        className="px-2 py-1 rounded-md bg-[#171c28] text-slate-300 cursor-pointer"
                      >
                        Cancelar
                      </button>
                    </div>
                  )}

                  {/* Metadata & Neural Links Bar */}
                  <div className="px-4 py-2 border-b border-[#1d2433] bg-[#0c0f16] flex flex-wrap items-center gap-3 text-[11px] shrink-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Tag className="w-3 h-3 text-slate-500" />
                      {selectedNote.tags.length > 0 ? (
                        selectedNote.tags.map((t) => (
                          <span
                            key={t}
                            className="px-1.5 py-0.5 rounded bg-[#151a25] border border-[#252e40] text-cyan-300 font-mono text-[10px]"
                          >
                            #{t}
                          </span>
                        ))
                      ) : (
                        <span className="text-slate-500">sin tags</span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Link2 className="w-3 h-3 text-[#ff8c1a]" />
                      <span className="text-slate-500">Salientes:</span>
                      {selectedNote.links.length > 0 ? (
                        selectedNote.links.map((l) => (
                          <button
                            key={l}
                            type="button"
                            onClick={() => void openOrCreateWikilink(l)}
                            className="px-1.5 py-0.5 rounded bg-amber-950/40 border border-amber-700/40 text-amber-200 hover:border-[#ff8c1a] font-mono text-[10px] cursor-pointer"
                          >
                            [[{l}]]
                          </button>
                        ))
                      ) : (
                        <span className="text-slate-600">ninguno</span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-slate-500">Entrantes:</span>
                      {selectedNote.backlinks.length > 0 ? (
                        selectedNote.backlinks.map((b) => (
                          <button
                            key={b}
                            type="button"
                            onClick={() => void openNote(b)}
                            className="px-1.5 py-0.5 rounded bg-cyan-950/40 border border-cyan-700/40 text-cyan-200 hover:border-[#00c8ff] font-mono text-[10px] cursor-pointer"
                          >
                            {b}
                          </button>
                        ))
                      ) : (
                        <span className="text-slate-600">ninguno</span>
                      )}
                    </div>
                  </div>

                  {/* Markdown Editor */}
                  <textarea
                    value={draftContent}
                    onChange={(e) => {
                      setDraftContent(e.target.value);
                      setDirty(true);
                    }}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                        e.preventDefault();
                        void handleSave();
                      }
                    }}
                    spellCheck={false}
                    className="flex-1 w-full p-5 bg-[#0b0d11] text-sm font-mono text-slate-200 leading-relaxed resize-none focus:outline-none"
                    placeholder="Escribe en Markdown y conecta ideas con [[NombreDeNota]] o [[Carpeta/Nota]]…"
                  />
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center text-sm text-slate-500">
                  Selecciona una nota o haz clic en un nodo del cerebro.
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <OmniDocImportModal
        open={omniDocOpen}
        folders={folders}
        initialFile={omniDocDroppedFile}
        onClose={() => {
          setOmniDocOpen(false);
          setOmniDocDroppedFile(null);
        }}
        onSavedToVault={(notePath) => {
          const parts = notePath.split("/");
          if (parts.length > 1) {
            const nextExpanded: Record<string, boolean> = {};
            for (let i = 1; i < parts.length; i++) {
              nextExpanded[parts.slice(0, i).join("/")] = true;
            }
            setExpandedFolders((prev) => ({ ...prev, ...nextExpanded }));
          }
          void loadVault(notePath);
          flashStatus(`Importado con OmniDoc → ${notePath}`);
        }}
      />
    </div>
  );
}
