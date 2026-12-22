import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Database,
  Ear,
  FolderOpen,
  Globe,
  Info,
  KeyRound,
  Layers,
  LayoutGrid,
  Loader2,
  Mic,
  Monitor,
  Power,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  XCircle,
} from "lucide-react";
import {
  computeAcousticCalibration,
  type BrowserEngineStatus,
  type FinOpsSummary,
  type GladosConfig,
  type JanitorRunReport,
  type JanitorStatus,
  type PermissionMode,
  type PrivacyShieldStatus,
  type PrivacyTestResult,
  type WebSearchProvider,
  type WindowsIntegrationStatus,
} from "@glados/shared";
import { api } from "../api.js";
import {
  DEFAULT_NEURAL_VOICES,
  DEFAULT_VOICE_TIMINGS,
  loadVoicePrefs,
  saveVoicePrefs,
  speakTextWithSavedPrefs,
  type NeuralVoiceItem,
  type TtsEngine,
  type VoicePrefs,
} from "../hooks/useVoice.js";
import {
  playApertureWakeChime,
  recordAcousticWakeSample,
} from "../hooks/useWakeWord.js";

type SettingsSection = "general" | "windows" | "voice" | "system";

interface SettingsViewProps {
  config: GladosConfig;
  agentCount: number;
  toolCount: number;
  wsConnected: boolean;
  overlayAvailable: boolean;
  overlayRunning: boolean;
  overlayBusy: boolean;
  onToggleOverlay: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
  externalSectionRequest?: { section: SettingsSection; nonce: number } | null;
  onSelectSection?: (section: SettingsSection) => void;
}

export function SettingsView({
  config,
  agentCount,
  toolCount,
  wsConnected,
  overlayAvailable,
  overlayRunning,
  overlayBusy,
  onToggleOverlay,
  onRefreshConfig,
  externalSectionRequest,
  onSelectSection,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>(
    () => externalSectionRequest?.section ?? "general"
  );

  useEffect(() => {
    if (externalSectionRequest?.section) {
      setSection(externalSectionRequest.section);
    }
  }, [externalSectionRequest]);

  // General & Paths
  const [vaultPath, setVaultPath] = useState(config.vaultPath);
  const [workspacePath, setWorkspacePath] = useState(config.workspacePath);
  const [projectsRootPath, setProjectsRootPath] = useState(config.projectsRootPath ?? "");
  const [pickingProjectsRoot, setPickingProjectsRoot] = useState(false);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(config.permissionMode);
  const [autoCompactEnabled, setAutoCompactEnabled] = useState(config.autoCompactEnabled ?? true);
  const [autoCompactThresholdPercent, setAutoCompactThresholdPercent] = useState(
    config.autoCompactThresholdPercent ?? 80
  );
  const [keepRecentMessages, setKeepRecentMessages] = useState(config.keepRecentMessages ?? 8);
  const [webSearchProvider, setWebSearchProvider] = useState<WebSearchProvider>(
    config.webSearchProvider ?? "auto"
  );
  const [webSearchSearxngUrl, setWebSearchSearxngUrl] = useState(config.webSearchSearxngUrl ?? "");
  const [dailyCostAlertUsd, setDailyCostAlertUsd] = useState<number>(config.dailyCostAlertUsd ?? 0);
  const [hasTavilyKey, setHasTavilyKey] = useState(false);
  const [hasBraveKey, setHasBraveKey] = useState(false);
  const [tavilyDraft, setTavilyDraft] = useState("");
  const [braveDraft, setBraveDraft] = useState("");
  const [savingSearchKeys, setSavingSearchKeys] = useState(false);
  const [finOps, setFinOps] = useState<FinOpsSummary | null>(null);
  const [finOpsDays, setFinOpsDays] = useState<7 | 30 | 90>(30);
  const [loadingFinOps, setLoadingFinOps] = useState(false);

  // Phase 15: Semantic Vault, PrivacyShield & Janitor
  const [vaultSemanticSearchEnabled, setVaultSemanticSearchEnabled] = useState(
    config.vaultSemanticSearchEnabled ?? true
  );
  const [autoMemoryEnabled, setAutoMemoryEnabled] = useState(
    config.autoMemoryEnabled ?? true
  );
  const [autoMemoryAutoApprove, setAutoMemoryAutoApprove] = useState(
    config.autoMemoryAutoApprove ?? false
  );
  const [browserAllowedText, setBrowserAllowedText] = useState(
    (config.browserAllowedDomains ?? []).join(", ")
  );
  const [browserBlockedText, setBrowserBlockedText] = useState(
    (config.browserBlockedDomains ?? []).join(", ")
  );
  const [browserStatus, setBrowserStatus] = useState<BrowserEngineStatus | null>(null);
  const [privacyShieldEnabled, setPrivacyShieldEnabled] = useState(
    config.privacyShieldEnabled ?? true
  );
  const [privacyShieldRedactPii, setPrivacyShieldRedactPii] = useState(
    config.privacyShieldRedactPii ?? false
  );
  const [privacyStatus, setPrivacyStatus] = useState<PrivacyShieldStatus | null>(null);
  const [privacySample, setPrivacySample] = useState("");
  const [privacyTestOut, setPrivacyTestOut] = useState<PrivacyTestResult | null>(null);
  const [testingPrivacy, setTestingPrivacy] = useState(false);

  const [janitorAutoEnabled, setJanitorAutoEnabled] = useState(config.janitorAutoEnabled ?? true);
  const [janitorScreenshotsDays, setJanitorScreenshotsDays] = useState(
    config.janitorScreenshotsDays ?? 7
  );
  const [janitorToolResultsDays, setJanitorToolResultsDays] = useState(
    config.janitorToolResultsDays ?? 14
  );
  const [janitorTranscriptsDays, setJanitorTranscriptsDays] = useState(
    config.janitorTranscriptsDays ?? 90
  );
  const [janitorStatus, setJanitorStatus] = useState<JanitorStatus | null>(null);
  const [runningJanitor, setRunningJanitor] = useState(false);
  const [janitorReport, setJanitorReport] = useState<JanitorRunReport | null>(null);
  const [savingJanitorCfg, setSavingJanitorCfg] = useState(false);

  const [savingGeneral, setSavingGeneral] = useState(false);
  const [generalMsg, setGeneralMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reindexing, setReindexing] = useState(false);

  // Windows Integration
  const [winStatus, setWinStatus] = useState<WindowsIntegrationStatus | null>(null);
  const [winBusy, setWinBusy] = useState<string | null>(null);
  const [winMsg, setWinMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Voice & Audio
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs>(() => loadVoicePrefs());
  const [neuralVoices, setNeuralVoices] = useState<NeuralVoiceItem[]>(DEFAULT_NEURAL_VOICES);
  const [whisperStatus, setWhisperStatus] = useState<{
    ready: boolean;
    loading: boolean;
    model: string;
    cacheDir: string;
    error: string | null;
  } | null>(null);
  const [warmingWhisper, setWarmingWhisper] = useState(false);
  const [switchingWhisper, setSwitchingWhisper] = useState(false);
  const [whisperErr, setWhisperErr] = useState<string | null>(null);
  const [recordingSample, setRecordingSample] = useState(false);
  const [sampleStatus, setSampleStatus] = useState<string | null>(null);

  useEffect(() => {
    setVaultPath(config.vaultPath);
    setWorkspacePath(config.workspacePath);
    setProjectsRootPath(config.projectsRootPath ?? "");
    setPermissionMode(config.permissionMode);
    setAutoCompactEnabled(config.autoCompactEnabled ?? true);
    setAutoCompactThresholdPercent(config.autoCompactThresholdPercent ?? 80);
    setKeepRecentMessages(config.keepRecentMessages ?? 8);
    setWebSearchProvider(config.webSearchProvider ?? "auto");
    setWebSearchSearxngUrl(config.webSearchSearxngUrl ?? "");
    setDailyCostAlertUsd(config.dailyCostAlertUsd ?? 0);
    setVaultSemanticSearchEnabled(config.vaultSemanticSearchEnabled ?? true);
    setAutoMemoryEnabled(config.autoMemoryEnabled ?? true);
    setAutoMemoryAutoApprove(config.autoMemoryAutoApprove ?? false);
    setBrowserAllowedText((config.browserAllowedDomains ?? []).join(", "));
    setBrowserBlockedText((config.browserBlockedDomains ?? []).join(", "));
    setPrivacyShieldEnabled(config.privacyShieldEnabled ?? true);
    setPrivacyShieldRedactPii(config.privacyShieldRedactPii ?? false);
    setJanitorAutoEnabled(config.janitorAutoEnabled ?? true);
    setJanitorScreenshotsDays(config.janitorScreenshotsDays ?? 7);
    setJanitorToolResultsDays(config.janitorToolResultsDays ?? 14);
    setJanitorTranscriptsDays(config.janitorTranscriptsDays ?? 90);
  }, [
    config.vaultPath,
    config.workspacePath,
    config.projectsRootPath,
    config.permissionMode,
    config.autoCompactEnabled,
    config.autoCompactThresholdPercent,
    config.keepRecentMessages,
    config.webSearchProvider,
    config.webSearchSearxngUrl,
    config.dailyCostAlertUsd,
    config.vaultSemanticSearchEnabled,
    config.autoMemoryEnabled,
    config.autoMemoryAutoApprove,
    config.browserAllowedDomains,
    config.browserBlockedDomains,
    config.privacyShieldEnabled,
    config.privacyShieldRedactPii,
    config.janitorAutoEnabled,
    config.janitorScreenshotsDays,
    config.janitorToolResultsDays,
    config.janitorTranscriptsDays,
  ]);

  const loadFinOps = async (days: 7 | 30 | 90 = finOpsDays) => {
    setLoadingFinOps(true);
    try {
      const res = await api.getFinOpsSummary(days);
      setFinOps(res.summary);
    } catch {
      // ignore transient errors
    } finally {
      setLoadingFinOps(false);
    }
  };

  useEffect(() => {
    void api
      .getWindowsIntegration()
      .then((res) => setWinStatus(res.status))
      .catch(() => {});
    void api
      .listNeuralVoices()
      .then((res) => {
        if (res.voices.length > 0) setNeuralVoices(res.voices);
      })
      .catch(() => {});
    void api
      .getVoiceStatus()
      .then((res) => setWhisperStatus(res))
      .catch(() => {});
    void api
      .getWebSearchStatus()
      .then((res) => {
        setHasTavilyKey(res.hasTavilyKey);
        setHasBraveKey(res.hasBraveKey);
      })
      .catch(() => {});
    void api
      .getPrivacyStatus()
      .then((res) => setPrivacyStatus(res.status))
      .catch(() => {});
    void api
      .getJanitorStatus()
      .then((res) => setJanitorStatus(res.status))
      .catch(() => {});
    void api
      .getBrowserStatus()
      .then((res) => setBrowserStatus(res.status))
      .catch(() => {});
    void loadFinOps(30);

    const onVoicePrefsSync = () => setVoicePrefs(loadVoicePrefs());
    window.addEventListener("glados:voice-prefs-changed", onVoicePrefsSync);
    return () => window.removeEventListener("glados:voice-prefs-changed", onVoicePrefsSync);
  }, []);

  const updateVoice = (patch: Partial<VoicePrefs>) => {
    const updated = saveVoicePrefs(patch);
    setVoicePrefs(updated);
  };

  const handleSaveGeneral = async () => {
    setSavingGeneral(true);
    setGeneralMsg(null);
    try {
      await api.updateConfig({
        vaultPath: vaultPath.trim(),
        workspacePath: workspacePath.trim(),
        projectsRootPath: projectsRootPath.trim() || undefined,
        permissionMode,
        autoCompactEnabled,
        autoCompactThresholdPercent,
        keepRecentMessages,
        webSearchProvider,
        webSearchSearxngUrl: webSearchSearxngUrl.trim(),
        dailyCostAlertUsd: Math.max(0, Number(dailyCostAlertUsd) || 0),
        vaultSemanticSearchEnabled,
        autoMemoryEnabled,
        autoMemoryAutoApprove,
        browserAllowedDomains: browserAllowedText
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        browserBlockedDomains: browserBlockedText
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        privacyShieldEnabled,
        privacyShieldRedactPii,
      });
      await onRefreshConfig();
      void loadFinOps(finOpsDays);
      void api.getPrivacyStatus().then((r) => setPrivacyStatus(r.status)).catch(() => {});
      void api.getBrowserStatus().then((r) => setBrowserStatus(r.status)).catch(() => {});
      setGeneralMsg({ ok: true, text: "Ajustes generales guardados correctamente." });
      setTimeout(() => setGeneralMsg(null), 3000);
    } catch (err) {
      setGeneralMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleTestPrivacy = async () => {
    if (!privacySample.trim() || testingPrivacy) return;
    setTestingPrivacy(true);
    try {
      const res = await api.testPrivacyShield(privacySample, privacyShieldRedactPii);
      setPrivacyTestOut(res.result);
    } finally {
      setTestingPrivacy(false);
    }
  };

  const handleSaveJanitorConfig = async () => {
    setSavingJanitorCfg(true);
    try {
      await api.updateConfig({
        janitorAutoEnabled,
        janitorScreenshotsDays: Math.max(1, Math.min(365, Number(janitorScreenshotsDays) || 7)),
        janitorToolResultsDays: Math.max(1, Math.min(365, Number(janitorToolResultsDays) || 14)),
        janitorTranscriptsDays: Math.max(7, Math.min(3650, Number(janitorTranscriptsDays) || 90)),
      });
      await onRefreshConfig();
      const st = await api.getJanitorStatus();
      setJanitorStatus(st.status);
    } finally {
      setSavingJanitorCfg(false);
    }
  };

  const handleRunJanitor = async () => {
    if (runningJanitor) return;
    setRunningJanitor(true);
    try {
      const res = await api.runJanitor({ vacuum: true, dryRun: false });
      setJanitorReport(res.report);
      setJanitorStatus(res.status);
    } finally {
      setRunningJanitor(false);
    }
  };

  const formatBytes = (bytes: number): string => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const handleReindexVault = async () => {
    setReindexing(true);
    setGeneralMsg(null);
    try {
      const res = await api.reindexVault();
      setGeneralMsg({
        ok: true,
        text: `Vault reindexado correctamente (${res.count} notas en FTS5).`,
      });
    } catch (err) {
      setGeneralMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setReindexing(false);
    }
  };

  const handleToggleAutoStart = async (enabled: boolean) => {
    setWinBusy("autostart");
    setWinMsg(null);
    try {
      const res = await api.setWindowsAutoStart(enabled);
      setWinStatus(res.status);
      setWinMsg({
        ok: true,
        text: enabled
          ? "Inicio automático activado: GLaDOS arrancará silenciosamente en la bandeja del sistema con Windows."
          : "Inicio automático con Windows desactivado.",
      });
    } catch (err) {
      setWinMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setWinBusy(null);
    }
  };

  const handleToggleShortcut = async (target: "desktop" | "start_menu", enabled: boolean) => {
    setWinBusy(target);
    setWinMsg(null);
    try {
      const res = await api.setWindowsShortcut(target, enabled);
      setWinStatus(res.status);
      const label = target === "desktop" ? "Escritorio" : "Menú Inicio";
      setWinMsg({
        ok: true,
        text: enabled
          ? `Acceso directo creado en el ${label} (lanzamiento directo sin terminal).`
          : `Acceso directo eliminado del ${label}.`,
      });
    } catch (err) {
      setWinMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setWinBusy(null);
    }
  };

  const handleWarmupWhisper = async () => {
    setWarmingWhisper(true);
    setWhisperErr(null);
    try {
      await api.warmupVoice();
      const st = await api.getVoiceStatus();
      setWhisperStatus(st);
    } catch (err) {
      setWhisperErr(err instanceof Error ? err.message : String(err));
    } finally {
      setWarmingWhisper(false);
    }
  };

  const handleSelectWhisperModel = async (modelId: string) => {
    setSwitchingWhisper(true);
    setWhisperErr(null);
    try {
      const res = await api.setVoiceModel(modelId);
      setWhisperStatus(res.status);
    } catch (err) {
      setWhisperErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingWhisper(false);
    }
  };

  const handleRecordAcousticSample = async () => {
    if (recordingSample) return;
    setRecordingSample(true);
    setSampleStatus('Prepárate… di "Oye GLaDOS"');
    try {
      const tpl = await recordAcousticWakeSample({
        label: `Muestra #${voicePrefs.acousticTemplates.length + 1}`,
        micSensitivity: voicePrefs.micSensitivity,
        onStatus: (m) => setSampleStatus(m),
      });
      const nextList = [...voicePrefs.acousticTemplates, tpl].slice(-5);
      const calib = computeAcousticCalibration(nextList);
      const nextThreshold =
        nextList.length >= 2 ? calib.recommendedThreshold : voicePrefs.acousticThreshold;
      updateVoice({
        acousticTemplates: nextList,
        acousticThreshold: nextThreshold,
        wakeWordEnabled: true,
      });
      setSampleStatus(
        nextList.length >= 2 && calib.avgSelfDistance !== null
          ? `¡Muestra guardada! (${tpl.durationSec}s · ${nextList.length}/3). Auto-calibrado: dist media ${calib.avgSelfDistance.toFixed(2)} → umbral ${nextThreshold.toFixed(2)} (sincronizado con Overlay).`
          : `¡Muestra guardada! (${tpl.durationSec}s, ${tpl.frames.length} frames MFCC). Graba al menos 2 muestras más para auto-calibrar.`
      );
      void playApertureWakeChime();
    } catch (err) {
      setSampleStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setRecordingSample(false);
    }
  };

  const sections: Array<{
    id: SettingsSection;
    label: string;
    desc: string;
    icon: typeof Settings;
  }> = [
    {
      id: "general",
      label: "General y Seguridad",
      desc: "Rutas del Vault, Workspace y permisos HITL",
      icon: FolderOpen,
    },
    {
      id: "windows",
      label: "Windows y Overlay",
      desc: "Inicio con Windows, accesos directos y HUD",
      icon: Monitor,
    },
    {
      id: "voice",
      label: "Voz y Audio",
      desc: "TTS neuronal, filtro Aperture y Whisper local",
      icon: Volume2,
    },
    {
      id: "system",
      label: "Sistema",
      desc: "Estado del daemon, red y diagnóstico",
      icon: Info,
    },
  ];

  return (
    <div className="h-full flex overflow-hidden">
      {/* Settings Sidebar */}
      <aside className="w-64 shrink-0 border-r border-[#252e40] bg-[#0e121a] p-4 flex flex-col gap-4">
        <div className="px-2">
          <h1 className="text-base font-semibold text-white flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#ff8c1a]" />
            Ajustes
          </h1>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Preferencias del sistema operativo agéntico GLaDOS
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          {sections.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  onSelectSection?.(item.id);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-xl border transition cursor-pointer flex items-start gap-2.5 ${
                  active
                    ? "bg-[#1a2232] border-[#ff8c1a]/50 text-white"
                    : "bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-[#131823]"
                }`}
              >
                <Icon
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    active ? "text-[#ff8c1a]" : "text-slate-500"
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{item.label}</div>
                  <div className="text-[10px] text-slate-500 truncate">{item.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Settings Content */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {/* SECTION: GENERAL & SECURITY */}
          {section === "general" && (
            <>
              <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <FolderOpen className="w-4 h-4 text-[#ff8c1a]" />
                    Rutas de Memoria y Trabajo
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Define dónde guarda GLaDOS su cerebro Obsidian y cuál es la carpeta raíz sobre la que operan las herramientas de archivos y terminal.
                  </p>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Ruta del Vault Obsidian
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={vaultPath}
                        onChange={(e) => setVaultPath(e.target.value)}
                        className="flex-1 px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
                      />
                      <button
                        type="button"
                        disabled={reindexing}
                        onClick={() => void handleReindexVault()}
                        className="px-3 py-2 rounded-lg bg-[#171c28] hover:bg-[#1f2738] border border-[#252e40] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer shrink-0"
                        title="Reindexar notas Markdown en SQLite FTS5"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${reindexing ? "animate-spin" : ""}`} />
                        Reindexar
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Workspace de trabajo por defecto (Consola global)
                    </label>
                    <input
                      type="text"
                      value={workspacePath}
                      onChange={(e) => setWorkspacePath(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Workspace base de Proyectos (carpeta padre para nuevos proyectos y clones Git)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={projectsRootPath}
                        onChange={(e) => setProjectsRootPath(e.target.value)}
                        placeholder="C:\Users\Juanjo\Development\Projects"
                        className="flex-1 px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-sm text-white font-mono focus:outline-none focus:border-[#00c8ff]"
                      />
                      <button
                        type="button"
                        disabled={pickingProjectsRoot}
                        onClick={async () => {
                          setPickingProjectsRoot(true);
                          try {
                            const res = await api.pickProjectFolder(
                              projectsRootPath.trim() || undefined
                            );
                            if (res.path) setProjectsRootPath(res.path);
                          } finally {
                            setPickingProjectsRoot(false);
                          }
                        }}
                        className="px-3 py-2 rounded-lg bg-[#171c28] hover:bg-[#1f2738] border border-[#252e40] hover:border-[#00c8ff] text-xs text-cyan-200 flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {pickingProjectsRoot ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5" />
                        )}
                        Elegir…
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Al crear un proyecto por nombre o clonar un repositorio Git sin ruta personalizada, GLaDOS creará su carpeta automáticamente dentro de este directorio.
                    </p>
                  </div>
                </div>
              </section>

              <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#00c8ff]" />
                    Política de Permisos (HITL)
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Controla si GLaDOS debe pedir tu aprobación explícita antes de ejecutar comandos de terminal, editar archivos o enviar mensajes por canales externos.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setPermissionMode("ask")}
                    className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                      permissionMode === "ask"
                        ? "bg-[#1a2232] border-[#ff8c1a] text-white"
                        : "bg-[#151a25] border-[#252e40] text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    <div className="text-xs font-semibold">Preguntar antes de actuar (Recomendado)</div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Las acciones de solo lectura se ejecutan al instante; ediciones, terminal y envíos a canales piden confirmación.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPermissionMode("auto")}
                    className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                      permissionMode === "auto"
                        ? "bg-[#1a2232] border-[#00c8ff] text-white"
                        : "bg-[#151a25] border-[#252e40] text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    <div className="text-xs font-semibold">Autónomo</div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Ejecuta herramientas sin preguntar en la consola local. Las rutinas Cron siguen aisladas salvo que lo actives por rutina.
                    </p>
                  </button>
                </div>

                <div className="pt-3 border-t border-[#252e40] space-y-3">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Auto-compactación inteligente de contexto (system-compactor)
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Compacta automáticamente cuando la sesión supera el % de la ventana real del modelo activo, archivando siempre la transcripción íntegra en disco.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoCompactEnabled}
                      onChange={(e) => setAutoCompactEnabled(e.target.checked)}
                      className="accent-[#00c8ff] w-4 h-4"
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                        <span>Umbral de auto-compactación</span>
                        <span className="font-mono text-cyan-300">
                          {autoCompactThresholdPercent}% de ventana
                        </span>
                      </div>
                      <input
                        type="range"
                        min={50}
                        max={92}
                        step={2}
                        disabled={!autoCompactEnabled}
                        value={autoCompactThresholdPercent}
                        onChange={(e) => setAutoCompactThresholdPercent(Number(e.target.value))}
                        className="w-full accent-[#00c8ff] disabled:opacity-40"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                        <span>Mensajes recientes intactos</span>
                        <span className="font-mono text-[#ff8c1a]">{keepRecentMessages} msgs</span>
                      </div>
                      <input
                        type="range"
                        min={2}
                        max={20}
                        step={2}
                        value={keepRecentMessages}
                        onChange={(e) => setKeepRecentMessages(Number(e.target.value))}
                        className="w-full accent-[#ff8c1a]"
                      />
                    </div>
                  </div>
                  <div className="pt-3 border-t border-[#1e2638] grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-white mb-1 flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 text-[#00c8ff]" />
                        Buscador Web nativo (web_search)
                      </label>
                      <select
                        value={webSearchProvider}
                        onChange={(e) => setWebSearchProvider(e.target.value as WebSearchProvider)}
                        className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
                      >
                        <option value="auto">Automático (SearXNG / Tavily / Brave → DuckDuckGo gratis)</option>
                        <option value="duckduckgo">DuckDuckGo / Bing (cero API keys)</option>
                        <option value="searxng">SearXNG propio</option>
                        <option value="tavily">Tavily API</option>
                        <option value="brave">Brave Search API</option>
                      </select>
                      {(webSearchProvider === "searxng" || webSearchProvider === "auto") && (
                        <input
                          type="text"
                          value={webSearchSearxngUrl}
                          onChange={(e) => setWebSearchSearxngUrl(e.target.value)}
                          placeholder="URL SearXNG opcional (ej. http://localhost:8080)"
                          className="mt-2 w-full px-3 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-white mb-1 flex items-center gap-1.5">
                        <BarChart3 className="w-3.5 h-3.5 text-[#ff8c1a]" />
                        Alerta de gasto diario Cloud (USD)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        value={dailyCostAlertUsd}
                        onChange={(e) => setDailyCostAlertUsd(Math.max(0, Number(e.target.value) || 0))}
                        className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#ff8c1a]"
                      />
                      <p className="text-[10px] text-slate-500 mt-1">
                        0 = desactivada. Solo aplica a APIs de pago (Ollama y suscripciones CLI/OAuth computan $0).
                      </p>
                    </div>
                  </div>

                  {/* Optional encrypted Tavily / Brave API keys */}
                  <div className="p-3 rounded-xl bg-[#0e121a] border border-[#20293b] space-y-2">
                    <div className="text-[11px] font-medium text-slate-300 flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-amber-300" />
                      API Keys opcionales de búsqueda web (cifradas AES-256-GCM)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="password"
                        value={tavilyDraft}
                        onChange={(e) => setTavilyDraft(e.target.value)}
                        placeholder={hasTavilyKey ? "Tavily: •••••••• (guardada)" : "Tavily API Key (opcional)"}
                        className="px-2.5 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                      />
                      <input
                        type="password"
                        value={braveDraft}
                        onChange={(e) => setBraveDraft(e.target.value)}
                        placeholder={hasBraveKey ? "Brave: •••••••• (guardada)" : "Brave Search Key (opcional)"}
                        className="px-2.5 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                      />
                    </div>
                    {(tavilyDraft.trim() || braveDraft.trim()) && (
                      <button
                        type="button"
                        disabled={savingSearchKeys}
                        onClick={async () => {
                          setSavingSearchKeys(true);
                          try {
                            const res = await api.saveWebSearchKeys({
                              ...(tavilyDraft.trim() ? { tavilyApiKey: tavilyDraft.trim() } : {}),
                              ...(braveDraft.trim() ? { braveApiKey: braveDraft.trim() } : {}),
                            });
                            setHasTavilyKey(res.hasTavilyKey);
                            setHasBraveKey(res.hasBraveKey);
                            setTavilyDraft("");
                            setBraveDraft("");
                            setGeneralMsg({ ok: true, text: "Claves de búsqueda web guardadas cifradas." });
                          } finally {
                            setSavingSearchKeys(false);
                          }
                        }}
                        className="px-3 py-1 rounded-lg bg-[#1b2436] hover:bg-[#24324a] border border-cyan-700/50 text-[11px] text-cyan-200 cursor-pointer disabled:opacity-50"
                      >
                        Guardar claves de búsqueda
                      </button>
                    )}
                  </div>
                </div>

                {/* Phase 15: PrivacyShield & Hybrid Semantic Vault */}
                <div className="pt-4 border-t border-[#252e40] space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        Escudo de Privacidad (PrivacyShield) y Búsqueda Semántica
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Redacta automáticamente API keys, tokens, claves privadas y contraseñas antes de enviar contexto a modelos Cloud (no afecta a Ollama / LM Studio).
                      </p>
                    </div>
                    {privacyStatus && privacyStatus.totalRedactions > 0 && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-700/60 text-emerald-300 font-mono shrink-0">
                        {privacyStatus.totalRedactions} secretos bloqueados
                      </span>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={privacyShieldEnabled}
                        onChange={(e) => setPrivacyShieldEnabled(e.target.checked)}
                        className="accent-emerald-400"
                      />
                      <span>Activar Escudo de Privacidad para modelos Cloud (API keys, JWT, PEM, URIs con contraseña)</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer pl-5">
                      <input
                        type="checkbox"
                        disabled={!privacyShieldEnabled}
                        checked={privacyShieldRedactPii}
                        onChange={(e) => setPrivacyShieldRedactPii(e.target.checked)}
                        className="accent-amber-400"
                      />
                      <span>Redactar también PII personal (tarjetas Luhn, IBAN, DNI/NIE y correos electrónicos)</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={vaultSemanticSearchEnabled}
                        onChange={(e) => setVaultSemanticSearchEnabled(e.target.checked)}
                        className="accent-purple-400"
                      />
                      <span>Activar búsqueda semántica híbrida en el Vault (embeddings locales multilingües + FTS5)</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={autoMemoryEnabled}
                        onChange={(e) => setAutoMemoryEnabled(e.target.checked)}
                        className="accent-cyan-400"
                      />
                      <span>Activar Auto-Memory duradera (`_memory/MEMORY.md` inyectado en cada sesión + extracción continua)</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer pl-5">
                      <input
                        type="checkbox"
                        disabled={!autoMemoryEnabled}
                        checked={autoMemoryAutoApprove}
                        onChange={(e) => setAutoMemoryAutoApprove(e.target.checked)}
                        className="accent-[#ff8c1a]"
                      />
                      <span>Auto-aprobar propuestas de Auto-Memory y `/learn` (sin pasar por la bandeja manual `write_approval`)</span>
                    </label>
                  </div>

                  <div className="p-3 rounded-xl bg-[#0e121a] border border-[#20293b] space-y-2">
                    <div className="text-[11px] text-slate-400">
                      Probar Escudo de Privacidad (100% local, no envía nada):
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={privacySample}
                        onChange={(e) => setPrivacySample(e.target.value)}
                        placeholder="Ej: OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop postgres://admin:s3cr3t@db/app"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        disabled={!privacySample.trim() || testingPrivacy}
                        onClick={() => void handleTestPrivacy()}
                        className="px-3 py-1.5 rounded-lg bg-[#171c28] hover:bg-[#1f293b] border border-emerald-700/60 text-xs text-emerald-200 cursor-pointer disabled:opacity-40"
                      >
                        Probar
                      </button>
                    </div>
                    {privacyTestOut && (
                      <div className="p-2.5 rounded-lg bg-[#090b10] border border-[#1f293a] space-y-1">
                        <div className="text-[10px] text-emerald-300 font-mono">
                          Redacciones detectadas: {privacyTestOut.totalRedactions}
                          {Object.keys(privacyTestOut.categories).length > 0 &&
                            ` (${Object.entries(privacyTestOut.categories)
                              .map(([k, v]) => `${k}: ${v}`)
                              .join(", ")})`}
                        </div>
                        <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-all">
                          {privacyTestOut.sanitized}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>

                {/* Phase 29: Native CDP Browser Engine (Local Chrome/Edge) */}
                <div className="p-4 rounded-xl bg-[#090b10] border border-[#252e40] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Globe className="w-4 h-4 text-[#00c8ff]" />
                      Motor de Navegador Web CDP (Chrome / Edge local)
                    </div>
                    <span
                      className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                        browserStatus?.available
                          ? "bg-emerald-950/60 border-emerald-600/50 text-emerald-300"
                          : "bg-slate-800 border-slate-600 text-slate-400"
                      }`}
                    >
                      {browserStatus?.available
                        ? `${browserStatus.browserName} detectado`
                        : "Sin navegador Chromium detectado"}
                    </span>
                  </div>
                  {browserStatus?.executablePath && (
                    <div className="text-[10px] font-mono text-slate-500 truncate" title={browserStatus.executablePath}>
                      {browserStatus.executablePath}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Dominios permitidos (opcional · vacío = cualquiera)
                      </label>
                      <input
                        type="text"
                        value={browserAllowedText}
                        onChange={(e) => setBrowserAllowedText(e.target.value)}
                        placeholder="ej. github.com, docs.python.org"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#11151e] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Dominios bloqueados (separados por coma)
                      </label>
                      <input
                        type="text"
                        value={browserBlockedText}
                        onChange={(e) => setBrowserBlockedText(e.target.value)}
                        placeholder="ej. intranet.local, pagos.ejemplo.com"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#11151e] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  {browserStatus && browserStatus.activeSessions.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-[#0e121a] border border-[#20293b] space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-cyan-200 font-medium">
                          Sesiones CDP activas ({browserStatus.activeSessions.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .closeAllBrowserSessions()
                              .then((r) => setBrowserStatus(r.status))
                          }
                          className="text-[10px] text-red-300 hover:underline cursor-pointer"
                        >
                          Cerrar todas
                        </button>
                      </div>
                      {browserStatus.activeSessions.map((s) => (
                        <div
                          key={s.sessionId}
                          className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-300"
                        >
                          <span className="truncate">
                            [{s.sessionId}] {s.url}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void api
                                .closeBrowserSession(s.sessionId)
                                .then((r) => setBrowserStatus(r.status))
                            }
                            className="text-[10px] text-slate-400 hover:text-red-300 shrink-0 cursor-pointer"
                          >
                            Cerrar
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2">
                  <div>
                    {generalMsg && (
                      <span
                        className={`text-xs flex items-center gap-1.5 ${
                          generalMsg.ok ? "text-emerald-400" : "text-red-400"
                        }`}
                      >
                        {generalMsg.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        {generalMsg.text}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={savingGeneral}
                    onClick={() => void handleSaveGeneral()}
                    className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {savingGeneral ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    Guardar ajustes
                  </button>
                </div>
              </section>
            </>
          )}

          {/* SECTION: WINDOWS & OVERLAY */}
          {section === "windows" && (
            <>
              <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-white flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-[#ff8c1a]" />
                      Integración con Windows (Cero terminal)
                    </h2>
                    <p className="text-xs text-slate-400 mt-1">
                      Ejecuta GLaDOS como aplicación nativa de Windows sin abrir ninguna ventana de PowerShell ni CMD. El daemon arranca en segundo plano y el Overlay queda listo en la bandeja del sistema.
                    </p>
                  </div>
                  {winStatus && (
                    <span
                      className={`shrink-0 text-[11px] px-2.5 py-1 rounded-full border ${
                        winStatus.daemonBuilt && winStatus.webBuilt && winStatus.electronAvailable
                          ? "bg-emerald-950/50 text-emerald-300 border-emerald-700/50"
                          : "bg-amber-950/50 text-amber-300 border-amber-700/50"
                      }`}
                    >
                      {winStatus.daemonBuilt && winStatus.webBuilt && winStatus.electronAvailable
                        ? "Listo para lanzar"
                        : "Ejecuta npm run build"}
                    </span>
                  )}
                </div>

                {!winStatus?.supported ? (
                  <div className="text-xs text-slate-400 bg-[#151a25] border border-[#252e40] rounded-xl p-4">
                    La creación automática de accesos directos y arranque de sesión solo está disponible en Windows.
                  </div>
                ) : (
                  <>
                    {(!winStatus.daemonBuilt || !winStatus.webBuilt) && (
                      <div className="text-xs text-amber-200 bg-amber-950/30 border border-amber-700/40 rounded-lg px-3 py-2">
                        Para que el acceso directo arranque sin modo desarrollo, ejecuta una vez{" "}
                        <code className="font-mono text-amber-100">npm run build</code> en la carpeta del proyecto.
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40] flex flex-col justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                              <Power className="w-3.5 h-3.5 text-[#00c8ff]" />
                              Arrancar con Windows
                            </span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full ${
                                winStatus.autoStartEnabled
                                  ? "bg-emerald-950/70 text-emerald-300"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {winStatus.autoStartEnabled ? "Activo" : "Inactivo"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Inicia minimizado en la bandeja del sistema con rutinas Cron y canales móviles activos.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={winBusy !== null || !winStatus.electronAvailable}
                          onClick={() => void handleToggleAutoStart(!winStatus.autoStartEnabled)}
                          className={`w-full py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                            winStatus.autoStartEnabled
                              ? "bg-[#1d2433] hover:bg-red-950/60 border border-[#2f3b52] hover:border-red-700/60 text-slate-200"
                              : "bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11]"
                          }`}
                        >
                          {winBusy === "autostart" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {winStatus.autoStartEnabled
                            ? "Desactivar inicio automático"
                            : "Activar con Windows"}
                        </button>
                      </div>

                      <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40] flex flex-col justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                              <Monitor className="w-3.5 h-3.5 text-[#ff8c1a]" />
                              Escritorio
                            </span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full ${
                                winStatus.desktopShortcutExists
                                  ? "bg-emerald-950/70 text-emerald-300"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {winStatus.desktopShortcutExists ? "Creado" : "No creado"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Crea un icono <span className="font-mono text-slate-300">GLaDOS</span> con el ojo de Aperture en tu Escritorio.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={winBusy !== null || !winStatus.electronAvailable}
                          onClick={() =>
                            void handleToggleShortcut("desktop", !winStatus.desktopShortcutExists)
                          }
                          className={`w-full py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                            winStatus.desktopShortcutExists
                              ? "bg-[#1d2433] hover:bg-red-950/60 border border-[#2f3b52] hover:border-red-700/60 text-slate-200"
                              : "bg-[#171c28] hover:bg-[#1f2738] border border-[#00c8ff]/60 text-cyan-200"
                          }`}
                        >
                          {winBusy === "desktop" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {winStatus.desktopShortcutExists
                            ? "Quitar del Escritorio"
                            : "Crear en Escritorio"}
                        </button>
                      </div>

                      <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40] flex flex-col justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                              <LayoutGrid className="w-3.5 h-3.5 text-[#00c8ff]" />
                              Menú Inicio
                            </span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full ${
                                winStatus.startMenuShortcutExists
                                  ? "bg-emerald-950/70 text-emerald-300"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {winStatus.startMenuShortcutExists ? "Creado" : "No creado"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Permite pulsar la tecla Windows, escribir <span className="font-mono text-slate-300">GLaDOS</span> y abrirlo al instante.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={winBusy !== null || !winStatus.electronAvailable}
                          onClick={() =>
                            void handleToggleShortcut(
                              "start_menu",
                              !winStatus.startMenuShortcutExists
                            )
                          }
                          className={`w-full py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                            winStatus.startMenuShortcutExists
                              ? "bg-[#1d2433] hover:bg-red-950/60 border border-[#2f3b52] hover:border-red-700/60 text-slate-200"
                              : "bg-[#171c28] hover:bg-[#1f2738] border border-[#00c8ff]/60 text-cyan-200"
                          }`}
                        >
                          {winBusy === "start_menu" && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          {winStatus.startMenuShortcutExists
                            ? "Quitar del Menú Inicio"
                            : "Añadir al Menú Inicio"}
                        </button>
                      </div>
                    </div>

                    {winMsg && (
                      <div
                        className={`text-xs flex items-center gap-2 ${
                          winMsg.ok ? "text-emerald-400" : "text-red-400"
                        }`}
                      >
                        {winMsg.ok ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 shrink-0" />
                        )}
                        <span>{winMsg.text}</span>
                      </div>
                    )}
                  </>
                )}
              </section>

              {/* Overlay Companion Status & Hotkeys */}
              <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[#00c8ff]" />
                      Overlay HUD Flotante y Atajos Globales
                    </h3>
                    <p className="text-xs text-slate-400 mt-1">
                      Invoca a GLaDOS desde cualquier aplicación o juego en Windows.
                    </p>
                  </div>
                  {overlayAvailable && (
                    <button
                      type="button"
                      disabled={overlayBusy}
                      onClick={() => void onToggleOverlay()}
                      className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer border disabled:opacity-50 ${
                        overlayRunning
                          ? "bg-emerald-950/50 border-emerald-600/60 text-emerald-200 hover:bg-red-950/50 hover:border-red-600/60 hover:text-red-200"
                          : "bg-[#171c28] border-[#00c8ff]/60 text-cyan-200 hover:bg-[#1f2738]"
                      }`}
                    >
                      {overlayBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {overlayRunning ? "Cerrar Overlay HUD" : "Abrir Overlay HUD"}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="font-mono text-[#ff8c1a] font-semibold">Alt + Space</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Mostrar / ocultar HUD flotante
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="font-mono text-[#00c8ff] font-semibold">Ctrl + Shift + G</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Atajo alternativo universal
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="font-mono text-red-400 font-semibold">Ctrl + Shift + Esc</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Kill Switch de emergencia
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {/* SECTION: VOICE & AUDIO */}
          {section === "voice" && (
            <>
              <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-white flex items-center gap-2">
                      <Volume2 className="w-4 h-4 text-[#ff8c1a]" />
                      Síntesis de Voz (TTS)
                    </h2>
                    <p className="text-xs text-slate-400 mt-1">
                      Se sincroniza en tiempo real con la Consola, el Overlay HUD y los recordatorios hablados.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      speakTextWithSavedPrefs(
                        "Sistemas vocales de Aperture Science calibrados y operativos."
                      )
                    }
                    className="px-3.5 py-2 rounded-lg bg-[#171c28] hover:bg-[#1f2738] border border-[#00c8ff]/60 text-xs font-semibold text-cyan-200 flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Probar voz
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="p-3 rounded-xl bg-[#151a25] border border-[#252e40] flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-white">Respuesta por voz activa</div>
                      <div className="text-[11px] text-slate-400">
                        Leer automáticamente las respuestas en la consola
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={voicePrefs.voiceOutputEnabled}
                      onChange={(e) => updateVoice({ voiceOutputEnabled: e.target.checked })}
                      className="accent-[#ff8c1a] w-4 h-4"
                    />
                  </label>

                  <label className="p-3 rounded-xl bg-[#151a25] border border-[#252e40] flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-white">Modo manos libres</div>
                      <div className="text-[11px] text-slate-400">
                        Reactiva el micrófono al terminar de hablar GLaDOS
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={voicePrefs.handsFreeMode}
                      onChange={(e) => updateVoice({ handsFreeMode: e.target.checked })}
                      className="accent-[#00c8ff] w-4 h-4"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Motor de voz
                    </label>
                    <select
                      value={voicePrefs.ttsEngine}
                      onChange={(e) => updateVoice({ ttsEngine: e.target.value as TtsEngine })}
                      className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-white"
                    >
                      <option value="edge-neural">Neuronal (Edge Neural · Recomendado)</option>
                      <option value="browser">Sistema / Navegador (100% offline)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Voz neuronal
                    </label>
                    <select
                      value={voicePrefs.neuralVoice}
                      onChange={(e) => updateVoice({ neuralVoice: e.target.value })}
                      disabled={voicePrefs.ttsEngine !== "edge-neural"}
                      className="w-full px-3 py-2 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-white disabled:opacity-50"
                    >
                      {neuralVoices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label className="p-3 rounded-xl bg-[#151a25] border border-[#252e40] flex items-center justify-between gap-3 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="w-4 h-4 text-[#ff8c1a] shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Filtro vocal Aperture / GLaDOS
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Aplica resonancia metálica y ecualización de megafonía en tiempo real vía Web Audio
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={voicePrefs.gladosEffect}
                    onChange={(e) => updateVoice({ gladosEffect: e.target.checked })}
                    className="accent-[#ff8c1a] w-4 h-4"
                  />
                </label>

                <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40] space-y-2.5">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div className="flex items-center gap-2.5">
                      <Ear className="w-4 h-4 text-[#00c8ff] shrink-0" />
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Palabra de activación en el Overlay (Wake Word)
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Escucha local ligera (Whisper + VAD): di{" "}
                          <span className="font-mono text-slate-200">"Oye GLaDOS"</span> o{" "}
                          <span className="font-mono text-slate-200">"Hey GLaDOS"</span> para despertar el HUD sin tocar el teclado
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={voicePrefs.wakeWordEnabled}
                      onChange={(e) => updateVoice({ wakeWordEnabled: e.target.checked })}
                      className="accent-[#00c8ff] w-4 h-4"
                    />
                  </label>

                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Frases de activación personalizadas (separadas por coma)
                    </label>
                    <input
                      type="text"
                      value={voicePrefs.wakeWordPhrases}
                      onChange={(e) => updateVoice({ wakeWordPhrases: e.target.value })}
                      placeholder="hey glados, oye glados"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#0d111a] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#00c8ff]"
                    />
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                      <span className="text-[10px] text-slate-500">Presets rápidos:</span>
                      {[
                        { label: "Oye GLaDOS", value: "hey glados, oye glados" },
                        { label: "Oye Gladys", value: "oye gladys, hey gladys, oye glados" },
                        { label: "Oye Asistente", value: "oye asistente, hey asistente, oye glados" },
                        { label: "Oye Jarvis", value: "oye jarvis, hey jarvis, oye glados" },
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => updateVoice({ wakeWordPhrases: preset.value })}
                          className="text-[10px] px-2 py-0.5 rounded-md bg-[#111622] hover:bg-[#1a2232] border border-[#252e40] hover:border-[#00c8ff]/60 text-slate-300 cursor-pointer"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Acoustic Voice Fingerprint Trainer (MFCC + DTW) */}
                  <div className="pt-2 border-t border-[#252e40]/80 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-[11px] font-semibold text-white flex items-center gap-1.5">
                          <Mic className="w-3.5 h-3.5 text-[#ff8c1a]" />
                          Huella acústica de tu voz (instantánea · ~15 ms)
                        </div>
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          Graba 3 veces <span className="font-mono text-slate-200">"Oye GLaDOS"</span> con tu voz natural. Detecta directamente el sonido de tu voz (MFCC + DTW) sin depender del diccionario español de Whisper.
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-[10px] font-mono px-2 py-0.5 rounded-full ${
                          voicePrefs.acousticTemplates.length >= 3
                            ? "bg-emerald-950/70 text-emerald-300 border border-emerald-700/50"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {voicePrefs.acousticTemplates.length}/3 muestras
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={recordingSample}
                        onClick={() => void handleRecordAcousticSample()}
                        className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {recordingSample ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Mic className="w-3.5 h-3.5" />
                        )}
                        {recordingSample
                          ? "Escuchando muestra…"
                          : `Grabar muestra ${Math.min(voicePrefs.acousticTemplates.length + 1, 5)}`}
                      </button>

                      {voicePrefs.acousticTemplates.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            updateVoice({ acousticTemplates: [] });
                            setSampleStatus("Muestras acústicas eliminadas.");
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-[#111622] hover:bg-red-950/50 border border-[#252e40] hover:border-red-700/60 text-xs text-slate-300 cursor-pointer"
                        >
                          Borrar muestras
                        </button>
                      )}

                      <div className="flex items-center gap-2 ml-auto text-[11px] text-slate-300">
                        <span>Tolerancia:</span>
                        <input
                          type="range"
                          min={0.18}
                          max={0.58}
                          step={0.01}
                          value={voicePrefs.acousticThreshold}
                          onChange={(e) =>
                            updateVoice({ acousticThreshold: Number(e.target.value) })
                          }
                          className="w-24 accent-[#00c8ff]"
                          title="Más bajo = más estricto · Más alto = más flexible"
                        />
                        <span className="font-mono text-cyan-300 w-9">
                          {voicePrefs.acousticThreshold.toFixed(2)}
                        </span>
                      </div>
                    </div>

                    {sampleStatus && (
                      <div className="text-[11px] text-cyan-200">{sampleStatus}</div>
                    )}
                  </div>

                  {/* Customizable Wake Word & Listening Timings */}
                  <div className="pt-2 border-t border-[#252e40]/80 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-300">
                        Tiempos de escucha y sensibilidad del micrófono
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void playApertureWakeChime()}
                          className="text-[11px] text-cyan-300 hover:text-white underline cursor-pointer"
                        >
                          Probar tono
                        </button>
                        <button
                          type="button"
                          onClick={() => updateVoice({ ...DEFAULT_VOICE_TIMINGS })}
                          className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                        >
                          Restablecer
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                          <span>Pausa tras "Oye GLaDOS"</span>
                          <span className="font-mono text-cyan-300">
                            {voicePrefs.wakeSilenceMs} ms
                          </span>
                        </div>
                        <input
                          type="range"
                          min={250}
                          max={1200}
                          step={50}
                          value={voicePrefs.wakeSilenceMs}
                          onChange={(e) =>
                            updateVoice({ wakeSilenceMs: Number(e.target.value) })
                          }
                          className="w-full accent-[#00c8ff]"
                        />
                        <div className="text-[10px] text-slate-500">
                          Más bajo = tono más rápido tras decir "Oye GLaDOS"
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                          <span>Espera inicial tras el tono</span>
                          <span className="font-mono text-[#ff8c1a]">
                            {(voicePrefs.sttInitialWaitMs / 1000).toFixed(1)} s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={3000}
                          max={15000}
                          step={500}
                          value={voicePrefs.sttInitialWaitMs}
                          onChange={(e) =>
                            updateVoice({ sttInitialWaitMs: Number(e.target.value) })
                          }
                          className="w-full accent-[#ff8c1a]"
                        />
                        <div className="text-[10px] text-slate-500">
                          Tiempo máximo que te espera para empezar a hablar
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                          <span>Pausa al terminar tu frase</span>
                          <span className="font-mono text-[#ff8c1a]">
                            {(voicePrefs.sttEndSilenceMs / 1000).toFixed(2)} s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={700}
                          max={3500}
                          step={100}
                          value={voicePrefs.sttEndSilenceMs}
                          onChange={(e) =>
                            updateVoice({ sttEndSilenceMs: Number(e.target.value) })
                          }
                          className="w-full accent-[#ff8c1a]"
                        />
                        <div className="text-[10px] text-slate-500">
                          Silencio antes de cortar y enviar el mensaje
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                          <span>Umbral de micrófono (VAD)</span>
                          <span className="font-mono text-cyan-300">
                            {voicePrefs.micSensitivity.toFixed(3)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.005}
                          max={0.035}
                          step={0.001}
                          value={voicePrefs.micSensitivity}
                          onChange={(e) =>
                            updateVoice({ micSensitivity: Number(e.target.value) })
                          }
                          className="w-full accent-[#00c8ff]"
                        />
                        <div className="text-[10px] text-slate-500">
                          Izquierda = más sensible · Derecha = ignora más ruido
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div>
                    <div className="flex justify-between text-xs text-slate-300 mb-1">
                      <span>Velocidad</span>
                      <span className="font-mono text-slate-400">{voicePrefs.rate.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      min={0.65}
                      max={1.5}
                      step={0.05}
                      value={voicePrefs.rate}
                      onChange={(e) => updateVoice({ rate: Number(e.target.value) })}
                      className="w-full accent-[#ff8c1a]"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-xs text-slate-300 mb-1">
                      <span>Tono (Pitch)</span>
                      <span className="font-mono text-slate-400">{voicePrefs.pitch.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.6}
                      max={1.4}
                      step={0.02}
                      value={voicePrefs.pitch}
                      onChange={(e) => updateVoice({ pitch: Number(e.target.value) })}
                      className="w-full accent-[#00c8ff]"
                    />
                  </div>
                </div>
              </section>

              <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      <Mic className="w-4 h-4 text-[#00c8ff]" />
                      Reconocimiento de Voz Local (Whisper ONNX)
                    </h3>
                    <p className="text-xs text-slate-400 mt-1">
                      Usado por el Overlay HUD y por las notas de voz de Telegram y WhatsApp 100% en local.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={warmingWhisper || whisperStatus?.ready}
                    onClick={() => void handleWarmupWhisper()}
                    className="px-3 py-1.5 rounded-lg bg-[#171c28] hover:bg-[#1f2738] border border-[#252e40] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {warmingWhisper && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {whisperStatus?.ready ? "Modelo listo" : "Precargar modelo"}
                  </button>
                </div>

                {whisperStatus && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      {[
                        {
                          id: "onnx-community/whisper-base",
                          title: "Whisper Base (Rápido)",
                          desc: "~74M q8 · ~0.4s por audio · ideal para baja latencia",
                        },
                        {
                          id: "Xenova/whisper-small",
                          title: "Whisper Small (Precisión Español)",
                          desc: "~244M q8 · ~0.9s · reconoce mucho mejor español rápido y nombres propios",
                        },
                      ].map((opt) => {
                        const selected = whisperStatus.model === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={switchingWhisper}
                            onClick={() => void handleSelectWhisperModel(opt.id)}
                            className={`p-3 rounded-xl border text-left transition cursor-pointer disabled:opacity-50 ${
                              selected
                                ? "bg-[#1a2232] border-[#00c8ff] text-white"
                                : "bg-[#151a25] border-[#252e40] text-slate-300 hover:border-slate-500"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-xs">{opt.title}</span>
                              {selected && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-950/80 text-cyan-300">
                                  Activo
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-1">{opt.desc}</div>
                          </button>
                        );
                      })}
                    </div>

                    {switchingWhisper && (
                      <div className="text-xs text-cyan-300 flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Descargando / cargando modelo Whisper seleccionado (la primera vez puede tardar ~20–40 s)…
                      </div>
                    )}

                    {whisperErr && <div className="text-xs text-red-400">{whisperErr}</div>}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                        <div className="text-[11px] text-slate-500">Modelo activo</div>
                        <div className="font-mono text-slate-200 mt-0.5 truncate">
                          {whisperStatus.model}
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                        <div className="text-[11px] text-slate-500">Estado</div>
                        <div
                          className={`font-semibold mt-0.5 ${
                            whisperStatus.ready ? "text-emerald-400" : "text-amber-300"
                          }`}
                        >
                          {whisperStatus.ready
                            ? "Cargado en memoria"
                            : whisperStatus.loading
                              ? "Cargando…"
                              : "Bajo demanda (se carga al primer audio)"}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}

          {/* SECTION: SYSTEM */}
          {section === "system" && (
            <>
            <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div>
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#00c8ff]" />
                  Estado del Núcleo GLaDOS
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Información técnica del daemon local y recursos activos.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                  <div className="text-[11px] text-slate-500">Daemon</div>
                  <div
                    className={`text-sm font-semibold mt-0.5 ${
                      wsConnected ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {wsConnected ? "Online" : "Desconectado"}
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                  <div className="text-[11px] text-slate-500">Puerto local</div>
                  <div className="text-sm font-mono text-white mt-0.5">:{config.port}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                  <div className="text-[11px] text-slate-500">Agentes</div>
                  <div className="text-sm font-semibold text-white mt-0.5">{agentCount}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                  <div className="text-[11px] text-slate-500">Herramientas</div>
                  <div className="text-sm font-semibold text-white mt-0.5">{toolCount}</div>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40] space-y-1.5 text-xs">
                <div className="flex justify-between gap-4">
                  <span className="text-slate-400">Modelo por defecto</span>
                  <span className="font-mono text-slate-200">{config.defaultModel}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-400">Vault activo</span>
                  <span className="font-mono text-slate-200 truncate">{config.vaultPath}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-400">Workspace global</span>
                  <span className="font-mono text-slate-200 truncate">{config.workspacePath}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-400">Workspace de proyectos</span>
                  <span className="font-mono text-slate-200 truncate">
                    {config.projectsRootPath || "—"}
                  </span>
                </div>
                {winStatus?.iconPath && (
                  <div className="flex justify-between gap-4">
                    <span className="text-slate-400">Icono Windows</span>
                    <span className="font-mono text-slate-200 truncate">{winStatus.iconPath}</span>
                  </div>
                )}
              </div>
            </section>

            {/* FinOps Usage & Cost Telemetry Dashboard */}
            <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-[#ff8c1a]" />
                    FinOps — Telemetría de Tokens y Costes
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Consumo real registrado por turno con precios del catálogo vivo de modelos (local y suscripciones CLI/OAuth marcan $0.00).
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {([7, 30, 90] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        setFinOpsDays(d);
                        void loadFinOps(d);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono cursor-pointer border ${
                        finOpsDays === d
                          ? "bg-[#1a2232] border-[#ff8c1a]/60 text-amber-200"
                          : "bg-[#151a25] border-[#252e40] text-slate-400 hover:text-white"
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={loadingFinOps}
                    onClick={() => void loadFinOps(finOpsDays)}
                    className="p-1.5 rounded-lg bg-[#151a25] hover:bg-[#1e2636] border border-[#252e40] text-slate-300 cursor-pointer"
                    title="Actualizar telemetría FinOps"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingFinOps ? "animate-spin" : ""}`} />
                  </button>
                </div>
              </div>

              {finOps?.alertExceeded && (
                <div className="p-3 rounded-xl bg-red-950/50 border border-red-600/70 text-xs text-red-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>
                    <strong>Alerta diaria superada:</strong> el gasto estimado de hoy (${finOps.today.costUsd.toFixed(4)}) supera tu límite de ${finOps.dailyCostAlertUsd.toFixed(2)}/día.
                  </span>
                </div>
              )}

              {finOps ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                      <div className="text-[11px] text-slate-500">Hoy ({finOps.today.requests} turnos)</div>
                      <div className="text-lg font-mono font-semibold text-white mt-0.5">
                        {((finOps.today.inputTokens + finOps.today.outputTokens) / 1000).toFixed(1)}k tok
                      </div>
                      <div className="text-xs font-mono text-emerald-300 mt-0.5">
                        ${finOps.today.costUsd.toFixed(4)} USD
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                      <div className="text-[11px] text-slate-500">
                        Últimos {finOps.days} días ({finOps.period.requests} turnos)
                      </div>
                      <div className="text-lg font-mono font-semibold text-[#00c8ff] mt-0.5">
                        {((finOps.period.inputTokens + finOps.period.outputTokens) / 1000).toFixed(1)}k tok
                      </div>
                      <div className="text-xs font-mono text-amber-300 mt-0.5">
                        ${finOps.period.costUsd.toFixed(4)} USD
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#151a25] border border-[#252e40]">
                      <div className="text-[11px] text-slate-500">Entrada / Salida ({finOps.days}d)</div>
                      <div className="text-xs font-mono text-slate-200 mt-1.5">
                        In: {(finOps.period.inputTokens / 1000).toFixed(1)}k
                      </div>
                      <div className="text-xs font-mono text-slate-300 mt-0.5">
                        Out: {(finOps.period.outputTokens / 1000).toFixed(1)}k
                      </div>
                    </div>
                  </div>

                  {/* Mini Bar Chart by Day */}
                  {finOps.byDay.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-[#0e121a] border border-[#20293b] space-y-2">
                      <div className="text-[11px] text-slate-400">Actividad diaria (tokens)</div>
                      <div className="flex items-end gap-1.5 h-20">
                        {(() => {
                          const slice = finOps.byDay.slice(-14);
                          const maxTok = Math.max(
                            1,
                            ...slice.map((d) => d.inputTokens + d.outputTokens)
                          );
                          return slice.map((d) => {
                            const total = d.inputTokens + d.outputTokens;
                            const pct = Math.max(8, Math.round((total / maxTok) * 100));
                            return (
                              <div
                                key={d.date}
                                className="flex-1 flex flex-col items-center gap-1 h-full justify-end"
                                title={`${d.date}: ${total.toLocaleString()} tokens · $${d.costUsd.toFixed(4)} (${d.requests} turnos)`}
                              >
                                <div
                                  className="w-full rounded-t bg-gradient-to-t from-[#ff8c1a]/70 to-[#00c8ff] transition-all"
                                  style={{ height: `${pct}%` }}
                                />
                                <span className="text-[9px] font-mono text-slate-500">
                                  {d.date.slice(5)}
                                </span>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>
                  )}

                  {/* Breakdown by Model */}
                  {finOps.byModel.length > 0 ? (
                    <div className="overflow-x-auto rounded-xl border border-[#252e40]">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-[#141a26] border-b border-[#252e40] text-[11px] text-slate-400">
                          <tr>
                            <th className="px-3 py-2">Modelo</th>
                            <th className="px-3 py-2">Tipo</th>
                            <th className="px-3 py-2 text-right">Turnos</th>
                            <th className="px-3 py-2 text-right">Tokens</th>
                            <th className="px-3 py-2 text-right">Coste est.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1b2333]">
                          {finOps.byModel.map((m) => (
                            <tr key={m.modelId} className="hover:bg-[#141925]">
                              <td className="px-3 py-2 font-mono text-slate-200">{m.modelId}</td>
                              <td className="px-3 py-2">
                                <span
                                  className={`text-[10px] px-1.5 py-0.5 rounded border ${
                                    m.isSubscriptionOrLocal
                                      ? "bg-emerald-950/50 border-emerald-700/50 text-emerald-200"
                                      : "bg-amber-950/50 border-amber-700/50 text-amber-200"
                                  }`}
                                >
                                  {m.isSubscriptionOrLocal ? "Local / Suscripción" : "Cloud API"}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-300">
                                {m.requests}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-cyan-200">
                                {((m.inputTokens + m.outputTokens) / 1000).toFixed(1)}k
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-amber-200">
                                ${m.costUsd.toFixed(4)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-[#0e121a] border border-[#20293b] text-xs text-slate-500 text-center">
                      Aún no hay consumo registrado en este periodo. Se irá rellenando automáticamente en cada conversación.
                    </div>
                  )}
                </>
              ) : (
                <div className="text-xs text-slate-400">Cargando métricas…</div>
              )}
            </section>

            {/* Phase 15: Janitor / Automatic Maintenance & SQLite VACUUM */}
            <section className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Trash2 className="w-4 h-4 text-[#00c8ff]" />
                    Janitor — Mantenimiento Automático y SQLite
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Limpia capturas antiguas, resultados volcados de tools y transcripciones expiradas (conservando las activas) y compacta SQLite con <code className="text-cyan-300">VACUUM</code>.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={runningJanitor}
                  onClick={() => void handleRunJanitor()}
                  className="px-3.5 py-2 rounded-lg bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {runningJanitor ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  Limpiar ahora + VACUUM
                </button>
              </div>

              {janitorStatus && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="text-[11px] text-slate-500">Base SQLite</div>
                    <div className="text-sm font-mono font-semibold text-white mt-0.5">
                      {formatBytes(janitorStatus.dbBytes)}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">glados.db + WAL</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="text-[11px] text-slate-500">Capturas</div>
                    <div className="text-sm font-mono font-semibold text-white mt-0.5">
                      {formatBytes(janitorStatus.screenshots.bytes)}
                    </div>
                    <div className="text-[10px] text-amber-300 mt-0.5">
                      {janitorStatus.screenshots.expiredCount}/{janitorStatus.screenshots.count} expiradas
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="text-[11px] text-slate-500">Tool Results</div>
                    <div className="text-sm font-mono font-semibold text-white mt-0.5">
                      {formatBytes(janitorStatus.toolResults.bytes)}
                    </div>
                    <div className="text-[10px] text-amber-300 mt-0.5">
                      {janitorStatus.toolResults.expiredCount}/{janitorStatus.toolResults.count} expirados
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#151a25] border border-[#252e40]">
                    <div className="text-[11px] text-slate-500">Transcripciones</div>
                    <div className="text-sm font-mono font-semibold text-white mt-0.5">
                      {formatBytes(janitorStatus.transcripts.bytes)}
                    </div>
                    <div className="text-[10px] text-amber-300 mt-0.5">
                      {janitorStatus.transcripts.expiredCount}/{janitorStatus.transcripts.count} expiradas
                    </div>
                  </div>
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-[#0e121a] border border-[#20293b] space-y-3 text-xs">
                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={janitorAutoEnabled}
                    onChange={(e) => setJanitorAutoEnabled(e.target.checked)}
                    className="accent-[#00c8ff]"
                  />
                  <span>Ejecutar mantenimiento Janitor automáticamente cada 24h en segundo plano</span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Retener capturas (días)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={janitorScreenshotsDays}
                      onChange={(e) => setJanitorScreenshotsDays(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Retener tool-results (días)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={janitorToolResultsDays}
                      onChange={(e) => setJanitorToolResultsDays(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Retener transcripciones (días)
                    </label>
                    <input
                      type="number"
                      min={7}
                      max={3650}
                      value={janitorTranscriptsDays}
                      onChange={(e) => setJanitorTranscriptsDays(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs font-mono text-white"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-500">
                    {janitorStatus?.lastRunAt
                      ? `Última limpieza: ${new Date(janitorStatus.lastRunAt).toLocaleString()}`
                      : "Sin ejecuciones manuales en esta sesión."}
                  </span>
                  <button
                    type="button"
                    disabled={savingJanitorCfg}
                    onClick={() => void handleSaveJanitorConfig()}
                    className="px-3 py-1.5 rounded-lg bg-[#171c28] hover:bg-[#222b3e] border border-[#2c3850] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {savingJanitorCfg ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Save className="w-3 h-3" />
                    )}
                    Guardar retención
                  </button>
                </div>
              </div>

              {janitorReport && (
                <div className="p-3 rounded-xl bg-emerald-950/35 border border-emerald-700/50 text-xs text-emerald-200 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    Mantenimiento completado ({formatBytes(janitorReport.freedBytes)} liberados)
                  </div>
                  <div className="text-[11px] text-emerald-200/80 font-mono">
                    Capturas: -{janitorReport.deletedScreenshots} · Tool results: -{janitorReport.deletedToolResults} · Transcripciones: -{janitorReport.deletedTranscripts} · SQLite: {formatBytes(janitorReport.dbBytesBefore)} → {formatBytes(janitorReport.dbBytesAfter)}
                  </div>
                </div>
              )}
            </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

