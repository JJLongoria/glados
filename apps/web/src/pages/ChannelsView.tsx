import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  PlugZap,
  QrCode,
  Radio,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  Unplug,
  UserPlus,
} from "lucide-react";
import type {
  AgentDefinition,
  ChannelActivity,
  ChannelId,
  ChannelPublicStatus,
  GladosConfig,
  PublicProviderStatus,
} from "@glados/shared";
import { api } from "../api.js";

interface ChannelsViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  agents: AgentDefinition[];
}

const CHANNEL_META: Record<
  ChannelId,
  { title: string; subtitle: string; badge: string; peerHint: string; guide: string[] }
> = {
  telegram: {
    title: "Telegram",
    subtitle: "Bot oficial por long-polling con emparejamiento por QR (sin puertos ni túneles)",
    badge: "QR + Polling",
    peerHint: "Se rellena solo al escanear el QR de emparejamiento (o pega tu Chat ID numérico).",
    guide: [
      "Paso 1: Escanea el QR de @BotFather con la cámara de tu móvil, envía /newbot, copia el token y pégalo abajo.",
      "Paso 2: Pulsa 'Guardar y conectar'. Aparecerá un segundo QR único de tu bot.",
      "Paso 3: Escanea el segundo QR con tu móvil y pulsa 'Iniciar' en Telegram: GLaDOS te autorizará automáticamente.",
    ],
  },
  whatsapp: {
    title: "WhatsApp",
    subtitle: "Vinculación por código QR (personal) o Meta Cloud API",
    badge: "QR / API",
    peerHint: "Número con prefijo de país sin '+' (ej. 34612345678).",
    guide: [
      "En modo QR personal: pulsa Guardar y conectar para generar el código QR aquí mismo.",
      "En tu móvil abre WhatsApp → Dispositivos vinculados → Vincular dispositivo y escanea el QR.",
      "Por seguridad, GLaDOS solo responderá a tu propio Auto-chat (Mensajes guardados) o a números que autorices abajo.",
    ],
  },
  discord: {
    title: "Discord",
    subtitle: "Gateway oficial v10 sobre WebSocket (DMs y menciones)",
    badge: "Gateway",
    peerHint: "User ID de Discord (clic derecho en tu usuario con Modo Desarrollador → Copiar ID).",
    guide: [
      "Crea una app en Discord Developer Portal → Bot y copia el Bot Token.",
      "Activa 'Message Content Intent' dentro de Privileged Gateway Intents.",
      "Invita el bot a tu servidor o escríbele por MD; tu User ID aparecerá abajo para autorizarlo en 1 clic.",
    ],
  },
  teams: {
    title: "Microsoft Teams",
    subtitle: "Avisos por Workflows/Webhook + chat bidireccional Bot Framework",
    badge: "Webhook / Bot",
    peerHint: "Azure AD Object ID o User ID de Teams (para chat bidireccional).",
    guide: [
      "Para avisos y rutinas Cron sin túneles: en Teams → Canal → Flujos de trabajo (Workflows) → 'Publicar en un canal cuando se recibe una solicitud de webhook' y pega la URL abajo.",
      "Para chat bidireccional: registra un Azure Bot apuntando al webhook /api/channels/teams/messages (expuesto con Cloudflare Tunnel / Dev Tunnels) e introduce App ID y App Password.",
    ],
  },
};

export function ChannelsView({ config, providers, agents }: ChannelsViewProps) {
  const [channels, setChannels] = useState<ChannelPublicStatus[]>([]);
  const [activity, setActivity] = useState<ChannelActivity[]>([]);
  const [selectedId, setSelectedId] = useState<ChannelId>("telegram");

  // Shared form fields
  const [enabled, setEnabled] = useState(false);
  const [allowedPeersText, setAllowedPeersText] = useState("");
  const [defaultNotifyTarget, setDefaultNotifyTarget] = useState("");
  const [forwardCron, setForwardCron] = useState(true);
  const [allowMutations, setAllowMutations] = useState(false);
  const [agentName, setAgentName] = useState("glados");
  const [modelOverride, setModelOverride] = useState("");

  // Channel-specific fields
  const [whatsappMode, setWhatsappMode] = useState<"baileys" | "cloud_api">("baileys");
  const [whatsappAllowSelfChat, setWhatsappAllowSelfChat] = useState(true);
  const [whatsappPhoneNumberId, setWhatsappPhoneNumberId] = useState("");
  const [replyWithVoice, setReplyWithVoice] = useState<"never" | "on_voice" | "always">("on_voice");
  const [discordRequireMention, setDiscordRequireMention] = useState(true);
  const [teamsAppId, setTeamsAppId] = useState("");
  const [teamsTenantId, setTeamsTenantId] = useState("");

  // Secret inputs (leave empty to keep existing encrypted value)
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});

  // Test send state
  const [testTarget, setTestTarget] = useState("");
  const [testText, setTestText] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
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

  const populateForm = useCallback((ch: ChannelPublicStatus) => {
    const c = ch.config;
    setEnabled(c.enabled);
    setAllowedPeersText(c.allowedPeers.join("\n"));
    setDefaultNotifyTarget(c.defaultNotifyTarget);
    setForwardCron(c.forwardCron);
    setAllowMutations(c.allowMutations);
    setAgentName(c.agentName);
    setModelOverride(c.modelOverride ?? "");
    setWhatsappMode(c.whatsappMode);
    setWhatsappAllowSelfChat(c.whatsappAllowSelfChat);
    setWhatsappPhoneNumberId(c.whatsappPhoneNumberId);
    setReplyWithVoice(c.replyWithVoice ?? "on_voice");
    setDiscordRequireMention(c.discordRequireMentionInGuilds);
    setTeamsAppId(c.teamsAppId);
    setTeamsTenantId(c.teamsTenantId);
    setSecretInputs({});
    setTestTarget(c.defaultNotifyTarget || c.allowedPeers[0] || "");
  }, []);

  const loadChannels = useCallback(
    async (syncFormFor?: ChannelId) => {
      try {
        const res = await api.listChannels();
        setChannels(res.channels);
        setActivity(res.activity);
        if (syncFormFor) {
          const found = res.channels.find((c) => c.config.id === syncFormFor);
          if (found) populateForm(found);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [populateForm]
  );

  useEffect(() => {
    void loadChannels("telegram");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = channels.find((c) => c.config.id === selectedId) ?? null;

  // Poll live status while connecting / waiting for WhatsApp QR scan / inspecting incoming activity
  useEffect(() => {
    const needsFastPoll = channels.some(
      (c) => c.state === "connecting" || c.state === "qr_required"
    );
    const interval = setInterval(() => {
      void loadChannels();
    }, needsFastPoll ? 2000 : 6000);
    return () => clearInterval(interval);
  }, [channels, loadChannels]);

  const selectChannel = (id: ChannelId) => {
    setSelectedId(id);
    setFeedback(null);
    setError(null);
    const found = channels.find((c) => c.config.id === id);
    if (found) populateForm(found);
  };

  const handleSave = async (forceEnable?: boolean) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const allowedPeers = allowedPeersText
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const secretsPayload: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(secretInputs)) {
        if (v.trim()) secretsPayload[k] = v.trim();
      }

      const nextEnabled = forceEnable !== undefined ? forceEnable : enabled;
      const res = await api.updateChannel(
        selectedId,
        {
          enabled: nextEnabled,
          allowedPeers,
          defaultNotifyTarget: defaultNotifyTarget.trim(),
          forwardCron,
          allowMutations,
          agentName,
          modelOverride: modelOverride.trim() || null,
          whatsappMode,
          whatsappAllowSelfChat,
          whatsappPhoneNumberId: whatsappPhoneNumberId.trim(),
          replyWithVoice,
          discordRequireMentionInGuilds: discordRequireMention,
          teamsAppId: teamsAppId.trim(),
          teamsTenantId: teamsTenantId.trim(),
        },
        Object.keys(secretsPayload).length > 0 ? secretsPayload : undefined
      );

      await loadChannels(selectedId);
      if (res.channel.state === "error") {
        setError(res.channel.error ?? "No se pudo conectar el canal.");
      } else if (res.channel.state === "qr_required") {
        setFeedback("Escanea el código QR con WhatsApp en tu móvil para completar la vinculación.");
      } else if (res.channel.state === "connected") {
        setFeedback(`Canal ${CHANNEL_META[selectedId].title} conectado correctamente.`);
      } else {
        setFeedback(`Configuración de ${CHANNEL_META[selectedId].title} guardada.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConnectToggle = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const isLive = selected.state === "connected" || selected.state === "qr_required" || selected.state === "connecting";
      const res = isLive
        ? await api.disconnectChannel(selectedId)
        : await api.connectChannel(selectedId);
      await loadChannels(selectedId);
      if (res.channel.state === "error") {
        setError(res.channel.error ?? "Error conectando canal.");
      } else if (res.channel.state === "connected") {
        setFeedback(`Canal ${CHANNEL_META[selectedId].title} activo.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResetWhatsAppAuth = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.resetChannelAuth("whatsapp");
      await loadChannels("whatsapp");
      setFeedback("Sesión de WhatsApp reiniciada. Pulsa Conectar para generar un nuevo código QR.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorizePeer = async (peerId: string) => {
    setError(null);
    try {
      await api.authorizeChannelPeer(selectedId, peerId);
      await loadChannels(selectedId);
      setFeedback(`ID "${peerId}" añadido a la lista blanca de ${CHANNEL_META[selectedId].title}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSendTest = async () => {
    setTesting(true);
    setError(null);
    setFeedback(null);
    try {
      await api.sendChannelTest(selectedId, testTarget.trim() || undefined, testText.trim() || undefined);
      await loadChannels();
      setFeedback(`Mensaje de prueba enviado por ${CHANNEL_META[selectedId].title}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const channelActivity = activity.filter((a) => a.channelId === selectedId);
  const meta = CHANNEL_META[selectedId];

  const renderSecretInput = (
    field: string,
    label: string,
    placeholder: string
  ) => {
    const saved = Boolean(selected?.hasSecrets[field]);
    return (
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
            <KeyRound className="w-3 h-3 text-[#ff8c1a]" />
            {label}
          </label>
          {saved && (
            <span className="text-[10px] text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              Guardado cifrado
            </span>
          )}
        </div>
        <input
          type="password"
          value={secretInputs[field] ?? ""}
          onChange={(e) => setSecretInputs((prev) => ({ ...prev, [field]: e.target.value }))}
          placeholder={saved ? "•••••••• (déjalo vacío para mantener el actual)" : placeholder}
          className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white placeholder-slate-500 focus:outline-none"
        />
      </div>
    );
  };

  return (
    <div className="flex h-full bg-[#0b0d11]">
      {/* Left Sidebar: 4 External Channels */}
      <aside className="w-76 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-4 border-b border-[#252e40] space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#00c8ff]" />
              Canales Externos
            </h2>
            <button
              type="button"
              onClick={() => void loadChannels()}
              className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
              title="Refrescar estado"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            Habla con GLaDOS desde el móvil y recibe avisos de tus Rutinas (Cron).
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {channels.map((ch) => {
            const info = CHANNEL_META[ch.config.id];
            const isSelected = ch.config.id === selectedId;
            const dotClass =
              ch.state === "connected"
                ? "bg-emerald-400"
                : ch.state === "qr_required" || ch.state === "connecting"
                  ? "bg-amber-400 animate-pulse"
                  : ch.state === "error"
                    ? "bg-red-400"
                    : "bg-slate-600";

            return (
              <button
                key={ch.config.id}
                type="button"
                onClick={() => selectChannel(ch.config.id)}
                className={`w-full text-left p-3 rounded-xl border transition cursor-pointer ${
                  isSelected
                    ? "bg-[#1a2232] border-[#00c8ff]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                    <span className="text-xs font-semibold text-white truncate">{info.title}</span>
                  </div>
                  <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-[#090b10] border border-[#252e40] text-slate-300 font-mono">
                    {info.badge}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400 truncate">
                  {ch.accountLabel ||
                    (ch.state === "qr_required"
                      ? "Escanea el código QR…"
                      : ch.state === "error"
                        ? ch.error
                        : info.subtitle)}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Channel Configuration Panel */}
      <section className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs break-words">
              {error}
            </div>
          )}
          {feedback && (
            <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs">
              {feedback}
            </div>
          )}

          {selected && (
            <>
              {/* Header + Setup Guide */}
              <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-base font-semibold text-white flex items-center gap-2">
                      {meta.title}
                      <span
                        className={`text-[10px] uppercase px-2 py-0.5 rounded-full font-semibold ${
                          selected.state === "connected"
                            ? "bg-emerald-950/70 text-emerald-300 border border-emerald-600/50"
                            : selected.state === "qr_required" || selected.state === "connecting"
                              ? "bg-amber-950/70 text-amber-300 border border-amber-600/50"
                              : selected.state === "error"
                                ? "bg-red-950/70 text-red-300 border border-red-600/50"
                                : "bg-slate-800 text-slate-300 border border-slate-600"
                        }`}
                      >
                        {selected.state === "qr_required" ? "Esperando QR" : selected.state}
                      </span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">{meta.subtitle}</p>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConnectToggle()}
                    className={`px-3.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                      selected.state === "connected" || selected.state === "qr_required"
                        ? "bg-[#171c28] border-[#252e40] hover:border-red-500 text-slate-200"
                        : "bg-cyan-950/60 border-[#00c8ff]/60 hover:bg-cyan-900/60 text-cyan-200"
                    }`}
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : selected.state === "connected" || selected.state === "qr_required" ? (
                      <Unplug className="w-3.5 h-3.5" />
                    ) : (
                      <PlugZap className="w-3.5 h-3.5" />
                    )}
                    {selected.state === "connected" || selected.state === "qr_required"
                      ? "Desconectar"
                      : "Conectar"}
                  </button>
                </div>

                {/* Quick Setup Steps */}
                <ol className="p-3 rounded-xl bg-[#090b10] border border-[#1f2738] space-y-1 text-[11px] text-slate-300 list-decimal list-inside">
                  {meta.guide.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>

                {/* Telegram 2-QR Magic Pairing Box */}
                {selectedId === "telegram" && selected.qrDataUrl && (
                  <div className="p-4 rounded-xl bg-[#090b10] border border-[#00c8ff]/40 flex flex-col sm:flex-row items-center gap-4">
                    <img
                      src={selected.qrDataUrl}
                      alt={
                        selected.qrKind === "telegram_pair"
                          ? "QR de emparejamiento automático con tu bot de Telegram"
                          : "QR para abrir @BotFather en Telegram"
                      }
                      className="w-44 h-44 rounded-xl bg-white p-2 shrink-0"
                    />
                    <div className="space-y-2 text-xs text-slate-300 flex-1">
                      {selected.qrKind === "telegram_pair" ? (
                        <>
                          <div className="font-semibold text-emerald-300">
                            Paso 2 · Escanea para autorizar tu Telegram al instante ({selected.accountLabel})
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Escanea este QR con la <strong>cámara normal</strong> de tu móvil (o
                            abre el enlace abajo) y pulsa <strong>Iniciar / Start</strong> en
                            Telegram. GLaDOS añadirá tu Chat ID automáticamente sin copiar nada.
                          </p>
                        </>
                      ) : (
                        <>
                          <div className="font-semibold text-white">
                            Paso 1 · Crear tu bot en @BotFather desde el móvil
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Escanea este QR con la cámara de tu móvil para abrir{" "}
                            <code>@BotFather</code>, envía <code>/newbot</code>, copia el token que
                            te entrega y pégalo abajo.
                          </p>
                        </>
                      )}
                      {selected.pairingUrl && (
                        <a
                          href={selected.pairingUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-cyan-300 text-xs font-medium"
                        >
                          {selected.qrKind === "telegram_pair"
                            ? "Abrir enlace de emparejamiento en Telegram"
                            : "Abrir @BotFather"}
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                )}

                {/* Live WhatsApp QR Box */}
                {selectedId === "whatsapp" && whatsappMode === "baileys" && (
                  <div className="p-4 rounded-xl bg-[#090b10] border border-[#252e40] flex flex-col sm:flex-row items-center gap-4">
                    {selected.qrDataUrl ? (
                      <img
                        src={selected.qrDataUrl}
                        alt="WhatsApp QR Code"
                        className="w-48 h-48 rounded-xl bg-white p-2 shrink-0"
                      />
                    ) : (
                      <div className="w-48 h-48 rounded-xl bg-[#11151e] border border-dashed border-[#2c364d] flex flex-col items-center justify-center text-center p-4 text-xs text-slate-400 shrink-0 gap-2">
                        <QrCode className="w-8 h-8 text-slate-500" />
                        {selected.state === "connected" ? (
                          <span className="text-emerald-300 font-medium">
                            WhatsApp vinculado ({selected.accountLabel})
                          </span>
                        ) : selected.state === "connecting" ? (
                          <span>Generando código QR…</span>
                        ) : (
                          <span>Pulsa "Guardar y conectar" para mostrar el QR</span>
                        )}
                      </div>
                    )}
                    <div className="space-y-2 text-xs text-slate-300 flex-1">
                      <div className="font-semibold text-white">Vinculación WhatsApp Web</div>
                      <div className="p-2.5 rounded-lg bg-amber-950/50 border border-amber-600/50 text-amber-200 text-[11px]">
                        <strong>Importante:</strong> escanea este QR desde{" "}
                        <strong>DENTRO de WhatsApp</strong> (<code>⋮ → Dispositivos vinculados → Vincular dispositivo</code>),{" "}
                        <strong>NO</strong> con la cámara normal del móvil (la cámara normal intenta
                        abrir Chrome).
                      </div>
                      <p className="text-[11px] text-slate-400">
                        La sesión queda guardada localmente en{" "}
                        <code>~/.glados/channels/whatsapp-auth/</code>. Puedes desvincular en
                        cualquier momento desde tu móvil o pulsando Reiniciar QR.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResetWhatsAppAuth()}
                        className="px-3 py-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-amber-500 text-xs text-slate-200 cursor-pointer"
                      >
                        Reiniciar QR / Desvincular sesión
                      </button>
                    </div>
                  </div>
                )}

                {/* Channel-Specific Credentials */}
                <div className="space-y-3">
                  {selectedId === "telegram" &&
                    renderSecretInput("botToken", "Telegram Bot Token (@BotFather)", "123456:ABC-DEF...")}

                  {selectedId === "discord" && (
                    <>
                      {renderSecretInput("botToken", "Discord Bot Token", "MTIzNDU2...")}
                      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={discordRequireMention}
                          onChange={(e) => setDiscordRequireMention(e.target.checked)}
                          className="accent-[#00c8ff]"
                        />
                        En canales de servidor, responder solo cuando mencionen al bot (@GLaDOS)
                      </label>
                    </>
                  )}

                  {selectedId === "whatsapp" && (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-300 mb-1">
                            Modo de conexión
                          </label>
                          <select
                            value={whatsappMode}
                            onChange={(e) => setWhatsappMode(e.target.value as "baileys" | "cloud_api")}
                            className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none"
                          >
                            <option value="baileys">WhatsApp Web personal (código QR)</option>
                            <option value="cloud_api">Meta WhatsApp Cloud API (Webhook oficial)</option>
                          </select>
                        </div>

                        {whatsappMode === "baileys" ? (
                          <div className="flex items-end pb-2">
                            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={whatsappAllowSelfChat}
                                onChange={(e) => setWhatsappAllowSelfChat(e.target.checked)}
                                className="accent-emerald-400"
                              />
                              Permitir mi propio Auto-chat (Mensajes guardados)
                            </label>
                          </div>
                        ) : (
                          <div>
                            <label className="block text-xs font-medium text-slate-300 mb-1">
                              Meta Phone Number ID
                            </label>
                            <input
                              type="text"
                              value={whatsappPhoneNumberId}
                              onChange={(e) => setWhatsappPhoneNumberId(e.target.value)}
                              placeholder="109876543210987"
                              className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none"
                            />
                          </div>
                        )}
                      </div>

                      {whatsappMode === "cloud_api" && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {renderSecretInput("accessToken", "Meta Access Token", "EAA...")}
                          {renderSecretInput("verifyToken", "Webhook Verify Token", "glados-verify-secret")}
                        </div>
                      )}
                    </>
                  )}

                  {selectedId === "teams" && (
                    <div className="space-y-3">
                      {renderSecretInput(
                        "webhookUrl",
                        "Teams Workflows / Incoming Webhook URL (avisos proactivos sin túnel)",
                        "https://prod-xx.westeurope.logic.azure.com:443/workflows/..."
                      )}

                      <div className="pt-2 border-t border-[#1e2536] space-y-3">
                        <div className="text-[11px] font-semibold text-slate-300">
                          Opcional: Bot Framework bidireccional (endpoint:{" "}
                          <code className="text-cyan-300">{window.location.origin}/api/channels/teams/messages</code>)
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-300 mb-1">
                              Microsoft App ID
                            </label>
                            <input
                              type="text"
                              value={teamsAppId}
                              onChange={(e) => setTeamsAppId(e.target.value)}
                              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                              className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-300 mb-1">
                              Tenant ID (opcional, vacío = multi-tenant)
                            </label>
                            <input
                              type="text"
                              value={teamsTenantId}
                              onChange={(e) => setTeamsTenantId(e.target.value)}
                              placeholder="botframework.com"
                              className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none"
                            />
                          </div>
                        </div>
                        {renderSecretInput("appPassword", "Microsoft App Password (Client Secret)", "secret...")}
                      </div>
                    </div>
                  )}
                </div>

                {/* Allowlist, Notify Target, Agent & Safety */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#1e2536]">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      Lista blanca de IDs autorizados (uno por línea)
                    </label>
                    <textarea
                      rows={3}
                      value={allowedPeersText}
                      onChange={(e) => setAllowedPeersText(e.target.value)}
                      placeholder={meta.peerHint}
                      className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                    />
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Destino por defecto para avisos Cron
                      </label>
                      <input
                        type="text"
                        value={defaultNotifyTarget}
                        onChange={(e) => setDefaultNotifyTarget(e.target.value)}
                        placeholder={
                          selectedId === "teams"
                            ? "(Usa automáticamente la URL del Webhook)"
                            : "Chat ID / Channel ID / Teléfono"
                        }
                        className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Agente</label>
                        <select
                          value={agentName}
                          onChange={(e) => setAgentName(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none"
                        >
                          {agents.map((a) => (
                            <option key={a.name} value={a.name}>
                              {a.displayName}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Modelo</label>
                        <input
                          type="text"
                          list="channel-model-list"
                          value={modelOverride}
                          onChange={(e) => setModelOverride(e.target.value)}
                          placeholder="Por defecto"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none"
                        />
                        <datalist id="channel-model-list">
                          {modelSuggestions.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Proactivity & Security Flags */}
                <div className="flex flex-wrap items-center gap-5 text-xs text-slate-300">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forwardCron}
                      onChange={(e) => setForwardCron(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    <Bell className="w-3.5 h-3.5 text-[#00c8ff]" />
                    Reenviar avisos de Rutinas (Cron) a este canal
                  </label>

                  {(selectedId === "telegram" || selectedId === "whatsapp") && (
                    <label className="flex items-center gap-2">
                      <span className="text-slate-400">Responder con audio (Neural TTS):</span>
                      <select
                        value={replyWithVoice}
                        onChange={(e) =>
                          setReplyWithVoice(e.target.value as "never" | "on_voice" | "always")
                        }
                        className="px-2 py-1 rounded-md bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none"
                      >
                        <option value="on_voice">Si envío nota de voz</option>
                        <option value="always">Siempre</option>
                        <option value="never">Solo texto</option>
                      </select>
                    </label>
                  )}

                  <label className="flex items-center gap-2 text-amber-200/90 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowMutations}
                      onChange={(e) => setAllowMutations(e.target.checked)}
                      className="accent-[#ff8c1a]"
                    />
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                    Permitir tools mutantes remotas (desactivado = solo lectura + Vault)
                  </label>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSave()}
                    className="px-3.5 py-2 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-slate-500 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Solo guardar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSave(true)}
                    className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="w-3.5 h-3.5" />
                    )}
                    Guardar y conectar
                  </button>
                </div>
              </div>

              {/* Test Outbound Message */}
              <div className="p-4 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Probar envío saliente
                  </h4>
                  {selectedId === "whatsapp" && whatsappMode === "baileys" && (
                    <button
                      type="button"
                      disabled={testing}
                      onClick={() => {
                        setTestTarget("self");
                        void (async () => {
                          setTesting(true);
                          setError(null);
                          setFeedback(null);
                          try {
                            await api.sendChannelTest("whatsapp", "self", testText.trim() || undefined);
                            await loadChannels();
                            setFeedback(
                              "Mensaje enviado a tu propio Auto-chat (búscate como 'Tú' en WhatsApp)."
                            );
                          } catch (err) {
                            setError(err instanceof Error ? err.message : String(err));
                          } finally {
                            setTesting(false);
                          }
                        })();
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-600/60 text-emerald-200 font-medium cursor-pointer disabled:opacity-40"
                    >
                      Enviar a mi Auto-chat (Tú)
                    </button>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  {selectedId !== "teams" && (
                    <input
                      type="text"
                      value={testTarget}
                      onChange={(e) => setTestTarget(e.target.value)}
                      placeholder={
                        selectedId === "whatsapp"
                          ? "Vacío = tu Auto-chat (o 346XXXXXXXX)"
                          : "ID destino (opcional)"
                      }
                      className="sm:w-56 px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none"
                    />
                  )}
                  <input
                    type="text"
                    value={testText}
                    onChange={(e) => setTestText(e.target.value)}
                    placeholder="Mensaje de prueba (déjalo vacío para texto por defecto)…"
                    className="flex-1 px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleSendTest()}
                    className="px-3.5 py-2 rounded-lg bg-[#00c8ff] hover:bg-[#38d6ff] text-[#0b0d11] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    {testing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    Enviar prueba
                  </button>
                </div>
              </div>

              {/* Recent Activity & 1-Click Pairing */}
              <div className="p-4 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Actividad reciente y emparejamiento ({channelActivity.length})
                </h4>

                {channelActivity.length > 0 ? (
                  <div className="space-y-1.5">
                    {channelActivity.map((item) => {
                      const alreadyAllowed = selected.config.allowedPeers.includes(item.peerId);
                      return (
                        <div
                          key={item.id}
                          className="p-2.5 rounded-xl bg-[#090b10] border border-[#252e40] flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={`text-[9px] uppercase px-1.5 py-0.5 rounded font-semibold ${
                                  item.direction === "blocked"
                                    ? "bg-amber-950/70 text-amber-300 border border-amber-600/50"
                                    : item.direction === "in"
                                      ? "bg-cyan-950/70 text-cyan-300 border border-cyan-700/50"
                                      : "bg-emerald-950/70 text-emerald-300 border border-emerald-700/50"
                                }`}
                              >
                                {item.direction === "blocked"
                                  ? "Ignorado"
                                  : item.direction === "in"
                                    ? "Entrante"
                                    : "Enviado"}
                              </span>
                              <span className="font-medium text-white truncate">
                                {item.peerName}
                              </span>
                              <span className="font-mono text-[10px] text-slate-500">
                                ({item.peerId})
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                              {item.preview}
                            </p>
                          </div>

                          {item.direction === "blocked" && !alreadyAllowed && (
                            <button
                              type="button"
                              onClick={() => void handleAuthorizePeer(item.peerId)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-600/60 text-emerald-200 text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <UserPlus className="w-3 h-3" />
                              Autorizar ID
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 text-center py-4">
                    Sin actividad reciente en {meta.title}. Cuando recibas un mensaje aparecerá aquí
                    con su ID listo para autorizar en 1 clic.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

