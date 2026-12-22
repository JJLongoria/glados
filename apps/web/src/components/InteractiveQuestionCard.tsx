import { useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckSquare,
  HelpCircle,
  MessageSquarePlus,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import type { AskUserField, AskUserFormRequest } from "@glados/shared";

interface InteractiveQuestionCardProps {
  form: AskUserFormRequest;
  onSubmit: (payload: {
    requestId: string;
    status: "submitted" | "cancelled";
    answers: Record<string, unknown>;
    otherTexts?: Record<string, string>;
    additionalContext?: string;
  }) => void;
}

function buildInitialAnswers(form: AskUserFormRequest): Record<string, unknown> {
  const init: Record<string, unknown> = {};
  for (const page of form.pages) {
    for (const f of page.fields) {
      if (f.defaultValue !== undefined) {
        init[f.id] = f.defaultValue;
      } else if (f.type === "multi_select") {
        init[f.id] = [];
      } else if (f.type === "single_select") {
        const rec = f.options?.find((o) => o.recommended);
        if (rec) init[f.id] = rec.value;
      } else if (f.type === "select" && f.options?.[0]) {
        const rec = f.options.find((o) => o.recommended) ?? f.options[0];
        init[f.id] = rec.value;
      } else if (f.type === "number" && typeof f.min === "number") {
        init[f.id] = f.min;
      }
    }
  }
  return init;
}

function isFieldMissing(
  field: AskUserField,
  answers: Record<string, unknown>,
  otherTexts: Record<string, string>
): boolean {
  if (!field.required) return false;
  const val = answers[field.id];
  if (field.type === "multi_select") {
    if (!Array.isArray(val) || val.length === 0) return true;
    if (val.includes("__other__") && !(otherTexts[field.id] ?? "").trim()) return true;
    return false;
  }
  if (field.type === "single_select") {
    if (typeof val !== "string" || !val.trim()) return true;
    if (val === "__other__" && !(otherTexts[field.id] ?? "").trim()) return true;
    return false;
  }
  if (field.type === "boolean") {
    return typeof val !== "boolean";
  }
  if (field.type === "number") {
    return typeof val !== "number" || !Number.isFinite(val);
  }
  return val === undefined || val === null || String(val).trim() === "";
}

export function InteractiveQuestionCard({
  form,
  onSubmit,
}: InteractiveQuestionCardProps) {
  const [pageIdx, setPageIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, unknown>>(() =>
    buildInitialAnswers(form)
  );
  const [otherTexts, setOtherTexts] = useState<Record<string, string>>({});
  const [additionalContext, setAdditionalContext] = useState("");
  const [showContextBox, setShowContextBox] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const totalPages = form.pages.length;
  const currentPage = form.pages[Math.min(pageIdx, totalPages - 1)]!;
  const isFirstPage = pageIdx === 0;
  const isLastPage = pageIdx >= totalPages - 1;

  const missingOnCurrentPage = useMemo(
    () =>
      currentPage.fields.filter((f) => isFieldMissing(f, answers, otherTexts)),
    [currentPage.fields, answers, otherTexts]
  );

  const setFieldValue = (fieldId: string, value: unknown) => {
    setAnswers((prev) => ({ ...prev, [fieldId]: value }));
    setValidationError(null);
  };

  const toggleMultiOption = (fieldId: string, optionValue: string) => {
    setAnswers((prev) => {
      const current = Array.isArray(prev[fieldId]) ? (prev[fieldId] as string[]) : [];
      const next = current.includes(optionValue)
        ? current.filter((v) => v !== optionValue)
        : [...current, optionValue];
      return { ...prev, [fieldId]: next };
    });
    setValidationError(null);
  };

  const handleNext = () => {
    if (missingOnCurrentPage.length > 0) {
      setValidationError(
        `Completa los campos obligatorios: ${missingOnCurrentPage.map((f) => f.label).join(", ")}`
      );
      return;
    }
    setValidationError(null);
    setPageIdx((p) => Math.min(totalPages - 1, p + 1));
  };

  const handleFinalSubmit = () => {
    if (missingOnCurrentPage.length > 0) {
      setValidationError(
        `Completa los campos obligatorios: ${missingOnCurrentPage.map((f) => f.label).join(", ")}`
      );
      return;
    }
    // Check any other page with required fields just in case
    for (let i = 0; i < totalPages; i++) {
      const missing = form.pages[i]!.fields.filter((f) =>
        isFieldMissing(f, answers, otherTexts)
      );
      if (missing.length > 0) {
        setPageIdx(i);
        setValidationError(
          `Completa los campos obligatorios en "${form.pages[i]!.title}": ${missing
            .map((f) => f.label)
            .join(", ")}`
        );
        return;
      }
    }
    setSubmitted(true);
    const cleanedOther: Record<string, string> = {};
    for (const [k, v] of Object.entries(otherTexts)) {
      if (v.trim()) cleanedOther[k] = v.trim();
    }
    onSubmit({
      requestId: form.requestId,
      status: "submitted",
      answers,
      otherTexts: Object.keys(cleanedOther).length > 0 ? cleanedOther : undefined,
      additionalContext: additionalContext.trim() || undefined,
    });
  };

  const handleCancel = () => {
    setSubmitted(true);
    onSubmit({
      requestId: form.requestId,
      status: "cancelled",
      answers: {},
      additionalContext: additionalContext.trim() || undefined,
    });
  };

  const renderField = (field: AskUserField) => {
    const val = answers[field.id];
    const allowOther =
      field.allowOther !== false &&
      (field.type === "single_select" || field.type === "multi_select");

    return (
      <div key={field.id} className="space-y-2">
        <div>
          <label className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
            <span>{field.label}</span>
            {field.required && (
              <span className="text-[#ff8c1a] text-[10px] font-mono">*</span>
            )}
          </label>
          {field.description && (
            <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
              {field.description}
            </p>
          )}
        </div>

        {/* Single Select (Option Cards + automatic "Otro") */}
        {field.type === "single_select" && (
          <div className="space-y-1.5">
            {(field.options ?? []).map((opt) => {
              const selected = val === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={submitted}
                  onClick={() => setFieldValue(field.id, opt.value)}
                  className={`w-full px-3 py-2.5 rounded-xl border text-left transition flex items-start gap-2.5 cursor-pointer ${
                    selected
                      ? "bg-[#00c8ff]/12 border-[#00c8ff] text-white shadow-[0_0_12px_rgba(0,200,255,0.12)]"
                      : "bg-[#0e131e] hover:bg-[#141c2c] border-[#222d43] text-slate-200"
                  }`}
                >
                  <span
                    className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      selected ? "border-[#00c8ff]" : "border-slate-500"
                    }`}
                  >
                    {selected && <span className="w-2 h-2 rounded-full bg-[#00c8ff]" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-medium">{opt.label}</span>
                      {opt.recommended && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-950/60 border border-[#ff8c1a]/60 text-amber-200 font-medium inline-flex items-center gap-0.5">
                          <Sparkles className="w-2.5 h-2.5 text-[#ff8c1a]" />
                          Recomendado
                        </span>
                      )}
                    </div>
                    {opt.description && (
                      <div className="text-[11px] text-slate-400 mt-0.5">{opt.description}</div>
                    )}
                  </div>
                </button>
              );
            })}

            {allowOther && (
              <div
                className={`rounded-xl border transition ${
                  val === "__other__"
                    ? "bg-[#1a1510] border-[#ff8c1a] text-white"
                    : "bg-[#0e131e] border-[#222d43] text-slate-300 hover:bg-[#141c2c]"
                }`}
              >
                <button
                  type="button"
                  disabled={submitted}
                  onClick={() => setFieldValue(field.id, "__other__")}
                  className="w-full px-3 py-2 text-left flex items-center gap-2.5 cursor-pointer"
                >
                  <span
                    className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      val === "__other__" ? "border-[#ff8c1a]" : "border-slate-500"
                    }`}
                  >
                    {val === "__other__" && <span className="w-2 h-2 rounded-full bg-[#ff8c1a]" />}
                  </span>
                  <span className="text-xs font-medium">Otro (respuesta libre)</span>
                </button>
                {val === "__other__" && (
                  <div className="px-3 pb-2.5 pt-0.5">
                    <input
                      type="text"
                      autoFocus
                      disabled={submitted}
                      value={otherTexts[field.id] ?? ""}
                      onChange={(e) => {
                        setOtherTexts((prev) => ({ ...prev, [field.id]: e.target.value }));
                        setValidationError(null);
                      }}
                      placeholder={field.otherPlaceholder || "Escribe tu propia opción o detalle…"}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090c12] border border-[#ff8c1a]/60 focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Multi Select (Checkboxes + automatic "Otro") */}
        {field.type === "multi_select" && (
          <div className="space-y-1.5">
            {(field.options ?? []).map((opt) => {
              const selectedArr = Array.isArray(val) ? (val as string[]) : [];
              const checked = selectedArr.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={submitted}
                  onClick={() => toggleMultiOption(field.id, opt.value)}
                  className={`w-full px-3 py-2.5 rounded-xl border text-left transition flex items-start gap-2.5 cursor-pointer ${
                    checked
                      ? "bg-emerald-950/35 border-emerald-500/70 text-white"
                      : "bg-[#0e131e] hover:bg-[#141c2c] border-[#222d43] text-slate-200"
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <Square className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-medium">{opt.label}</span>
                      {opt.recommended && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-950/60 border border-[#ff8c1a]/60 text-amber-200 font-medium inline-flex items-center gap-0.5">
                          <Sparkles className="w-2.5 h-2.5 text-[#ff8c1a]" />
                          Recomendado
                        </span>
                      )}
                    </div>
                    {opt.description && (
                      <div className="text-[11px] text-slate-400 mt-0.5">{opt.description}</div>
                    )}
                  </div>
                </button>
              );
            })}

            {allowOther && (() => {
              const selectedArr = Array.isArray(val) ? (val as string[]) : [];
              const otherChecked = selectedArr.includes("__other__");
              return (
                <div
                  className={`rounded-xl border transition ${
                    otherChecked
                      ? "bg-[#1a1510] border-[#ff8c1a] text-white"
                      : "bg-[#0e131e] border-[#222d43] text-slate-300 hover:bg-[#141c2c]"
                  }`}
                >
                  <button
                    type="button"
                    disabled={submitted}
                    onClick={() => toggleMultiOption(field.id, "__other__")}
                    className="w-full px-3 py-2 text-left flex items-center gap-2.5 cursor-pointer"
                  >
                    {otherChecked ? (
                      <CheckSquare className="w-4 h-4 text-[#ff8c1a] shrink-0" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span className="text-xs font-medium">Otro (respuesta libre)</span>
                  </button>
                  {otherChecked && (
                    <div className="px-3 pb-2.5 pt-0.5">
                      <input
                        type="text"
                        autoFocus
                        disabled={submitted}
                        value={otherTexts[field.id] ?? ""}
                        onChange={(e) => {
                          setOtherTexts((prev) => ({ ...prev, [field.id]: e.target.value }));
                          setValidationError(null);
                        }}
                        placeholder={field.otherPlaceholder || "Especifica tu opción adicional…"}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#090c12] border border-[#ff8c1a]/60 focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Short Text */}
        {field.type === "text" && (
          <input
            type="text"
            disabled={submitted}
            value={typeof val === "string" ? val : ""}
            onChange={(e) => setFieldValue(field.id, e.target.value)}
            placeholder={field.placeholder || "Escribe aquí…"}
            className="w-full px-3 py-2 rounded-xl bg-[#090c12] border border-[#253147] focus:border-[#00c8ff] text-xs text-white placeholder-slate-500 focus:outline-none"
          />
        )}

        {/* Long Textarea */}
        {field.type === "textarea" && (
          <textarea
            rows={3}
            disabled={submitted}
            value={typeof val === "string" ? val : ""}
            onChange={(e) => setFieldValue(field.id, e.target.value)}
            placeholder={field.placeholder || "Escribe aquí los detalles…"}
            className="w-full px-3 py-2 rounded-xl bg-[#090c12] border border-[#253147] focus:border-[#00c8ff] text-xs text-white placeholder-slate-500 focus:outline-none resize-y leading-relaxed"
          />
        )}

        {/* Dropdown Select */}
        {field.type === "select" && (
          <select
            disabled={submitted}
            value={typeof val === "string" ? val : ""}
            onChange={(e) => setFieldValue(field.id, e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-[#090c12] border border-[#253147] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
          >
            {!field.required && <option value="">— Seleccionar —</option>}
            {(field.options ?? []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
                {opt.recommended ? " (Recomendado)" : ""}
              </option>
            ))}
          </select>
        )}

        {/* Boolean Toggle (Sí / No) */}
        {field.type === "boolean" && (
          <div className="grid grid-cols-2 gap-2">
            {[
              { v: true, label: "Sí" },
              { v: false, label: "No" },
            ].map((choice) => {
              const active = val === choice.v;
              return (
                <button
                  key={String(choice.v)}
                  type="button"
                  disabled={submitted}
                  onClick={() => setFieldValue(field.id, choice.v)}
                  className={`py-2 px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition ${
                    active
                      ? choice.v
                        ? "bg-emerald-950/50 border-emerald-500 text-emerald-100"
                        : "bg-slate-800/70 border-slate-400 text-white"
                      : "bg-[#0e131e] border-[#222d43] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {active && <Check className="w-3.5 h-3.5" />}
                  {choice.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Number + Optional Range Slider */}
        {field.type === "number" && (
          <div className="flex items-center gap-3">
            {typeof field.min === "number" && typeof field.max === "number" && (
              <input
                type="range"
                disabled={submitted}
                min={field.min}
                max={field.max}
                step={field.step ?? 1}
                value={typeof val === "number" ? val : field.min}
                onChange={(e) => setFieldValue(field.id, Number(e.target.value))}
                className="flex-1 accent-[#ff8c1a]"
              />
            )}
            <input
              type="number"
              disabled={submitted}
              min={field.min}
              max={field.max}
              step={field.step ?? 1}
              value={typeof val === "number" ? val : ""}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                setFieldValue(field.id, Number.isFinite(parsed) ? parsed : undefined);
              }}
              placeholder={field.placeholder || "0"}
              className="w-28 px-3 py-1.5 rounded-xl bg-[#090c12] border border-[#253147] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-3xl w-full rounded-2xl border-2 border-[#00c8ff]/70 bg-[#0d131f] shadow-[0_0_28px_rgba(0,200,255,0.14)] overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 bg-[#10192b] border-b border-[#1f2e48] flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <HelpCircle className="w-4 h-4 text-[#00c8ff] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white">{form.title}</div>
            {form.description && (
              <p className="text-xs text-slate-300/85 mt-0.5 leading-relaxed">
                {form.description}
              </p>
            )}
          </div>
        </div>
        {totalPages > 1 && (
          <span className="px-2 py-0.5 rounded-full bg-[#162238] border border-cyan-700/60 text-[10px] font-mono text-cyan-200 shrink-0">
            Paso {pageIdx + 1} / {totalPages}
          </span>
        )}
      </div>

      {/* Multi-page Wizard Stepper */}
      {totalPages > 1 && (
        <div className="px-4 py-2 bg-[#0b101b] border-b border-[#192438] flex items-center gap-1.5 overflow-x-auto">
          {form.pages.map((p, idx) => {
            const isCurrent = idx === pageIdx;
            const isPast = idx < pageIdx;
            return (
              <button
                key={p.id ?? idx}
                type="button"
                disabled={submitted}
                onClick={() => {
                  if (idx <= pageIdx || missingOnCurrentPage.length === 0) {
                    setValidationError(null);
                    setPageIdx(idx);
                  }
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                  isCurrent
                    ? "bg-[#1a2842] border border-[#00c8ff]/60 text-white"
                    : isPast
                      ? "bg-emerald-950/35 border border-emerald-700/40 text-emerald-200"
                      : "bg-[#111726] border border-transparent text-slate-500 hover:text-slate-300"
                }`}
              >
                <span className="font-mono text-[10px]">
                  {isPast ? "✓" : idx + 1}
                </span>
                <span className="truncate max-w-36">{p.title}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Active Page Body */}
      <div className="p-4 space-y-4">
        {totalPages > 1 && (
          <div className="pb-1 border-b border-[#1a2335]">
            <div className="text-xs font-semibold text-cyan-200">{currentPage.title}</div>
            {currentPage.description && (
              <p className="text-[11px] text-slate-400 mt-0.5">{currentPage.description}</p>
            )}
          </div>
        )}

        <div className="space-y-4">{currentPage.fields.map(renderField)}</div>

        {/* Universal Free-Text Context Box */}
        {(isLastPage || showContextBox) ? (
          <div className="pt-2 border-t border-[#1a2335] space-y-1.5">
            <label className="text-[11px] font-medium text-slate-300 flex items-center gap-1.5">
              <MessageSquarePlus className="w-3.5 h-3.5 text-[#ff8c1a]" />
              Contexto o notas adicionales (opcional)
            </label>
            <textarea
              rows={2}
              disabled={submitted}
              value={additionalContext}
              onChange={(e) => setAdditionalContext(e.target.value)}
              placeholder="Añade cualquier matiz, restricción o detalle extra para GLaDOS…"
              className="w-full px-3 py-2 rounded-xl bg-[#090c12] border border-[#233049] focus:border-[#ff8c1a] text-xs text-white placeholder-slate-500 focus:outline-none resize-none"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowContextBox(true)}
            className="text-[11px] text-slate-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            Añadir contexto o nota libre
          </button>
        )}

        {validationError && (
          <div className="px-3 py-2 rounded-lg bg-red-950/50 border border-red-700/60 text-[11px] text-red-200">
            {validationError}
          </div>
        )}
      </div>

      {/* Footer Navigation & Submit */}
      <div className="px-4 py-3 bg-[#0a0f18] border-t border-[#1d2940] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {!isFirstPage && (
            <button
              type="button"
              disabled={submitted}
              onClick={() => {
                setValidationError(null);
                setPageIdx((p) => Math.max(0, p - 1));
              }}
              className="px-3 py-1.5 rounded-lg bg-[#161e2e] hover:bg-[#1f2b42] border border-[#27344e] text-xs text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Anterior
            </button>
          )}
          {form.allowSkip !== false && (
            <button
              type="button"
              disabled={submitted}
              onClick={handleCancel}
              className="px-3 py-1.5 rounded-lg bg-transparent hover:bg-[#161e2e] text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <X className="w-3.5 h-3.5" />
              Omitir
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!isLastPage ? (
            <button
              type="button"
              disabled={submitted}
              onClick={handleNext}
              className="px-4 py-1.5 rounded-lg bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              Siguiente
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              disabled={submitted}
              onClick={handleFinalSubmit}
              className="px-4 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              {form.submitLabel || "Enviar respuestas"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

