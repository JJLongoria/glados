import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Circle,
  ClipboardList,
  Copy,
  Edit3,
  Eye,
  History,
  Loader2,
  MessageSquarePlus,
  Play,
  Send,
  SkipForward,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type { PlanStatus, PlanStep, PlanStepStatus, PlanVersion, SessionPlan } from "@glados/shared";
import { api } from "../api.js";
import { RichMarkdown } from "./RichMarkdown.js";

interface PlanCanvasProps {
  plan: SessionPlan;
  versions: PlanVersion[];
  planMode: boolean;
  isStreaming: boolean;
  widthPx: number;
  onClose: () => void;
  onPlanChange: (plan: SessionPlan, versions?: PlanVersion[]) => void;
  onSubmitCommentsForRefinement: (promptText: string) => void;
  onApproveAndExecute: () => Promise<void>;
}

const PLAN_STATUS_META: Record<PlanStatus, { label: string; cls: string }> = {
  draft: {
    label: "Borrador",
    cls: "bg-slate-800/80 border-slate-600/60 text-slate-200",
  },
  review: {
    label: "En revisión",
    cls: "bg-violet-950/70 border-violet-500/60 text-violet-200",
  },
  approved: {
    label: "Aprobado",
    cls: "bg-cyan-950/70 border-cyan-500/60 text-cyan-200",
  },
  executing: {
    label: "Ejecutando",
    cls: "bg-amber-950/70 border-[#ff8c1a]/70 text-amber-200",
  },
  completed: {
    label: "Completado",
    cls: "bg-emerald-950/70 border-emerald-500/60 text-emerald-200",
  },
};

function StepStatusIcon({ status }: { status: PlanStepStatus }) {
  switch (status) {
    case "done":
      return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    case "in_progress":
      return <Loader2 className="w-4 h-4 text-[#ff8c1a] animate-spin shrink-0" />;
    case "failed":
      return <XCircle className="w-4 h-4 text-red-400 shrink-0" />;
    case "skipped":
      return <SkipForward className="w-4 h-4 text-slate-500 shrink-0" />;
    default:
      return <Circle className="w-4 h-4 text-slate-500 shrink-0" />;
  }
}

export function PlanCanvas({
  plan,
  versions,
  planMode,
  isStreaming,
  widthPx,
  onClose,
  onPlanChange,
  onSubmitCommentsForRefinement,
  onApproveAndExecute,
}: PlanCanvasProps) {
  const [viewMode, setViewMode] = useState<"review" | "edit">("review");
  const [viewingVersion, setViewingVersion] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  // Manual edit draft
  const [draftTitle, setDraftTitle] = useState(plan.title);
  const [draftSummary, setDraftSummary] = useState(plan.summary);
  const [draftContent, setDraftContent] = useState(plan.content);
  const [savingEdit, setSavingEdit] = useState(false);

  // Inline commenting (either from text selection in Markdown or clicking a step)
  const [selectedQuote, setSelectedQuote] = useState<string | null>(null);
  const [commentComposer, setCommentComposer] = useState<{
    stepId?: string | null;
    stepTitle?: string;
    quotedText: string;
  } | null>(null);
  const [commentText, setCommentText] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [stepBusyId, setStepBusyId] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const docRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraftTitle(plan.title);
    setDraftSummary(plan.summary);
    setDraftContent(plan.content);
    setViewingVersion(null);
  }, [plan.id, plan.version, plan.title, plan.summary, plan.content]);

  const activeVersionData = useMemo(() => {
    if (viewingVersion === null || viewingVersion === plan.version) {
      return {
        version: plan.version,
        title: plan.title,
        summary: plan.summary,
        content: plan.content,
        steps: plan.steps,
        isLatest: true,
      };
    }
    const found = versions.find((v) => v.version === viewingVersion);
    if (!found) {
      return {
        version: plan.version,
        title: plan.title,
        summary: plan.summary,
        content: plan.content,
        steps: plan.steps,
        isLatest: true,
      };
    }
    return {
      version: found.version,
      title: found.title,
      summary: found.summary,
      content: found.content,
      steps: found.steps,
      isLatest: false,
    };
  }, [plan, versions, viewingVersion]);

  const openComments = useMemo(
    () => plan.comments.filter((c) => !c.resolved),
    [plan.comments]
  );

  const doneCount = useMemo(
    () => activeVersionData.steps.filter((s) => s.status === "done").length,
    [activeVersionData.steps]
  );
  const totalSteps = activeVersionData.steps.length;
  const progressPct = totalSteps > 0 ? Math.round((doneCount / totalSteps) * 100) : 0;

  const handleDocumentMouseUp = () => {
    if (viewMode !== "review" || !activeVersionData.isLatest) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      setSelectedQuote(null);
      return;
    }
    const text = sel.toString().trim().replace(/\s+/g, " ");
    if (text.length < 3) {
      setSelectedQuote(null);
      return;
    }
    const anchorNode = sel.anchorNode;
    if (docRef.current && anchorNode && docRef.current.contains(anchorNode)) {
      setSelectedQuote(text.slice(0, 260));
    } else {
      setSelectedQuote(null);
    }
  };

  const handleToggleStep = async (step: PlanStep) => {
    if (!activeVersionData.isLatest || stepBusyId) return;
    const nextStatus: PlanStepStatus =
      step.status === "done"
        ? "pending"
        : step.status === "pending"
          ? "in_progress"
          : "done";
    setStepBusyId(step.id);
    setError(null);
    try {
      const res = await api.updatePlanStep(plan.id, step.id, { status: nextStatus });
      onPlanChange(res.plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStepBusyId(null);
    }
  };

  const handleAddComment = async () => {
    if (!commentComposer || !commentText.trim() || commentBusy) return;
    setCommentBusy(true);
    setError(null);
    try {
      const res = await api.addPlanComment(plan.id, {
        stepId: commentComposer.stepId ?? null,
        quotedText: commentComposer.quotedText,
        comment: commentText.trim(),
      });
      onPlanChange(res.plan);
      setCommentComposer(null);
      setCommentText("");
      setSelectedQuote(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommentBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    setError(null);
    try {
      const res = await api.deletePlanComment(plan.id, commentId);
      onPlanChange(res.plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveManualEdit = async () => {
    if (savingEdit || !draftTitle.trim() || !draftContent.trim()) return;
    setSavingEdit(true);
    setError(null);
    try {
      const res = await api.updatePlan(plan.id, {
        title: draftTitle.trim(),
        summary: draftSummary.trim(),
        content: draftContent,
        note: "Editado manualmente por el usuario",
      });
      onPlanChange(res.plan, res.versions);
      setViewMode("review");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSendComments = () => {
    if (openComments.length === 0 || isStreaming) return;
    const lines = [
      `He añadido ${openComments.length} comentario(s) de revisión sobre el plan "${plan.title}" (v${plan.version}):`,
      "",
      ...openComments.map((c, idx) => {
        const step = c.stepId ? plan.steps.find((s) => s.id === c.stepId) : null;
        const target = step
          ? `Paso "${step.title}" (${step.id})`
          : c.quotedText
            ? `Fragmento "${c.quotedText}"`
            : "Comentario general";
        return `${idx + 1}. **${target}**: ${c.comment}`;
      }),
      "",
      "Por favor, actualiza el plan con `plan_update` (marcando `resolveComments: true`) incorporando todos estos ajustes. Sigue en Modo Plan sin ejecutar cambios todavía hasta mi aprobación.",
    ];
    onSubmitCommentsForRefinement(lines.join("\n"));
  };

  const handleApproveClick = async () => {
    if (approving || isStreaming) return;
    setApproving(true);
    setError(null);
    try {
      await onApproveAndExecute();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApproving(false);
    }
  };

  const handleCopy = () => {
    const checklistMd = activeVersionData.steps
      .map(
        (s) =>
          `- [${s.status === "done" ? "x" : " "}] ${s.title}${s.description ? ` — ${s.description}` : ""}`
      )
      .join("\n");
    const full = `# ${activeVersionData.title}\n\n${
      activeVersionData.summary ? `${activeVersionData.summary}\n\n` : ""
    }${checklistMd ? `## Checklist\n${checklistMd}\n\n` : ""}${activeVersionData.content}`;
    void navigator.clipboard.writeText(full).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const statusMeta = PLAN_STATUS_META[plan.status] ?? PLAN_STATUS_META.review;
  const isEditableDraftDirty =
    draftTitle !== plan.title || draftSummary !== plan.summary || draftContent !== plan.content;

  return (
    <aside
      style={{ width: `${widthPx}px` }}
      className="shrink-0 bg-[#0c1017] border-l border-[#252e40] flex flex-col min-h-0"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#252e40] bg-[#0e121a] space-y-2 shrink-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <ClipboardList className="w-4 h-4 text-violet-400 shrink-0" />
              <h3 className="text-sm font-semibold text-white truncate">
                {activeVersionData.title}
              </h3>
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${statusMeta.cls}`}
              >
                {statusMeta.label}
              </span>
              {planMode && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-950/60 border border-amber-600/60 text-amber-200 font-mono">
                  Solo lectura
                </span>
              )}
            </div>
            {activeVersionData.summary && (
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">
                {activeVersionData.summary}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Cerrar panel de plan"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1a2232] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-toolbar: View/Edit, Version picker, Copy */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#090b10] border border-[#222b3e] text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode("review")}
              className={`px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer transition ${
                viewMode === "review"
                  ? "bg-[#1a2335] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Eye className="w-3 h-3 text-violet-300" />
              Revisión
            </button>
            <button
              type="button"
              onClick={() => {
                setViewingVersion(null);
                setViewMode("edit");
              }}
              className={`px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer transition ${
                viewMode === "edit"
                  ? "bg-[#1a2335] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Edit3 className="w-3 h-3 text-cyan-300" />
              Editar
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {versions.length > 1 && (
              <div className="flex items-center gap-1 text-[11px]">
                <History className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={viewingVersion ?? plan.version}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setViewingVersion(v === plan.version ? null : v);
                    setViewMode("review");
                  }}
                  className="px-1.5 py-0.5 rounded bg-[#090b10] border border-[#252e40] font-mono text-[11px] text-slate-200 focus:outline-none focus:border-violet-400"
                >
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      v{v.version} {v.version === plan.version ? "(actual)" : ""} ·{" "}
                      {v.author === "user" ? "tú" : "GLaDOS"}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={handleCopy}
              title="Copiar plan completo en Markdown"
              className="px-2 py-1 rounded-lg bg-[#151c29] hover:bg-[#1d2739] border border-[#252e40] text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {copied ? "Copiado" : "Copiar"}
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-red-950/60 border border-red-700/60 text-xs text-red-200 flex items-center justify-between gap-2 shrink-0">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body */}
      {viewMode === "edit" ? (
        <div className="flex-1 flex flex-col min-h-0 p-4 space-y-3 overflow-y-auto">
          <div className="space-y-1">
            <label className="text-[10px] uppercase tracking-wider text-slate-400">Título</label>
            <input
              type="text"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[10px] uppercase tracking-wider text-slate-400">Resumen</label>
            <input
              type="text"
              value={draftSummary}
              onChange={(e) => setDraftSummary(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-slate-200 focus:outline-none"
            />
          </div>
          <div className="flex-1 flex flex-col min-h-[260px] space-y-1">
            <label className="text-[10px] uppercase tracking-wider text-slate-400">
              Contenido del plan (Markdown + Mermaid)
            </label>
            <textarea
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              className="flex-1 w-full p-3 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-200 resize-none focus:outline-none leading-relaxed"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setDraftTitle(plan.title);
                setDraftSummary(plan.summary);
                setDraftContent(plan.content);
                setViewMode("review");
              }}
              className="px-3 py-1.5 rounded-lg bg-[#171c28] text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={savingEdit || !isEditableDraftDirty}
              onClick={() => void handleSaveManualEdit()}
              className="px-3.5 py-1.5 rounded-lg bg-[#00c8ff] hover:bg-[#33d4ff] text-[#090c12] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              {savingEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Guardar v{plan.version + 1}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-5 min-h-0">
          {!activeVersionData.isLatest && (
            <div className="px-3 py-2 rounded-lg bg-amber-950/40 border border-amber-700/50 text-[11px] text-amber-200 flex items-center justify-between">
              <span>Viendo versión histórica v{activeVersionData.version} (solo lectura).</span>
              <button
                type="button"
                onClick={() => setViewingVersion(null)}
                className="underline cursor-pointer"
              >
                Volver a v{plan.version}
              </button>
            </div>
          )}

          {/* Interactive Live Checklist */}
          {totalSteps > 0 && (
            <section className="rounded-xl bg-[#11151e] border border-[#222c40] overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-[#1d2536] flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                  Checklist de ejecución ({doneCount}/{totalSteps})
                </span>
                <div className="flex items-center gap-2">
                  <div className="w-24 h-1.5 rounded-full bg-[#090b10] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        progressPct === 100 ? "bg-emerald-400" : "bg-violet-400"
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-400">{progressPct}%</span>
                </div>
              </div>

              <div className="divide-y divide-[#1a2232]">
                {activeVersionData.steps.map((step, idx) => {
                  const stepCommentsCount = openComments.filter(
                    (c) => c.stepId === step.id
                  ).length;
                  return (
                    <div
                      key={step.id}
                      className={`group px-3.5 py-2.5 flex items-start gap-2.5 transition ${
                        step.status === "in_progress"
                          ? "bg-amber-950/20"
                          : step.status === "done"
                            ? "bg-emerald-950/10"
                            : "hover:bg-[#151c29]/60"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={!activeVersionData.isLatest || stepBusyId === step.id}
                        onClick={() => void handleToggleStep(step)}
                        title="Clic para cambiar estado del paso"
                        className="mt-0.5 cursor-pointer disabled:cursor-default"
                      >
                        <StepStatusIcon status={step.status} />
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-mono text-slate-500">
                            {idx + 1}.
                          </span>
                          <span
                            className={`text-xs font-medium ${
                              step.status === "done"
                                ? "text-slate-400 line-through"
                                : step.status === "skipped"
                                  ? "text-slate-500 line-through"
                                  : step.status === "in_progress"
                                    ? "text-amber-100"
                                    : "text-slate-100"
                            }`}
                          >
                            {step.title}
                          </span>
                          {stepCommentsCount > 0 && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-violet-950/80 border border-violet-600/60 text-violet-200 font-mono">
                              {stepCommentsCount} coment.
                            </span>
                          )}
                        </div>
                        {step.description && (
                          <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                            {step.description}
                          </p>
                        )}
                        {step.note && (
                          <p className="text-[10px] font-mono text-cyan-300/90 mt-1">
                            ↳ {step.note}
                          </p>
                        )}
                      </div>

                      {activeVersionData.isLatest && (
                        <button
                          type="button"
                          onClick={() => {
                            setCommentComposer({
                              stepId: step.id,
                              stepTitle: step.title,
                              quotedText: step.title,
                            });
                            setCommentText("");
                          }}
                          title={`Comentar sobre el paso "${step.title}"`}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded-md bg-[#161e2e] hover:bg-violet-950/80 text-slate-400 hover:text-violet-200 cursor-pointer shrink-0 transition"
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Selection Floating Helper */}
          {selectedQuote && !commentComposer && activeVersionData.isLatest && (
            <div className="sticky top-0 z-20 px-3 py-2 rounded-xl bg-[#1a162b] border border-violet-500/70 shadow-xl flex items-center justify-between gap-2">
              <span className="text-[11px] text-violet-200 truncate">
                Selección: <em className="text-slate-200">"{selectedQuote}"</em>
              </span>
              <button
                type="button"
                onClick={() => {
                  setCommentComposer({ quotedText: selectedQuote });
                  setCommentText("");
                }}
                className="px-2.5 py-1 rounded-lg bg-violet-500 hover:bg-violet-400 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
              >
                <MessageSquarePlus className="w-3 h-3" />
                Comentar selección
              </button>
            </div>
          )}

          {/* Inline Comment Composer Box */}
          {commentComposer && (
            <div className="p-3 rounded-xl bg-[#151324] border border-violet-500/70 space-y-2 shadow-lg">
              <div className="flex items-start justify-between gap-2">
                <div className="text-[11px] text-violet-200 min-w-0">
                  <span className="font-semibold">Nuevo comentario inline</span>
                  {commentComposer.stepTitle ? (
                    <span className="text-slate-300"> · Paso: {commentComposer.stepTitle}</span>
                  ) : commentComposer.quotedText ? (
                    <div className="mt-1 px-2 py-1 rounded bg-[#0c0e16] border-l-2 border-violet-400 text-[10px] text-slate-300 line-clamp-2 italic">
                      "{commentComposer.quotedText}"
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCommentComposer(null);
                    setCommentText("");
                  }}
                  className="text-slate-400 hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <textarea
                rows={2}
                autoFocus
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && commentText.trim()) {
                    e.preventDefault();
                    void handleAddComment();
                  } else if (e.key === "Escape") {
                    setCommentComposer(null);
                  }
                }}
                placeholder="Escribe tu sugerencia, corrección o restricción… (Ctrl+Enter)"
                className="w-full px-2.5 py-2 rounded-lg bg-[#090b10] border border-[#2a344c] focus:border-violet-400 text-xs text-white placeholder-slate-500 resize-none focus:outline-none"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setCommentComposer(null)}
                  className="px-2.5 py-1 rounded-lg bg-[#171d2b] text-[11px] text-slate-300 hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={commentBusy || !commentText.trim()}
                  onClick={() => void handleAddComment()}
                  className="px-3 py-1 rounded-lg bg-violet-500 hover:bg-violet-400 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  {commentBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                  Añadir comentario
                </button>
              </div>
            </div>
          )}

          {/* Plan Markdown Body (Selectable for inline comments!) */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wider text-slate-400">
                Detalle del plan · selecciona cualquier texto para comentar
              </span>
              {activeVersionData.isLatest && !commentComposer && (
                <button
                  type="button"
                  onClick={() => {
                    setCommentComposer({ quotedText: "" });
                    setCommentText("");
                  }}
                  className="text-[10px] px-2 py-0.5 rounded-md bg-[#161c2c] hover:bg-violet-950/70 border border-[#2a354e] hover:border-violet-500/60 text-violet-200 flex items-center gap-1 cursor-pointer"
                >
                  <MessageSquarePlus className="w-3 h-3" />
                  Comentar
                </button>
              )}
            </div>
            <div
              ref={docRef}
              onMouseUp={handleDocumentMouseUp}
              className="p-4 rounded-xl bg-[#0e121b] border border-[#1f293c] select-text"
            >
              <RichMarkdown>{activeVersionData.content}</RichMarkdown>
            </div>
          </section>

          {/* Inline Review Comments List */}
          {openComments.length > 0 && (
            <section className="space-y-2">
              <div className="text-[10px] uppercase tracking-wider text-violet-300 font-semibold">
                Comentarios pendientes de revisión ({openComments.length})
              </div>
              <div className="space-y-2">
                {openComments.map((c, idx) => {
                  const step = c.stepId ? plan.steps.find((s) => s.id === c.stepId) : null;
                  return (
                    <div
                      key={c.id}
                      className="p-2.5 rounded-xl bg-[#141322] border border-violet-700/40 space-y-1 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-[10px] font-mono font-bold text-violet-300 mr-1.5">
                            #{idx + 1}
                          </span>
                          {step ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-950/80 text-violet-200">
                              Paso: {step.title}
                            </span>
                          ) : c.quotedText ? (
                            <span className="text-[10px] italic text-slate-400">
                              "{c.quotedText.slice(0, 90)}
                              {c.quotedText.length > 90 ? "…" : ""}"
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-400">General</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteComment(c.id)}
                          title="Eliminar comentario"
                          className="text-slate-500 hover:text-red-300 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <p className="text-xs text-slate-200 leading-snug">{c.comment}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Action Footer */}
      <div className="px-4 py-3 border-t border-[#252e40] bg-[#0e121a] flex items-center justify-between gap-2 shrink-0 flex-wrap">
        <button
          type="button"
          disabled={openComments.length === 0 || isStreaming}
          onClick={handleSendComments}
          title={
            openComments.length === 0
              ? "Selecciona texto o pulsa el icono de comentario en cualquier paso para añadir anotaciones"
              : "Envía tus comentarios a GLaDOS para refinar el plan sin ejecutar todavía"
          }
          className="px-3 py-2 rounded-lg bg-[#171c2b] hover:bg-violet-950/70 border border-violet-600/50 text-violet-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
        >
          <Send className="w-3.5 h-3.5" />
          Enviar comentarios ({openComments.length})
        </button>

        {plan.status === "completed" ? (
          <span className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            Plan completado
          </span>
        ) : (
          <button
            type="button"
            disabled={approving || isStreaming}
            onClick={() => void handleApproveClick()}
            className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            {approving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {plan.status === "executing" || plan.status === "approved"
              ? "Continuar ejecución"
              : "Aprobar y Ejecutar Plan"}
          </button>
        )}
      </div>
    </aside>
  );
}
