import fs from "node:fs";
import path from "node:path";
import type { ModelCatalogStatus, ModelSpec, ReasoningEffort } from "@glados/shared";

const MODELS_DEV_URL = "https://models.dev/api.json";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Infers the exact supported reasoning/effort levels for any model using `models.dev`
 * reasoning metadata + vendor family profiles (Claude, OpenAI/Codex, Gemini, Ollama/DeepSeek/Qwen3).
 */
export function inferReasoningProfile(
  providerId: string,
  modelKey: string,
  reasoningFlag: boolean
): {
  reasoning: boolean;
  reasoningLevels: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
} {
  const p = providerId.toLowerCase();
  const k = modelKey.toLowerCase();

  // Anthropic Claude / claude-cli
  if (p === "anthropic" || p === "claude-cli" || k.includes("claude")) {
    if (k.includes("haiku-3") || k.includes("3-5-haiku") || k.includes("3.5-haiku") || k === "haiku") {
      return { reasoning: false, reasoningLevels: [] };
    }
    if (k.includes("haiku-4-5") || k.includes("haiku-4.5")) {
      return {
        reasoning: true,
        reasoningLevels: ["off", "low", "medium", "high"],
        defaultReasoningEffort: "off",
      };
    }
    if (
      k.includes("opus") ||
      k.includes("sonnet-4") ||
      k.includes("sonnet-3-7") ||
      k.includes("3-7-sonnet") ||
      k === "sonnet" ||
      reasoningFlag
    ) {
      const supportsMax =
        k.includes("opus-4-6") ||
        k.includes("opus-4.6") ||
        k.includes("sonnet-4-6") ||
        k.includes("sonnet-4.6") ||
        k.includes("opus-4-5") ||
        k.includes("opus-4.5") ||
        k === "opus" ||
        k === "sonnet";
      return {
        reasoning: true,
        reasoningLevels: supportsMax
          ? ["off", "low", "medium", "high", "xhigh", "max"]
          : ["off", "low", "medium", "high"],
        defaultReasoningEffort: "medium",
      };
    }
    return { reasoning: false, reasoningLevels: [] };
  }

  // OpenAI / openai-codex
  if (p === "openai" || p === "openai-codex" || /^gpt-5|^o[134](?:$|-)/.test(k)) {
    if (/gpt-5|codex/.test(k)) {
      return {
        reasoning: true,
        reasoningLevels: ["low", "medium", "high", "xhigh"],
        defaultReasoningEffort: "medium",
      };
    }
    if (/^o[134](?:$|-)|o3-pro/.test(k) || reasoningFlag) {
      return {
        reasoning: true,
        reasoningLevels: k.includes("pro")
          ? ["low", "medium", "high", "xhigh"]
          : ["low", "medium", "high"],
        defaultReasoningEffort: "medium",
      };
    }
    return { reasoning: false, reasoningLevels: [] };
  }

  // Google Gemini / gemini-cli
  if (p === "google" || p === "gemini-cli" || k.includes("gemini")) {
    if (k.includes("gemini-2.0") || k.includes("gemini-1.5")) {
      return { reasoning: false, reasoningLevels: [] };
    }
    if (k.includes("gemini-2.5-flash") || k.includes("gemini-3") && k.includes("flash")) {
      if (k.includes("lite") && !reasoningFlag) {
        return { reasoning: false, reasoningLevels: [] };
      }
      return {
        reasoning: true,
        reasoningLevels: ["off", "low", "medium", "high"],
        defaultReasoningEffort: "medium",
      };
    }
    if (
      k.includes("gemini-2.5-pro") ||
      k.includes("gemini-3") ||
      k === "default" ||
      reasoningFlag
    ) {
      return {
        reasoning: true,
        reasoningLevels: ["low", "medium", "high"],
        defaultReasoningEffort: "medium",
      };
    }
    return { reasoning: false, reasoningLevels: [] };
  }

  // xAI Grok mini / OpenAI-compatible effort models
  if (/grok-3-mini|gpt-oss/i.test(k)) {
    return {
      reasoning: true,
      reasoningLevels: ["low", "medium", "high"],
      defaultReasoningEffort: "medium",
    };
  }

  // DeepSeek Reasoner / R1 / QwQ / Qwen3 / Local Ollama & LM Studio reasoning models
  if (
    reasoningFlag ||
    /deepseek-r1|deepseek-reasoner|qwq|qwen3|thinking|think|magistral/i.test(k)
  ) {
    return {
      reasoning: true,
      reasoningLevels: ["off", "on"],
      defaultReasoningEffort: "on",
    };
  }

  return { reasoning: false, reasoningLevels: [] };
}

function enrichSpecReasoning(spec: ModelSpec): ModelSpec {
  const profile = inferReasoningProfile(spec.providerId, spec.modelKey, Boolean(spec.reasoning));
  return {
    ...spec,
    reasoning: profile.reasoning,
    reasoningLevels: profile.reasoningLevels,
    defaultReasoningEffort: profile.defaultReasoningEffort,
  };
}

interface PersistedCatalogFile {
  updatedAt: string;
  source: "models.dev";
  models: ModelSpec[];
}

/**
 * Curated offline fallback specs for the most common modern cloud & CLI models.
 * Automatically superseded / enriched whenever `models.dev/api.json` is synced.
 */
const BUILTIN_MODEL_SPECS: ModelSpec[] = [
  // Google Gemini (1M context window)
  {
    id: "google/gemini-2.5-pro",
    providerId: "google",
    modelKey: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    costInputPerMillion: 1.25,
    costOutputPerMillion: 10,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "google/gemini-2.5-flash",
    providerId: "google",
    modelKey: "gemini-2.5-flash",
    name: "Gemini 2.5 Flash",
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    costInputPerMillion: 0.15,
    costOutputPerMillion: 0.6,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "google/gemini-2.5-flash-lite",
    providerId: "google",
    modelKey: "gemini-2.5-flash-lite",
    name: "Gemini 2.5 Flash Lite",
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    costInputPerMillion: 0.1,
    costOutputPerMillion: 0.4,
    vision: true,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  {
    id: "google/gemini-2.0-flash",
    providerId: "google",
    modelKey: "gemini-2.0-flash",
    name: "Gemini 2.0 Flash",
    contextWindow: 1_048_576,
    maxOutputTokens: 8192,
    costInputPerMillion: 0.1,
    costOutputPerMillion: 0.4,
    vision: true,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  // Anthropic Claude
  {
    id: "anthropic/claude-opus-4-6",
    providerId: "anthropic",
    modelKey: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    contextWindow: 1_000_000,
    maxOutputTokens: 64_000,
    costInputPerMillion: 15,
    costOutputPerMillion: 75,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "anthropic/claude-sonnet-4-6",
    providerId: "anthropic",
    modelKey: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    contextWindow: 1_000_000,
    maxOutputTokens: 64_000,
    costInputPerMillion: 3,
    costOutputPerMillion: 15,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "anthropic/claude-sonnet-4-5",
    providerId: "anthropic",
    modelKey: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    costInputPerMillion: 3,
    costOutputPerMillion: 15,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "anthropic/claude-sonnet-4",
    providerId: "anthropic",
    modelKey: "claude-sonnet-4",
    name: "Claude Sonnet 4",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    costInputPerMillion: 3,
    costOutputPerMillion: 15,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "anthropic/claude-opus-4",
    providerId: "anthropic",
    modelKey: "claude-opus-4",
    name: "Claude Opus 4",
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    costInputPerMillion: 15,
    costOutputPerMillion: 75,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "anthropic/claude-3-7-sonnet-latest",
    providerId: "anthropic",
    modelKey: "claude-3-7-sonnet-latest",
    name: "Claude 3.7 Sonnet",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    costInputPerMillion: 3,
    costOutputPerMillion: 15,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "anthropic/claude-3-5-haiku-latest",
    providerId: "anthropic",
    modelKey: "claude-3-5-haiku-latest",
    name: "Claude 3.5 Haiku",
    contextWindow: 200_000,
    maxOutputTokens: 8192,
    costInputPerMillion: 0.8,
    costOutputPerMillion: 4,
    vision: true,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  // OpenAI & Codex
  {
    id: "openai/gpt-5.4",
    providerId: "openai",
    modelKey: "gpt-5.4",
    name: "GPT-5.4",
    contextWindow: 400_000,
    maxOutputTokens: 128_000,
    costInputPerMillion: 2.5,
    costOutputPerMillion: 10,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "openai/gpt-5",
    providerId: "openai",
    modelKey: "gpt-5",
    name: "GPT-5",
    contextWindow: 400_000,
    maxOutputTokens: 128_000,
    costInputPerMillion: 1.25,
    costOutputPerMillion: 10,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "openai/gpt-4.1",
    providerId: "openai",
    modelKey: "gpt-4.1",
    name: "GPT-4.1",
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    costInputPerMillion: 2,
    costOutputPerMillion: 8,
    vision: true,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  {
    id: "openai/gpt-4.1-mini",
    providerId: "openai",
    modelKey: "gpt-4.1-mini",
    name: "GPT-4.1 Mini",
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    costInputPerMillion: 0.4,
    costOutputPerMillion: 1.6,
    vision: true,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  {
    id: "openai/gpt-4o",
    providerId: "openai",
    modelKey: "gpt-4o",
    name: "GPT-4o",
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    costInputPerMillion: 2.5,
    costOutputPerMillion: 10,
    vision: true,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  {
    id: "openai/o4-mini",
    providerId: "openai",
    modelKey: "o4-mini",
    name: "o4-mini",
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    costInputPerMillion: 1.1,
    costOutputPerMillion: 4.4,
    vision: true,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  // DeepSeek / xAI / Groq
  {
    id: "deepseek/deepseek-chat",
    providerId: "deepseek",
    modelKey: "deepseek-chat",
    name: "DeepSeek Chat",
    contextWindow: 128_000,
    maxOutputTokens: 8192,
    costInputPerMillion: 0.27,
    costOutputPerMillion: 1.1,
    vision: false,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  {
    id: "deepseek/deepseek-reasoner",
    providerId: "deepseek",
    modelKey: "deepseek-reasoner",
    name: "DeepSeek Reasoner",
    contextWindow: 128_000,
    maxOutputTokens: 64_000,
    costInputPerMillion: 0.55,
    costOutputPerMillion: 2.19,
    vision: false,
    toolCall: true,
    reasoning: true,
    source: "builtin",
  },
  {
    id: "xai/grok-3",
    providerId: "xai",
    modelKey: "grok-3",
    name: "Grok 3",
    contextWindow: 131_072,
    maxOutputTokens: 16_384,
    costInputPerMillion: 3,
    costOutputPerMillion: 15,
    vision: false,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
  {
    id: "groq/llama-3.3-70b-versatile",
    providerId: "groq",
    modelKey: "llama-3.3-70b-versatile",
    name: "Llama 3.3 70B Versatile",
    contextWindow: 128_000,
    maxOutputTokens: 32_768,
    vision: false,
    toolCall: true,
    reasoning: false,
    source: "builtin",
  },
];

const RELEVANT_MODELS_DEV_PROVIDERS = new Set([
  "anthropic",
  "google",
  "openai",
  "openrouter",
  "deepseek",
  "groq",
  "xai",
  "github-copilot",
]);

/**
 * Parses the raw JSON payload returned by `https://models.dev/api.json` into normalized ModelSpecs.
 */
export function parseModelsDevPayload(payload: unknown): ModelSpec[] {
  if (!payload || typeof payload !== "object") return [];
  const specs: ModelSpec[] = [];

  for (const [providerKey, providerVal] of Object.entries(payload as Record<string, unknown>)) {
    const providerId = providerKey.toLowerCase();
    if (!RELEVANT_MODELS_DEV_PROVIDERS.has(providerId)) continue;
    if (!providerVal || typeof providerVal !== "object") continue;

    const modelsObj = (providerVal as { models?: Record<string, unknown> }).models;
    if (!modelsObj || typeof modelsObj !== "object") continue;

    for (const [modelKey, rawModel] of Object.entries(modelsObj)) {
      if (!rawModel || typeof rawModel !== "object") continue;
      const m = rawModel as {
        id?: string;
        name?: string;
        tool_call?: boolean;
        reasoning?: boolean;
        modalities?: { input?: string[] };
        limit?: { context?: number; output?: number };
        cost?: { input?: number; output?: number };
      };
      const contextWindow = Number(m.limit?.context ?? 0);
      if (!Number.isFinite(contextWindow) || contextWindow < 2048) continue;

      const maxOutputTokens = Math.max(
        1024,
        Number(m.limit?.output ?? 8192) || 8192
      );
      const cleanKey = (m.id || modelKey).trim();
      const inputModalities = Array.isArray(m.modalities?.input) ? m.modalities!.input : [];

      specs.push(
        enrichSpecReasoning({
          id: `${providerId}/${cleanKey}`,
          providerId,
          modelKey: cleanKey,
          name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : cleanKey,
          contextWindow: Math.round(contextWindow),
          maxOutputTokens: Math.round(maxOutputTokens),
          costInputPerMillion:
            typeof m.cost?.input === "number" && m.cost.input >= 0 ? m.cost.input : undefined,
          costOutputPerMillion:
            typeof m.cost?.output === "number" && m.cost.output >= 0 ? m.cost.output : undefined,
          vision: inputModalities.includes("image"),
          toolCall: m.tool_call !== false,
          reasoning: Boolean(m.reasoning),
          source: "models.dev",
        })
      );
    }
  }

  return specs;
}

/**
 * Dynamic catalog of AI model context windows, output limits, capabilities, and pricing.
 * Combines `models.dev/api.json` (cached locally), live Ollama / LM Studio introspection,
 * and curated offline fallbacks.
 */
export class ModelCatalogService {
  private readonly specsById = new Map<string, ModelSpec>();
  private readonly specsByKey = new Map<string, ModelSpec>();
  private readonly localSpecs = new Map<string, ModelSpec>();
  private updatedAt: string | null = null;
  private source: "models.dev" | "builtin" = "builtin";
  private lastError: string | null = null;

  constructor(private readonly cacheFile: string) {
    this.loadBuiltin();
    this.loadCacheFromDisk();
  }

  private indexSpec(rawSpec: ModelSpec): void {
    const spec = enrichSpecReasoning(rawSpec);
    this.specsById.set(spec.id.toLowerCase(), spec);
    const keyLower = spec.modelKey.toLowerCase();
    // Prefer direct vendor entries over aggregator duplicates (e.g. openrouter)
    const existing = this.specsByKey.get(keyLower);
    if (!existing || existing.providerId === "openrouter" || existing.source === "builtin") {
      this.specsByKey.set(keyLower, spec);
    }
  }

  private loadBuiltin(): void {
    for (const spec of BUILTIN_MODEL_SPECS) {
      this.indexSpec(spec);
    }
  }

  private loadCacheFromDisk(): void {
    if (!fs.existsSync(this.cacheFile)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, "utf8")) as Partial<PersistedCatalogFile>;
      if (Array.isArray(parsed.models) && parsed.models.length > 0) {
        for (const spec of parsed.models) {
          if (spec && typeof spec.id === "string" && typeof spec.contextWindow === "number") {
            this.indexSpec(spec);
          }
        }
        this.updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
        this.source = "models.dev";
      }
    } catch {
      // ignore corrupted cache
    }
  }

  getStatus(): ModelCatalogStatus {
    return {
      count: this.specsById.size + this.localSpecs.size,
      updatedAt: this.updatedAt,
      source: this.source,
      lastError: this.lastError,
    };
  }

  listSpecs(providerFilter?: string): ModelSpec[] {
    const all = [...this.specsById.values(), ...this.localSpecs.values()];
    if (!providerFilter) return all;
    const p = providerFilter.toLowerCase();
    return all.filter((s) => s.providerId.toLowerCase() === p);
  }

  /**
   * Syncs the latest open model database from `https://models.dev/api.json`.
   * Skips network call if cached data is less than 24h old unless `force` is true.
   */
  async syncFromModelsDev(force = false): Promise<ModelCatalogStatus> {
    if (!force && this.updatedAt) {
      const ageMs = Date.now() - Date.parse(this.updatedAt);
      if (Number.isFinite(ageMs) && ageMs < CACHE_TTL_MS) {
        return this.getStatus();
      }
    }

    try {
      const res = await fetch(MODELS_DEV_URL, {
        headers: { "User-Agent": "GLaDOS-AgenticOS/0.4", Accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        throw new Error(`models.dev HTTP ${res.status}`);
      }
      const json: unknown = await res.json();
      const parsed = parseModelsDevPayload(json);
      if (parsed.length === 0) {
        throw new Error("models.dev returned 0 recognized models");
      }

      this.specsById.clear();
      this.specsByKey.clear();
      this.loadBuiltin();
      for (const spec of parsed) {
        this.indexSpec(spec);
      }

      this.updatedAt = new Date().toISOString();
      this.source = "models.dev";
      this.lastError = null;

      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const payload: PersistedCatalogFile = {
        updatedAt: this.updatedAt,
        source: "models.dev",
        models: parsed,
      };
      fs.writeFileSync(this.cacheFile, JSON.stringify(payload), "utf8");
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }

    return this.getStatus();
  }

  syncInBackground(): void {
    void this.syncFromModelsDev(false).catch(() => {});
  }

  /**
   * Queries Ollama (`POST /api/show`) or LM Studio (`GET /api/v0/models`) for the real
   * runtime context window of a local model.
   */
  async inspectLocalModelContext(
    provider: "ollama" | "lmstudio",
    baseUrl: string,
    modelName: string
  ): Promise<ModelSpec | null> {
    const id = `${provider}/${modelName}`.toLowerCase();
    const existing = this.localSpecs.get(id);
    if (existing) return existing;

    const root = baseUrl.replace(/\/v1\/?$/i, "").replace(/\/+$/, "");

    try {
      if (provider === "ollama") {
        const res = await fetch(`${root}/api/show`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: modelName }),
          signal: AbortSignal.timeout(2500),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          model_info?: Record<string, unknown>;
          parameters?: string;
        };
        let ctxLen = 0;
        if (data.model_info && typeof data.model_info === "object") {
          for (const [k, v] of Object.entries(data.model_info)) {
            if (k.endsWith(".context_length") && typeof v === "number" && v >= 1024) {
              ctxLen = v;
              break;
            }
          }
        }
        // Check Modelfile num_ctx override if present
        if (typeof data.parameters === "string") {
          const m = data.parameters.match(/num_ctx\s+(\d+)/i);
          if (m?.[1]) {
            const parsedNumCtx = Number(m[1]);
            if (parsedNumCtx >= 1024) ctxLen = parsedNumCtx;
          }
        }
        if (ctxLen >= 1024) {
          const spec: ModelSpec = enrichSpecReasoning({
            id: `ollama/${modelName}`,
            providerId: "ollama",
            modelKey: modelName,
            name: modelName,
            contextWindow: ctxLen,
            maxOutputTokens: Math.min(16_384, Math.floor(ctxLen / 4)),
            costInputPerMillion: 0,
            costOutputPerMillion: 0,
            vision: /vl|vision|llava|gemma3/i.test(modelName),
            toolCall: true,
            reasoning: /r1|qwq|qwen3|think/i.test(modelName),
            source: "ollama",
          });
          this.localSpecs.set(id, spec);
          return spec;
        }
      } else if (provider === "lmstudio") {
        const res = await fetch(`${root}/api/v0/models`, {
          signal: AbortSignal.timeout(2500),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          data?: Array<{
            id?: string;
            max_context_length?: number;
            loaded_context_length?: number;
          }>;
        };
        const hit = data.data?.find((m) => m.id?.toLowerCase() === modelName.toLowerCase());
        const ctxLen = Number(hit?.loaded_context_length || hit?.max_context_length || 0);
        if (ctxLen >= 1024) {
          const spec: ModelSpec = enrichSpecReasoning({
            id: `lmstudio/${modelName}`,
            providerId: "lmstudio",
            modelKey: modelName,
            name: modelName,
            contextWindow: ctxLen,
            maxOutputTokens: Math.min(16_384, Math.floor(ctxLen / 4)),
            costInputPerMillion: 0,
            costOutputPerMillion: 0,
            vision: /vl|vision/i.test(modelName),
            toolCall: true,
            reasoning: /r1|qwq|qwen3|think/i.test(modelName),
            source: "lmstudio",
          });
          this.localSpecs.set(id, spec);
          return spec;
        }
      }
    } catch {
      // Local engine offline or does not expose context metadata
    }
    return null;
  }

  /**
   * Resolves the best known ModelSpec for any `provider/model` string (including CLI & OAuth aliases).
   */
  getSpec(fullModelId: string): ModelSpec {
    const clean = fullModelId.trim();
    const lower = clean.toLowerCase();

    const localHit = this.localSpecs.get(lower);
    if (localHit) return localHit;

    const exact = this.specsById.get(lower);
    if (exact) return exact;

    const slashIdx = clean.indexOf("/");
    const providerId = slashIdx === -1 ? "unknown" : clean.slice(0, slashIdx).toLowerCase();
    const modelKey = slashIdx === -1 ? clean : clean.slice(slashIdx + 1);
    const keyLower = modelKey.toLowerCase();

    // Handle CLI & subscription provider aliases cleanly
    if (providerId === "claude-cli") {
      if (keyLower === "sonnet" || keyLower.includes("sonnet-4-6")) {
        return this.cloneWithId(
          this.specsById.get("anthropic/claude-sonnet-4-6") ??
            this.specsById.get("anthropic/claude-sonnet-4-5") ??
            this.specsById.get("anthropic/claude-sonnet-4")!,
          clean,
          providerId
        );
      }
      if (keyLower === "opus" || keyLower.includes("opus-4-6")) {
        return this.cloneWithId(
          this.specsById.get("anthropic/claude-opus-4-6") ??
            this.specsById.get("anthropic/claude-opus-4")!,
          clean,
          providerId
        );
      }
      if (keyLower === "haiku") {
        return this.cloneWithId(
          this.specsById.get("anthropic/claude-3-5-haiku-latest")!,
          clean,
          providerId
        );
      }
      const anthropicHit = this.specsById.get(`anthropic/${keyLower}`);
      if (anthropicHit) return this.cloneWithId(anthropicHit, clean, providerId);
    }

    if (providerId === "gemini-cli") {
      const target =
        keyLower === "default"
          ? this.specsById.get("google/gemini-2.5-pro")
          : this.specsById.get(`google/${keyLower}`);
      if (target) return this.cloneWithId(target, clean, providerId);
    }

    if (providerId === "openai-codex" || providerId === "github-copilot") {
      const directOpenAi = this.specsById.get(`openai/${keyLower}`);
      if (directOpenAi) return this.cloneWithId(directOpenAi, clean, providerId);
      const directKey = this.specsByKey.get(keyLower);
      if (directKey) return this.cloneWithId(directKey, clean, providerId);
    }

    // Exact modelKey lookup across providers
    const byKey = this.specsByKey.get(keyLower);
    if (byKey) return this.cloneWithId(byKey, clean, providerId);

    // Strip date suffixes (e.g. claude-sonnet-4-20250514 -> claude-sonnet-4) and prefix match
    const stripped = keyLower.replace(/-\d{8}$/, "").replace(/-latest$/, "");
    const strippedHit = this.specsByKey.get(stripped);
    if (strippedHit) return this.cloneWithId(strippedHit, clean, providerId);

    for (const [k, spec] of this.specsByKey.entries()) {
      if (stripped.startsWith(k) || k.startsWith(stripped)) {
        return this.cloneWithId(spec, clean, providerId);
      }
    }

    // Family heuristic fallback so we never under-report 1M / 200k models
    let fallbackWindow = 128_000;
    if (/gemini-2\.|gemini-1\.5|gpt-4\.1/.test(keyLower)) {
      fallbackWindow = 1_048_576;
    } else if (/gpt-5/.test(keyLower)) {
      fallbackWindow = 400_000;
    } else if (/claude|o3|o4/.test(keyLower)) {
      fallbackWindow = 200_000;
    } else if (providerId === "ollama" || providerId === "lmstudio") {
      fallbackWindow = 32_768;
    }

    return enrichSpecReasoning({
      id: clean,
      providerId,
      modelKey,
      name: modelKey,
      contextWindow: fallbackWindow,
      maxOutputTokens: 8192,
      vision: /gemini|claude|gpt-4|gpt-5|vl|vision/i.test(keyLower),
      toolCall: true,
      reasoning: /o1|o3|o4|reasoner|r1|qwen3|qwq|thinking/i.test(keyLower),
      source: "builtin",
    });
  }

  private cloneWithId(spec: ModelSpec, fullModelId: string, providerId: string): ModelSpec {
    return enrichSpecReasoning({
      ...spec,
      id: fullModelId,
      providerId,
    });
  }
}

