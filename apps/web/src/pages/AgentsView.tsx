import { useEffect, useMemo, useState } from "react";
import { Bot, Brain, Cpu, Lock, Plus, Save, Sparkles, Trash2 } from "lucide-react";
import type {
  AgentDefinition,
  GladosConfig,
  ModelSpec,
  PublicProviderStatus,
  ReasoningEffort,
  ToolDescriptor,
} from "@glados/shared";
import { api } from "../api.js";

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: "Desactivado (Off)",
  low: "Bajo (Low)",
  medium: "Medio (Medium)",
  high: "Alto (High)",
  xhigh: "Extra Alto (XHigh)",
  max: "Máximo (Max)",
  on: "Activado (On)",
};

interface AgentsViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  agents: AgentDefinition[];
  tools: ToolDescriptor[];
  onRefreshAgents: () => Promise<void>;
  onOpenVaultSoul: () => void;
  externalAgentRequest?: { name: string; nonce: number } | null;
  onSelectAgent?: (name: string) => void;
}

export function AgentsView({
  config,
  providers,
  agents,
  tools,
  onRefreshAgents,
  onOpenVaultSoul,
  externalAgentRequest,
  onSelectAgent,
}: AgentsViewProps) {
  const [selectedName, setSelectedName] = useState<string>(
    () => externalAgentRequest?.name || "glados"
  );
  const [creating, setCreating] = useState(false);

  const selected = useMemo(
    () => agents.find((a) => a.name === selectedName) ?? agents[0],
    [agents, selectedName]
  );

  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState(0.3);
  const [reasoningEffort, setReasoningEffort] = useState<"" | ReasoningEffort>("");
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [instructions, setInstructions] = useState("");
  const [saving, setSaving] = useState(false);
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

  const loadIntoForm = (agent: AgentDefinition) => {
    setCreating(false);
    setSelectedName(agent.name);
    setName(agent.name);
    setDisplayName(agent.displayName);
    setDescription(agent.description);
    setModel(agent.model ?? "");
    setTemperature(agent.temperature ?? 0.3);
    setReasoningEffort(agent.reasoningEffort ?? "");
    setSelectedTools(agent.tools);
    setInstructions(agent.instructions);
    setError(null);
    setFeedback(null);
  };

  const startNewAgent = () => {
    setCreating(true);
    setSelectedName("");
    setName("wheatley");
    setDisplayName("Wheatley Core");
    setDescription("Agente personalizado de Aperture Labs");
    setModel("");
    setTemperature(0.4);
    setReasoningEffort("");
    setSelectedTools(["fs_read", "fs_glob", "fs_grep", "vault_search", "vault_read"]);
    setInstructions("Eres un agente especialista diseñado por el usuario.");
    setError(null);
    setFeedback(null);
  };

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolName) ? prev.filter((t) => t !== toolName) : [...prev, toolName]
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const effectiveEffortToSave =
        supportedLevels.length > 0 && reasoningEffort && supportedLevels.includes(reasoningEffort)
          ? reasoningEffort
          : undefined;
      const saved = await api.saveAgent({
        name: name.trim().toLowerCase(),
        displayName: displayName.trim(),
        description: description.trim(),
        model: model.trim() || undefined,
        temperature,
        reasoningEffort: effectiveEffortToSave,
        tools: selectedTools,
        instructions: instructions.trim(),
      });
      await onRefreshAgents();
      setCreating(false);
      setSelectedName(saved.agent.name);
      setFeedback(`Agente @${saved.agent.name} guardado en ~/.glados/agents/${saved.agent.name}.md`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (targetName: string) => {
    if (!window.confirm(`¿Eliminar el agente @${targetName}?`)) return;
    await api.deleteAgent(targetName);
    await onRefreshAgents();
    setSelectedName("glados");
  };

  const isEditingGlados = !creating && selected?.name === "glados";
  const isEditingSystemWorker = !creating && selected?.kind === "system_worker";

  const [systemModelDraft, setSystemModelDraft] = useState("");
  const [systemEffortDraft, setSystemEffortDraft] = useState<"" | ReasoningEffort>("");
  const [savingSystemModel, setSavingSystemModel] = useState(false);
  const [modelSpec, setModelSpec] = useState<ModelSpec | null>(null);

  const effectiveTargetModel = useMemo(() => {
    if (isEditingSystemWorker) {
      return systemModelDraft.trim() || config.fastModel?.trim() || config.defaultModel;
    }
    return model.trim() || config.defaultModel;
  }, [isEditingSystemWorker, systemModelDraft, model, config.fastModel, config.defaultModel]);

  useEffect(() => {
    if (isEditingGlados) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void api
        .getModelSpec(effectiveTargetModel)
        .then((res) => {
          if (!cancelled) setModelSpec(res.spec);
        })
        .catch(() => {
          if (!cancelled) setModelSpec(null);
        });
    }, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [effectiveTargetModel, isEditingGlados]);

  const supportedLevels = modelSpec?.reasoningLevels ?? [];

  const coreAgents = useMemo(() => agents.filter((a) => a.kind === "core" || a.name === "glados"), [agents]);
  const systemWorkers = useMemo(() => agents.filter((a) => a.kind === "system_worker"), [agents]);
  const customAgents = useMemo(
    () => agents.filter((a) => a.kind !== "core" && a.kind !== "system_worker" && a.name !== "glados"),
    [agents]
  );

  const selectAgentCard = (agent: AgentDefinition) => {
    loadIntoForm(agent);
    setSystemModelDraft(agent.model ?? "");
    setSystemEffortDraft(agent.reasoningEffort ?? "");
  };

  const handleSaveSystemWorkerModel = async () => {
    if (!selected || selected.kind !== "system_worker") return;
    setSavingSystemModel(true);
    setError(null);
    setFeedback(null);
    try {
      const effectiveSystemEffort =
        supportedLevels.length > 0 && systemEffortDraft && supportedLevels.includes(systemEffortDraft)
          ? systemEffortDraft
          : null;
      await api.setSystemAgentModel(
        selected.name,
        systemModelDraft.trim() || null,
        effectiveSystemEffort
      );
      await onRefreshAgents();
      setFeedback(`Configuración del agente de sistema "${selected.displayName}" actualizada.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSystemModel(false);
    }
  };

  useEffect(() => {
    if (!externalAgentRequest?.name) return;
    const found = agents.find(
      (a) => a.name.toLowerCase() === externalAgentRequest.name.toLowerCase()
    );
    if (found) {
      loadIntoForm(found);
      setSystemModelDraft(found.model ?? "");
      setSystemEffortDraft(found.reasoningEffort ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalAgentRequest, agents]);

  const renderAgentCard = (agent: AgentDefinition) => {
    const active = !creating && selected?.name === agent.name;
    const isWorker = agent.kind === "system_worker";
    return (
      <button
        key={agent.name}
        type="button"
        onClick={() => {
          selectAgentCard(agent);
          onSelectAgent?.(agent.name);
        }}
        className={`w-full text-left p-3 rounded-xl border transition cursor-pointer ${
          active
            ? "bg-[#1a2232] border-[#ff8c1a]/60 text-white"
            : "bg-[#121620] border-[#252e40] text-slate-300 hover:border-slate-500"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isWorker ? (
              <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <Bot
                className={`w-4 h-4 shrink-0 ${
                  agent.isSystem ? "text-[#ff8c1a]" : "text-[#00c8ff]"
                }`}
              />
            )}
            <span className="text-xs font-semibold truncate">
              {agent.isSystem ? agent.displayName : `@${agent.name}`}
            </span>
          </div>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#0b0d11] text-slate-400 shrink-0">
            {isWorker ? "SISTEMA" : `${agent.tools.length} tools`}
          </span>
        </div>
        <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">{agent.description}</p>
        <div className="text-[10px] font-mono text-cyan-300/80 mt-1.5 truncate">
          {agent.model ? agent.model : `Hereda (${config.defaultModel})`}
        </div>
      </button>
    );
  };

  return (
    <div className="flex h-full min-h-0">
      {/* Left Agent Fleet List */}
      <aside className="w-76 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-3 border-b border-[#252e40]">
          <button
            type="button"
            onClick={startNewAgent}
            className="w-full py-2 px-3 rounded-lg bg-[#171c28] hover:bg-[#1e2636] border border-[#252e40] hover:border-[#00c8ff]/70 text-xs font-medium text-slate-200 flex items-center justify-center gap-2 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#00c8ff]" />
            Nuevo agente personalizado
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-3">
          <div className="space-y-1.5">
            <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Núcleo Principal
            </div>
            {coreAgents.map(renderAgentCard)}
          </div>

          {systemWorkers.length > 0 && (
            <div className="space-y-1.5">
              <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-amber-400/80">
                Agentes de Sistema (Internos)
              </div>
              {systemWorkers.map(renderAgentCard)}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-cyan-400/80">
              Agentes Personalizados ({customAgents.length})
            </div>
            {customAgents.map(renderAgentCard)}
          </div>
        </div>
      </aside>

      {/* Right Editor */}
      <div className="flex-1 overflow-y-auto p-6">
        {isEditingGlados && selected ? (
          <div className="max-w-3xl space-y-5">
            <div className="p-6 rounded-2xl bg-[#11151e] border border-[#ff8c1a]/40 space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-[#1a1f2d] border-2 border-[#ff8c1a] flex items-center justify-center">
                  <div className="w-3.5 h-3.5 rounded-full bg-[#ff8c1a]" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-white">GLaDOS — Núcleo Principal</h2>
                  <p className="text-xs text-slate-400">
                    Orquestadora principal con acceso completo a herramientas, memoria Obsidian,
                    subagentes efímeros y delegación a agentes del sistema.
                  </p>
                </div>
              </div>
              <div className="pt-2 flex flex-wrap items-center gap-3 text-xs">
                <span className="px-2.5 py-1 rounded-md bg-[#0b0d11] border border-[#252e40] font-mono text-amber-300">
                  Modelo actual: {config.defaultModel}
                </span>
                <button
                  type="button"
                  onClick={onOpenVaultSoul}
                  className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Editar personalidad en SOUL.md
                </button>
              </div>
            </div>

            <div className="p-5 rounded-xl bg-[#0e121a] border border-[#252e40]">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                Vista previa de SOUL.md
              </div>
              <pre className="text-xs text-slate-300 whitespace-pre-wrap font-mono leading-relaxed">
                {selected.instructions}
              </pre>
            </div>
          </div>
        ) : isEditingSystemWorker && selected ? (
          <div className="max-w-3xl space-y-5">
            <div className="p-6 rounded-2xl bg-[#11151e] border border-amber-500/40 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-950/50 border border-amber-500/50 flex items-center justify-center">
                    <Lock className="w-4 h-4 text-amber-300" />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-white">{selected.displayName}</h2>
                    <p className="text-xs text-slate-400">{selected.description}</p>
                  </div>
                </div>
                <span className="text-[10px] font-mono px-2 py-1 rounded-full bg-amber-950/60 border border-amber-600/50 text-amber-300 shrink-0">
                  AGENTE DE SISTEMA · PROTEGIDO
                </span>
              </div>

              {error && (
                <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
                  {error}
                </div>
              )}
              {feedback && (
                <div className="p-2.5 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs">
                  {feedback}
                </div>
              )}

              <div className="space-y-2 pt-1">
                <label className="block text-xs font-medium text-slate-300">
                  Modelo asignado a este agente interno (déjalo vacío para heredar modelo rápido/principal)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    list="system-model-suggestions"
                    value={systemModelDraft}
                    onChange={(e) => setSystemModelDraft(e.target.value)}
                    placeholder={`Hereda (${config.fastModel || config.defaultModel})`}
                    className="flex-1 px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                  />
                  <datalist id="system-model-suggestions">
                    {modelSuggestions.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <button
                    type="button"
                    disabled={savingSystemModel}
                    onClick={() => void handleSaveSystemWorkerModel()}
                    className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Guardar
                  </button>
                </div>
                <div className="pt-2">
                  <label className="block text-xs font-medium text-slate-300 mb-1 flex items-center gap-1.5">
                    <Brain className="w-3.5 h-3.5 text-cyan-300" />
                    Nivel de razonamiento por defecto ({effectiveTargetModel})
                  </label>
                  {supportedLevels.length > 0 ? (
                    <select
                      value={
                        systemEffortDraft && supportedLevels.includes(systemEffortDraft)
                          ? systemEffortDraft
                          : ""
                      }
                      onChange={(e) => setSystemEffortDraft(e.target.value as "" | ReasoningEffort)}
                      className="w-full max-w-xs px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
                    >
                      <option value="">
                        Auto (
                        {modelSpec?.defaultReasoningEffort
                          ? EFFORT_LABELS[modelSpec.defaultReasoningEffort]
                          : "por defecto del modelo"}
                        )
                      </option>
                      {supportedLevels.map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {EFFORT_LABELS[lvl]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="px-3 py-2 rounded-lg bg-[#0d1119] border border-[#222b3d] text-[11px] text-slate-400">
                      El modelo <code className="text-cyan-300">{effectiveTargetModel}</code> no soporta niveles de razonamiento configurables.
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-slate-500 mr-1">Herramientas autorizadas:</span>
                {selected.tools.length === 0 ? (
                  <span className="text-[11px] font-mono text-slate-400">
                    Ninguna (solo generación de resumen puro)
                  </span>
                ) : (
                  selected.tools.map((t) => (
                    <span
                      key={t}
                      className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#0b0d11] border border-[#252e40] text-cyan-200"
                    >
                      {t}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="p-5 rounded-xl bg-[#0e121a] border border-[#252e40]">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                Directrices internas (solo lectura)
              </div>
              <pre className="text-xs text-slate-300 whitespace-pre-wrap font-mono leading-relaxed">
                {selected.instructions}
              </pre>
            </div>
          </div>
        ) : (
          <div className="max-w-3xl space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  {creating ? "Crear agente del sistema" : `Editar agente @${name}`}
                </h2>
                <p className="text-xs text-slate-400">
                  Se guarda como archivo Markdown con frontmatter YAML en{" "}
                  <code className="text-cyan-300">~/.glados/agents/{name || "agente"}.md</code>.
                  Puedes darle un modelo distinto (cloud o local Ollama/LM Studio).
                </p>
              </div>
              {!creating && name && (
                <button
                  type="button"
                  onClick={() => void handleDelete(name)}
                  className="px-3 py-1.5 rounded-lg bg-red-950/40 border border-red-800/60 hover:bg-red-900/50 text-xs text-red-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Eliminar
                </button>
              )}
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
                {error}
              </div>
            )}
            {feedback && (
              <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs">
                {feedback}
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Slug identificador (para @menciones)
                </label>
                <input
                  type="text"
                  disabled={!creating}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="coder"
                  className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono disabled:opacity-60 focus:outline-none focus:border-[#00c8ff]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Nombre visible
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Aperture Code Core"
                  className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white focus:outline-none focus:border-[#00c8ff]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Descripción (GLaDOS la lee para saber cuándo delegar en este agente)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white focus:outline-none focus:border-[#00c8ff]"
              />
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-300 mb-1 flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-[#00c8ff]" />
                  Modelo dedicado (vacío = hereda el modelo global de GLaDOS)
                </label>
                <input
                  type="text"
                  list="glados-model-suggestions"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={`Heredar (${config.defaultModel}) o ej. ollama/qwen3:8b`}
                  className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
                />
                <datalist id="glados-model-suggestions">
                  {modelSuggestions.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Temperatura ({temperature.toFixed(2)})
                </label>
                <input
                  type="range"
                  min={0}
                  max={1.2}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-full mt-2 accent-[#ff8c1a]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1 flex items-center gap-1.5">
                <Brain className="w-3.5 h-3.5 text-cyan-300" />
                Nivel de razonamiento / esfuerzo por defecto ({effectiveTargetModel})
              </label>
              {supportedLevels.length > 0 ? (
                <select
                  value={
                    reasoningEffort && supportedLevels.includes(reasoningEffort)
                      ? reasoningEffort
                      : ""
                  }
                  onChange={(e) => setReasoningEffort(e.target.value as "" | ReasoningEffort)}
                  className="w-full max-w-sm px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
                >
                  <option value="">
                    Auto (
                    {modelSpec?.defaultReasoningEffort
                      ? EFFORT_LABELS[modelSpec.defaultReasoningEffort]
                      : "por defecto del modelo"}
                    )
                  </option>
                  {supportedLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {EFFORT_LABELS[lvl]}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="px-3 py-2 rounded-lg bg-[#0d1119] border border-[#222b3d] text-[11px] text-slate-400">
                  El modelo <code className="text-cyan-300">{effectiveTargetModel}</code> no soporta niveles de razonamiento configurables. Cambia a un modelo con razonamiento (p. ej. Sonnet/Opus, GPT-5, Gemini 2.5 Pro/Flash o DeepSeek R1/Qwen3) para elegir el nivel aquí.
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-2">
                Herramientas autorizadas ({selectedTools.length})
              </label>
              <div className="grid grid-cols-2 gap-2">
                {tools
                  .filter((t) => t.name !== "delegate_to_agent")
                  .map((tool) => {
                    const checked = selectedTools.includes(tool.name);
                    return (
                      <label
                        key={tool.name}
                        className={`p-2.5 rounded-lg border text-xs flex items-start gap-2.5 cursor-pointer ${
                          checked
                            ? "bg-[#182131] border-[#00c8ff]/60 text-white"
                            : "bg-[#11151e] border-[#252e40] text-slate-400"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTool(tool.name)}
                          className="mt-0.5 accent-[#00c8ff]"
                        />
                        <div className="min-w-0">
                          <div className="font-mono text-cyan-200">{tool.name}</div>
                          <div className="text-[11px] text-slate-400 line-clamp-1">
                            {tool.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Personalidad e Instrucciones (Markdown)
              </label>
              <textarea
                rows={9}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className="w-full p-3 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#ff8c1a]"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving || !name.trim() || !displayName.trim()}
                onClick={() => void handleSave()}
                className="px-5 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-sm font-semibold flex items-center gap-2 disabled:opacity-40 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                Guardar agente
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

