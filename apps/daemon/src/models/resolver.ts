import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { streamText, type LanguageModelV1 } from "ai";
import type { LocalModelDiscovery, ReasoningEffort } from "@glados/shared";
import type { ConfigStore } from "../config/store.js";
import type { SecretsStore } from "../config/secrets.js";
import type { OAuthManager } from "../auth/oauth-manager.js";
import { CliLanguageModel } from "./cli-language-model.js";

export interface ResolvedModel {
  modelId: string;
  providerId: string;
  modelName: string;
  languageModel: LanguageModelV1;
}

export function isAnthropicOAuthToken(token: string): boolean {
  return token.trim().startsWith("sk-ant-oat");
}

/**
 * Clamps a requested reasoning effort to the closest level supported by the target model.
 */
export function resolveSupportedEffort(
  requested: ReasoningEffort | undefined | null,
  supportedLevels: ReasoningEffort[]
): ReasoningEffort | undefined {
  if (!requested || supportedLevels.length === 0) return undefined;
  if (supportedLevels.includes(requested)) return requested;

  // Binary toggle models ("off" | "on")
  if (supportedLevels.includes("on")) {
    return requested === "off" ? "off" : "on";
  }

  // Fallback ladder for tiered effort models
  const fallbacks: Record<ReasoningEffort, ReasoningEffort[]> = {
    off: ["low", "medium"],
    low: ["medium", "high"],
    medium: ["low", "high"],
    high: ["medium", "xhigh", "max"],
    xhigh: ["high", "max", "medium"],
    max: ["xhigh", "high", "medium"],
    on: ["high", "medium", "low"],
  };
  for (const candidate of fallbacks[requested] ?? []) {
    if (supportedLevels.includes(candidate)) return candidate;
  }
  return supportedLevels[0];
}

/**
 * Maps a unified GLaDOS ReasoningEffort into provider-specific Vercel AI SDK `providerOptions`
 * (Anthropic thinking budgets, OpenAI/Codex reasoningEffort, Google thinkingConfig,
 * Claude CLI `--effort`, and local Ollama/LM Studio/DeepSeek think flags).
 */
export function buildReasoningProviderOptions(
  providerId: string,
  modelName: string,
  effort: ReasoningEffort | undefined
): {
  providerOptions?: Record<string, Record<string, unknown>>;
  omitTemperature: boolean;
} {
  if (!effort) {
    return { providerOptions: undefined, omitTemperature: false };
  }

  const p = providerId.toLowerCase();
  const m = modelName.toLowerCase();

  if (p === "anthropic") {
    if (effort === "off") {
      return {
        providerOptions: { anthropic: { thinking: { type: "disabled" } } },
        omitTemperature: false,
      };
    }
    const budgetMap: Record<Exclude<ReasoningEffort, "off">, number> = {
      low: 2048,
      medium: 8192,
      high: 16384,
      xhigh: 32768,
      max: 48000,
      on: 8192,
    };
    return {
      providerOptions: {
        anthropic: {
          thinking: {
            type: "enabled",
            budgetTokens: budgetMap[effort],
          },
        },
      },
      // Anthropic API rejects custom temperature when extended thinking is enabled
      omitTemperature: true,
    };
  }

  if (p === "claude-cli" || p === "gemini-cli") {
    return {
      providerOptions: {
        glados: { reasoningEffort: effort },
      },
      omitTemperature: false,
    };
  }

  if (p === "openai" || p === "openai-codex") {
    if (effort === "off") {
      return { providerOptions: undefined, omitTemperature: false };
    }
    const mapped =
      effort === "xhigh" || effort === "max"
        ? p === "openai-codex" && /gpt-5|codex/.test(m)
          ? "xhigh"
          : "high"
        : effort === "on"
          ? "medium"
          : effort;
    return {
      providerOptions: {
        openai: {
          reasoningEffort: mapped,
          ...(p === "openai-codex" ? { reasoningSummary: "auto" } : {}),
        },
      },
      omitTemperature: true,
    };
  }

  if (p === "google") {
    const budgetMap: Record<ReasoningEffort, number> = {
      off: 0,
      low: 2048,
      medium: 8192,
      high: 24576,
      xhigh: 24576,
      max: 24576,
      on: 8192,
    };
    const budget = budgetMap[effort];
    return {
      providerOptions: {
        google: {
          thinkingConfig:
            budget === 0
              ? { thinkingBudget: 0 }
              : { thinkingBudget: budget, includeThoughts: true },
        },
      },
      omitTemperature: false,
    };
  }

  // OpenAI-compatible & local engines (Ollama, LM Studio, DeepSeek, OpenRouter, xAI, Groq)
  const compatEffort =
    effort === "off"
      ? "none"
      : effort === "on"
        ? "medium"
        : effort === "xhigh" || effort === "max"
          ? "high"
          : effort;
  return {
    providerOptions: {
      [p]: {
        reasoningEffort: compatEffort,
        think: effort !== "off",
      },
    },
    omitTemperature: false,
  };
}

/**
 * Normalizes a Vercel AI SDK Responses request payload so it satisfies the
 * ChatGPT Codex backend contract (`store: false`, top-level `instructions`, `stream: true`).
 */
export function normalizeCodexResponsesBody(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    parsed.store = false;

    if (Array.isArray(parsed.input)) {
      const systemChunks: string[] = [];
      const filteredInput: unknown[] = [];

      for (const item of parsed.input) {
        if (
          item &&
          typeof item === "object" &&
          ("role" in item) &&
          ((item as { role?: unknown }).role === "system" ||
            (item as { role?: unknown }).role === "developer")
        ) {
          const content = (item as { content?: unknown }).content;
          if (typeof content === "string") {
            systemChunks.push(content);
          } else if (Array.isArray(content)) {
            for (const part of content) {
              if (
                part &&
                typeof part === "object" &&
                typeof (part as { text?: unknown }).text === "string"
              ) {
                systemChunks.push((part as { text: string }).text);
              }
            }
          }
        } else {
          filteredInput.push(item);
        }
      }

      if (!parsed.instructions || typeof parsed.instructions !== "string") {
        parsed.instructions =
          systemChunks.join("\n\n").trim() || "You are GLaDOS, an intelligent personal assistant.";
      }
      parsed.input = filteredInput;
    } else if (!parsed.instructions) {
      parsed.instructions = "You are GLaDOS, an intelligent personal assistant.";
    }

    // Codex backend rejects max_output_tokens / temperature on some models if omitted/null
    if (parsed.max_output_tokens === undefined) {
      delete parsed.max_output_tokens;
    }

    return JSON.stringify(parsed);
  } catch {
    return rawBody;
  }
}

/**
 * Thin model-agnostic layer over the Vercel AI SDK.
 * Supports:
 * - Subscription OAuth: OpenAI ChatGPT Plus/Pro (Codex OAuth) & GitHub Copilot (Free/Pro OAuth)
 * - Anthropic Claude: both standard API keys (`sk-ant-api*`) & setup-tokens (`sk-ant-oat*`)
 * - Cloud API keys: Google Gemini, OpenAI, OpenRouter, DeepSeek, Groq, xAI
 * - Local runtimes: Ollama, LM Studio, llama.cpp, vLLM
 */
export class ModelResolver {
  constructor(
    private readonly configStore: ConfigStore,
    private readonly secrets: SecretsStore,
    private readonly oauthManager?: OAuthManager
  ) {}

  parseModelId(rawModelId: string): { providerId: string; modelName: string } {
    const trimmed = rawModelId.trim();
    const slashIdx = trimmed.indexOf("/");
    if (slashIdx <= 0 || slashIdx === trimmed.length - 1) {
      throw new Error(
        `Invalid model ID "${rawModelId}". Expected format "provider/model" (e.g. "openai-codex/gpt-5.4" or "github-copilot/claude-sonnet-4").`
      );
    }
    return {
      providerId: trimmed.slice(0, slashIdx),
      modelName: trimmed.slice(slashIdx + 1),
    };
  }

  resolve(modelId?: string): ResolvedModel {
    const config = this.configStore.get();
    const effectiveId = modelId?.trim() || config.defaultModel;
    const { providerId, modelName } = this.parseModelId(effectiveId);
    const providerEntry = config.providers[providerId];

    if (!providerEntry) {
      throw new Error(`Unknown model provider "${providerId}". Configure it in Models settings.`);
    }

    const apiKey = this.secrets.get(providerId);

    switch (providerEntry.type) {
      case "openai-codex": {
        if (!this.oauthManager) {
          throw new Error("OAuthManager is not initialized.");
        }
        const oauth = this.oauthManager;
        const baseURL = providerEntry.baseUrl || "https://chatgpt.com/backend-api/codex";

        const codexFetch: typeof fetch = async (input, init) => {
          const { accessToken, accountId } = await oauth.getFreshOpenAICodexToken();
          const headers = new Headers(init?.headers);
          headers.set("Authorization", `Bearer ${accessToken}`);
          headers.set("originator", "glados");
          headers.set("OpenAI-Beta", "responses=experimental");
          if (accountId) {
            headers.set("chatgpt-account-id", accountId);
          }

          let body = init?.body;
          if (typeof body === "string") {
            body = normalizeCodexResponsesBody(body);
          }

          return fetch(input, { ...init, headers, body });
        };

        const openai = createOpenAI({
          apiKey: "oauth-managed",
          baseURL,
          fetch: codexFetch,
        });

        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: openai.responses(modelName),
        };
      }

      case "github-copilot": {
        if (!this.oauthManager) {
          throw new Error("OAuthManager is not initialized.");
        }
        const oauth = this.oauthManager;
        const defaultBaseUrl = (providerEntry.baseUrl || "https://api.githubcopilot.com").replace(
          /\/+$/,
          ""
        );

        const copilotFetch: typeof fetch = async (input, init) => {
          const { apiToken, baseUrl } = await oauth.getFreshCopilotApiToken();
          const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const rewrittenUrl = rawUrl.startsWith(defaultBaseUrl)
            ? `${baseUrl}${rawUrl.slice(defaultBaseUrl.length)}`
            : rawUrl;

          const headers = new Headers(init?.headers);
          headers.set("Authorization", `Bearer ${apiToken}`);
          headers.set("Editor-Version", "vscode/1.104.1");
          headers.set("Editor-Plugin-Version", "copilot-chat/0.26.7");
          headers.set("Copilot-Integration-Id", "vscode-chat");
          headers.set("Openai-Organization", "github-copilot");
          headers.set("User-Agent", "GitHubCopilotChat/0.26.7");

          return fetch(rewrittenUrl, { ...init, headers });
        };

        const copilot = createOpenAICompatible({
          name: "github-copilot",
          baseURL: defaultBaseUrl,
          apiKey: "oauth-managed",
          fetch: copilotFetch,
        });

        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: copilot(modelName),
        };
      }

      case "claude-cli": {
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: new CliLanguageModel("claude-cli", modelName),
        };
      }

      case "gemini-cli": {
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: new CliLanguageModel("gemini-cli", modelName),
        };
      }

      case "anthropic": {
        if (!apiKey) {
          throw new Error(
            `Falta API key o setup-token para Anthropic ("${providerId}"). Configúralo en Modelos.`
          );
        }
        if (isAnthropicOAuthToken(apiKey)) {
          // Subscription setup-token (sk-ant-oat01-...) uses Bearer auth + OAuth beta header
          const oauthFetch: typeof fetch = async (input, init) => {
            const headers = new Headers(init?.headers);
            headers.delete("x-api-key");
            headers.set("Authorization", `Bearer ${apiKey}`);
            const existingBeta = headers.get("anthropic-beta");
            const betaTag = "oauth-2025-04-20";
            headers.set(
              "anthropic-beta",
              existingBeta ? `${existingBeta},${betaTag}` : betaTag
            );
            return fetch(input, { ...init, headers });
          };
          const anthropicOAuth = createAnthropic({
            apiKey: "oauth-managed",
            baseURL: providerEntry.baseUrl || undefined,
            fetch: oauthFetch,
          });
          return {
            modelId: effectiveId,
            providerId,
            modelName,
            languageModel: anthropicOAuth(modelName),
          };
        }

        const anthropic = createAnthropic({
          apiKey,
          baseURL: providerEntry.baseUrl || undefined,
        });
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: anthropic(modelName),
        };
      }

      case "google": {
        if (!apiKey) {
          throw new Error(
            `Falta API key para Google Gemini ("${providerId}"). Puedes obtener una gratuita en Google AI Studio.`
          );
        }
        const google = createGoogleGenerativeAI({
          apiKey,
          baseURL: providerEntry.baseUrl || undefined,
        });
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: google(modelName),
        };
      }

      case "openai": {
        if (!apiKey) {
          throw new Error(
            `Falta API key para OpenAI API ("${providerId}"). Para usar tu suscripción ChatGPT sin API key elige el proveedor "openai-codex".`
          );
        }
        const openai = createOpenAI({
          apiKey,
          baseURL: providerEntry.baseUrl || undefined,
        });
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: openai(modelName),
        };
      }

      case "ollama":
      case "lmstudio": {
        const defaultUrl =
          providerEntry.type === "ollama"
            ? "http://127.0.0.1:11434/v1"
            : "http://127.0.0.1:1234/v1";
        const compat = createOpenAICompatible({
          name: providerId,
          baseURL: providerEntry.baseUrl || defaultUrl,
          apiKey: apiKey || "local-no-key-required",
        });
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: compat(modelName),
        };
      }

      case "openrouter":
      case "deepseek":
      case "groq":
      case "xai":
      case "openai-compatible": {
        if (!providerEntry.baseUrl) {
          throw new Error(`Provider "${providerId}" requires a baseUrl.`);
        }
        if (!apiKey && providerEntry.type !== "openai-compatible") {
          throw new Error(`Missing API key for provider "${providerEntry.name}".`);
        }
        const compat = createOpenAICompatible({
          name: providerId,
          baseURL: providerEntry.baseUrl,
          apiKey: apiKey || "not-required",
        });
        return {
          modelId: effectiveId,
          providerId,
          modelName,
          languageModel: compat(modelName),
        };
      }
    }
  }

  async discoverLocalModels(): Promise<LocalModelDiscovery[]> {
    const config = this.configStore.get();
    const ollamaBase = (config.providers.ollama?.baseUrl || "http://127.0.0.1:11434/v1").replace(
      /\/v1\/?$/,
      ""
    );
    const lmStudioBase = (
      config.providers.lmstudio?.baseUrl || "http://127.0.0.1:1234/v1"
    ).replace(/\/+$/, "");

    const [ollama, lmstudio] = await Promise.all([
      this.probeOllama(ollamaBase),
      this.probeLmStudio(lmStudioBase),
    ]);

    return [ollama, lmstudio];
  }

  private async probeOllama(baseUrl: string): Promise<LocalModelDiscovery> {
    try {
      const response = await fetch(`${baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) {
        return { provider: "ollama", available: false, baseUrl: `${baseUrl}/v1`, models: [] };
      }
      const json = (await response.json()) as { models?: Array<{ name?: string }> };
      const models = (json.models ?? [])
        .map((m) => m.name)
        .filter((name): name is string => typeof name === "string" && name.length > 0);
      return {
        provider: "ollama",
        available: true,
        baseUrl: `${baseUrl}/v1`,
        models,
      };
    } catch {
      return { provider: "ollama", available: false, baseUrl: `${baseUrl}/v1`, models: [] };
    }
  }

  private async probeLmStudio(baseUrl: string): Promise<LocalModelDiscovery> {
    try {
      const response = await fetch(`${baseUrl}/models`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) {
        return { provider: "lmstudio", available: false, baseUrl, models: [] };
      }
      const json = (await response.json()) as { data?: Array<{ id?: string }> };
      const models = (json.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      return {
        provider: "lmstudio",
        available: true,
        baseUrl,
        models,
      };
    } catch {
      return { provider: "lmstudio", available: false, baseUrl, models: [] };
    }
  }

  async testModel(
    modelId: string
  ): Promise<{ ok: boolean; reply?: string; error?: string; latencyMs: number }> {
    const start = Date.now();
    try {
      const resolved = this.resolve(modelId);
      const stream = streamText({
        model: resolved.languageModel,
        system: "You are GLaDOS. Reply concisely.",
        prompt: "Respond with the single word: ONLINE",
        maxTokens: 24,
        abortSignal: AbortSignal.timeout(25_000),
      });
      let text = "";
      for await (const part of stream.fullStream) {
        if (part.type === "text-delta") {
          text += part.textDelta;
        } else if (part.type === "error") {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }
      if (!text.trim()) {
        throw new Error("El modelo devolvió una respuesta vacía.");
      }
      return {
        ok: true,
        reply: text.trim(),
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - start,
      };
    }
  }
}
