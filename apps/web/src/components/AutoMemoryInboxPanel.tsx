import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Brain,
  CheckCircle2,
  ExternalLink,
  GraduationCap,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  AutoMemoryStatus,
  MemoryProposal,
  MemoryProposalCategory,
  MemoryProposalStatus,
} from "@glados/shared";
import { api } from "../api.js";

const CATEGORY_LABELS: Record<MemoryProposalCategory, string> = {
  preference: "Preferencia",
  decision: "Decisión",
  correction: "Corrección",
  context: "Contexto",
  procedure: "Skill / Procedimiento",
};

interface AutoMemoryInboxPanelProps {
  onOpenVaultNote?: (notePath: string) => void;
  onPendingCountChange?: (count: number) => void;
}

export function AutoMemoryInboxPanel({
  onOpenVaultNote,
  onPendingCountChange,
}: AutoMemoryInboxPanelProps) {
  const [status, setStatus] = useState<AutoMemoryStatus | null>(null);
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  const [filterStatus, setFilterStatus] = useState<MemoryProposalStatus | "all">("pending");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Editable draft of currently selected proposal
  const [editTitle, setEditTitle] = useState("");
  const [editTargetPath, setEditTargetPath] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editContent, setEditContent] = useState("");

  // Quick /learn dialog state
  const [learnOpen, setLearnOpen] = useState(false);
  const [learnTopic, setLearnTopic] = useState("");
  const [learnSource, setLearnSource] = useState("");
  const [learning, setLearning] = useState(false);

  const [busy, setBusy] = useState(false);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hydrateDraft = useCallback((p: MemoryProposal) => {
    setEditTitle(p.title);
    setEditTargetPath(p.targetPath);
    setEditSummary(p.summary);
    setEditTags(p.tags.join(", "));
    setEditContent(p.content);
  }, []);

  const loadData = useCallback(
    async (statusFilter = filterStatus, selectAfter?: string | null) => {
      setLoading(true);
      try {
        const res = await api.listMemoryProposals({ status: statusFilter });
        setProposals(res.proposals);
        if (res.status) {
          setStatus(res.status);
          onPendingCountChange?.(res.status.pendingCount);
        }
        const target =
          selectAfter !== undefined ? selectAfter : selectedId ?? res.proposals[0]?.id ?? null;
        const found = target ? res.proposals.find((p) => p.id === target) : undefined;
        const next = found ?? res.proposals[0] ?? null;
        if (next) {
          setSelectedId(next.id);
          hydrateDraft(next);
        } else {
          setSelectedId(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [filterStatus, hydrateDraft, onPendingCountChange, selectedId]
  );

  useEffect(() => {
    void loadData(filterStatus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterStatus]);

  const activeProposal = useMemo(
    () => proposals.find((p) => p.id === selectedId) ?? null,
    [proposals, selectedId]
  );

  const handleToggleAutoApprove = async () => {
    if (!status) return;
    setTogglingAuto(true);
    setError(null);
    try {
      const next = !status.autoApprove;
      await api.updateConfig({ autoMemoryAutoApprove: next });
      await loadData(filterStatus, selectedId);
      setFeedback(
        next
          ? "Auto-aprobación activada: los recuerdos y skills `/learn` se escribirán directamente."
          : "Revisión manual (`write_approval`) activada: las propuestas esperarán tu aprobación aquí."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleApprove = async () => {
    if (!activeProposal) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const tags = editTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.approveMemoryProposal(activeProposal.id, {
        title: editTitle.trim(),
        targetPath: editTargetPath.trim(),
        summary: editSummary.trim(),
        content: editContent,
        tags,
      });
      setStatus(res.status);
      onPendingCountChange?.(res.status.pendingCount);
      setFeedback(
        activeProposal.kind === "skill"
          ? `✅ Skill "/${res.proposal.targetPath}" aprobada y lista en Skills.`
          : `✅ Recuerdo aprobado y guardado en ${res.appliedTarget} + indexado en _memory/MEMORY.md.`
      );
      await loadData(filterStatus, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!activeProposal) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.rejectMemoryProposal(activeProposal.id);
      setStatus(res.status);
      onPendingCountChange?.(res.status.pendingCount);
      setFeedback(`Propuesta "${activeProposal.title}" descartada.`);
      await loadData(filterStatus, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      const res = await api.deleteMemoryProposal(id);
      setStatus(res.status);
      onPendingCountChange?.(res.status.pendingCount);
      await loadData(filterStatus, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunLearn = async () => {
    if (!learnTopic.trim() && !learnSource.trim()) {
      setError("Indica un tema o una URL/archivo para cristalizar una Skill.");
      return;
    }
    setLearning(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.learnDistillSkill({
        topic: learnTopic.trim() || undefined,
        source: learnSource.trim() || undefined,
      });
      setLearnOpen(false);
      setLearnTopic("");
      setLearnSource("");
      setStatus(res.status);
      onPendingCountChange?.(res.status.pendingCount);
      setFilterStatus(res.autoApproved ? "approved" : "pending");
      await loadData(res.autoApproved ? "approved" : "pending", res.proposal.id);
      setFeedback(
        res.autoApproved
          ? `Skill "/${res.proposal.targetPath}" cristalizada y activada automáticamente.`
          : `Skill "/${res.proposal.targetPath}" cristalizada en la bandeja pendiente de revisión.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLearning(false);
    }
  };

  return (
    <div className="flex flex-1 min-h-0 h-full bg-[#0b0d11] overflow-hidden">
      {/* Left Column: Pending Review Inbox */}
      <aside className="w-84 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-3.5 border-b border-[#252e40] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <GraduationCap className="w-4 h-4 text-[#ff8c1a]" />
              <span className="text-xs font-bold uppercase tracking-wider text-white">
                Auto-Memory & /learn
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadData(filterStatus, selectedId)}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Recargar bandeja"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLearnOpen(true);
                  setError(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                title="Cristalizar una Skill reutilizable (/learn) desde un tema o URL"
              >
                <Plus className="w-3.5 h-3.5" />
                /learn
              </button>
            </div>
          </div>

          {/* Index & Auto-Approve strip */}
          {status && (
            <div className="p-2.5 rounded-xl bg-[#090c12] border border-[#20293b] space-y-2 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-300 font-mono truncate">
                  _memory/MEMORY.md ({status.memoryIndexEntries})
                </span>
                {onOpenVaultNote && (
                  <button
                    type="button"
                    onClick={() => onOpenVaultNote(status.memoryIndexPath)}
                    className="text-[10px] text-[#00c8ff] hover:underline flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    Abrir
                    <ExternalLink className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1a2232]">
                <span className="text-[10px] text-slate-400">
                  {status.autoApprove ? "Auto-aprobación ON" : "Revisión manual (write_approval)"}
                </span>
                <button
                  type="button"
                  disabled={togglingAuto}
                  onClick={() => void handleToggleAutoApprove()}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border cursor-pointer transition ${
                    status.autoApprove
                      ? "bg-emerald-950/60 border-emerald-600/60 text-emerald-200"
                      : "bg-[#151c29] border-[#252e40] text-slate-300 hover:border-[#ff8c1a]"
                  }`}
                >
                  {status.autoApprove ? "Auto" : "Manual"}
                </button>
              </div>
            </div>
          )}

          {/* Filter Tabs */}
          <div className="grid grid-cols-3 gap-1 bg-[#090b10] p-1 rounded-xl border border-[#252e40] text-[11px]">
            {(
              [
                { id: "pending", label: `Pendientes (${status?.pendingCount ?? 0})` },
                { id: "approved", label: `Aprobadas` },
                { id: "rejected", label: `Descartadas` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilterStatus(t.id)}
                className={`py-1 px-1.5 rounded-lg font-medium truncate cursor-pointer transition ${
                  filterStatus === t.id
                    ? "bg-[#1a2436] text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {proposals.length === 0 && !loading && (
            <div className="p-5 text-center text-xs text-slate-500 space-y-2">
              <p>
                {filterStatus === "pending"
                  ? "No hay propuestas pendientes de revisión."
                  : "Sin elementos en esta vista."}
              </p>
              <p className="text-[11px] text-slate-600">
                Usa <code className="text-cyan-300">/learn</code> en el chat o dile a GLaDOS tus preferencias/correcciones para que proponga recuerdos aquí.
              </p>
            </div>
          )}

          {proposals.map((p) => {
            const active = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelectedId(p.id);
                  hydrateDraft(p);
                  setFeedback(null);
                  setError(null);
                }}
                className={`w-full text-left p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
                  active
                    ? "bg-[#1a2232] border-[#ff8c1a]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase ${
                      p.kind === "skill"
                        ? "bg-purple-950/70 border border-purple-600/50 text-purple-200"
                        : "bg-cyan-950/70 border border-cyan-600/50 text-cyan-200"
                    }`}
                  >
                    {p.kind === "skill" ? "Skill /learn" : CATEGORY_LABELS[p.category]}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {new Date(p.createdAt).toLocaleDateString()}
                  </span>
                </div>
                <div className="text-xs font-semibold text-white truncate">{p.title}</div>
                <p className="text-[11px] text-slate-400 line-clamp-2">{p.summary}</p>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right Workspace: Proposal Review & Editor */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {(feedback || error) && (
          <div
            className={`px-5 py-2 text-xs border-b flex items-center gap-2 shrink-0 ${
              error
                ? "bg-red-950/60 border-red-700/60 text-red-200"
                : "bg-emerald-950/50 border-emerald-700/50 text-emerald-200"
            }`}
          >
            {error ? <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> : <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
            <span>{error || feedback}</span>
          </div>
        )}

        {!activeProposal ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-500 p-8 gap-3 text-center">
            <Brain className="w-10 h-10 text-slate-700" />
            <p className="text-sm text-slate-300 font-medium">Bandeja Auto-Memory & /learn</p>
            <p className="text-xs text-slate-500 max-w-md">
              Aquí aterrizan los recuerdos duraderos propuestos para <code className="text-cyan-300">_memory/MEMORY.md</code> y las skills cristalizadas con <code className="text-amber-300">/learn</code> antes de escribirse en tu Vault o Skills.
            </p>
          </div>
        ) : (
          <>
            <header className="px-5 py-3.5 border-b border-[#252e40] bg-[#0e121a] flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                {activeProposal.kind === "skill" ? (
                  <Sparkles className="w-4 h-4 text-purple-300 shrink-0" />
                ) : (
                  <BookOpen className="w-4 h-4 text-[#00c8ff] shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white truncate">
                    {activeProposal.kind === "skill"
                      ? `Skill: /${activeProposal.targetPath}`
                      : activeProposal.title}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 truncate">
                    Destino: {activeProposal.targetPath}
                    {activeProposal.sourceRef ? ` · Origen: ${activeProposal.sourceRef}` : ""}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {activeProposal.status === "pending" && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReject()}
                      className="px-3 py-1.5 rounded-lg bg-[#1d1317] hover:bg-red-950/70 border border-red-700/60 text-red-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Descartar
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApprove()}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-[#07110b] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5" />
                      )}
                      {activeProposal.kind === "skill"
                        ? "Aprobar y Guardar Skill"
                        : "Aprobar y Escribir en Vault"}
                    </button>
                  </>
                )}

                {activeProposal.status === "approved" &&
                  activeProposal.kind === "memory" &&
                  onOpenVaultNote && (
                    <button
                      type="button"
                      onClick={() => onOpenVaultNote(activeProposal.targetPath)}
                      className="px-3 py-1.5 rounded-lg bg-cyan-950/60 border border-[#00c8ff]/50 text-cyan-200 text-xs font-semibold cursor-pointer"
                    >
                      Abrir nota en Vault →
                    </button>
                  )}

                <button
                  type="button"
                  onClick={() => void handleDelete(activeProposal.id)}
                  className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-red-600/60 text-slate-400 hover:text-red-300 cursor-pointer"
                  title="Borrar del historial"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </header>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    {activeProposal.kind === "skill" ? "Nombre / Título" : "Título de la nota"}
                  </label>
                  <input
                    type="text"
                    value={editTitle}
                    disabled={activeProposal.status !== "pending"}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white disabled:opacity-65 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    {activeProposal.kind === "skill"
                      ? "Slug de la Skill (/<slug>)"
                      : "Ruta destino en el Vault (.md)"}
                  </label>
                  <input
                    type="text"
                    value={editTargetPath}
                    disabled={activeProposal.status !== "pending"}
                    onChange={(e) => setEditTargetPath(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-cyan-200 disabled:opacity-65 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    {activeProposal.kind === "skill"
                      ? "Descripción de activación (SKILL.md)"
                      : "Resumen de 1 línea para _memory/MEMORY.md"}
                  </label>
                  <input
                    type="text"
                    value={editSummary}
                    disabled={activeProposal.status !== "pending"}
                    onChange={(e) => setEditSummary(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white disabled:opacity-65 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    Etiquetas (separadas por coma)
                  </label>
                  <input
                    type="text"
                    value={editTags}
                    disabled={activeProposal.status !== "pending"}
                    onChange={(e) => setEditTags(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-200 disabled:opacity-65 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex-1 flex flex-col">
                <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                  Contenido Markdown {activeProposal.status === "pending" ? "(editable antes de aprobar)" : ""}
                </label>
                <textarea
                  rows={14}
                  value={editContent}
                  disabled={activeProposal.status !== "pending"}
                  onChange={(e) => setEditContent(e.target.value)}
                  spellCheck={false}
                  className="w-full p-3.5 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-slate-100 leading-relaxed disabled:opacity-75 focus:outline-none"
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Quick /learn Modal */}
      {learnOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[#252e40] bg-[#0e121a] shadow-[0_24px_80px_rgba(0,0,0,0.75)] overflow-hidden">
            <header className="px-5 py-3.5 border-b border-[#252e40] bg-[#0b0e15] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <GraduationCap className="w-4 h-4 text-[#ff8c1a]" />
                <h3 className="text-sm font-bold text-white">/learn · Cristalizar Skill</h3>
              </div>
              <button
                type="button"
                onClick={() => setLearnOpen(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-400">
                Destila un procedimiento o guía técnica (desde un tema o una URL de YouTube/web/doc vía OmniDoc) en una <code className="text-cyan-200">SKILL.md</code> reutilizable.
              </p>
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                  Tema / Nombre de la Skill
                </label>
                <input
                  type="text"
                  value={learnTopic}
                  onChange={(e) => setLearnTopic(e.target.value)}
                  placeholder="Ej: desplegar-docker-windows o buenas-practicas-sql"
                  className="w-full px-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                  Fuente opcional (URL YouTube / web / GitHub / archivo local)
                </label>
                <input
                  type="text"
                  value={learnSource}
                  onChange={(e) => setLearnSource(e.target.value)}
                  placeholder="https://… (opcional)"
                  className="w-full px-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                />
              </div>
            </div>
            <footer className="px-5 py-3 border-t border-[#252e40] bg-[#0b0e15] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLearnOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-[#161c28] text-xs text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={learning}
                onClick={() => void handleRunLearn()}
                className="px-4 py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {learning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GraduationCap className="w-3.5 h-3.5" />}
                Cristalizar Skill
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

