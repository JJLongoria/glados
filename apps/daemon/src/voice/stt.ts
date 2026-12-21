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

export function downsampleFloat32(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Float32Array {
  if (inputSampleRate === targetSampleRate || input.length === 0) {
    return input;
  }
  const ratio = inputSampleRate / targetSampleRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    out[i] = input[idx0]! * (1 - frac) + input[idx1]! * frac;
  }
  return out;
}

export function pcm16ToFloat32(buffer: ArrayBuffer | Uint8Array): Float32Array {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  // Skip standard 44-byte RIFF/WAVE header if present and respect its sample rate
  let offset = 0;
  let sampleRate = 16000;
  if (
    bytes.byteLength > 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    const hdr = new DataView(bytes.buffer, bytes.byteOffset, 44);
    sampleRate = hdr.getUint32(24, true) || 16000;
    offset = 44;
  }

  const sampleCount = Math.floor((bytes.byteLength - offset) / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return downsampleFloat32(out, sampleRate, 16000);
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

export const AVAILABLE_WHISPER_MODELS = [
  {
    id: "onnx-community/whisper-base",
    label: "Whisper Base (Rápido · ~74M q8)",
    description: "Muy rápido (~0.4s), ideal para hardware ligero.",
  },
  {
    id: "Xenova/whisper-small",
    label: "Whisper Small (Alta precisión español · ~244M q8)",
    description: "Mucho más preciso en español rápido y nombres propios (~0.9s).",
  },
] as const;

export class LocalWhisperStt {
  private modelId: string;
  private readonly cacheDir: string;
  private readonly modelPrefFile: string;
  private pipelineInstance: AsrPipeline | null = null;
  private loadingPromise: Promise<AsrPipeline> | null = null;
  private lastError: string | null = null;

  constructor(homeDir: string, modelId?: string) {
    this.cacheDir = path.join(homeDir, "models");
    this.modelPrefFile = path.join(homeDir, "whisper-model.txt");
    let persisted: string | undefined;
    if (!modelId && fs.existsSync(this.modelPrefFile)) {
      const raw = fs.readFileSync(this.modelPrefFile, "utf8").trim();
      if (raw) persisted = raw;
    }
    this.modelId =
      modelId ?? process.env.GLADOS_WHISPER_MODEL ?? persisted ?? "onnx-community/whisper-base";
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

  async setModel(nextModelId: string): Promise<SttStatus> {
    const clean = nextModelId.trim();
    if (!clean) throw new Error("Model ID cannot be empty.");
    const prevModelId = this.modelId;
    const prevPipeline = this.pipelineInstance;

    if (clean !== this.modelId) {
      this.modelId = clean;
      this.pipelineInstance = null;
      this.loadingPromise = null;
      this.lastError = null;
    }

    try {
      await this.ensureLoaded();
      fs.mkdirSync(path.dirname(this.modelPrefFile), { recursive: true });
      fs.writeFileSync(this.modelPrefFile, clean + "\n", "utf8");
      return this.getStatus();
    } catch (err) {
      // Roll back to previous working model so we never persist a broken selection
      this.modelId = prevModelId;
      this.pipelineInstance = prevPipeline;
      this.loadingPromise = null;
      throw err;
    }
  }

  private getDtypeCandidates(): Array<
    "q8" | "fp32" | { encoder_model: "fp32" | "q8"; decoder_model_merged: "q4" | "q8" | "fp32" }
  > {
    if (this.modelId.startsWith("Xenova/")) {
      return ["q8", "fp32"];
    }
    if (this.modelId.includes("whisper-small") || this.modelId.includes("whisper-medium")) {
      return [
        { encoder_model: "fp32", decoder_model_merged: "q4" },
        { encoder_model: "fp32", decoder_model_merged: "q8" },
        "q8",
        "fp32",
      ];
    }
    return ["q8", { encoder_model: "fp32", decoder_model_merged: "q4" }, "fp32"];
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
        transformers.env.useFSCache = true;
        transformers.env.useBrowserCache = false;
        transformers.env.allowLocalModels = true;
        transformers.env.allowRemoteModels = true;

        const candidates = this.getDtypeCandidates();
        let lastErr: unknown = null;
        for (const dtype of candidates) {
          try {
            const asr = (await transformers.pipeline(
              "automatic-speech-recognition",
              this.modelId,
              {
                dtype: dtype as never,
                device: "cpu",
                cache_dir: this.cacheDir,
              }
            )) as unknown as AsrPipeline;

            this.pipelineInstance = asr;
            return asr;
          } catch (err) {
            lastErr = err;
          }
        }
        throw lastErr ?? new Error(`No se pudo cargar el modelo Whisper ${this.modelId}`);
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
    const audio = pcm16ToFloat32(pcmBytes);
    return this.transcribeFloat32(audio, language);
  }

  /**
   * Decodes OGG/Opus (Telegram / WhatsApp voice notes), WAV, or raw 16kHz PCM16
   * and transcribes locally with Whisper.
   */
  async transcribeAudioBuffer(
    rawBytes: ArrayBuffer | Uint8Array,
    mimeType = "",
    language = "spanish"
  ): Promise<TranscribeResult> {
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    const isOggMagic =
      bytes.byteLength >= 4 &&
      bytes[0] === 0x4f &&
      bytes[1] === 0x67 &&
      bytes[2] === 0x67 &&
      bytes[3] === 0x53;
    const isOggMime = /ogg|opus/i.test(mimeType);

    if (isOggMagic || isOggMime) {
      const { OggOpusDecoder } = await import("ogg-opus-decoder");
      const decoder = new OggOpusDecoder();
      await decoder.ready;
      try {
        const decoded = await decoder.decodeFile(bytes);
        const channels = decoded.channelData;
        if (!channels || channels.length === 0 || !channels[0]) {
          return { text: "", durationMs: 0, model: this.modelId, audioSeconds: 0 };
        }
        let mono: Float32Array;
        if (channels.length === 1) {
          mono = channels[0];
        } else {
          const len = channels[0].length;
          mono = new Float32Array(len);
          for (let i = 0; i < len; i++) {
            let sum = 0;
            for (let ch = 0; ch < channels.length; ch++) {
              sum += channels[ch]![i] ?? 0;
            }
            mono[i] = sum / channels.length;
          }
        }
        const audio16k = downsampleFloat32(mono, decoded.sampleRate || 48000, 16000);
        return this.transcribeFloat32(audio16k, language);
      } finally {
        decoder.free();
      }
    }

    return this.transcribePcm16(bytes, language);
  }

  async transcribeFloat32(
    audio: Float32Array,
    language = "spanish"
  ): Promise<TranscribeResult> {
    const start = Date.now();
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

