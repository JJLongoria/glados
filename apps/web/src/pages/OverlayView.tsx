import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Ear,
  ExternalLink,
  FileText,
  Loader2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Paperclip,
  Radio,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide-react";
import type {
  ChatAttachment,
  DesktopMode,
  GladosConfig,
  HitlDecision,
  ServerWsMessage,
  ToolCallRecord,
} from "@glados/shared";
import { api } from "../api.js";
import { useVoice, type TtsEngine } from "../hooks/useVoice.js";
import { playApertureEndChime, playApertureWakeChime, useWakeWord } from "../hooks/useWakeWord.js";

interface OverlayBridge {
  show?: () => void;
  hide: () => void;
  quit?: () => void;
  openFullConsole: () => void;
  setHeight: (height: number) => void;
  flashTarget: (x: number, y: number, label?: string) => void;
  notify?: (payload: { title: string; body: string; openHud?: boolean }) => void;
  onGlobalKill: (cb: () => void) => () => void;
  onFocusInput: (cb: () => void) => () => void;
}

declare global {
  interface Window {
    gladosOverlay?: OverlayBridge;
  }
}

interface PendingHitl {
  requestId: string;
  sessionId: string;
  toolName: string;
  summary: string;
}

interface OverlayViewProps {
  config: GladosConfig;
  sendWs: (payload: unknown) => void;
  subscribeWs: (handler: (msg: ServerWsMessage) => void) => () => void;
  wsConnected: boolean;
}

export function OverlayView({ config, sendWs, subscribeWs, wsConnected }: OverlayViewProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [desktopMode, setDesktopMode] = useState<DesktopMode>("confirm");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [lastUserPrompt, setLastUserPrompt] = useState("");
  const [liveTools, setLiveTools] = useState<ToolCallRecord[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [pendingHitl, setPendingHitl] = useState<PendingHitl | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [showVoicePanel, setShowVoicePanel] = useState(false);
  const [wakeNotice, setWakeNotice] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const sendTextRef = useRef<(text: string) => void>(() => {});
  const sentFromHereRef = useRef(false);
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;

  const voice = useVoice({
    onFinalTranscript: (transcript) => {
      void playApertureEndChime();
      sendTextRef.current(transcript);
    },
  });

  const wakeWord = useWakeWord({
    enabled: voice.wakeWordEnabled,
    paused: voice.listening || voice.transcribing || voice.speaking || isStreaming || !wsConnected,
    phrasesCsv: voice.wakeWordPhrases,
    acousticTemplates: voice.acousticTemplates,
    acousticThreshold: voice.acousticThreshold,
    endSilenceMs: voice.wakeSilenceMs,
    micSensitivity: voice.micSensitivity,
    onWake: ({ command }) => {
      setCollapsed(false);
      window.gladosOverlay?.show?.();
      if (command) {
        setWakeNotice(`Activado por voz → "${command.slice(0, 60)}"`);
        setTimeout(() => setWakeNotice(null), 2800);
        sendTextRef.current(command);
      } else {
        setWakeNotice("¡Te escucho! Habla ahora…");
        setTimeout(() => setWakeNotice(null), 2600);
        voice.startListening();
      }
    },
  });

  // Make page background transparent when hosted inside Electron overlay
  useEffect(() => {
    document.title = "GLaDOS Overlay";
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";
    return () => {
      document.documentElement.style.background = "";
      document.body.style.background = "";
      document.body.style.overflow = "";
    };
  }, []);

  // Ensure an active session exists (reuse latest session so overlay & full console share context!)
  useEffect(() => {
    void api.listSessions().then(async (res) => {
      if (res.sessions.length > 0) {
        setSessionId(res.sessions[0]!.id);
      } else {
        const created = await api.createSession({ title: "GLaDOS Overlay" });
        setSessionId(created.session.id);
      }
    });
  }, []);

  // Resize transparent Electron window dynamically to fit HUD content cleanly
  useEffect(() => {
    const bridge = window.gladosOverlay;
    if (!bridge) return;
    const voiceExtra = showVoicePanel ? 202 : 0;
    if (collapsed) {
      bridge.setHeight(76);
      return;
    }
    if (pendingHitl) {
      bridge.setHeight(Math.min(620, 360 + voiceExtra));
      return;
    }
    if (replyText || liveTools.length > 0 || errorText || voice.voiceError || wakeWord.error || isStreaming) {
      bridge.setHeight(Math.min(620, 420 + voiceExtra));
      return;
    }
    if (attachments.length > 0) {
      bridge.setHeight(180 + voiceExtra);
      return;
    }
    bridge.setHeight(138 + voiceExtra);
  }, [
    collapsed,
    showVoicePanel,
    pendingHitl,
    replyText,
    liveTools.length,
    errorText,
    voice.voiceError,
    wakeWord.error,
    isStreaming,
    attachments.length,
  ]);

  // Listen to Electron global hotkeys (Focus Input on Alt+Space, Kill Switch on Ctrl+Shift+Esc)
  useEffect(() => {
    const bridge = window.gladosOverlay;
    if (!bridge) return;
    const unsubKill = bridge.onGlobalKill(() => {
      if (sessionIdRef.current) {
        sendWs({ type: "chat.abort", sessionId: sessionIdRef.current });
      }
      voice.stopSpeaking();
      voice.stopListening();
      setIsStreaming(false);
      setPendingHitl(null);
      setErrorText("Kill Switch global activado (Ctrl+Shift+Esc).");
    });
    const unsubFocus = bridge.onFocusInput(() => {
      setCollapsed(false);
      setTimeout(() => inputRef.current?.focus(), 60);
    });
    return () => {
      unsubKill();
      unsubFocus();
    };
  }, [sendWs, voice]);

  // Subscribe to daemon WS events
  useEffect(() => {
    return subscribeWs((msg) => {
      if (msg.type === "voice.prefs_updated" || msg.type === "chat.compacted") {
        return;
      }

      if (msg.type === "desktop.highlight") {
        window.gladosOverlay?.flashTarget(msg.x, msg.y, msg.label);
        return;
      }

      if (msg.type === "overlay.command") {
        if (msg.action === "quit") {
          window.gladosOverlay?.quit?.();
        } else if (msg.action === "hide") {
          window.gladosOverlay?.hide();
        } else if (msg.action === "show") {
          setCollapsed(false);
          window.gladosOverlay?.show?.();
        }
        return;
      }

      if (msg.type === "cron.notification") {
        window.gladosOverlay?.notify?.({
          title: `GLaDOS · ${msg.jobName}`,
          body: msg.summary,
          openHud: msg.openHud,
        });
        if (msg.openHud) {
          setCollapsed(false);
          setLastUserPrompt(`Rutina: ${msg.jobName}`);
          setReplyText(msg.fullText);
          setErrorText(msg.status === "error" ? msg.summary : null);
        }
        if (msg.speakResult) {
          voice.speak(msg.summary, true);
        }
        return;
      }

      if (msg.type === "hitl.request") {
        setCollapsed(false);
        setPendingHitl({
          requestId: msg.requestId,
          sessionId: msg.sessionId,
          toolName: msg.toolName,
          summary: msg.summary,
        });
        return;
      }

      if (msg.sessionId !== sessionIdRef.current) return;

      switch (msg.type) {
        case "chat.started":
          setIsStreaming(true);
          setReplyText("");
          setLiveTools([]);
          setErrorText(null);
          break;
        case "chat.delta":
          if (!msg.subagentId) {
            setReplyText((prev) => prev + msg.text);
          }
          break;
        case "chat.tool_start":
          setLiveTools((prev) => [
            ...prev.slice(-6),
            { toolCallId: msg.toolCallId, toolName: msg.toolName, args: msg.args },
          ]);
          break;
        case "chat.tool_result":
          setLiveTools((prev) =>
            prev.map((t) =>
              t.toolCallId === msg.toolCallId
                ? { ...t, result: msg.result, isError: msg.isError, durationMs: msg.durationMs }
                : t
            )
          );
          break;
        case "chat.done":
          setIsStreaming(false);
          setReplyText(msg.message.content);
          if (sentFromHereRef.current) {
            sentFromHereRef.current = false;
            voice.speak(msg.message.content);
          }
          break;
        case "chat.error":
          sentFromHereRef.current = false;
          setIsStreaming(false);
          setErrorText(msg.error);
          break;
      }
    });
  }, [subscribeWs, voice]);

  const addOverlayFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).slice(0, 4);
    if (list.length === 0) return;
    setUploadingAttachment(true);
    setErrorText(null);
    try {
      const uploaded: ChatAttachment[] = [];
      for (const f of list) {
        uploaded.push(await api.uploadChatAttachment(f));
      }
      setAttachments((prev) => [...prev, ...uploaded].slice(0, 4));
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingAttachment(false);
    }
  };

  const dispatchMessage = (raw: string) => {
    const text = raw.trim();
    if ((!text && attachments.length === 0) || !sessionId || isStreaming || !wsConnected) return;
    voice.stopSpeaking();
    sentFromHereRef.current = true;
    const currentAttachments = [...attachments];
    setLastUserPrompt(
      text || currentAttachments.map((a) => `[Adjunto: ${a.name}]`).join(" ")
    );
    setInput("");
    setAttachments([]);
    setErrorText(null);
    setCollapsed(false);

    sendWs({
      type: "chat.send",
      sessionId,
      content: text,
      attachments: currentAttachments.length > 0 ? currentAttachments : undefined,
      permissionMode: config.permissionMode,
      desktopMode,
    });
  };
  sendTextRef.current = dispatchMessage;

  const handleHitl = (decision: HitlDecision) => {
    if (!pendingHitl) return;
    sendWs({ type: "hitl.respond", requestId: pendingHitl.requestId, decision });
    setPendingHitl(null);
  };

  const handleAbort = () => {
    if (!sessionId) return;
    sendWs({ type: "chat.abort", sessionId });
    voice.stopSpeaking();
  };

  return (
    <div className="w-screen h-screen p-2 flex flex-col justify-start select-none bg-transparent">
      <div className="w-full rounded-2xl bg-[#0e121af2] border border-[#ff8c1a]/60 shadow-[0_12px_40px_rgba(0,0,0,0.75)] backdrop-blur-md overflow-hidden flex flex-col">
        {/* Draggable Aperture HUD Top Bar */}
        <div
          className="px-3.5 py-2.5 flex items-center justify-between gap-2 border-b border-[#252e40]/80 bg-[#090b10]/90"
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
              className={`w-7 h-7 rounded-full bg-[#151a25] border-2 flex items-center justify-center shrink-0 cursor-pointer ${
                isStreaming || voice.listening || voice.speaking
                  ? "border-[#ff8c1a] glados-eye-pulse"
                  : "border-[#ff8c1a]/70"
              }`}
              title="Colapsar / expandir HUD"
            >
              <div
                className={`w-2.5 h-2.5 rounded-full ${
                  voice.listening ? "bg-[#00c8ff]" : "bg-[#ff8c1a]"
                }`}
              />
            </button>
            <div className="min-w-0">
              <div className="text-xs font-semibold tracking-wider text-white flex items-center gap-1.5">
                GLADOS HUD
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    wsConnected ? "bg-emerald-400" : "bg-red-400"
                  }`}
                />
              </div>
              <div className="text-[10px] font-mono text-slate-400 truncate flex items-center gap-1.5">
                <span className="truncate">{config.defaultModel}</span>
                {wakeNotice ? (
                  <span className="text-[#00c8ff] font-semibold truncate">· {wakeNotice}</span>
                ) : wakeWord.active ? (
                  <span
                    className={`truncate ${
                      wakeWord.capturing
                        ? "text-[#00c8ff]"
                        : wakeWord.checking
                          ? "text-[#ff8c1a]"
                          : "text-emerald-400"
                    }`}
                  >
                    ·{" "}
                    {wakeWord.capturing
                      ? "Oyendo voz…"
                      : wakeWord.checking
                        ? "Verificando…"
                        : "Oye GLaDOS"}
                  </span>
                ) : (
                  <span>· Alt+Space</span>
                )}
              </div>
            </div>
          </div>

          <div
            className="flex items-center gap-1.5 shrink-0"
            style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          >
            <select
              value={desktopMode}
              onChange={(e) => setDesktopMode(e.target.value as DesktopMode)}
              className={`text-[11px] rounded-md px-2 py-1 border focus:outline-none ${
                desktopMode === "off"
                  ? "bg-[#171c28] border-[#252e40] text-slate-400"
                  : desktopMode === "drive"
                    ? "bg-red-950/60 border-red-500/70 text-red-200"
                    : "bg-cyan-950/50 border-cyan-600/60 text-cyan-200"
              }`}
              title="Modo de control de escritorio"
            >
              <option value="off">PC: OFF</option>
              <option value="observe">PC: Ver</option>
              <option value="confirm">PC: HITL</option>
              <option value="drive">PC: Control</option>
            </select>

            <button
              type="button"
              onClick={() => voice.setWakeWordEnabled((v) => !v)}
              className={`p-1.5 rounded-md border cursor-pointer ${
                voice.wakeWordEnabled
                  ? wakeWord.checking
                    ? "bg-amber-950/60 border-[#ff8c1a] text-[#ff8c1a]"
                    : "bg-cyan-950/60 border-[#00c8ff]/70 text-[#00c8ff]"
                  : "bg-[#171c28] border-[#252e40] text-slate-400 hover:text-slate-200"
              }`}
              title={
                voice.wakeWordEnabled
                  ? 'Wake Word activo ("Hey GLaDOS" / "Oye GLaDOS") — clic para pausar'
                  : 'Activar Wake Word ("Hey GLaDOS" / "Oye GLaDOS")'
              }
            >
              <Ear className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() =>
                voice.speaking ? voice.stopSpeaking() : voice.setVoiceOutputEnabled((v) => !v)
              }
              className={`p-1.5 rounded-md border cursor-pointer ${
                voice.voiceOutputEnabled || voice.speaking
                  ? "bg-emerald-950/50 border-emerald-600/60 text-emerald-300"
                  : "bg-[#171c28] border-[#252e40] text-slate-400"
              }`}
              title="Voz de GLaDOS"
            >
              {voice.voiceOutputEnabled || voice.speaking ? (
                <Volume2 className="w-3.5 h-3.5" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowVoicePanel((v) => !v)}
              className={`p-1.5 rounded-md border cursor-pointer ${
                showVoicePanel || voice.handsFreeMode || voice.gladosEffect
                  ? "bg-[#1a2232] border-[#ff8c1a]/60 text-[#ff8c1a]"
                  : "bg-[#171c28] border-[#252e40] text-slate-400 hover:text-slate-200"
              }`}
              title="Controles rápidos de voz, manos libres y filtro GLaDOS"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => {
                if (window.gladosOverlay) {
                  window.gladosOverlay.openFullConsole();
                } else {
                  window.open("/", "_blank");
                }
              }}
              className="p-1.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
              title="Abrir Consola Completa"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="p-1.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-slate-500 text-slate-300 cursor-pointer"
              title="Minimizar HUD"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>

            {window.gladosOverlay && (
              <button
                type="button"
                onClick={() => window.gladosOverlay?.hide()}
                className="p-1.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-red-500 text-slate-400 hover:text-red-300 cursor-pointer"
                title="Ocultar a la bandeja (Alt+Space para volver)"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {!collapsed && (
          <>
            {/* Quick Voice, Hands-Free & Wake Word Drawer */}
            {showVoicePanel && (
              <div className="px-3 py-2.5 border-b border-[#252e40] bg-[#0b0f17] space-y-2 text-[11px]">
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => voice.setWakeWordEnabled((v) => !v)}
                    className={`px-2 py-1.5 rounded-lg border font-medium flex items-center justify-center gap-1 cursor-pointer ${
                      voice.wakeWordEnabled
                        ? "bg-cyan-950/60 border-[#00c8ff]/70 text-cyan-200"
                        : "bg-[#141925] border-[#252e40] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Ear className="w-3 h-3" />
                    Wake Word
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = !voice.handsFreeMode;
                      voice.setHandsFreeMode(next);
                      if (next && !voice.voiceOutputEnabled) {
                        voice.setVoiceOutputEnabled(true);
                      }
                    }}
                    className={`px-2 py-1.5 rounded-lg border font-medium flex items-center justify-center gap-1 cursor-pointer ${
                      voice.handsFreeMode
                        ? "bg-emerald-950/60 border-emerald-500/70 text-emerald-200"
                        : "bg-[#141925] border-[#252e40] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Radio className="w-3 h-3" />
                    Manos libres
                  </button>

                  <button
                    type="button"
                    onClick={() => voice.setGladosEffect((v) => !v)}
                    className={`px-2 py-1.5 rounded-lg border font-medium flex items-center justify-center gap-1 cursor-pointer ${
                      voice.gladosEffect
                        ? "bg-amber-950/60 border-[#ff8c1a]/70 text-amber-200"
                        : "bg-[#141925] border-[#252e40] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Sparkles className="w-3 h-3" />
                    Filtro GLaDOS
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={voice.ttsEngine}
                    onChange={(e) => voice.setTtsEngine(e.target.value as TtsEngine)}
                    className="px-2 py-1 rounded-md bg-[#141925] border border-[#252e40] text-[11px] text-slate-200 focus:outline-none"
                  >
                    <option value="edge-neural">TTS: Neuronal (Edge)</option>
                    <option value="browser">TTS: Navegador (Offline)</option>
                  </select>

                  <select
                    value={voice.neuralVoice}
                    disabled={voice.ttsEngine !== "edge-neural"}
                    onChange={(e) => voice.setNeuralVoice(e.target.value)}
                    className="px-2 py-1 rounded-md bg-[#141925] border border-[#252e40] text-[11px] text-slate-200 focus:outline-none disabled:opacity-40"
                  >
                    {voice.neuralVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2 text-[10px] text-slate-400">
                  <span>Vel: {voice.rate.toFixed(2)}x</span>
                  <input
                    type="range"
                    min={0.7}
                    max={1.45}
                    step={0.05}
                    value={voice.rate}
                    onChange={(e) => voice.setRate(Number(e.target.value))}
                    className="flex-1 accent-[#ff8c1a]"
                  />
                  {voice.wakeWordEnabled && (
                    <button
                      type="button"
                      onClick={() => void playApertureWakeChime()}
                      className="text-cyan-300 hover:text-white font-mono shrink-0 underline cursor-pointer"
                      title="Probar el sonido de activación"
                    >
                      Probar tono
                    </button>
                  )}
                </div>

                {voice.wakeWordEnabled && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[#111622] border border-[#222b3e] text-[10px]">
                    <span className="text-slate-400 truncate">
                      {voice.acousticTemplates.length > 0 && (
                        <span className="text-emerald-300 font-mono mr-1.5">
                          🎙️{voice.acousticTemplates.length}
                          {wakeWord.lastAcousticDist !== null
                            ? ` (${wakeWord.lastAcousticDist.toFixed(2)}/${voice.acousticThreshold.toFixed(2)})`
                            : ""}
                        </span>
                      )}
                      Oído:{" "}
                      <span className="font-mono text-slate-200">
                        {wakeWord.lastHeard ?? "(esperando voz…)"}
                      </span>
                    </span>
                    {wakeWord.lastHeard && wakeWord.lastHeard !== "(silencio)" && (
                      <button
                        type="button"
                        onClick={() => {
                          const cleanPhrase = wakeWord.lastHeard!
                            .replace(/^[¡¿"'.,!?\s]+|[¡¿"'.,!?\s]+$/g, "")
                            .trim();
                          if (cleanPhrase.length < 3) return;
                          const existing = voice.wakeWordPhrases
                            .split(",")
                            .map((p) => p.trim())
                            .filter(Boolean);
                          if (!existing.some((p) => p.toLowerCase() === cleanPhrase.toLowerCase())) {
                            voice.setWakeWordPhrases([...existing, cleanPhrase].join(", "));
                          }
                          setWakeNotice(`Aprendido: "${cleanPhrase}"`);
                          setTimeout(() => setWakeNotice(null), 2600);
                        }}
                        className="px-2 py-0.5 rounded bg-cyan-950/70 hover:bg-cyan-900 border border-[#00c8ff]/60 text-cyan-200 font-semibold shrink-0 cursor-pointer"
                        title="Añade esta transcripción a tus frases de activación para que siempre dispare"
                      >
                        + Aprender
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Command Input Row */}
            <div className="p-2.5 flex items-center gap-1.5 bg-[#11151e]">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.txt,.md,.json,.csv"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void addOverlayFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />

              <button
                type="button"
                disabled={!voice.sttSupported || voice.transcribing || isStreaming || !wsConnected}
                onClick={() => {
                  if (!voice.listening) {
                    void playApertureWakeChime().then(() => voice.startListening());
                  } else {
                    voice.stopListening();
                  }
                }}
                className={`h-9 w-9 shrink-0 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40 ${
                  voice.transcribing
                    ? "bg-amber-500/20 border-[#ff8c1a] text-[#ff8c1a]"
                    : voice.listening
                      ? "bg-[#00c8ff] border-[#00c8ff] text-[#0b0d11]"
                      : "bg-[#171c28] border-[#252e40] hover:border-[#00c8ff] text-slate-200"
                }`}
                title={
                  voice.transcribing
                    ? "Transcribiendo con Whisper local…"
                    : voice.listening
                      ? "Detener grabación y transcribir"
                      : `Hablar con GLaDOS (${voice.sttEngine === "whisper-local" ? "Whisper local" : "Web Speech"})`
                }
              >
                {voice.transcribing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : voice.listening ? (
                  <MicOff className="w-4 h-4" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>

              <button
                type="button"
                disabled={uploadingAttachment || isStreaming || !wsConnected}
                onClick={() => fileInputRef.current?.click()}
                className="h-9 w-9 shrink-0 rounded-lg border bg-[#171c28] border-[#252e40] hover:border-[#ff8c1a] text-slate-200 flex items-center justify-center cursor-pointer disabled:opacity-40"
                title="Adjuntar imagen/PDF o pegar captura (Ctrl+V)"
              >
                {uploadingAttachment ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00c8ff]" />
                ) : (
                  <Paperclip className="w-3.5 h-3.5" />
                )}
              </button>

              <input
                ref={inputRef}
                type="text"
                value={
                  (voice.listening || voice.transcribing) && voice.interimTranscript
                    ? voice.interimTranscript
                    : input
                }
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  const files: File[] = [];
                  for (const item of Array.from(e.clipboardData?.items ?? [])) {
                    if (item.kind === "file") {
                      const f = item.getAsFile();
                      if (f) files.push(f);
                    }
                  }
                  if (files.length > 0) {
                    e.preventDefault();
                    void addOverlayFiles(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    dispatchMessage(input);
                  }
                }}
                placeholder={
                  wakeWord.active && wakeWord.lastHeard
                    ? `Di "Oye GLaDOS"… (último oído: "${wakeWord.lastHeard.slice(0, 36)}")`
                    : 'Pídele algo a GLaDOS, pega captura (Ctrl+V) o pulsa el micro…'
                }
                className="flex-1 h-9 px-3 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white placeholder-slate-500 focus:outline-none select-text"
              />

              {isStreaming ? (
                <button
                  type="button"
                  onClick={handleAbort}
                  className="h-9 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  Parar
                </button>
              ) : (
                <button
                  type="button"
                  disabled={(!input.trim() && attachments.length === 0) || !wsConnected}
                  onClick={() => dispatchMessage(input)}
                  className="h-9 px-3 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {attachments.length > 0 && (
              <div className="px-2.5 pb-2 flex flex-wrap gap-1.5 bg-[#11151e]">
                {attachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#171c28] border border-[#2c364d] text-[10px] font-mono text-slate-200"
                  >
                    <FileText className="w-3 h-3 text-[#ff8c1a]" />
                    <span className="max-w-36 truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                      className="text-slate-400 hover:text-red-300 cursor-pointer"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Inline Floating HITL Approval Bar (never hidden behind other apps!) */}
            {pendingHitl && (
              <div className="mx-2.5 mb-2.5 p-3 rounded-xl bg-[#1c140e] border border-[#ff8c1a] space-y-2 text-xs">
                <div className="flex items-start gap-2 text-amber-200">
                  <ShieldAlert className="w-4 h-4 text-[#ff8c1a] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-semibold text-white">
                      Aprobar: <span className="font-mono text-amber-300">{pendingHitl.toolName}</span>
                    </div>
                    <div className="text-[11px] text-amber-200/80 break-words">
                      {pendingHitl.summary}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleHitl("deny")}
                    className="px-2.5 py-1 rounded-md bg-[#1a202e] hover:bg-red-950 border border-[#2c3548] text-slate-200 cursor-pointer"
                  >
                    Rechazar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleHitl("allow_session")}
                    className="px-2.5 py-1 rounded-md bg-cyan-950/70 hover:bg-cyan-900 border border-cyan-600/60 text-cyan-200 cursor-pointer"
                  >
                    Permitir sesión
                  </button>
                  <button
                    type="button"
                    onClick={() => handleHitl("allow")}
                    className="px-3 py-1 rounded-md bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold cursor-pointer"
                  >
                    Permitir
                  </button>
                </div>
              </div>
            )}

            {/* Live Response & Tool Pills Area */}
            {(replyText || liveTools.length > 0 || errorText || voice.voiceError || isStreaming) && (
              <div className="px-3 pb-3 pt-1 max-h-64 overflow-y-auto space-y-2 border-t border-[#1d2433] select-text">
                {lastUserPrompt && (
                  <div className="text-[11px] text-slate-400 truncate flex items-center gap-1.5">
                    <Monitor className="w-3 h-3 text-[#00c8ff] shrink-0" />
                    <span>{lastUserPrompt}</span>
                  </div>
                )}

                {liveTools.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {liveTools.map((t) => (
                      <span
                        key={t.toolCallId}
                        className={`text-[10px] font-mono px-2 py-0.5 rounded-md border flex items-center gap-1 ${
                          t.result === undefined
                            ? "bg-amber-950/40 border-amber-600/50 text-amber-200"
                            : t.isError
                              ? "bg-red-950/40 border-red-700/60 text-red-200"
                              : "bg-[#151a25] border-[#252e40] text-cyan-200"
                        }`}
                      >
                        {t.result === undefined ? (
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        ) : (
                          <Wrench className="w-2.5 h-2.5" />
                        )}
                        {t.toolName}
                      </span>
                    ))}
                  </div>
                )}

                {(errorText || voice.voiceError || wakeWord.error) && (
                  <div className="p-2 rounded-lg bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
                    {errorText ?? voice.voiceError ?? wakeWord.error}
                  </div>
                )}

                {replyText ? (
                  <div className="glados-md text-xs text-slate-200">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{replyText}</ReactMarkdown>
                  </div>
                ) : isStreaming ? (
                  <div className="text-xs text-slate-400 italic flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin text-[#ff8c1a]" />
                    Procesando…
                  </div>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

