import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import type {
  CliStatus,
  GladosConfig,
  LocalModelDiscovery,
  PermissionMode,
  PublicProviderStatus,
} from "@glados/shared";
import { api } from "../api.js";
import { OAuthLoginPanel } from "../components/OAuthLoginPanel.js";
import { CliStatusPanel } from "../components/CliStatusPanel.js";

interface ModelsViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  onRefreshConfig: () => Promise<void>;
}

export function ModelsView({ config, providers, onRefreshConfig }: ModelsViewProps) {
  const [defaultModel, setDefaultModel] = useState(config.defaultModel);
  const [fastModel, setFastModel] = useState(config.fastModel ?? "");
  const [vaultPath, setVaultPath] = useState(config.vaultPath);
  const [workspacePath, setWorkspacePath] = useState(config.workspacePath);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(config.permissionMode);

  const [localDiscovery, setLocalDiscovery] = useState<LocalModelDiscovery[]>([]);
  const [cliStatuses, setCliStatuses] = useState<CliStatus[]>([]);
  const [discovering, setDiscovering] = useState(false);

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [globalSavedMsg, setGlobalSavedMsg] = useState<string | null>(null);

  const [testModelId, setTestModelId] = useState(config.defaultModel);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const runDiscovery = async () => {
    setDiscovering(true);
    try {
      const res = await api.discoverLocalModels();
      setLocalDiscovery(res.local);
      setCliStatuses(res.clis ?? []);
    } finally {
      setDiscovering(false);
    }
  };

  useEffect(() => {
    void runDiscovery();
  }, []);

  const handleSaveGlobal = async () => {
    setSavingGlobal(true);
    setGlobalSavedMsg(null);
    try {
      await api.updateConfig({
        defaultModel: defaultModel.trim(),
        fastModel: fastModel.trim() || undefined,
        vaultPath: vaultPath.trim(),
        workspacePath: workspacePath.trim(),
        permissionMode,
      });
      await onRefreshConfig();
      setGlobalSavedMsg("Configuración global guardada");
      setTimeout(() => setGlobalSavedMsg(null), 2500);
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleSaveProvider = async (provider: PublicProviderStatus) => {
    const newKey = keyDrafts[provider.id];
    const newUrl = urlDrafts[provider.id];
    await api.upsertProvider(
      provider.id,
      {
        id: provider.id,
        type: provider.type,
        name: provider.name,
        enabled: true,
        baseUrl: newUrl !== undefined ? newUrl.trim() || undefined : provider.baseUrl,
        defaultModels: provider.defaultModels,
      },
      newKey && newKey.trim() ? newKey.trim() : undefined
    );
    setKeyDrafts((prev) => ({ ...prev, [provider.id]: "" }));
    await onRefreshConfig();
  };

  const handleRemoveKey = async (providerId: string) => {
    await api.deleteProviderKey(providerId);
    await onRefreshConfig();
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testModel(testModelId.trim());
      setTestResult({
        ok: res.ok,
        text: res.ok
          ? `OK (${res.latencyMs}ms) — "${res.reply ?? "ONLINE"}"`
          : res.error ?? "Fallo",
      });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Global Brain & Paths */}
        <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#ff8c1a]" />
              Configuración General de GLaDOS
            </h2>
            {globalSavedMsg && <span className="text-xs text-emerald-400">{globalSavedMsg}</span>}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Modelo principal por defecto (`provider/model`)
              </label>
              <input
                type="text"
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#ff8c1a]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Modelo rápido para subagentes (opcional)
              </label>
              <input
                type="text"
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
                placeholder="ej. google/gemini-2.5-flash o ollama/qwen3:8b"
                className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Ruta del Vault Obsidian
              </label>
              <input
                type="text"
                value={vaultPath}
                onChange={(e) => setVaultPath(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Workspace de trabajo por defecto
              </label>
              <input
                type="text"
                value={workspacePath}
                onChange={(e) => setWorkspacePath(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <span>Modo de permisos por defecto:</span>
              <select
                value={permissionMode}
                onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                className="bg-[#151a25] border border-[#252e40] rounded-lg px-2.5 py-1.5 text-xs text-white"
              >
                <option value="ask">Preguntar (HITL)</option>
                <option value="auto">Autónomo</option>
              </select>
            </div>
            <button
              type="button"
              disabled={savingGlobal}
              onClick={() => void handleSaveGlobal()}
              className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Guardar cambios
            </button>
          </div>
        </section>

        {/* Quick Model Connection Tester */}
        <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#00c8ff]" />
              Probar cualquier modelo en vivo
            </h3>
            <button
              type="button"
              onClick={() => void runDiscovery()}
              disabled={discovering}
              className="text-xs px-2.5 py-1 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${discovering ? "animate-spin" : ""}`} />
              Escanear Ollama / LM Studio
            </button>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={testModelId}
              onChange={(e) => setTestModelId(e.target.value)}
              placeholder="google/gemini-2.5-flash"
              className="flex-1 px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
            />
            <button
              type="button"
              disabled={testing || !testModelId.trim()}
              onClick={() => void handleTest()}
              className="px-4 py-2 rounded-lg bg-[#171c28] hover:bg-[#1f2738] border border-[#00c8ff]/60 text-xs font-semibold text-cyan-200 flex items-center gap-2 cursor-pointer"
            >
              {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Probar
            </button>
          </div>

          {testResult && (
            <div
              className={`text-xs flex items-center gap-2 ${
                testResult.ok ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{testResult.text}</span>
            </div>
          )}

          {localDiscovery.some((d) => d.available) && (
            <div className="pt-2 space-y-1.5">
              <div className="text-[11px] text-slate-400">Modelos locales detectados:</div>
              <div className="flex flex-wrap gap-1.5">
                {localDiscovery.flatMap((d) =>
                  d.models.map((m) => {
                    const id = `${d.provider}/${m}`;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setDefaultModel(id);
                          setTestModelId(id);
                        }}
                        className="text-[11px] font-mono px-2.5 py-1 rounded-md bg-emerald-950/40 border border-emerald-700/50 text-emerald-200 hover:border-emerald-400 cursor-pointer"
                      >
                        {id}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* Providers List */}
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#ff8c1a]" />
            Proveedores Cloud y Locales (claves cifradas con AES-256-GCM)
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {providers.map((provider) => {
              const local = localDiscovery.find((d) => d.provider === provider.id);
              const cliInfo = cliStatuses.find((c) => c.providerId === provider.id);
              return (
                <div
                  key={provider.id}
                  className="p-4 rounded-xl bg-[#11151e] border border-[#252e40] space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold text-white">{provider.name}</div>
                      <div className="text-[11px] font-mono text-slate-500">{provider.id}/*</div>
                    </div>
                    {provider.authMode === "oauth" ? (
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full ${
                          provider.oauthConnected
                            ? "bg-emerald-950/60 text-emerald-300 border border-emerald-700/50"
                            : "bg-amber-950/50 text-amber-300 border border-amber-700/40"
                        }`}
                      >
                        {provider.oauthConnected ? "OAuth activo" : "Suscripción OAuth"}
                      </span>
                    ) : provider.authMode === "cli" ? (
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full ${
                          cliInfo?.installed
                            ? "bg-emerald-950/60 text-emerald-300 border border-emerald-700/50"
                            : "bg-cyan-950/50 text-cyan-300 border border-cyan-700/40"
                        }`}
                      >
                        {cliInfo?.installed ? "CLI instalado" : "CLI oficial"}
                      </span>
                    ) : local ? (
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full ${
                          local.available
                            ? "bg-emerald-950/60 text-emerald-300 border border-emerald-700/50"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {local.available ? `${local.models.length} modelos` : "Offline"}
                      </span>
                    ) : provider.hasApiKey ? (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-950/60 text-emerald-300 border border-emerald-700/50">
                        Key activa
                      </span>
                    ) : (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-400">
                        Sin key
                      </span>
                    )}
                  </div>

                  {provider.authMode === "oauth" ? (
                    <OAuthLoginPanel
                      provider={provider}
                      onAuthenticated={onRefreshConfig}
                    />
                  ) : provider.authMode === "cli" ? (
                    <CliStatusPanel
                      status={cliInfo}
                      onRescan={runDiscovery}
                      scanning={discovering}
                    />
                  ) : (
                    <>
                      {provider.requiresApiKey && (
                        <input
                          type="password"
                          value={keyDrafts[provider.id] ?? ""}
                          onChange={(e) =>
                            setKeyDrafts((prev) => ({ ...prev, [provider.id]: e.target.value }))
                          }
                          placeholder={
                            provider.id === "anthropic"
                              ? provider.hasApiKey
                                ? "Nueva API key o setup-token (opcional)"
                                : "API key o `claude setup-token` (sk-ant-oat01-…)"
                              : provider.hasApiKey
                                ? "Nueva API key (opcional)"
                                : "Pega API key…"
                          }
                          className="w-full px-3 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#ff8c1a]"
                        />
                      )}

                      {(provider.baseUrl || !provider.requiresApiKey) && (
                        <input
                          type="text"
                          value={urlDrafts[provider.id] ?? provider.baseUrl ?? ""}
                          onChange={(e) =>
                            setUrlDrafts((prev) => ({ ...prev, [provider.id]: e.target.value }))
                          }
                          placeholder="Base URL"
                          className="w-full px-3 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-slate-300 font-mono focus:outline-none focus:border-[#00c8ff]"
                        />
                      )}

                      <div className="flex items-center justify-between pt-1">
                        {provider.hasApiKey && provider.requiresApiKey ? (
                          <button
                            type="button"
                            onClick={() => void handleRemoveKey(provider.id)}
                            className="text-[11px] text-red-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Borrar key
                          </button>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          onClick={() => void handleSaveProvider(provider)}
                          className="px-3 py-1 rounded-lg bg-[#171c28] hover:bg-[#222b3d] border border-[#252e40] text-xs text-slate-200 cursor-pointer"
                        >
                          Guardar
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

