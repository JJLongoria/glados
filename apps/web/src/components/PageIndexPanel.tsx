import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FileUp,
  FolderTree,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  PageIndexDoc,
  PageIndexNodeDetail,
  PageIndexNodeSummary,
  PageIndexQueryResult,
  VaultNoteSummary,
} from "@glados/shared";
import { api } from "../api.js";
import { RichMarkdown } from "./RichMarkdown.js";

interface PageIndexPanelProps {
  vaultNotes: VaultNoteSummary[];
  onOpenVaultNote?: (notePath: string) => void;
  onDocCountChange?: (count: number) => void;
}

const ACCEPTED_FILES =
  ".pdf,.docx,.xlsx,.xls,.ods,.csv,.tsv,.pptx,.epub,.html,.htm,.md,.txt,.mp3,.wav,.ogg,.opus,.m4a,.mp4,.webm,.mov,.mkv";

export function PageIndexPanel({
  vaultNotes,
  onOpenVaultNote,
  onDocCountChange,
}: PageIndexPanelProps) {
  const [docs, setDocs] = useState<PageIndexDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<PageIndexDoc | null>(null);
  const [tree, setTree] = useState<PageIndexNodeSummary[]>([]);
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({});
  const [selectedNode, setSelectedNode] = useState<PageIndexNodeDetail | null>(null);
  const [loadingNode, setLoadingNode] = useState(false);
  const [nodeRenderMode, setNodeRenderMode] = useState<"rich" | "raw">("rich");
  const [copiedNode, setCopiedNode] = useState(false);

  // Query state
  const [queryText, setQueryText] = useState("");
  const [queryAllDocs, setQueryAllDocs] = useState(false);
  const [queryUseLlm, setQueryUseLlm] = useState(true);
  const [querying, setQuerying] = useState(false);
  const [queryResult, setQueryResult] = useState<PageIndexQueryResult | null>(null);
  const [showTrace, setShowTrace] = useState(false);
  const [exportingFinding, setExportingFinding] = useState(false);

  // Index modal state
  const [indexOpen, setIndexOpen] = useState(false);
  const [indexMode, setIndexMode] = useState<"file" | "url" | "vault">("file");
  const [indexFile, setIndexFile] = useState<File | null>(null);
  const [indexUrl, setIndexUrl] = useState("");
  const [indexVaultPath, setIndexVaultPath] = useState("");
  const [indexTitle, setIndexTitle] = useState("");
  const [indexSaveToVault, setIndexSaveToVault] = useState(false);
  const [indexUseLlmSummaries, setIndexUseLlmSummaries] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTree = useCallback(async (docId: string, selectFirstNode = true) => {
    try {
      const res = await api.getPageIndexTree(docId);
      setActiveDoc(res.doc);
      setTree(res.tree);
      const nextExp: Record<string, boolean> = {};
      for (const root of res.tree) {
        nextExp[root.nodeId] = true;
      }
      setExpandedNodes(nextExp);
      if (selectFirstNode && res.flatNodes[0]) {
        setLoadingNode(true);
        try {
          const nodeRes = await api.getPageIndexNode(docId, res.flatNodes[0].nodeId);
          setSelectedNode(nodeRes.node);
        } finally {
          setLoadingNode(false);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const loadDocs = useCallback(
    async (selectAfter?: string | null) => {
      setLoading(true);
      try {
        const res = await api.listPageIndexDocs();
        setDocs(res.docs);
        onDocCountChange?.(res.docs.length);
        const target =
          selectAfter !== undefined ? selectAfter : selectedDocId ?? res.docs[0]?.id ?? null;
        if (target && res.docs.some((d) => d.id === target)) {
          setSelectedDocId(target);
          await loadTree(target);
        } else if (res.docs[0]) {
          setSelectedDocId(res.docs[0].id);
          await loadTree(res.docs[0].id);
        } else {
          setSelectedDocId(null);
          setActiveDoc(null);
          setTree([]);
          setSelectedNode(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [loadTree, onDocCountChange, selectedDocId]
  );

  useEffect(() => {
    void loadDocs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openNode = async (docId: string, nodeId: string) => {
    setError(null);
    if (docId !== selectedDocId) {
      setSelectedDocId(docId);
      await loadTree(docId, false);
    }
    // Expand parent path
    const parts = nodeId.split(".");
    if (parts.length > 1) {
      const nextExp: Record<string, boolean> = {};
      for (let i = 1; i < parts.length; i++) {
        nextExp[parts.slice(0, i).join(".")] = true;
      }
      setExpandedNodes((prev) => ({ ...prev, ...nextExp }));
    }
    setLoadingNode(true);
    try {
      const res = await api.getPageIndexNode(docId, nodeId);
      setSelectedNode(res.node);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingNode(false);
    }
  };

  const handleIndexSubmit = async () => {
    setError(null);
    setFeedback(null);
    setIndexing(true);
    try {
      let res: { doc: PageIndexDoc };
      if (indexMode === "file") {
        if (!indexFile) throw new Error("Selecciona un archivo para indexar.");
        res = await api.indexPageIndexFile(indexFile, {
          title: indexTitle.trim() || undefined,
          saveToVault: indexSaveToVault,
          useLlmSummaries: indexUseLlmSummaries,
        });
      } else if (indexMode === "url") {
        if (!/^https?:\/\//i.test(indexUrl.trim())) {
          throw new Error("Introduce una URL http(s) válida.");
        }
        res = await api.indexPageIndexDoc({
          source: indexUrl.trim(),
          title: indexTitle.trim() || undefined,
          saveToVault: indexSaveToVault,
          useLlmSummaries: indexUseLlmSummaries,
        });
      } else {
        if (!indexVaultPath) throw new Error("Elige una nota del Vault.");
        res = await api.indexPageIndexDoc({
          vaultNotePath: indexVaultPath,
          title: indexTitle.trim() || undefined,
          useLlmSummaries: indexUseLlmSummaries,
        });
      }
      setIndexOpen(false);
      setIndexFile(null);
      setIndexUrl("");
      setIndexTitle("");
      await loadDocs(res.doc.id);
      setFeedback(
        `Indexado "${res.doc.title}" en árbol PageIndex (${res.doc.nodeCount} nodos, ${res.doc.pageCount} págs/secciones).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIndexing(false);
    }
  };

  const handleQuery = async () => {
    const q = queryText.trim();
    if (!q) return;
    setError(null);
    setQuerying(true);
    try {
      const res = await api.queryPageIndex({
        query: q,
        docId: queryAllDocs ? undefined : selectedDocId ?? undefined,
        maxNodes: 5,
        useLlm: queryUseLlm,
      });
      setQueryResult(res.result);
      // Automatically open first cited node
      const firstCit = res.result.citations[0];
      if (firstCit) {
        void openNode(firstCit.docId, firstCit.nodeId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuerying(false);
    }
  };

  const handleExportFindingToVault = async () => {
    if (!queryResult) return;
    setExportingFinding(true);
    setError(null);
    try {
      const slug = queryResult.query
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-zA-Z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "consulta";
      const notePath = `Inbox/PageIndex/${slug}-${Date.now().toString().slice(-4)}.md`;
      const citationsMd = queryResult.citations
        .map((c) => {
          const pages =
            c.pageStart !== null
              ? c.pageEnd && c.pageEnd !== c.pageStart
                ? `pág. ${c.pageStart}–${c.pageEnd}`
                : `pág. ${c.pageStart}`
              : "sección";
          return `- **[${c.nodeId} · ${pages}] ${c.title}** _(${c.docTitle})_\n  > ${c.quote}`;
        })
        .join("\n");
      const content = [
        "---",
        `title: "PageIndex: ${queryResult.query.replace(/"/g, '\\"')}"`,
        `tags: [pageindex, hallazgo]`,
        `created_at: "${new Date().toISOString()}"`,
        "---",
        "",
        `# Consulta: ${queryResult.query}`,
        "",
        queryResult.answer,
        "",
        "## Citas exactas",
        citationsMd || "_(Sin citas)_",
        "",
        "## Traza de navegación del árbol",
        queryResult.reasoningTrace,
      ].join("\n");
      await api.createVaultFolder("Inbox/PageIndex").catch(() => {});
      await api.writeVaultNote(notePath, content);
      setFeedback(`Hallazgo exportado al Vault → ${notePath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingFinding(false);
    }
  };

  const handleDeleteDoc = async (doc: PageIndexDoc) => {
    if (!window.confirm(`¿Eliminar "${doc.title}" del índice PageIndex?`)) return;
    setError(null);
    try {
      await api.deletePageIndexDoc(doc.id);
      setQueryResult(null);
      await loadDocs(selectedDocId === doc.id ? null : selectedDocId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const citedNodeIds = new Set(queryResult?.citations.map((c) => c.nodeId) ?? []);

  const renderTreeNode = (node: PageIndexNodeSummary, depth: number) => {
    const hasChildren = Boolean(node.children && node.children.length > 0);
    const expanded = expandedNodes[node.nodeId] ?? depth < 1;
    const isSelected = selectedNode?.docId === node.docId && selectedNode?.nodeId === node.nodeId;
    const isCited = citedNodeIds.has(node.nodeId);
    const pageBadge =
      node.pageStart !== null
        ? node.pageEnd && node.pageEnd !== node.pageStart
          ? `p.${node.pageStart}–${node.pageEnd}`
          : `p.${node.pageStart}`
        : null;

    return (
      <div key={node.nodeId}>
        <div
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={`group flex items-start gap-1.5 pr-2 py-1.5 rounded-lg border transition cursor-pointer ${
            isSelected
              ? "bg-[#1a2436] border-[#00c8ff]/70"
              : isCited
                ? "bg-amber-950/30 border-[#ff8c1a]/60"
                : "border-transparent hover:bg-[#131926]"
          }`}
          onClick={() => void openNode(node.docId, node.nodeId)}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpandedNodes((prev) => ({ ...prev, [node.nodeId]: !expanded }));
              }}
              className="mt-0.5 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              {expanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          ) : (
            <span className="w-3.5 shrink-0" />
          )}

          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-mono text-[#00c8ff] shrink-0">
                {node.nodeId}
              </span>
              <span className="text-xs font-medium text-slate-100 truncate">
                {node.title}
              </span>
              {pageBadge && (
                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#0c1018] border border-[#252e40] text-slate-400 shrink-0">
                  {pageBadge}
                </span>
              )}
              <span className="text-[9px] font-mono text-slate-500 ml-auto shrink-0">
                ~{node.tokenEstimate}t
              </span>
            </div>
            <p className="text-[10px] text-slate-400 line-clamp-2 leading-snug">
              {node.summary}
            </p>
          </div>
        </div>

        {hasChildren && expanded && (
          <div className="space-y-0.5">
            {node.children!.map((child) => renderTreeNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-1 min-h-0 h-full bg-[#0b0d11] overflow-hidden">
      {/* Left Column: Indexed Documents Library */}
      <aside className="w-72 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-3.5 border-b border-[#252e40] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <FolderTree className="w-4 h-4 text-[#00c8ff]" />
              <span className="text-xs font-bold uppercase tracking-wider text-white">
                PageIndex
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadDocs(selectedDocId)}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Recargar biblioteca"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIndexOpen(true);
                  setError(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Indexar
              </button>
            </div>
          </div>
          <p className="text-[10px] text-slate-400 leading-relaxed">
            RAG sin vectores por árbol jerárquico: navega documentos largos sin trocear tablas y con citas exactas por página.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {docs.length === 0 && !loading && (
            <div className="p-4 text-center text-xs text-slate-500 space-y-2">
              <p>Tu biblioteca PageIndex está vacía.</p>
              <button
                type="button"
                onClick={() => setIndexOpen(true)}
                className="px-3 py-1.5 rounded-lg bg-[#171c28] border border-[#00c8ff]/50 text-cyan-200 text-xs font-semibold cursor-pointer"
              >
                + Indexar primer documento
              </button>
            </div>
          )}

          {docs.map((doc) => {
            const active = doc.id === selectedDocId;
            return (
              <div
                key={doc.id}
                onClick={() => {
                  setSelectedDocId(doc.id);
                  setQueryResult(null);
                  void loadTree(doc.id);
                }}
                className={`p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
                  active
                    ? "bg-[#1a2232] border-[#00c8ff]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-semibold text-white line-clamp-2">
                    {doc.title}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteDoc(doc);
                    }}
                    className="p-1 text-slate-500 hover:text-red-400 shrink-0 cursor-pointer"
                    title="Eliminar del índice"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-950/70 border border-cyan-700/40 text-cyan-200 uppercase">
                    {doc.format}
                  </span>
                  <span className="text-slate-400">{doc.nodeCount} nodos</span>
                  {doc.pageCount > 0 && (
                    <span className="text-slate-400">{doc.pageCount} págs</span>
                  )}
                  <span className="text-slate-500 ml-auto">
                    ~{(doc.tokenEstimate / 1000).toFixed(1)}k tok
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Center + Right Workspace */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top Query Bar */}
        <div className="px-4 py-3 border-b border-[#252e40] bg-[#0c1018] space-y-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-60">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !querying) void handleQuery();
                }}
                placeholder={
                  queryAllDocs
                    ? "Consulta razonada en toda la biblioteca PageIndex…"
                    : activeDoc
                      ? `Pregunta sobre "${activeDoc.title}"…`
                      : "Indexa un documento para consultar su árbol…"
                }
                disabled={docs.length === 0}
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white placeholder-slate-500 focus:outline-none disabled:opacity-50"
              />
            </div>

            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={queryAllDocs}
                onChange={(e) => setQueryAllDocs(e.target.checked)}
                className="accent-[#00c8ff]"
              />
              Toda la biblioteca
            </label>

            <label
              className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer shrink-0"
              title="Usa el agente system-indexer para razonar sobre el árbol y redactar la respuesta (si falla o no hay modelo, usa razonamiento léxico instantáneo)"
            >
              <input
                type="checkbox"
                checked={queryUseLlm}
                onChange={(e) => setQueryUseLlm(e.target.checked)}
                className="accent-[#ff8c1a]"
              />
              Razonamiento IA
            </label>

            <button
              type="button"
              disabled={querying || !queryText.trim() || docs.length === 0}
              onClick={() => void handleQuery()}
              className="px-3.5 py-2 rounded-xl bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              {querying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              Consultar Árbol
            </button>
          </div>

          {(feedback || error) && (
            <div
              className={`px-3 py-1.5 rounded-lg text-xs flex items-center gap-2 ${
                error
                  ? "bg-red-950/60 border border-red-700/50 text-red-200"
                  : "bg-emerald-950/50 border border-emerald-700/50 text-emerald-200"
              }`}
            >
              {error && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
              <span>{error || feedback}</span>
            </div>
          )}

          {/* Grounded Query Result Card */}
          {queryResult && (
            <div className="p-3.5 rounded-xl border border-cyan-600/50 bg-[#0b1320] space-y-2.5 max-h-64 overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <Sparkles className="w-3.5 h-3.5 text-[#00c8ff]" />
                  <span className="font-semibold text-white">Respuesta fundamentada</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#142034] text-cyan-200">
                    {queryResult.mode === "llm" ? "Razonamiento IA" : "Árbol léxico"} ·{" "}
                    {queryResult.durationMs}ms
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowTrace((v) => !v)}
                    className="px-2 py-1 rounded-lg bg-[#121a29] border border-[#252e40] text-[10px] text-slate-300 hover:text-white cursor-pointer"
                  >
                    {showTrace ? "Ocultar traza" : "Ver traza del árbol"}
                  </button>
                  <button
                    type="button"
                    disabled={exportingFinding}
                    onClick={() => void handleExportFindingToVault()}
                    className="px-2.5 py-1 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[10px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3 h-3" />
                    Guardar en Vault
                  </button>
                  <button
                    type="button"
                    onClick={() => setQueryResult(null)}
                    className="p-1 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {showTrace && (
                <div className="p-2.5 rounded-lg bg-[#080d16] border border-[#1d293e] text-[11px] font-mono text-slate-300">
                  {queryResult.reasoningTrace}
                </div>
              )}

              <div className="text-xs">
                <RichMarkdown>{queryResult.answer}</RichMarkdown>
              </div>

              {queryResult.citations.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#1b2940]">
                  <span className="text-[10px] text-slate-400 mr-1">Citas:</span>
                  {queryResult.citations.map((cit, i) => {
                    const p =
                      cit.pageStart !== null
                        ? cit.pageEnd && cit.pageEnd !== cit.pageStart
                          ? `pág. ${cit.pageStart}–${cit.pageEnd}`
                          : `pág. ${cit.pageStart}`
                        : "sección";
                    return (
                      <button
                        key={`${cit.docId}:${cit.nodeId}:${i}`}
                        type="button"
                        onClick={() => void openNode(cit.docId, cit.nodeId)}
                        title={`${cit.docTitle} — ${cit.title}: ${cit.relevanceReason}`}
                        className="px-2 py-0.5 rounded-full bg-amber-950/60 border border-[#ff8c1a]/60 hover:border-[#ff8c1a] text-[10px] font-mono text-amber-200 cursor-pointer"
                      >
                        [{cit.nodeId} · {p}] {cit.title.slice(0, 28)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Split Tree + Exact Section Reader */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Hierarchical Tree Column */}
          <div className="w-96 shrink-0 border-r border-[#252e40] bg-[#0c1018] flex flex-col overflow-hidden">
            {activeDoc ? (
              <>
                <div className="px-3.5 py-2.5 border-b border-[#252e40] space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white truncate">{activeDoc.title}</span>
                    {activeDoc.vaultPath && onOpenVaultNote && (
                      <button
                        type="button"
                        onClick={() => onOpenVaultNote(activeDoc.vaultPath!)}
                        className="text-[10px] text-[#00c8ff] hover:underline shrink-0 cursor-pointer"
                      >
                        Abrir en Vault →
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-400 line-clamp-2">{activeDoc.summary}</p>
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                  {tree.map((root) => renderTreeNode(root, 0))}
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-slate-500 p-6 text-center gap-2">
                <FolderTree className="w-8 h-8 text-slate-700" />
                <p className="text-xs">Selecciona o indexa un documento para explorar su árbol jerárquico.</p>
              </div>
            )}
          </div>

          {/* Right Pane: Intact Node Content Viewer */}
          <div className="flex-1 min-w-0 flex flex-col bg-[#0b0d11] overflow-hidden">
            {loadingNode ? (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-400 gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#00c8ff]" />
                Cargando sección exacta…
              </div>
            ) : selectedNode ? (
              <>
                <div className="px-4 py-2.5 border-b border-[#252e40] bg-[#0e121a] flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-2 py-0.5 rounded bg-cyan-950/70 border border-[#00c8ff]/50 text-[11px] font-mono font-bold text-cyan-200 shrink-0">
                      {selectedNode.nodeId}
                    </span>
                    <span className="text-xs font-semibold text-white truncate">
                      {selectedNode.title}
                    </span>
                    {selectedNode.pageStart !== null && (
                      <span className="text-[10px] font-mono text-amber-300 shrink-0">
                        {selectedNode.pageEnd && selectedNode.pageEnd !== selectedNode.pageStart
                          ? `Páginas ${selectedNode.pageStart}–${selectedNode.pageEnd}`
                          : `Página ${selectedNode.pageStart}`}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-lg border border-[#252e40] bg-[#090b10] p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setNodeRenderMode("rich")}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          nodeRenderMode === "rich"
                            ? "bg-[#1a2232] text-white font-semibold"
                            : "text-slate-400"
                        }`}
                      >
                        Vista
                      </button>
                      <button
                        type="button"
                        onClick={() => setNodeRenderMode("raw")}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          nodeRenderMode === "raw"
                            ? "bg-[#1a2232] text-white font-semibold"
                            : "text-slate-400"
                        }`}
                      >
                        Raw MD
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(selectedNode.content || selectedNode.summary);
                        setCopiedNode(true);
                        setTimeout(() => setCopiedNode(false), 1400);
                      }}
                      className="px-2 py-1 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-[10px] text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedNode ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      {copiedNode ? "Copiado" : "Copiar"}
                    </button>
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-5">
                  {nodeRenderMode === "rich" ? (
                    <RichMarkdown>{selectedNode.content || `_${selectedNode.summary}_`}</RichMarkdown>
                  ) : (
                    <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {selectedNode.content || selectedNode.summary}
                    </pre>
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                Haz clic en cualquier nodo del árbol para leer su texto literal intacto.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Index Document Modal */}
      {indexOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl border border-[#252e40] bg-[#0e121a] shadow-[0_24px_80px_rgba(0,0,0,0.75)] overflow-hidden">
            <header className="px-5 py-3.5 border-b border-[#252e40] bg-[#0b0e15] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderTree className="w-4 h-4 text-[#00c8ff]" />
                <h3 className="text-sm font-bold text-white">Indexar en PageIndex</h3>
              </div>
              <button
                type="button"
                onClick={() => setIndexOpen(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="p-5 space-y-4">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: "file", label: "Archivo", icon: FileUp },
                    { id: "url", label: "URL / YouTube", icon: Globe },
                    { id: "vault", label: "Nota del Vault", icon: BookOpen },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setIndexMode(t.id)}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                        indexMode === t.id
                          ? "bg-[#1a2436] border-[#00c8ff] text-white"
                          : "bg-[#11151e] border-[#252e40] text-slate-400"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {indexMode === "file" && (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="p-5 rounded-xl border-2 border-dashed border-[#2a354a] hover:border-[#00c8ff] bg-[#090c12] text-center cursor-pointer space-y-1.5"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ACCEPTED_FILES}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) setIndexFile(f);
                      e.target.value = "";
                    }}
                  />
                  <FileText className="w-6 h-6 text-[#00c8ff] mx-auto" />
                  <div className="text-xs text-white font-medium">
                    {indexFile ? indexFile.name : "Haz clic para elegir PDF, DOCX, XLSX, PPTX, EPUB, Audio/Vídeo o MD"}
                  </div>
                </div>
              )}

              {indexMode === "url" && (
                <input
                  type="url"
                  value={indexUrl}
                  onChange={(e) => setIndexUrl(e.target.value)}
                  placeholder="https://… (YouTube, web, GitHub, Reddit, PDF remoto)"
                  className="w-full px-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                />
              )}

              {indexMode === "vault" && (
                <select
                  value={indexVaultPath}
                  onChange={(e) => setIndexVaultPath(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                >
                  <option value="">Selecciona una nota del Vault…</option>
                  {vaultNotes.map((n) => (
                    <option key={n.path} value={n.path}>
                      {n.path} — {n.title}
                    </option>
                  ))}
                </select>
              )}

              <input
                type="text"
                value={indexTitle}
                onChange={(e) => setIndexTitle(e.target.value)}
                placeholder="Título opcional (se detecta automáticamente si lo dejas vacío)"
                className="w-full px-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
              />

              <div className="space-y-2 text-xs text-slate-300">
                {indexMode !== "vault" && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={indexSaveToVault}
                      onChange={(e) => setIndexSaveToVault(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Guardar también el Markdown convertido en el Vault (`Inbox/OmniDoc`)
                  </label>
                )}
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={indexUseLlmSummaries}
                    onChange={(e) => setIndexUseLlmSummaries(e.target.checked)}
                    className="accent-[#ff8c1a]"
                  />
                  Enriquecer resúmenes de cada nodo con IA (`system-indexer`) — más lento, máxima precisión
                </label>
              </div>
            </div>

            <footer className="px-5 py-3 border-t border-[#252e40] bg-[#0b0e15] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIndexOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-[#161c28] text-xs text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={indexing}
                onClick={() => void handleIndexSubmit()}
                className="px-4 py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {indexing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderTree className="w-3.5 h-3.5" />}
                Construir Árbol PageIndex
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
