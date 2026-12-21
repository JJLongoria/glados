import { useCallback, useEffect, useRef, useState } from "react";
import type { AcousticWakeTemplate } from "@glados/shared";
import { api } from "../api.js";

interface SpeechRecognitionResultItem {
  transcript: string;
}

interface SpeechRecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionResultItem;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResult>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;
export type SttEngine = "web-speech" | "whisper-local";
export type TtsEngine = "edge-neural" | "browser";

export interface NeuralVoiceItem {
  id: string;
  label: string;
  lang: string;
  gender: "female" | "male";
}

export const DEFAULT_NEURAL_VOICES: NeuralVoiceItem[] = [
  { id: "es-ES-ElviraNeural", label: "Elvira Neural (España · GLaDOS)", lang: "es-ES", gender: "female" },
  { id: "es-ES-XimenaNeural", label: "Ximena Neural (España · Natural)", lang: "es-ES", gender: "female" },
  { id: "es-ES-IreneNeural", label: "Irene Neural (España · Clara)", lang: "es-ES", gender: "female" },
  { id: "es-ES-AlvaroNeural", label: "Álvaro Neural (España · Masculina)", lang: "es-ES", gender: "male" },
  { id: "es-MX-DaliaNeural", label: "Dalia Neural (México)", lang: "es-MX", gender: "female" },
  { id: "en-US-AriaNeural", label: "Aria Neural (English US)", lang: "en-US", gender: "female" },
  { id: "en-GB-SoniaNeural", label: "Sonia Neural (English UK)", lang: "en-GB", gender: "female" },
];

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function isElectronOverlayEnv(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window as unknown as { gladosOverlay?: unknown }).gladosOverlay);
}

function hasMicMediaSupport(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function")
  );
}

/**
 * Downsamples Float32 PCM from inputSampleRate to 16000 Hz Int16 PCM for local Whisper.
 */
function downsampleToPcm16(chunks: Float32Array[], inputSampleRate: number): Int16Array {
  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(merged.length);
    for (let i = 0; i < merged.length; i++) {
      const s = Math.max(-1, Math.min(1, merged[i]!));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(merged.length / ratio));
  const out = new Int16Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(merged.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    const sample = merged[idx0]! * (1 - frac) + merged[idx1]! * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

/**
 * Strips Markdown formatting so GLaDOS speaks clean, natural prose.
 */
export function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " (bloque de código) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias || target)
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface UseVoiceOptions {
  onFinalTranscript: (transcript: string) => void;
}

const VOICE_PREFS_STORAGE_KEY = "glados.voice.prefs.v1";
const VOICE_PREFS_EVENT = "glados:voice-prefs-changed";

export interface VoicePrefs {
  voiceOutputEnabled: boolean;
  handsFreeMode: boolean;
  wakeWordEnabled: boolean;
  wakeWordPhrases: string;
  acousticTemplates: AcousticWakeTemplate[];
  acousticThreshold: number;
  wakeSilenceMs: number;
  sttInitialWaitMs: number;
  sttEndSilenceMs: number;
  micSensitivity: number;
  ttsEngine: TtsEngine;
  neuralVoice: string;
  gladosEffect: boolean;
  selectedVoiceUri: string;
  rate: number;
  pitch: number;
}

export const DEFAULT_VOICE_TIMINGS = {
  wakeSilenceMs: 420,
  sttInitialWaitMs: 9000,
  sttEndSilenceMs: 1600,
  micSensitivity: 0.013,
  acousticThreshold: 0.34,
} as const;

function normalizeVoicePrefs(raw: Partial<VoicePrefs> | null | undefined): VoicePrefs {
  const defaults: VoicePrefs = {
    voiceOutputEnabled: false,
    handsFreeMode: false,
    wakeWordEnabled: false,
    wakeWordPhrases: "hey glados, oye glados",
    acousticTemplates: [],
    acousticThreshold: DEFAULT_VOICE_TIMINGS.acousticThreshold,
    wakeSilenceMs: DEFAULT_VOICE_TIMINGS.wakeSilenceMs,
    sttInitialWaitMs: DEFAULT_VOICE_TIMINGS.sttInitialWaitMs,
    sttEndSilenceMs: DEFAULT_VOICE_TIMINGS.sttEndSilenceMs,
    micSensitivity: DEFAULT_VOICE_TIMINGS.micSensitivity,
    ttsEngine: "edge-neural",
    neuralVoice: "es-ES-ElviraNeural",
    gladosEffect: false,
    selectedVoiceUri: "",
    rate: 1.05,
    pitch: 0.96,
  };
  if (!raw || typeof raw !== "object") return defaults;
  return {
    voiceOutputEnabled:
      typeof raw.voiceOutputEnabled === "boolean"
        ? raw.voiceOutputEnabled
        : defaults.voiceOutputEnabled,
    handsFreeMode:
      typeof raw.handsFreeMode === "boolean" ? raw.handsFreeMode : defaults.handsFreeMode,
    wakeWordEnabled:
      typeof raw.wakeWordEnabled === "boolean" ? raw.wakeWordEnabled : defaults.wakeWordEnabled,
    wakeWordPhrases:
      typeof raw.wakeWordPhrases === "string" ? raw.wakeWordPhrases : defaults.wakeWordPhrases,
    acousticTemplates: Array.isArray(raw.acousticTemplates)
      ? raw.acousticTemplates.filter(
          (t): t is AcousticWakeTemplate =>
            Boolean(t && typeof t.id === "string" && Array.isArray(t.frames))
        )
      : defaults.acousticTemplates,
    acousticThreshold:
      typeof raw.acousticThreshold === "number" &&
      raw.acousticThreshold >= 0.14 &&
      raw.acousticThreshold <= 0.6
        ? raw.acousticThreshold
        : defaults.acousticThreshold,
    wakeSilenceMs:
      typeof raw.wakeSilenceMs === "number" &&
      raw.wakeSilenceMs >= 250 &&
      raw.wakeSilenceMs <= 1200
        ? raw.wakeSilenceMs
        : defaults.wakeSilenceMs,
    sttInitialWaitMs:
      typeof raw.sttInitialWaitMs === "number" &&
      raw.sttInitialWaitMs >= 3000 &&
      raw.sttInitialWaitMs <= 15000
        ? raw.sttInitialWaitMs
        : defaults.sttInitialWaitMs,
    sttEndSilenceMs:
      typeof raw.sttEndSilenceMs === "number" &&
      raw.sttEndSilenceMs >= 700 &&
      raw.sttEndSilenceMs <= 3500
        ? raw.sttEndSilenceMs
        : defaults.sttEndSilenceMs,
    micSensitivity:
      typeof raw.micSensitivity === "number" &&
      raw.micSensitivity >= 0.005 &&
      raw.micSensitivity <= 0.035
        ? raw.micSensitivity
        : defaults.micSensitivity,
    ttsEngine:
      raw.ttsEngine === "edge-neural" || raw.ttsEngine === "browser"
        ? raw.ttsEngine
        : defaults.ttsEngine,
    neuralVoice:
      typeof raw.neuralVoice === "string" && raw.neuralVoice.trim()
        ? raw.neuralVoice
        : defaults.neuralVoice,
    gladosEffect:
      typeof raw.gladosEffect === "boolean" ? raw.gladosEffect : defaults.gladosEffect,
    selectedVoiceUri:
      typeof raw.selectedVoiceUri === "string" ? raw.selectedVoiceUri : defaults.selectedVoiceUri,
    rate: typeof raw.rate === "number" && raw.rate >= 0.5 && raw.rate <= 2 ? raw.rate : defaults.rate,
    pitch:
      typeof raw.pitch === "number" && raw.pitch >= 0.4 && raw.pitch <= 2
        ? raw.pitch
        : defaults.pitch,
  };
}

export function loadVoicePrefs(): VoicePrefs {
  if (typeof window === "undefined") return normalizeVoicePrefs(null);
  try {
    const raw = window.localStorage.getItem(VOICE_PREFS_STORAGE_KEY);
    if (!raw) return normalizeVoicePrefs(null);
    return normalizeVoicePrefs(JSON.parse(raw) as Partial<VoicePrefs>);
  } catch {
    return normalizeVoicePrefs(null);
  }
}

let remoteSyncTimer: ReturnType<typeof setTimeout> | null = null;
let suppressRemoteSyncUntil = 0;

function scheduleDaemonVoiceSync(prefs: VoicePrefs): void {
  if (Date.now() < suppressRemoteSyncUntil) return;
  if (remoteSyncTimer) clearTimeout(remoteSyncTimer);
  remoteSyncTimer = setTimeout(() => {
    void api
      .saveVoicePrefsRemote(prefs as unknown as Record<string, unknown>)
      .catch(() => {});
  }, 140);
}

/**
 * Applies voice prefs pushed from the daemon (via GET /api/voice/prefs or WS broadcast)
 * without echoing them back to the server.
 */
export function applyRemoteVoicePrefs(raw: Record<string, unknown>): VoicePrefs {
  const next = normalizeVoicePrefs(raw as Partial<VoicePrefs>);
  suppressRemoteSyncUntil = Date.now() + 450;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent<VoicePrefs>(VOICE_PREFS_EVENT, { detail: next }));
    } catch {
      // ignore
    }
  }
  return next;
}

/**
 * Bootstraps shared voice prefs between Browser and Electron Overlay via the daemon.
 * If the daemon has saved prefs, loads them; otherwise migrates existing localStorage prefs up.
 */
export async function syncVoicePrefsWithDaemon(): Promise<VoicePrefs> {
  try {
    const res = await api.getVoicePrefs();
    if (res.prefs) {
      return applyRemoteVoicePrefs(res.prefs);
    }
    // Migrate existing browser localStorage prefs (e.g. recorded acoustic samples) to the daemon
    if (typeof window !== "undefined" && window.localStorage.getItem(VOICE_PREFS_STORAGE_KEY)) {
      const local = loadVoicePrefs();
      void api.saveVoicePrefsRemote(local as unknown as Record<string, unknown>).catch(() => {});
      return local;
    }
  } catch {
    // ignore offline/transient errors
  }
  return loadVoicePrefs();
}

export function saveVoicePrefs(patch: Partial<VoicePrefs>): VoicePrefs {
  const next: VoicePrefs = { ...loadVoicePrefs(), ...patch };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent<VoicePrefs>(VOICE_PREFS_EVENT, { detail: next }));
    } catch {
      // ignore storage quota errors
    }
  }
  scheduleDaemonVoiceSync(next);
  return next;
}

// ============================================================================
// Shared Web Audio Neural Player (with optional real-time Aperture/GLaDOS DSP)
// ============================================================================

interface ActiveNeuralPlayback {
  abort: AbortController;
  ctx: AudioContext | null;
  source: AudioBufferSourceNode | null;
  stopped: boolean;
}

let activeNeuralPlayback: ActiveNeuralPlayback | null = null;
let activeGlobalUtterance: SpeechSynthesisUtterance | null = null;
let globalSpeakTimer: ReturnType<typeof setTimeout> | null = null;

function stopActiveNeuralPlayback(): void {
  if (!activeNeuralPlayback) return;
  const current = activeNeuralPlayback;
  activeNeuralPlayback = null;
  current.stopped = true;
  current.abort.abort();
  try {
    current.source?.stop();
  } catch {
    // ignore
  }
  if (current.ctx) {
    void current.ctx.close().catch(() => {});
  }
}

async function playNeuralAudioBuffer(
  mp3Data: ArrayBuffer,
  gladosEffect: boolean,
  playback: ActiveNeuralPlayback,
  onEnded: () => void
): Promise<void> {
  if (playback.stopped) return;
  const ctx = new AudioContext();
  playback.ctx = ctx;
  if (ctx.state === "suspended") {
    await ctx.resume().catch(() => {});
  }
  const decoded = await ctx.decodeAudioData(mp3Data.slice(0));
  if (playback.stopped) {
    void ctx.close().catch(() => {});
    return;
  }

  const source = ctx.createBufferSource();
  source.buffer = decoded;
  playback.source = source;

  if (gladosEffect) {
    // Crisp Aperture Science PA + subtle metallic comb resonance (intelligible & iconic)
    const highpass = ctx.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 190;

    const presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 2500;
    presence.Q.value = 1.8;
    presence.gain.value = 4.5;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.ratio.value = 4;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.84;

    const delay = ctx.createDelay(0.05);
    delay.delayTime.value = 0.0115; // ~87 Hz metallic formant shimmer

    const feedback = ctx.createGain();
    feedback.gain.value = 0.28;

    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.25;

    const master = ctx.createGain();
    master.gain.value = 1.05;

    source.connect(highpass);
    highpass.connect(presence);
    presence.connect(compressor);

    compressor.connect(dryGain);
    dryGain.connect(master);

    compressor.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wetGain);
    wetGain.connect(master);

    master.connect(ctx.destination);
  } else {
    const gain = ctx.createGain();
    gain.gain.value = 1.0;
    source.connect(gain);
    gain.connect(ctx.destination);
  }

  source.onended = () => {
    if (activeNeuralPlayback === playback) {
      activeNeuralPlayback = null;
    }
    void ctx.close().catch(() => {});
    if (!playback.stopped) {
      onEnded();
    }
  };

  source.start(0);
}

function speakBrowserWithPrefs(
  cleanText: string,
  prefs: VoicePrefs,
  callbacks?: { onStart?: () => void; onEnd?: () => void; onError?: (err: string) => void }
): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    callbacks?.onEnd?.();
    return;
  }

  const synth = window.speechSynthesis;
  const wasActive = synth.speaking || synth.pending;

  if (globalSpeakTimer) {
    clearTimeout(globalSpeakTimer);
    globalSpeakTimer = null;
  }
  if (wasActive) {
    synth.cancel();
  }

  const dispatch = () => {
    const list = synth.getVoices();
    const utterance = new SpeechSynthesisUtterance(cleanText.slice(0, 1400));
    utterance.lang = "es-ES";
    utterance.rate = prefs.rate;
    utterance.pitch = prefs.pitch;

    const matched =
      list.find((v) => v.voiceURI === prefs.selectedVoiceUri) ??
      list.find((v) => /es[-_]/i.test(v.lang) && /(elvira|helena|laura|paloma|google)/i.test(v.name)) ??
      list.find((v) => /es[-_]/i.test(v.lang)) ??
      list[0];
    if (matched) {
      utterance.voice = matched;
      utterance.lang = matched.lang;
    }

    utterance.onstart = () => callbacks?.onStart?.();
    utterance.onend = () => {
      activeGlobalUtterance = null;
      callbacks?.onEnd?.();
    };
    utterance.onerror = (evt) => {
      activeGlobalUtterance = null;
      if (evt.error && evt.error !== "interrupted" && evt.error !== "canceled") {
        callbacks?.onError?.(`Error de voz (TTS): ${evt.error}`);
      }
      callbacks?.onEnd?.();
    };

    activeGlobalUtterance = utterance;
    if (synth.paused) {
      synth.resume();
    }
    synth.speak(utterance);
  };

  if (wasActive) {
    globalSpeakTimer = setTimeout(dispatch, 60);
  } else {
    dispatch();
  }
}

/**
 * Speaks arbitrary text using the user's persisted voice settings (Neural Edge TTS + optional
 * GLaDOS Aperture filter, with seamless offline fallback to browser speechSynthesis).
 */
export function speakTextWithSavedPrefs(markdownText: string): void {
  if (typeof window === "undefined") return;
  const clean = stripMarkdownForSpeech(markdownText);
  if (!clean) return;

  const prefs = loadVoicePrefs();
  stopActiveNeuralPlayback();

  if (prefs.ttsEngine === "edge-neural") {
    const playback: ActiveNeuralPlayback = {
      abort: new AbortController(),
      ctx: null,
      source: null,
      stopped: false,
    };
    activeNeuralPlayback = playback;

    void api
      .synthesizeNeuralSpeech(
        {
          text: clean,
          voice: prefs.neuralVoice,
          rate: prefs.rate,
          pitch: prefs.pitch,
        },
        playback.abort.signal
      )
      .then((mp3) => playNeuralAudioBuffer(mp3, prefs.gladosEffect, playback, () => {}))
      .catch((err) => {
        if (playback.stopped) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        // Seamless offline fallback to Windows local TTS
        speakBrowserWithPrefs(clean, prefs);
      });
    return;
  }

  speakBrowserWithPrefs(clean, prefs);
}

interface LocalRecorderSession {
  stream: MediaStream;
  audioCtx: AudioContext;
  processor: ScriptProcessorNode;
  source: MediaStreamAudioSourceNode;
  chunks: Float32Array[];
  sampleRate: number;
  speechDetected: boolean;
  speechStartMs: number;
  lastVoiceMs: number;
  startedAtMs: number;
  stopped: boolean;
}

export function useVoice(options: UseVoiceOptions) {
  const [sttEngine, setSttEngine] = useState<SttEngine>(() =>
    isElectronOverlayEnv() || !getSpeechRecognitionCtor() ? "whisper-local" : "web-speech"
  );
  const [sttSupported] = useState(
    () => Boolean(getSpeechRecognitionCtor()) || hasMicMediaSupport()
  );
  const [ttsSupported] = useState(() => typeof window !== "undefined");

  const initialPrefs = useRef<VoicePrefs>(loadVoicePrefs());

  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [speaking, setSpeaking] = useState(false);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(
    initialPrefs.current.voiceOutputEnabled
  );
  const [handsFreeMode, setHandsFreeMode] = useState(initialPrefs.current.handsFreeMode);
  const [wakeWordEnabled, setWakeWordEnabled] = useState(initialPrefs.current.wakeWordEnabled);
  const [wakeWordPhrases, setWakeWordPhrases] = useState(initialPrefs.current.wakeWordPhrases);
  const [acousticTemplates, setAcousticTemplates] = useState<AcousticWakeTemplate[]>(
    initialPrefs.current.acousticTemplates
  );
  const [acousticThreshold, setAcousticThreshold] = useState(
    initialPrefs.current.acousticThreshold
  );
  const [wakeSilenceMs, setWakeSilenceMs] = useState(initialPrefs.current.wakeSilenceMs);
  const [sttInitialWaitMs, setSttInitialWaitMs] = useState(initialPrefs.current.sttInitialWaitMs);
  const [sttEndSilenceMs, setSttEndSilenceMs] = useState(initialPrefs.current.sttEndSilenceMs);
  const [micSensitivity, setMicSensitivity] = useState(initialPrefs.current.micSensitivity);
  const [ttsEngine, setTtsEngine] = useState<TtsEngine>(initialPrefs.current.ttsEngine);
  const [neuralVoices, setNeuralVoices] = useState<NeuralVoiceItem[]>(DEFAULT_NEURAL_VOICES);
  const [neuralVoice, setNeuralVoice] = useState<string>(initialPrefs.current.neuralVoice);
  const [gladosEffect, setGladosEffect] = useState<boolean>(initialPrefs.current.gladosEffect);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoiceUri, setSelectedVoiceUri] = useState<string>(
    initialPrefs.current.selectedVoiceUri
  );
  const [rate, setRate] = useState(initialPrefs.current.rate);
  const [pitch, setPitch] = useState(initialPrefs.current.pitch);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // Persist voice preferences whenever the user adjusts any setting (synced to daemon so Overlay & Browser share them!)
  const hasHydratedRef = useRef(false);
  useEffect(() => {
    if (!hasHydratedRef.current) {
      hasHydratedRef.current = true;
      return;
    }
    try {
      const prefs: VoicePrefs = {
        voiceOutputEnabled,
        handsFreeMode,
        wakeWordEnabled,
        wakeWordPhrases,
        acousticTemplates,
        acousticThreshold,
        wakeSilenceMs,
        sttInitialWaitMs,
        sttEndSilenceMs,
        micSensitivity,
        ttsEngine,
        neuralVoice,
        gladosEffect,
        selectedVoiceUri,
        rate,
        pitch,
      };
      window.localStorage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
      scheduleDaemonVoiceSync(prefs);
    } catch {
      // ignore storage quota errors
    }
  }, [
    voiceOutputEnabled,
    handsFreeMode,
    wakeWordEnabled,
    wakeWordPhrases,
    acousticTemplates,
    acousticThreshold,
    wakeSilenceMs,
    sttInitialWaitMs,
    sttEndSilenceMs,
    micSensitivity,
    ttsEngine,
    neuralVoice,
    gladosEffect,
    selectedVoiceUri,
    rate,
    pitch,
  ]);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const localRecRef = useRef<LocalRecorderSession | null>(null);

  // Refs prevent stale closures inside WebSocket callbacks
  const onFinalRef = useRef(options.onFinalTranscript);
  onFinalRef.current = options.onFinalTranscript;

  const sttEngineRef = useRef(sttEngine);
  sttEngineRef.current = sttEngine;

  const voiceOutputEnabledRef = useRef(voiceOutputEnabled);
  voiceOutputEnabledRef.current = voiceOutputEnabled;

  const handsFreeRef = useRef(handsFreeMode);
  handsFreeRef.current = handsFreeMode;

  const ttsEngineRef = useRef(ttsEngine);
  ttsEngineRef.current = ttsEngine;

  const neuralVoiceRef = useRef(neuralVoice);
  neuralVoiceRef.current = neuralVoice;

  const gladosEffectRef = useRef(gladosEffect);
  gladosEffectRef.current = gladosEffect;

  const selectedVoiceUriRef = useRef(selectedVoiceUri);
  selectedVoiceUriRef.current = selectedVoiceUri;

  const rateRef = useRef(rate);
  rateRef.current = rate;

  const pitchRef = useRef(pitch);
  pitchRef.current = pitch;

  const sttInitialWaitRef = useRef(sttInitialWaitMs);
  sttInitialWaitRef.current = sttInitialWaitMs;

  const sttEndSilenceRef = useRef(sttEndSilenceMs);
  sttEndSilenceRef.current = sttEndSilenceMs;

  const micSensitivityRef = useRef(micSensitivity);
  micSensitivityRef.current = micSensitivity;

  // Sync when Settings view or another window (Overlay <-> Console) updates voice prefs
  useEffect(() => {
    if (typeof window === "undefined") return;
    const applyPrefs = (next: VoicePrefs) => {
      setVoiceOutputEnabled(next.voiceOutputEnabled);
      setHandsFreeMode(next.handsFreeMode);
      setWakeWordEnabled(next.wakeWordEnabled);
      setWakeWordPhrases(next.wakeWordPhrases);
      setAcousticTemplates(next.acousticTemplates);
      setAcousticThreshold(next.acousticThreshold);
      setWakeSilenceMs(next.wakeSilenceMs);
      setSttInitialWaitMs(next.sttInitialWaitMs);
      setSttEndSilenceMs(next.sttEndSilenceMs);
      setMicSensitivity(next.micSensitivity);
      setTtsEngine(next.ttsEngine);
      setNeuralVoice(next.neuralVoice);
      setGladosEffect(next.gladosEffect);
      setSelectedVoiceUri(next.selectedVoiceUri);
      setRate(next.rate);
      setPitch(next.pitch);
    };
    const onExternalChange = (evt: Event) => {
      applyPrefs((evt as CustomEvent<VoicePrefs>).detail ?? loadVoicePrefs());
    };
    const onStorage = (evt: StorageEvent) => {
      if (evt.key === VOICE_PREFS_STORAGE_KEY) {
        applyPrefs(loadVoicePrefs());
      }
    };
    window.addEventListener(VOICE_PREFS_EVENT, onExternalChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(VOICE_PREFS_EVENT, onExternalChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Fetch neural voices list from daemon
  useEffect(() => {
    void api
      .listNeuralVoices()
      .then((res) => {
        if (res.voices.length > 0) {
          setNeuralVoices(res.voices);
        }
      })
      .catch(() => {
        // keep defaults
      });
  }, []);

  // Load available OS / browser TTS voices (for local fallback / browser engine)
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices();
      if (list.length === 0) return;
      setVoices(list);
      setSelectedVoiceUri((current) => {
        if (current && list.some((v) => v.voiceURI === current)) return current;
        const preferred =
          list.find((v) => /es[-_]/i.test(v.lang) && /(elvira|helena|laura|paloma|google)/i.test(v.name)) ??
          list.find((v) => /es[-_]/i.test(v.lang)) ??
          list[0];
        return preferred?.voiceURI ?? "";
      });
    };

    loadVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", loadVoices);
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  const stopSpeaking = useCallback(() => {
    stopActiveNeuralPlayback();
    if (globalSpeakTimer) {
      clearTimeout(globalSpeakTimer);
      globalSpeakTimer = null;
    }
    activeGlobalUtterance = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, []);

  const cleanupLocalRecorder = useCallback((rec: LocalRecorderSession) => {
    rec.stopped = true;
    try {
      rec.processor.onaudioprocess = null;
      rec.processor.disconnect();
      rec.source.disconnect();
    } catch {
      // ignore
    }
    for (const track of rec.stream.getTracks()) {
      track.stop();
    }
    void rec.audioCtx.close().catch(() => {});
  }, []);

  const finalizeLocalRecorder = useCallback(
    async (rec: LocalRecorderSession, shouldTranscribe: boolean) => {
      if (rec.stopped) return;
      cleanupLocalRecorder(rec);
      if (localRecRef.current === rec) {
        localRecRef.current = null;
      }
      setListening(false);

      if (!shouldTranscribe || rec.chunks.length === 0) {
        setInterimTranscript("");
        return;
      }

      const pcm16 = downsampleToPcm16(rec.chunks, rec.sampleRate);
      if (pcm16.length < 2400) {
        setInterimTranscript("");
        return;
      }

      setTranscribing(true);
      setVoiceError(null);
      setInterimTranscript("Transcribiendo con Whisper local…");

      try {
        const status = await api.getVoiceStatus().catch(() => null);
        if (status && !status.ready) {
          setInterimTranscript("Cargando Whisper local (primera vez ~75 MB)…");
        }
        const res = await api.transcribeAudio(pcm16, "spanish");
        setInterimTranscript("");
        const text = res.text.trim();
        if (text) {
          onFinalRef.current(text);
        }
      } catch (err) {
        setInterimTranscript("");
        setVoiceError(
          `Whisper local: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setTranscribing(false);
      }
    },
    [cleanupLocalRecorder]
  );

  const stopListening = useCallback(() => {
    if (localRecRef.current) {
      void finalizeLocalRecorder(localRecRef.current, true);
      return;
    }
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    setListening(false);
    setInterimTranscript("");
  }, [finalizeLocalRecorder]);

  const startLocalWhisperListening = useCallback(async () => {
    if (!hasMicMediaSupport()) {
      setVoiceError("No se encontró acceso al micrófono (getUserMedia no disponible).");
      return;
    }

    stopSpeaking();
    setVoiceError(null);

    if (localRecRef.current) {
      cleanupLocalRecorder(localRecRef.current);
      localRecRef.current = null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });

      const audioCtx = new AudioContext({ sampleRate: 16000 });
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);

      const now = Date.now();
      const rec: LocalRecorderSession = {
        stream,
        audioCtx,
        processor,
        source,
        chunks: [],
        sampleRate: audioCtx.sampleRate,
        speechDetected: false,
        speechStartMs: 0,
        lastVoiceMs: now,
        startedAtMs: now,
        stopped: false,
      };

      const SPEECH_THRESHOLD = micSensitivityRef.current;
      const SILENCE_TIMEOUT_MS = sttEndSilenceRef.current;
      const INITIAL_SILENCE_TIMEOUT_MS = sttInitialWaitRef.current;
      const MAX_RECORDING_MS = 30000;

      processor.onaudioprocess = (event) => {
        if (rec.stopped) return;
        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        rec.chunks.push(copy);

        let sumSq = 0;
        for (let i = 0; i < copy.length; i++) {
          const s = copy[i]!;
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / copy.length);
        const t = Date.now();

        if (rms >= SPEECH_THRESHOLD) {
          if (!rec.speechDetected) {
            rec.speechDetected = true;
            rec.speechStartMs = t;
            setInterimTranscript("Escuchando tu voz… (para al callar o pulsa el micro)");
          }
          rec.lastVoiceMs = t;
        }

        const totalElapsed = t - rec.startedAtMs;
        if (totalElapsed >= MAX_RECORDING_MS) {
          void finalizeLocalRecorder(rec, rec.speechDetected);
          return;
        }

        if (rec.speechDetected) {
          const speechDuration = t - rec.speechStartMs;
          const silenceSinceVoice = t - rec.lastVoiceMs;
          if (speechDuration >= 350 && silenceSinceVoice >= SILENCE_TIMEOUT_MS) {
            void finalizeLocalRecorder(rec, true);
          }
        } else if (totalElapsed >= INITIAL_SILENCE_TIMEOUT_MS) {
          void finalizeLocalRecorder(rec, false);
        }
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);

      localRecRef.current = rec;
      setListening(true);
      setInterimTranscript("Escuchando… habla ahora");
    } catch (err) {
      setListening(false);
      setInterimTranscript("");
      setVoiceError(
        `Micrófono: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, [cleanupLocalRecorder, finalizeLocalRecorder, stopSpeaking]);

  const startListening = useCallback(() => {
    if (transcribing) return;

    if (sttEngineRef.current === "whisper-local") {
      void startLocalWhisperListening();
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSttEngine("whisper-local");
      sttEngineRef.current = "whisper-local";
      void startLocalWhisperListening();
      return;
    }

    stopSpeaking();
    setVoiceError(null);

    try {
      recognitionRef.current?.abort();
    } catch {
      // ignore
    }

    const recognition = new Ctor();
    recognition.lang = "es-ES";
    recognition.continuous = false;
    recognition.interimResults = true;

    let finalBuffer = "";
    let fellBackToLocal = false;

    recognition.onstart = () => {
      setListening(true);
      setInterimTranscript("");
    };

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (!res) continue;
        const text = res[0]?.transcript ?? "";
        if (res.isFinal) {
          finalBuffer += `${text} `;
        } else {
          interim += text;
        }
      }
      setInterimTranscript((finalBuffer + interim).trim());
    };

    recognition.onerror = (evt) => {
      setListening(false);
      if (evt.error === "network" && hasMicMediaSupport()) {
        fellBackToLocal = true;
        setSttEngine("whisper-local");
        sttEngineRef.current = "whisper-local";
        void startLocalWhisperListening();
        return;
      }
      if (evt.error && evt.error !== "no-speech" && evt.error !== "aborted") {
        setVoiceError(`Micrófono: ${evt.error}`);
      }
    };

    recognition.onend = () => {
      if (fellBackToLocal) return;
      setListening(false);
      const committed = finalBuffer.trim();
      setInterimTranscript("");
      if (committed) {
        onFinalRef.current(committed);
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : String(err));
      setListening(false);
    }
  }, [startLocalWhisperListening, stopSpeaking, transcribing]);

  const toggleListening = useCallback(() => {
    if (listening) {
      stopListening();
    } else {
      startListening();
    }
  }, [listening, startListening, stopListening]);

  const speak = useCallback(
    (markdownText: string, force = false) => {
      if (!ttsSupported) return;
      if (!force && !voiceOutputEnabledRef.current) return;

      const clean = stripMarkdownForSpeech(markdownText);
      if (!clean) return;

      stopSpeaking();
      setVoiceError(null);

      const currentPrefs: VoicePrefs = {
        voiceOutputEnabled: voiceOutputEnabledRef.current,
        handsFreeMode: handsFreeRef.current,
        wakeWordEnabled,
        wakeWordPhrases,
        acousticTemplates,
        acousticThreshold,
        wakeSilenceMs,
        sttInitialWaitMs: sttInitialWaitRef.current,
        sttEndSilenceMs: sttEndSilenceRef.current,
        micSensitivity: micSensitivityRef.current,
        ttsEngine: ttsEngineRef.current,
        neuralVoice: neuralVoiceRef.current,
        gladosEffect: gladosEffectRef.current,
        selectedVoiceUri: selectedVoiceUriRef.current,
        rate: rateRef.current,
        pitch: pitchRef.current,
      };

      const finishSpeech = () => {
        setSpeaking(false);
        if (handsFreeRef.current && !force) {
          setTimeout(() => {
            startListening();
          }, 350);
        }
      };

      if (currentPrefs.ttsEngine === "edge-neural") {
        const playback: ActiveNeuralPlayback = {
          abort: new AbortController(),
          ctx: null,
          source: null,
          stopped: false,
        };
        activeNeuralPlayback = playback;
        setSpeaking(true);

        void api
          .synthesizeNeuralSpeech(
            {
              text: clean,
              voice: currentPrefs.neuralVoice,
              rate: currentPrefs.rate,
              pitch: currentPrefs.pitch,
            },
            playback.abort.signal
          )
          .then((mp3) =>
            playNeuralAudioBuffer(mp3, currentPrefs.gladosEffect, playback, finishSpeech)
          )
          .catch((err) => {
            if (playback.stopped) return;
            if (err instanceof DOMException && err.name === "AbortError") return;
            // Fallback seamlessly to local Windows speechSynthesis
            speakBrowserWithPrefs(clean, currentPrefs, {
              onStart: () => setSpeaking(true),
              onEnd: finishSpeech,
              onError: (msg) => setVoiceError(msg),
            });
          });
        return;
      }

      speakBrowserWithPrefs(clean, currentPrefs, {
        onStart: () => setSpeaking(true),
        onEnd: finishSpeech,
        onError: (msg) => setVoiceError(msg),
      });
    },
    [ttsSupported, startListening, stopSpeaking]
  );

  useEffect(() => {
    return () => {
      stopSpeaking();
      if (localRecRef.current) {
        cleanupLocalRecorder(localRecRef.current);
        localRecRef.current = null;
      }
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore
      }
    };
  }, [cleanupLocalRecorder, stopSpeaking]);

  return {
    sttSupported,
    sttEngine,
    ttsSupported,
    ttsEngine,
    setTtsEngine,
    neuralVoices,
    neuralVoice,
    setNeuralVoice,
    gladosEffect,
    setGladosEffect,
    listening,
    transcribing,
    interimTranscript,
    speaking,
    voiceOutputEnabled,
    setVoiceOutputEnabled,
    handsFreeMode,
    setHandsFreeMode,
    wakeWordEnabled,
    setWakeWordEnabled,
    wakeWordPhrases,
    setWakeWordPhrases,
    acousticTemplates,
    setAcousticTemplates,
    acousticThreshold,
    setAcousticThreshold,
    wakeSilenceMs,
    setWakeSilenceMs,
    sttInitialWaitMs,
    setSttInitialWaitMs,
    sttEndSilenceMs,
    setSttEndSilenceMs,
    micSensitivity,
    setMicSensitivity,
    voices,
    selectedVoiceUri,
    setSelectedVoiceUri,
    rate,
    setRate,
    pitch,
    setPitch,
    voiceError,
    startListening,
    stopListening,
    toggleListening,
    speak,
    stopSpeaking,
  };
}
