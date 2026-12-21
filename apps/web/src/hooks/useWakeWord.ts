import { useEffect, useRef, useState } from "react";
import {
  extractMfccSequence,
  matchAcousticWake,
  matchWakeWord,
  type AcousticWakeTemplate,
} from "@glados/shared";
import { api } from "../api.js";

let cachedWakeWavUrl: string | null = null;
let cachedEndWavUrl: string | null = null;

function encodePcm16WavDataUrl(samples: Float32Array, sampleRate = 44100): string {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

function buildWakeChimeUrl(): string {
  if (cachedWakeWavUrl) return cachedWakeWavUrl;
  const sr = 44100;
  const totalSec = 0.24;
  const samples = new Float32Array(Math.floor(sr * totalSec));
  const notes = [
    { freq: 587.33, start: 0.0, dur: 0.085, amp: 0.35 }, // D5
    { freq: 739.99, start: 0.065, dur: 0.085, amp: 0.4 }, // F#5
    { freq: 880.0, start: 0.13, dur: 0.11, amp: 0.45 }, // A5
  ];

  for (const n of notes) {
    const startIdx = Math.floor(n.start * sr);
    const lenIdx = Math.floor(n.dur * sr);
    for (let i = 0; i < lenIdx && startIdx + i < samples.length; i++) {
      const t = i / sr;
      const env =
        Math.min(1, i / (sr * 0.01)) * Math.pow(1 - i / lenIdx, 1.4);
      const val =
        (Math.sin(2 * Math.PI * n.freq * t) * 0.8 +
          Math.sin(2 * Math.PI * n.freq * 2 * t) * 0.2) *
        n.amp *
        env;
      samples[startIdx + i] = (samples[startIdx + i] ?? 0) + val;
    }
  }
  cachedWakeWavUrl = encodePcm16WavDataUrl(samples, sr);
  return cachedWakeWavUrl;
}

function buildEndChimeUrl(): string {
  if (cachedEndWavUrl) return cachedEndWavUrl;
  const sr = 44100;
  const totalSec = 0.14;
  const samples = new Float32Array(Math.floor(sr * totalSec));
  for (let i = 0; i < samples.length; i++) {
    const frac = i / samples.length;
    const freq = 659.25 - frac * 220;
    const env = Math.min(1, i / (sr * 0.01)) * Math.pow(1 - frac, 1.3);
    samples[i] = Math.sin(2 * Math.PI * freq * (i / sr)) * 0.28 * env;
  }
  cachedEndWavUrl = encodePcm16WavDataUrl(samples, sr);
  return cachedEndWavUrl;
}

async function playWavUrl(url: string, fallbackMs: number): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const audio = new Audio(url);
    audio.volume = 0.85;
    await Promise.race([
      new Promise<void>((resolve) => {
        audio.onended = () => resolve();
        audio.onerror = () => resolve();
        void audio.play().catch(() => resolve());
      }),
      new Promise<void>((resolve) => setTimeout(resolve, fallbackMs)),
    ]);
  } catch {
    // ignore playback errors
  }
}

/**
 * Plays a crisp, clearly audible Aperture Science rising chime ("ready — speak now")
 * via standard HTML5 Audio WAV playback (never conflicts with mic AudioContext).
 */
export async function playApertureWakeChime(): Promise<void> {
  await playWavUrl(buildWakeChimeUrl(), 280);
}

/**
 * Plays a short soft confirmation tone when GLaDOS finishes capturing your voice.
 */
export async function playApertureEndChime(): Promise<void> {
  await playWavUrl(buildEndChimeUrl(), 180);
}

function downsampleToFloat16k(chunks: Float32Array[], inputSampleRate: number): Float32Array {
  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const targetRate = 16000;
  if (inputSampleRate === targetRate) return merged;

  const ratio = inputSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(merged.length / ratio));
  const out = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(merged.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    out[i] = merged[idx0]! * (1 - frac) + merged[idx1]! * frac;
  }
  return out;
}

function float16kToPcm16(float16k: Float32Array): Int16Array {
  const out = new Int16Array(float16k.length);
  for (let i = 0; i < float16k.length; i++) {
    const clamped = Math.max(-1, Math.min(1, float16k[i]!));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

/**
 * Records a single short voice sample of the user saying their wake phrase ("Oye GLaDOS")
 * and extracts its MFCC acoustic fingerprint (~15ms) for instant voice-matched activation.
 */
export async function recordAcousticWakeSample(options?: {
  label?: string;
  micSensitivity?: number;
  onStatus?: (msg: string) => void;
}): Promise<AcousticWakeTemplate> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    throw new Error("Micrófono no disponible en este navegador.");
  }

  const startThreshold = options?.micSensitivity ?? 0.013;
  const continueThreshold = startThreshold * 0.7;

  options?.onStatus?.('Habla ahora: di "Oye GLaDOS"…');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });

  return new Promise<AcousticWakeTemplate>((resolve, reject) => {
    const audioCtx = new AudioContext({ sampleRate: 16000 });
    const source = audioCtx.createMediaStreamSource(stream);
    const processor = audioCtx.createScriptProcessor(4096, 1, 1);
    const sampleRate = audioCtx.sampleRate;
    const maxPreRollChunks = Math.max(2, Math.ceil((sampleRate * 0.45) / 4096));

    const preRoll: Float32Array[] = [];
    let chunks: Float32Array[] = [];
    let capturing = false;
    let startedAt = Date.now();
    let speechStart = 0;
    let lastVoice = 0;
    let done = false;

    const cleanup = () => {
      try {
        processor.disconnect();
        source.disconnect();
      } catch {
        // ignore
      }
      stream.getTracks().forEach((t) => t.stop());
      void audioCtx.close().catch(() => {});
    };

    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      if (chunks.length === 0) {
        reject(new Error("No se detectó voz. Inténtalo de nuevo hablando cerca del micrófono."));
        return;
      }
      const float16k = downsampleToFloat16k(chunks, sampleRate);
      const frames = extractMfccSequence(float16k);
      if (frames.length < 10) {
        reject(new Error("Grabación demasiado corta. Di la frase completa ('Oye GLaDOS')."));
        return;
      }
      resolve({
        id: `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: options?.label ?? "Oye GLaDOS",
        createdAt: new Date().toISOString(),
        durationSec: Number((float16k.length / 16000).toFixed(2)),
        frames,
      });
    };

    processor.onaudioprocess = (event) => {
      if (done) return;
      const input = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);

      let sumSq = 0;
      for (let i = 0; i < copy.length; i++) sumSq += copy[i]! * copy[i]!;
      const rms = Math.sqrt(sumSq / copy.length);
      const now = Date.now();

      if (!capturing) {
        preRoll.push(copy);
        if (preRoll.length > maxPreRollChunks) preRoll.shift();
        if (rms >= startThreshold) {
          capturing = true;
          speechStart = now;
          lastVoice = now;
          chunks = [...preRoll];
          preRoll.length = 0;
          options?.onStatus?.("Grabando tu voz…");
        } else if (now - startedAt > 6500) {
          finish();
        }
        return;
      }

      chunks.push(copy);
      if (rms >= continueThreshold) lastVoice = now;
      if (now - speechStart >= 3200 || (now - speechStart >= 350 && now - lastVoice >= 520)) {
        finish();
      }
    };

    source.connect(processor);
    processor.connect(audioCtx.destination);
  });
}

export interface UseWakeWordOptions {
  enabled: boolean;
  /** Pause wake-word checks while GLaDOS is actively listening, transcribing, speaking, or streaming */
  paused: boolean;
  /** Comma-separated custom wake phrases (e.g. "hey glados, oye glados") */
  phrasesCsv?: string;
  /** Recorded MFCC acoustic templates of user's own voice saying "Oye GLaDOS" */
  acousticTemplates?: AcousticWakeTemplate[];
  /** DTW distance threshold for acoustic wake matching (default 0.28, lower = stricter) */
  acousticThreshold?: number;
  /** Silence duration in ms after wake phrase before sending to local Whisper (default 420) */
  endSilenceMs?: number;
  /** RMS threshold for voice energy gate (default 0.013) */
  micSensitivity?: number;
  onWake: (payload: { trigger: string; command: string }) => void;
}

export interface UseWakeWordState {
  active: boolean;
  capturing: boolean;
  checking: boolean;
  lastHeard: string | null;
  lastAcousticDist: number | null;
  error: string | null;
}

/**
 * Hybrid local Wake Word detector:
 * 1) Instant acoustic MFCC+DTW match (~15ms) against user's recorded voice samples ("Oye GLaDOS").
 * 2) Local offline Whisper STT fallback for inline commands ("Oye GLaDOS, qué hora es") or text phrases.
 */
export function useWakeWord(options: UseWakeWordOptions): UseWakeWordState {
  const [active, setActive] = useState(false);
  const [capturingVoice, setCapturingVoice] = useState(false);
  const [checking, setChecking] = useState(false);
  const [lastHeard, setLastHeard] = useState<string | null>(null);
  const [lastAcousticDist, setLastAcousticDist] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pausedRef = useRef(options.paused);
  pausedRef.current = options.paused;

  const phrasesRef = useRef(options.phrasesCsv ?? "");
  phrasesRef.current = options.phrasesCsv ?? "";

  const templatesRef = useRef<AcousticWakeTemplate[]>(options.acousticTemplates ?? []);
  templatesRef.current = options.acousticTemplates ?? [];

  const acousticThresholdRef = useRef(options.acousticThreshold ?? 0.28);
  acousticThresholdRef.current = options.acousticThreshold ?? 0.28;

  const endSilenceMsRef = useRef(options.endSilenceMs ?? 420);
  endSilenceMsRef.current = options.endSilenceMs ?? 420;

  const micSensitivityRef = useRef(options.micSensitivity ?? 0.013);
  micSensitivityRef.current = options.micSensitivity ?? 0.013;

  const onWakeRef = useRef(options.onWake);
  onWakeRef.current = options.onWake;

  useEffect(() => {
    if (!options.enabled) {
      setActive(false);
      setCapturingVoice(false);
      setChecking(false);
      setError(null);
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setError("Micrófono no disponible para Wake Word.");
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let processor: ScriptProcessorNode | null = null;

    // Pre-roll ring buffer (~550ms regardless of hardware sampleRate) so initial "Oye"/"Hey" isn't clipped
    const preRoll: Float32Array[] = [];
    let captureChunks: Float32Array[] = [];
    let capturing = false;
    let captureStartMs = 0;
    let lastVoiceMs = 0;
    let inFlight = false;
    let cooldownUntilMs = 0;

    const MIN_UTTERANCE_MS = 320;
    const MAX_UTTERANCE_MS = 4500;

    const flushAndCheck = async (chunks: Float32Array[], sampleRate: number) => {
      if (cancelled || inFlight || pausedRef.current) return;
      inFlight = true;
      setChecking(true);
      try {
        const float16k = downsampleToFloat16k(chunks, sampleRate);
        if (float16k.length < 4000) return;

        // 1) Instant local acoustic MFCC+DTW match (~15ms, zero Whisper latency!)
        const templates = templatesRef.current;
        if (templates.length > 0) {
          const acoustic = matchAcousticWake(float16k, templates, acousticThresholdRef.current);
          if (!cancelled) setLastAcousticDist(acoustic.bestDistance);
          if (acoustic.matched) {
            setError(null);
            setLastHeard(`🎙️ Voz reconocida (dist ${acoustic.bestDistance.toFixed(2)})`);
            cooldownUntilMs = Date.now() + 2600;
            await playApertureWakeChime();
            onWakeRef.current({
              trigger: "acoustic-voice",
              command: "",
            });
            return;
          }
        }

        // 2) Whisper STT fallback (also catches inline commands like "Oye GLaDOS, qué hora es")
        const pcm16 = float16kToPcm16(float16k);
        const res = await api.transcribeAudio(pcm16, "spanish");
        if (cancelled || pausedRef.current) return;
        setError(null);
        const heard = res.text.trim();
        if (!heard) {
          setLastHeard("(silencio)");
          return;
        }
        setLastHeard(heard);

        const customList = phrasesRef.current
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const match = matchWakeWord(heard, customList);
        if (match.matched) {
          cooldownUntilMs = Date.now() + 2800;
          await playApertureWakeChime();
          onWakeRef.current({
            trigger: match.trigger ?? "glados",
            command: match.command,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            `Wake Word STT: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } finally {
        inFlight = false;
        if (!cancelled) setChecking(false);
      }
    };

    const start = async () => {
      try {
        setError(null);
        // Pre-build chime WAV and warm up local Whisper model
        buildWakeChimeUrl();
        void api.warmupVoice().catch(() => {});
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        audioCtx = new AudioContext({ sampleRate: 16000 });
        source = audioCtx.createMediaStreamSource(stream);
        processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const sampleRate = audioCtx.sampleRate;
        const maxPreRollChunks = Math.max(2, Math.ceil((sampleRate * 0.55) / 4096));

        processor.onaudioprocess = (event) => {
          if (cancelled) return;

          // When paused (active STT, TTS speaking, or streaming), discard audio so GLaDOS never triggers herself
          if (pausedRef.current || Date.now() < cooldownUntilMs) {
            if (capturing) {
              capturing = false;
              setCapturingVoice(false);
            }
            captureChunks = [];
            preRoll.length = 0;
            return;
          }

          const input = event.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);

          let sumSq = 0;
          for (let i = 0; i < copy.length; i++) {
            const s = copy[i]!;
            sumSq += s * s;
          }
          const rms = Math.sqrt(sumSq / copy.length);
          const now = Date.now();

          const startThreshold = micSensitivityRef.current;
          const continueThreshold = startThreshold * 0.7;
          const endSilenceMs = endSilenceMsRef.current;

          if (!capturing) {
            preRoll.push(copy);
            if (preRoll.length > maxPreRollChunks) preRoll.shift();

            if (rms >= startThreshold && !inFlight) {
              capturing = true;
              setCapturingVoice(true);
              captureStartMs = now;
              lastVoiceMs = now;
              captureChunks = [...preRoll];
              preRoll.length = 0;
            }
            return;
          }

          captureChunks.push(copy);
          if (rms >= continueThreshold) {
            lastVoiceMs = now;
          }

          const elapsed = now - captureStartMs;
          const silenceFor = now - lastVoiceMs;
          if (
            elapsed >= MAX_UTTERANCE_MS ||
            (elapsed >= MIN_UTTERANCE_MS && silenceFor >= endSilenceMs)
          ) {
            const batch = captureChunks;
            capturing = false;
            setCapturingVoice(false);
            captureChunks = [];
            if (elapsed >= MIN_UTTERANCE_MS) {
              void flushAndCheck(batch, sampleRate);
            }
          }
        };

        source.connect(processor);
        processor.connect(audioCtx.destination);
        setActive(true);
      } catch (err) {
        if (!cancelled) {
          setActive(false);
          setError(
            `Wake Word: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    };

    void start();

    return () => {
      cancelled = true;
      setActive(false);
      setCapturingVoice(false);
      setChecking(false);
      try {
        processor?.disconnect();
        source?.disconnect();
      } catch {
        // ignore
      }
      stream?.getTracks().forEach((t) => t.stop());
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
      }
    };
  }, [options.enabled]);

  return { active, capturing: capturingVoice, checking, lastHeard, lastAcousticDist, error };
}

