import fs from "node:fs";
import path from "node:path";

export interface SttStatus {
  ready: boolean;
  loading: boolean;
  model: string;
  cacheDir: string;
  error: string | null;
}

export interface TranscribeResult {
  text: string;
  durationMs: number;
  model: string;
  audioSeconds: number;
}

type AsrPipeline = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>;

const KNOWN_HALLUCINATIONS = new Set([
  "",
  ".",
  "...",
  "gracias",
  "gracias.",
  "gracias por ver el video",
  "gracias por ver el video.",
  "gracias por ver el vídeo",
  "gracias por ver el vídeo.",
  "suscríbete",
  "suscríbete.",
  "subtítulos realizados por la comunidad de amara.org",
  "subtítulos realizados por la comunidad de amara.org.",
  "amara.org",
  "thank you.",
  "thanks for watching.",
]);

export function pcm16ToFloat32(buffer: ArrayBuffer | Uint8Array): Float32Array {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  // Skip standard 44-byte RIFF/WAVE header if present
  let offset = 0;
  if (
    bytes.byteLength > 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    offset = 44;
  }

  const sampleCount = Math.floor((bytes.byteLength - offset) / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export function cleanWhisperTranscript(raw: string): string {
  const cleaned = raw
    .replace(/\[(?:BLANK_AUDIO|SILENCE|MUSIC|NOISE|INAUDIBLE|MÚSICA|SILENCIO)[^\]]*\]/gi, " ")
    .replace(/\((?:música|music|silencio|silence|aplausos|risas)\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (KNOWN_HALLUCINATIONS.has(cleaned.toLowerCase())) {
    return "";
  }
  return cleaned;
}

export class LocalWhisperStt {
  private readonly modelId: string;
  private readonly cacheDir: string;
  private pipelineInstance: AsrPipeline | null = null;
  private loadingPromise: Promise<AsrPipeline> | null = null;
  private lastError: string | null = null;

  constructor(homeDir: string, modelId?: string) {
    this.modelId = modelId ?? process.env.GLADOS_WHISPER_MODEL ?? "onnx-community/whisper-base";
    this.cacheDir = path.join(homeDir, "models");
  }

  getStatus(): SttStatus {
    return {
      ready: this.pipelineInstance !== null,
      loading: this.loadingPromise !== null,
      model: this.modelId,
      cacheDir: this.cacheDir,
      error: this.lastError,
    };
  }

  async ensureLoaded(): Promise<AsrPipeline> {
    if (this.pipelineInstance) return this.pipelineInstance;
    if (this.loadingPromise) return this.loadingPromise;

    this.lastError = null;
    fs.mkdirSync(this.cacheDir, { recursive: true });

    this.loadingPromise = (async () => {
      try {
        const transformers = await import("@huggingface/transformers");
        transformers.env.cacheDir = this.cacheDir;
        transformers.env.allowLocalModels = true;

        const asr = (await transformers.pipeline(
          "automatic-speech-recognition",
          this.modelId,
          {
            dtype: "q8",
            device: "cpu",
          }
        )) as unknown as AsrPipeline;

        this.pipelineInstance = asr;
        return asr;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastError = message;
        throw err;
      } finally {
        this.loadingPromise = null;
      }
    })();

    return this.loadingPromise;
  }

  async transcribePcm16(
    pcmBytes: ArrayBuffer | Uint8Array,
    language = "spanish"
  ): Promise<TranscribeResult> {
    const start = Date.now();
    const audio = pcm16ToFloat32(pcmBytes);
    const audioSeconds = Number((audio.length / 16000).toFixed(2));

    if (audio.length < 2400) {
      // Less than 0.15s of audio
      return {
        text: "",
        durationMs: Date.now() - start,
        model: this.modelId,
        audioSeconds,
      };
    }

    // Check RMS energy so pure digital silence skips Whisper completely
    let sumSq = 0;
    for (let i = 0; i < audio.length; i++) {
      const s = audio[i]!;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / audio.length);
    if (rms < 0.0025) {
      return {
        text: "",
        durationMs: Date.now() - start,
        model: this.modelId,
        audioSeconds,
      };
    }

    const asr = await this.ensureLoaded();
    const output = await asr(audio, {
      language,
      task: "transcribe",
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: false,
    });

    const rawText = Array.isArray(output)
      ? output.map((item) => item.text ?? "").join(" ")
      : output.text ?? "";

    const text = cleanWhisperTranscript(rawText);

    return {
      text,
      durationMs: Date.now() - start,
      model: this.modelId,
      audioSeconds,
    };
  }
}

