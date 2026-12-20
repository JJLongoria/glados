import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  FolderOpen,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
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

interface SetupWizardProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  onRefreshProviders: () => Promise<void>;
  onComplete: () => Promise<void>;
}

export function SetupWizard({
  config,
  providers,
  onRefreshProviders,
  onComplete,
}: SetupWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedProviderId, setSelectedProviderId] = useState<string>("openai-codex");
  const [apiKey, setApiKey] = useState("");
  const [modelName, setModelName] = useState("gpt-5.4");
  const [baseUrl, setBaseUrl] = useState("");
  const [localDiscovery, setLocalDiscovery] = useState<LocalModelDiscovery[]>([]);
  const [cliStatuses, setCliStatuses] = useState<CliStatus[]>([]);
  const [discovering, setDiscovering] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const [vaultPath, setVaultPath] = useState(config.vaultPath);
  const [workspacePath, setWorkspacePath] = useState(config.workspacePath);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(config.permissionMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedProvider = providers.find((p) => p.id === selectedProviderId);

  const runDiscovery = async () => {
    setDiscovering(true);
    try {
      const res = await api.discoverLocalModels();
      setLocalDiscovery(res.local);
      setCliStatuses(res.clis ?? []);
    } catch {
      // ignore discovery error
    } finally {
      setDiscovering(false);
    }
  };

  useEffect(() => {
    void runDiscovery();
  }, []);

  const handleSelectProvider = (providerId: string) => {
    setSelectedProviderId(providerId);
    setTestResult(null);
    setApiKey("");
    const found = providers.find((p) => p.id === providerId);
    setBaseUrl(found?.baseUrl ?? "");

    const discovered = localDiscovery.find((d) => d.provider === providerId);
    if (discovered && discovered.models.length > 0) {
      setModelName(discovered.models[0]!);
    } else if (found && found.defaultModels.length > 0) {
      setModelName(found.defaultModels[0]!);
    } else {
      setModelName("");
    }
  };

  const fullModelId = `${selectedProviderId}/${modelName.trim()}`;

  const saveProviderStep = async () => {
    if (!selectedProvider) return;
    await api.upsertProvider(
      selectedProvider.id,
      {
        id: selectedProvider.id,
        type: selectedProvider.type,
        name: selectedProvider.name,
        enabled: true,
        baseUrl: baseUrl.trim() || selectedProvider.baseUrl,
        defaultModels:
          modelName.trim() && !selectedProvider.defaultModels.includes(modelName.trim())
            ? [modelName.trim(), ...selectedProvider.defaultModels]
            : selectedProvider.defaultModels,
      },
      apiKey.trim() ? apiKey.trim() : undefined
    );
  };

  const handleTest = async () => {
    setError(null);
    setTesting(true);
    setTestResult(null);
    try {
      await saveProviderStep();
      const res = await api.testModel(fullModelId);
      setTestResult({
        ok: res.ok,
        message: res.ok
          ? `Conectado (${res.latencyMs} ms): "${res.reply ?? "ONLINE"}"`
          : res.error ?? "Error de conexión",
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleFinish = async (skipProviderSave = false) => {
    setSaving(true);
    setError(null);
    try {
      if (!skipProviderSave && selectedProvider && modelName.trim()) {
        await saveProviderStep();
      }
      await api.updateConfig({
        setupCompleted: true,
        defaultModel: modelName.trim() ? fullModelId : config.defaultModel,
        vaultPath: vaultPath.trim() || config.vaultPath,
        workspacePath: workspacePath.trim() || config.workspacePath,
        permissionMode,
      });
      await onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const quickProviders = [
    "openai-codex",
    "github-copilot",
    "claude-cli",
    "gemini-cli",
    "google",
    "ollama",
  ];
  const discoveredForCurrent = localDiscovery.find((d) => d.provider === selectedProviderId);
  const suggestedModels =
    discoveredForCurrent && discoveredForCurrent.models.length > 0
      ? discoveredForCurrent.models
      : selectedProvider?.defaultModels ?? [];

  return (
    <div className="min-h-screen bg-[#0b0d11] aperture-grid flex items-center justify-center p-6">
      <div className="w-full max-w-2xl bg-[#11151e] border border-[#252e40] rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-7 py-6 border-b border-[#252e40] flex items-center justify-between bg-[#0e121a]">
          <div className="flex items-center gap-4">
            <div className="w-11 h-11 rounded-full bg-[#1a1f2d] border-2 border-[#ff8c1a] flex items-center justify-center glados-eye-pulse">
              <div className="w-4 h-4 rounded-full bg-[#ff8c1a]" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-wide text-white">
                APERTURE SCIENCE // GLaDOS ONBOARDING
              </h1>
              <p className="text-xs text-slate-400">
                Configuración inicial en menos de 60 segundos — Paso {step} de 3
              </p>
            </div>
          </div>
          <button
            onClick={() => void handleFinish(true)}
            className="text-xs text-slate-400 hover:text-slate-200 underline cursor-pointer"
          >
            Omitir por ahora
          </button>
        </div>

        {/* Progress Bar */}
        <div className="grid grid-cols-3 h-1 bg-[#1b2230]">
          <div className={step >= 1 ? "bg-[#ff8c1a]" : ""} />
          <div className={step >= 2 ? "bg-[#ff8c1a]" : ""} />
          <div className={step >= 3 ? "bg-[#00c8ff]" : ""} />
        </div>

        <div className="p-7 space-y-6">
          {error && (
            <div className="p-3 rounded-lg bg-red-950/50 border border-red-700/60 text-red-200 text-sm">
              {error}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-[#ff8c1a]" />
                    1. Elige el cerebro principal de GLaDOS
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Puedes usar un modelo en la nube o uno local (Ollama / LM Studio). Luego podrás
                    asignar modelos distintos a cada agente.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void runDiscovery()}
                  disabled={discovering}
                  className="text-xs flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#171c28] border border-[#252e40] text-slate-300 hover:border-[#00c8ff] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${discovering ? "animate-spin" : ""}`} />
                  Detectar locales
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                {quickProviders.map((id) => {
                  const p = providers.find((item) => item.id === id);
                  if (!p) return null;
                  const localInfo = localDiscovery.find((d) => d.provider === id);
                  const cliInfo = cliStatuses.find((c) => c.providerId === id);
                  const active = selectedProviderId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleSelectProvider(id)}
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        active
                          ? "bg-[#1a2130] border-[#ff8c1a] text-white"
                          : "bg-[#141923] border-[#252e40] text-slate-300 hover:border-slate-500"
                      }`}
                    >
                      <div className="text-sm font-medium">{p.name}</div>
                      <div className="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5">
                        {p.authMode === "oauth" ? (
                          p.oauthConnected ? (
                            <span className="text-emerald-400 truncate">
                              ● {p.oauthAccountLabel ?? "Sesión OAuth activa"}
                            </span>
                          ) : (
                            <span className="text-amber-300">● Login con suscripción</span>
                          )
                        ) : p.authMode === "cli" ? (
                          cliInfo?.installed ? (
                            <span className="text-emerald-400">● CLI oficial instalado</span>
                          ) : (
                            <span className="text-cyan-300">● Suscripción vía CLI</span>
                          )
                        ) : localInfo ? (
                          localInfo.available ? (
                            <span className="text-emerald-400">
                              ● {localInfo.models.length} modelos detectados
                            </span>
                          ) : (
                            <span>No detectado localmente</span>
                          )
                        ) : p.hasApiKey ? (
                          <span className="text-emerald-400">● Credencial guardada</span>
                        ) : p.id === "anthropic" ? (
                          <span>API Key o setup-token</span>
                        ) : (
                          <span>API Key (Free tier)</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedProvider && (
                <div className="space-y-4 p-4 rounded-xl bg-[#0e121a] border border-[#252e40]">
                  {selectedProvider.authMode === "oauth" ? (
                    <OAuthLoginPanel
                      provider={selectedProvider}
                      onAuthenticated={onRefreshProviders}
                    />
                  ) : selectedProvider.authMode === "cli" ? (
                    <CliStatusPanel
                      status={cliStatuses.find((c) => c.providerId === selectedProvider.id)}
                      onRescan={runDiscovery}
                      scanning={discovering}
                    />
                  ) : selectedProvider.requiresApiKey ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5 flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-[#ff8c1a]" />
                        {selectedProvider.id === "anthropic"
                          ? "API Key o Claude setup-token (sk-ant-oat01-…)"
                          : `API Key de ${selectedProvider.name}`}
                        {selectedProvider.hasApiKey && (
                          <span className="text-emerald-400 font-normal">
                            (ya guardada — deja vacío para conservarla)
                          </span>
                        )}
                      </label>
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          selectedProvider.id === "anthropic"
                            ? "Pega sk-ant-api... o un token de `claude setup-token`"
                            : "Pega tu clave API (se cifra localmente con AES-256)"
                        }
                        className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white focus:outline-none focus:border-[#ff8c1a]"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        URL del servidor local
                      </label>
                      <input
                        type="text"
                        value={baseUrl}
                        onChange={(e) => setBaseUrl(e.target.value)}
                        placeholder={selectedProvider.baseUrl}
                        className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white focus:outline-none focus:border-[#00c8ff]"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Modelo por defecto
                    </label>
                    <input
                      type="text"
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder="ej. gemini-2.5-flash, claude-sonnet-4-20250514, qwen3:8b"
                      className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white focus:outline-none focus:border-[#ff8c1a]"
                    />
                    {suggestedModels.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {suggestedModels.slice(0, 6).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setModelName(m)}
                            className={`text-[11px] px-2 py-0.5 rounded-md border cursor-pointer ${
                              modelName === m
                                ? "bg-[#ff8c1a]/20 border-[#ff8c1a] text-amber-200"
                                : "bg-[#171c28] border-[#252e40] text-slate-300 hover:border-slate-500"
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={() => void handleTest()}
                      disabled={testing || !modelName.trim()}
                      className="px-3.5 py-2 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-xs font-medium text-slate-200 flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                    >
                      {testing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00c8ff]" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-[#00c8ff]" />
                      )}
                      Probar conexión ({fullModelId})
                    </button>

                    {testResult && (
                      <div
                        className={`text-xs flex items-center gap-1.5 ${
                          testResult.ok ? "text-emerald-400" : "text-red-400"
                        }`}
                      >
                        {testResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 shrink-0" />
                        )}
                        <span className="max-w-xs truncate">{testResult.message}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-[#00c8ff]" />
                  2. Memoria Obsidian y Workspace
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Puedes apuntar a tu propio Vault de Obsidian o usar la carpeta por defecto en{" "}
                  <code className="text-cyan-300">~/.glados/vault</code>.
                </p>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Ruta del Vault de Memoria (Markdown / Obsidian)
                  </label>
                  <input
                    type="text"
                    value={vaultPath}
                    onChange={(e) => setVaultPath(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Carpeta de Trabajo por Defecto (Workspace)
                  </label>
                  <input
                    type="text"
                    value={workspacePath}
                    onChange={(e) => setWorkspacePath(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
                  />
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#ff8c1a]" />
                  3. Seguridad y Activación de GLaDOS
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Decide si GLaDOS debe pedirte confirmación antes de editar archivos o ejecutar
                  comandos en la terminal.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setPermissionMode("ask")}
                  className={`p-4 rounded-xl border text-left cursor-pointer ${
                    permissionMode === "ask"
                      ? "bg-[#1a2130] border-[#ff8c1a]"
                      : "bg-[#141923] border-[#252e40]"
                  }`}
                >
                  <div className="text-sm font-semibold text-white">Pedir confirmación (Recomendado)</div>
                  <p className="text-xs text-slate-400 mt-1">
                    Lecturas y búsquedas automáticas; ediciones de ficheros y comandos shell piden tu
                    aprobación en pantalla.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setPermissionMode("auto")}
                  className={`p-4 rounded-xl border text-left cursor-pointer ${
                    permissionMode === "auto"
                      ? "bg-[#1a2130] border-[#00c8ff]"
                      : "bg-[#141923] border-[#252e40]"
                  }`}
                >
                  <div className="text-sm font-semibold text-white">Modo Autónomo</div>
                  <p className="text-xs text-slate-400 mt-1">
                    GLaDOS ejecuta todas sus herramientas sin pausas. Puedes cambiarlo en cualquier
                    chat con un clic.
                  </p>
                </button>
              </div>

              <div className="p-4 rounded-xl bg-[#0e121a] border border-[#252e40] text-xs text-slate-300 space-y-1.5">
                <div>
                  <span className="text-slate-500">Modelo principal:</span>{" "}
                  <span className="text-amber-300 font-mono">{fullModelId}</span>
                </div>
                <div>
                  <span className="text-slate-500">Vault Obsidian:</span>{" "}
                  <span className="text-cyan-300 font-mono">{vaultPath}</span>
                </div>
                <div>
                  <span className="text-slate-500">Agentes preinstalados:</span>{" "}
                  <span>GLaDOS (Core), @coder, @researcher</span>
                </div>
              </div>
            </div>
          )}

          {/* Footer actions */}
          <div className="flex items-center justify-between pt-3 border-t border-[#252e40]">
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s - 1) as 1 | 2 | 3)}
                className="px-4 py-2 rounded-lg text-sm text-slate-300 hover:text-white cursor-pointer"
              >
                Atrás
              </button>
            ) : (
              <div />
            )}

            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s + 1) as 1 | 2 | 3)}
                className="px-5 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold text-sm cursor-pointer"
              >
                Continuar
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleFinish(false)}
                className="px-5 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold text-sm flex items-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                Despertar a GLaDOS
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

