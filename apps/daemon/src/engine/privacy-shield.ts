import type { CoreMessage } from "ai";
import type {
  PrivacyShieldEvent,
  PrivacyShieldStatus,
  PrivacyTestResult,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";

interface DetectorRule {
  category: string;
  pii?: boolean;
  regex: RegExp;
  validate?: (match: string) => boolean;
}

function luhnValid(digitsOnly: string): boolean {
  if (digitsOnly.length < 13 || digitsOnly.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let n = Number(digitsOnly[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function isPlaceholderValue(val: string): boolean {
  const lower = val.trim().toLowerCase();
  return (
    lower.length < 8 ||
    lower.startsWith("[redacted") ||
    lower.includes("your_") ||
    lower.includes("example") ||
    lower.includes("changeme") ||
    lower.includes("placeholder") ||
    /^[x*•._-]+$/.test(lower)
  );
}

const DETECTOR_RULES: DetectorRule[] = [
  // PEM Private Keys
  {
    category: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  // Cloud & AI Provider API Keys
  {
    category: "ANTHROPIC_KEY",
    regex: /\bsk-ant-(?:api\d{2}|oat\d{2})-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    category: "OPENAI_KEY",
    regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    category: "GOOGLE_API_KEY",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    category: "GITHUB_TOKEN",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  },
  {
    category: "GITLAB_TOKEN",
    regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    category: "AWS_ACCESS_KEY",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    category: "SLACK_TOKEN",
    regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
  },
  {
    category: "STRIPE_KEY",
    regex: /\b(?:sk|rk)_(?:live|test)_[0-9a-zA-Z]{20,}\b/g,
  },
  {
    category: "GROQ_OR_XAI_KEY",
    regex: /\b(?:gsk|xai)-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    category: "SEARCH_API_KEY",
    regex: /\b(?:tvly|BSA)-[A-Za-z0-9_-]{18,}\b/g,
  },
  // Bearer JWTs
  {
    category: "BEARER_JWT",
    regex: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  // Database / Service URIs with embedded password
  {
    category: "DB_CREDENTIALS_URI",
    regex: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^:\s/@"']*:[^@\s/"']{4,}@[^\s"'<>]+/gi,
  },
  // Generic .env / config secret assignments (keeps key name, redacts only the value!)
  {
    category: "ENV_SECRET",
    regex: /\b((?:API_KEY|API_SECRET|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|CLIENT_SECRET|DB_PASSWORD|DATABASE_PASSWORD|POSTGRES_PASSWORD|MYSQL_ROOT_PASSWORD|JWT_SECRET|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|TELEGRAM_BOT_TOKEN|DISCORD_BOT_TOKEN|PASSWORD)\s*[:=]\s*["']?)([^\s"'`,;]{8,})(["']?)/gi,
  },

  // Optional Personal PII Detectors
  {
    category: "CREDIT_CARD",
    pii: true,
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    validate: (m) => {
      const digits = m.replace(/[^0-9]/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits);
    },
  },
  {
    category: "IBAN",
    pii: true,
    regex: /\b[A-Z]{2}\d{2}(?:[ -]?[0-9A-Z]{4}){3,7}\b/g,
  },
  {
    category: "SPANISH_DNI_NIE",
    pii: true,
    regex: /\b(?:[XYZ]\d{7}[A-Z]|\d{8}[A-HJ-NP-TV-Z])\b/g,
  },
  {
    category: "EMAIL_PII",
    pii: true,
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
];

export function isLocalProviderId(providerId: string): boolean {
  const lower = providerId.toLowerCase();
  return lower === "ollama" || lower === "lmstudio";
}

export function scanAndRedactText(
  input: string,
  options?: { redactPii?: boolean }
): PrivacyTestResult {
  if (!input) {
    return { sanitized: input, totalRedactions: 0, categories: {} };
  }

  let output = input;
  const categories: Record<string, number> = {};
  let totalRedactions = 0;

  for (const rule of DETECTOR_RULES) {
    if (rule.pii && !options?.redactPii) continue;

    if (rule.category === "ENV_SECRET") {
      output = output.replace(rule.regex, (full, prefix: string, secretVal: string, suffix: string) => {
        if (isPlaceholderValue(secretVal)) return full;
        const nextCount = (categories[rule.category] ?? 0) + 1;
        categories[rule.category] = nextCount;
        totalRedactions += 1;
        return `${prefix}[REDACTED:${rule.category}#${nextCount}]${suffix}`;
      });
      continue;
    }

    output = output.replace(rule.regex, (match) => {
      if (match.includes("[REDACTED:")) return match;
      if (rule.validate && !rule.validate(match)) return match;
      const nextCount = (categories[rule.category] ?? 0) + 1;
      categories[rule.category] = nextCount;
      totalRedactions += 1;
      return `[REDACTED:${rule.category}#${nextCount}]`;
    });
  }

  return {
    sanitized: output,
    totalRedactions,
    categories,
  };
}

function mergeCategoryCounts(
  target: Record<string, number>,
  add: Record<string, number>
): void {
  for (const [k, v] of Object.entries(add)) {
    target[k] = (target[k] ?? 0) + v;
  }
}

/**
 * Optional PrivacyShield filter that scans outgoing context before Cloud LLM calls
 * and redacts secrets/tokens/keys (and optionally personal PII).
 * Local providers (Ollama, LM Studio) always bypass redaction automatically.
 */
export class PrivacyShield {
  private totalRedactions = 0;
  private readonly byCategory: Record<string, number> = {};
  private readonly recentEvents: PrivacyShieldEvent[] = [];

  constructor(private readonly configStore: ConfigStore) {}

  getStatus(): PrivacyShieldStatus {
    const cfg = this.configStore.get();
    return {
      enabled: cfg.privacyShieldEnabled,
      redactPii: cfg.privacyShieldRedactPii,
      totalRedactions: this.totalRedactions,
      byCategory: { ...this.byCategory },
      recentEvents: [...this.recentEvents],
    };
  }

  testRedaction(text: string, redactPii?: boolean): PrivacyTestResult {
    const cfg = this.configStore.get();
    return scanAndRedactText(text, {
      redactPii: redactPii ?? cfg.privacyShieldRedactPii,
    });
  }

  sanitizeForCloudTurn(params: {
    providerId: string;
    modelId: string;
    systemPrompt: string;
    messages: CoreMessage[];
  }): {
    systemPrompt: string;
    messages: CoreMessage[];
    totalRedactions: number;
    categories: Record<string, number>;
  } {
    const cfg = this.configStore.get();
    if (!cfg.privacyShieldEnabled || isLocalProviderId(params.providerId)) {
      return {
        systemPrompt: params.systemPrompt,
        messages: params.messages,
        totalRedactions: 0,
        categories: {},
      };
    }

    const redactOpts = { redactPii: cfg.privacyShieldRedactPii };
    const turnCategories: Record<string, number> = {};
    let turnTotal = 0;

    const apply = (text: string): string => {
      const res = scanAndRedactText(text, redactOpts);
      if (res.totalRedactions > 0) {
        turnTotal += res.totalRedactions;
        mergeCategoryCounts(turnCategories, res.categories);
      }
      return res.sanitized;
    };

    const sanitizedSystem = apply(params.systemPrompt);
    const sanitizedMessages: CoreMessage[] = params.messages.map((msg) => {
      if (typeof msg.content === "string") {
        return { ...msg, content: apply(msg.content) } as CoreMessage;
      }
      if (!Array.isArray(msg.content)) return msg;

      const mappedParts = msg.content.map((part) => {
        if (part.type === "text" && typeof part.text === "string") {
          return { ...part, text: apply(part.text) };
        }
        if (part.type === "tool-result" && typeof part.result === "string") {
          return { ...part, result: apply(part.result) };
        }
        return part;
      });
      return { ...msg, content: mappedParts } as CoreMessage;
    });

    if (turnTotal > 0) {
      this.totalRedactions += turnTotal;
      mergeCategoryCounts(this.byCategory, turnCategories);
      this.recentEvents.unshift({
        timestamp: new Date().toISOString(),
        providerId: params.providerId,
        modelId: params.modelId,
        totalRedactions: turnTotal,
        categories: { ...turnCategories },
      });
      if (this.recentEvents.length > 20) {
        this.recentEvents.length = 20;
      }
    }

    return {
      systemPrompt: sanitizedSystem,
      messages: sanitizedMessages,
      totalRedactions: turnTotal,
      categories: turnCategories,
    };
  }
}

