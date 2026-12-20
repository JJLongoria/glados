import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export interface NeuralVoiceOption {
  id: string;
  label: string;
  lang: string;
  gender: "female" | "male";
}

export const NEURAL_TTS_VOICES: NeuralVoiceOption[] = [
  { id: "es-ES-ElviraNeural", label: "Elvira Neural (España · GLaDOS)", lang: "es-ES", gender: "female" },
  { id: "es-ES-XimenaNeural", label: "Ximena Neural (España · Natural)", lang: "es-ES", gender: "female" },
  { id: "es-ES-IreneNeural", label: "Irene Neural (España · Clara)", lang: "es-ES", gender: "female" },
  { id: "es-ES-AlvaroNeural", label: "Álvaro Neural (España · Masculina)", lang: "es-ES", gender: "male" },
  { id: "es-MX-DaliaNeural", label: "Dalia Neural (México)", lang: "es-MX", gender: "female" },
  { id: "en-US-AriaNeural", label: "Aria Neural (English US)", lang: "en-US", gender: "female" },
  { id: "en-GB-SoniaNeural", label: "Sonia Neural (English UK)", lang: "en-GB", gender: "female" },
];

export function sanitizeTextForTts(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " (bloque de código) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias || target)
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1600);
}

export function formatEdgeRate(rate?: number): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "+0%";
  const clamped = Math.max(0.5, Math.min(2.0, rate));
  const pct = Math.round((clamped - 1) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

export function formatEdgePitch(pitch?: number): string {
  if (typeof pitch !== "number" || !Number.isFinite(pitch)) return "+0Hz";
  const clamped = Math.max(0.5, Math.min(1.5, pitch));
  const hz = Math.round((clamped - 1) * 50);
  return hz >= 0 ? `+${hz}Hz` : `${hz}Hz`;
}

/**
 * Neural Text-to-Speech service backed by Microsoft Edge Neural voices (zero API keys).
 */
export class NeuralTtsService {
  private readonly cache = new Map<string, Buffer>();

  listVoices(): NeuralVoiceOption[] {
    return NEURAL_TTS_VOICES;
  }

  async synthesize(params: {
    text: string;
    voice?: string;
    rate?: number;
    pitch?: number;
  }): Promise<Buffer> {
    const cleanText = sanitizeTextForTts(params.text);
    if (!cleanText) {
      throw new Error("No speakable text provided.");
    }

    const voice =
      params.voice && /^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+$/.test(params.voice.trim())
        ? params.voice.trim()
        : "es-ES-ElviraNeural";
    const rateStr = formatEdgeRate(params.rate);
    const pitchStr = formatEdgePitch(params.pitch);

    const cacheKey = `${voice}|${rateStr}|${pitchStr}|${cleanText}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(cleanText, {
        rate: rateStr,
        pitch: pitchStr,
      });

      const chunks: Buffer[] = [];
      for await (const chunk of audioStream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }

      const audioBuffer = Buffer.concat(chunks);
      if (audioBuffer.length === 0) {
        throw new Error("Edge Neural TTS returned empty audio.");
      }

      this.cache.set(cacheKey, audioBuffer);
      if (this.cache.size > 16) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }

      return audioBuffer;
    } finally {
      try {
        tts.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

