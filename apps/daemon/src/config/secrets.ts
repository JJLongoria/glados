import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ENV_FALLBACKS: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
};

interface EncryptedPayload {
  v: 1;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

/**
 * Local encrypted secret store using Node's native crypto (AES-256-GCM).
 * Zero native C++ dependencies (no keytar / Visual Studio Build Tools needed).
 */
export class SecretsStore {
  private cache: Record<string, string> = {};
  private loaded = false;

  constructor(private readonly filePath: string) {}

  private deriveKey(salt: Buffer): Buffer {
    const machineSeed = [
      os.hostname(),
      os.userInfo().username,
      os.platform(),
      "glados-aperture-vault-v1",
    ].join("::");
    return crypto.scryptSync(machineSeed, salt, 32);
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!fs.existsSync(this.filePath)) {
      this.cache = {};
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const payload = JSON.parse(raw) as EncryptedPayload;
      if (payload.v !== 1) return;
      const salt = Buffer.from(payload.salt, "base64");
      const iv = Buffer.from(payload.iv, "base64");
      const tag = Buffer.from(payload.tag, "base64");
      const data = Buffer.from(payload.data, "base64");
      const key = this.deriveKey(salt);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      const parsed = JSON.parse(decrypted) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.cache = parsed as Record<string, string>;
      }
    } catch {
      this.cache = {};
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = this.deriveKey(salt);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plaintext = JSON.stringify(this.cache);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload: EncryptedPayload = {
      v: 1,
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      data: encrypted.toString("base64"),
    };
    fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  get(providerId: string): string | undefined {
    this.ensureLoaded();
    const stored = this.cache[providerId];
    if (stored && stored.trim().length > 0) return stored.trim();
    const envKeys = ENV_FALLBACKS[providerId] ?? [];
    for (const envKey of envKeys) {
      const value = process.env[envKey];
      if (value && value.trim().length > 0) return value.trim();
    }
    return undefined;
  }

  has(providerId: string): boolean {
    return Boolean(this.get(providerId));
  }

  set(providerId: string, apiKey: string): void {
    this.ensureLoaded();
    const trimmed = apiKey.trim();
    if (trimmed.length === 0) {
      delete this.cache[providerId];
    } else {
      this.cache[providerId] = trimmed;
    }
    this.persist();
  }

  delete(providerId: string): void {
    this.ensureLoaded();
    delete this.cache[providerId];
    this.persist();
  }
}

