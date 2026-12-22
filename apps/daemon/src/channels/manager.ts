import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ChannelConfigSchema,
  type ChannelActivity,
  type ChannelConfig,
  type ChannelId,
  type ChannelPublicStatus,
} from "@glados/shared";
import type { SecretsStore } from "../config/secrets.js";
import type { GladosDatabase } from "../db/database.js";
import type { ReactEngine } from "../engine/react-loop.js";
import type { LocalWhisperStt } from "../voice/stt.js";
import type { NeuralTtsService } from "../voice/tts.js";
import type { ChannelAdapter, InboundChannelMessage } from "./types.js";
import { TelegramChannelAdapter } from "./telegram.js";
import { DiscordChannelAdapter } from "./discord.js";
import { WhatsAppChannelAdapter } from "./whatsapp.js";
import { TeamsChannelAdapter, type TeamsBotActivity } from "./teams.js";

const CHANNEL_IDS: ChannelId[] = ["telegram", "whatsapp", "discord", "teams"];

const CHANNEL_SECRET_FIELDS: Record<ChannelId, string[]> = {
  telegram: ["botToken"],
  whatsapp: ["accessToken", "verifyToken"],
  discord: ["botToken"],
  teams: ["webhookUrl", "appPassword"],
};

const CHANNEL_LABELS: Record<ChannelId, string> = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  discord: "Discord",
  teams: "Teams",
};

interface PersistedChannelsFile {
  channels: Partial<Record<ChannelId, ChannelConfig>>;
  peerSessions: Record<string, string>;
}

export type ChannelTurnExecutor = (params: {
  channelId: ChannelId;
  sessionId: string;
  text: string;
  config: ChannelConfig;
}) => Promise<string>;

/**
 * Unified External Channels coordinator for Telegram, WhatsApp, Discord, and Microsoft Teams.
 * Persists configs in `~/.glados/channels.json` and encrypts all tokens in SecretsStore (AES-256-GCM).
 */
export class ChannelManager {
  private readonly configs = new Map<ChannelId, ChannelConfig>();
  private readonly adapters = new Map<ChannelId, ChannelAdapter>();
  private readonly peerSessions = new Map<string, string>();
  private readonly recentActivity: ChannelActivity[] = [];
  private readonly turnExecutor: ChannelTurnExecutor;
  private readonly stt?: LocalWhisperStt;
  private readonly tts?: NeuralTtsService;

  constructor(
    private readonly configFile: string,
    channelsDir: string,
    private readonly secrets: SecretsStore,
    private readonly database: GladosDatabase,
    options?: {
      reactEngine?: ReactEngine;
      customExecutor?: ChannelTurnExecutor;
      stt?: LocalWhisperStt;
      tts?: NeuralTtsService;
    }
  ) {
    this.stt = options?.stt;
    this.tts = options?.tts;
    for (const id of CHANNEL_IDS) {
      this.configs.set(id, ChannelConfigSchema.parse({ id }));
    }
    this.loadFromDisk();

    if (options?.customExecutor) {
      this.turnExecutor = options.customExecutor;
    } else if (options?.reactEngine) {
      const engine = options.reactEngine;
      this.turnExecutor = async ({ sessionId, text, config }) => {
        const msg = await engine.runChatTurn({
          sessionId,
          userContent: text,
          agentOverride: config.agentName || "glados",
          modelOverride: config.modelOverride ?? undefined,
          permissionMode: config.allowMutations ? "auto" : "deny",
          desktopMode: "off",
          supportsInteractiveQuestions: false,
          emit: () => {
            // Keep external channel turns isolated from browser live streaming
          },
        });
        return msg.content;
      };
    } else {
      this.turnExecutor = async ({ text }) => `Echo: ${text}`;
    }

    const makeCtx = (id: ChannelId) => ({
      getConfig: () => this.getConfig(id),
      getSecret: (key: string) => this.secrets.get(this.secretKey(id, key)),
      onInbound: (msg: InboundChannelMessage) => this.handleInbound(msg),
      transcribeAudio: this.stt
        ? async (bytes: Uint8Array, mimeType?: string) => {
            const res = await this.stt!.transcribeAudioBuffer(bytes, mimeType, "spanish");
            return res.text;
          }
        : undefined,
      onPairingAuthorized: async (peerId: string, peerName: string, replyTargetId: string) => {
        const current = this.getConfig(id);
        const nextPeers = [...new Set([...current.allowedPeers, peerId.trim()])];
        this.configs.set(id, {
          ...current,
          allowedPeers: nextPeers,
          defaultNotifyTarget: current.defaultNotifyTarget.trim() || replyTargetId,
        });
        this.persist();
        this.pushActivity({
          channelId: id,
          peerId,
          peerName,
          direction: "in",
          preview: "Emparejado automáticamente mediante código QR",
        });
      },
    });

    this.adapters.set("telegram", new TelegramChannelAdapter(makeCtx("telegram")));
    this.adapters.set("whatsapp", new WhatsAppChannelAdapter(makeCtx("whatsapp"), channelsDir));
    this.adapters.set("discord", new DiscordChannelAdapter(makeCtx("discord")));
    this.adapters.set("teams", new TeamsChannelAdapter(makeCtx("teams")));
  }

  private secretKey(id: ChannelId, field: string): string {
    return `channel:${id}:${field}`;
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.configFile)) return;
    try {
      const raw = fs.readFileSync(this.configFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedChannelsFile>;
      if (parsed.channels && typeof parsed.channels === "object") {
        for (const id of CHANNEL_IDS) {
          const entry = parsed.channels[id];
          if (entry) {
            const res = ChannelConfigSchema.safeParse({ ...entry, id });
            if (res.success) this.configs.set(id, res.data);
          }
        }
      }
      if (parsed.peerSessions && typeof parsed.peerSessions === "object") {
        for (const [k, v] of Object.entries(parsed.peerSessions)) {
          if (typeof v === "string") this.peerSessions.set(k, v);
        }
      }
    } catch {
      // ignore corrupted file
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
    const channelsObj: Partial<Record<ChannelId, ChannelConfig>> = {};
    for (const id of CHANNEL_IDS) {
      channelsObj[id] = this.getConfig(id);
    }
    const payload: PersistedChannelsFile = {
      channels: channelsObj,
      peerSessions: Object.fromEntries(this.peerSessions.entries()),
    };
    fs.writeFileSync(this.configFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
  }

  getConfig(id: ChannelId): ChannelConfig {
    return this.configs.get(id) ?? ChannelConfigSchema.parse({ id });
  }

  getStatus(id: ChannelId): ChannelPublicStatus {
    const config = this.getConfig(id);
    const adapter = this.adapters.get(id)!;
    const snap = adapter.getSnapshot();
    const hasSecrets: Record<string, boolean> = {};
    for (const field of CHANNEL_SECRET_FIELDS[id]) {
      hasSecrets[field] = this.secrets.has(this.secretKey(id, field));
    }
    return {
      config,
      state: snap.state,
      accountLabel: snap.accountLabel,
      error: snap.error,
      qrDataUrl: snap.qrDataUrl,
      qrKind: snap.qrKind ?? null,
      pairingUrl: snap.pairingUrl ?? null,
      hasSecrets,
      connectedAt: snap.connectedAt,
      webhookPath: adapter.webhookPath,
    };
  }

  listStatuses(): ChannelPublicStatus[] {
    return CHANNEL_IDS.map((id) => this.getStatus(id));
  }

  listActivity(channelId?: ChannelId, limit = 30): ChannelActivity[] {
    const filtered = channelId
      ? this.recentActivity.filter((a) => a.channelId === channelId)
      : this.recentActivity;
    return filtered.slice(0, limit);
  }

  private pushActivity(entry: Omit<ChannelActivity, "id" | "timestamp">): void {
    this.recentActivity.unshift({
      ...entry,
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
    });
    if (this.recentActivity.length > 80) {
      this.recentActivity.length = 80;
    }
  }

  async updateChannel(
    id: ChannelId,
    patch: Partial<Omit<ChannelConfig, "id">>,
    secretsPatch?: Record<string, string | null>
  ): Promise<ChannelPublicStatus> {
    const current = this.getConfig(id);
    const merged = ChannelConfigSchema.parse({
      ...current,
      ...patch,
      id,
      allowedPeers:
        patch.allowedPeers !== undefined
          ? [...new Set(patch.allowedPeers.map((p) => p.trim()).filter(Boolean))]
          : current.allowedPeers,
    });

    if (secretsPatch) {
      const validFields = new Set(CHANNEL_SECRET_FIELDS[id]);
      for (const [field, value] of Object.entries(secretsPatch)) {
        if (!validFields.has(field)) continue;
        const key = this.secretKey(id, field);
        if (value === null || value === "") {
          this.secrets.delete(key);
        } else if (typeof value === "string" && value.trim()) {
          this.secrets.set(key, value.trim());
        }
      }
    }

    this.configs.set(id, merged);
    this.persist();

    const adapter = this.adapters.get(id)!;
    if (merged.enabled) {
      try {
        await adapter.start();
      } catch {
        // Error is captured in adapter snapshot and returned cleanly
      }
    } else {
      await adapter.stop();
    }

    return this.getStatus(id);
  }

  async authorizePeer(id: ChannelId, peerId: string): Promise<ChannelPublicStatus> {
    const clean = peerId.trim();
    if (!clean) throw new Error("Peer ID cannot be empty.");
    const current = this.getConfig(id);
    const nextPeers = [...new Set([...current.allowedPeers, clean])];
    const nextDefault = current.defaultNotifyTarget.trim() || clean;
    this.configs.set(id, {
      ...current,
      allowedPeers: nextPeers,
      defaultNotifyTarget: nextDefault,
    });
    this.persist();
    return this.getStatus(id);
  }

  async connect(id: ChannelId): Promise<ChannelPublicStatus> {
    const current = this.getConfig(id);
    if (!current.enabled) {
      this.configs.set(id, { ...current, enabled: true });
      this.persist();
    }
    try {
      await this.adapters.get(id)!.start();
    } catch {
      // Captured in snapshot
    }
    return this.getStatus(id);
  }

  async disconnect(id: ChannelId): Promise<ChannelPublicStatus> {
    const current = this.getConfig(id);
    if (current.enabled) {
      this.configs.set(id, { ...current, enabled: false });
      this.persist();
    }
    await this.adapters.get(id)!.stop();
    return this.getStatus(id);
  }

  async resetAuth(id: ChannelId): Promise<ChannelPublicStatus> {
    const adapter = this.adapters.get(id)!;
    if (adapter.resetAuth) {
      await adapter.resetAuth();
      const cfg = this.getConfig(id);
      if (cfg.enabled) {
        try {
          await adapter.start();
        } catch {
          // captured in snapshot
        }
      }
    }
    return this.getStatus(id);
  }

  async sendTestMessage(id: ChannelId, targetId?: string, text?: string): Promise<void> {
    const cfg = this.getConfig(id);
    const adapter = this.adapters.get(id)!;
    const explicit = targetId?.trim() ?? "";
    // For WhatsApp Baileys, empty target or "self" sends safely to your own Self-Chat instead of an allowlisted contact
    const resolvedTarget =
      id === "whatsapp" && cfg.whatsappMode === "baileys" && (!explicit || explicit === "self")
        ? "self"
        : (explicit || cfg.defaultNotifyTarget.trim() || cfg.allowedPeers[0] || "").trim();
    const message =
      text?.trim() ||
      `Hola desde GLaDOS (Aperture Agentic OS). El canal ${CHANNEL_LABELS[id]} está conectado y operativo.`;

    await adapter.sendMessage(resolvedTarget, message);
    this.pushActivity({
      channelId: id,
      peerId: resolvedTarget || id,
      peerName: resolvedTarget === "self" ? "Yo (Auto-chat)" : resolvedTarget || CHANNEL_LABELS[id],
      direction: "out",
      preview: message.slice(0, 140),
    });
  }

  /**
   * Sends a message (and optional Neural TTS audio clip) on behalf of the `channel_send` tool.
   * Requires the target channel adapter to be connected.
   */
  async sendMessageFromTool(params: {
    channelId: ChannelId;
    targetId?: string;
    text: string;
    asVoice?: boolean;
  }): Promise<{
    sent: boolean;
    channelId: ChannelId;
    target: string;
    voiceSent: boolean;
    preview: string;
  }> {
    const { channelId, text, asVoice } = params;
    const cleanText = text.trim();
    if (!cleanText) {
      throw new Error("El texto del mensaje no puede estar vacío.");
    }

    const cfg = this.getConfig(channelId);
    const adapter = this.adapters.get(channelId);
    if (!adapter) {
      throw new Error(`Canal desconocido: ${channelId}`);
    }

    const snap = adapter.getSnapshot();
    if (snap.state !== "connected") {
      throw new Error(
        `El canal ${CHANNEL_LABELS[channelId]} no está conectado (estado actual: ${snap.state}). Pide al usuario que lo conecte en Canales.`
      );
    }

    const explicit = params.targetId?.trim() ?? "";
    const resolvedTarget =
      channelId === "whatsapp" && cfg.whatsappMode === "baileys" && (!explicit || explicit === "self")
        ? "self"
        : (explicit || cfg.defaultNotifyTarget.trim() || cfg.allowedPeers[0] || "").trim();

    if (
      !resolvedTarget &&
      channelId !== "teams" &&
      !(channelId === "whatsapp" && cfg.whatsappMode === "baileys")
    ) {
      throw new Error(
        `Falta el destinatario (targetId) para ${CHANNEL_LABELS[channelId]} y no hay un destino por defecto configurado.`
      );
    }

    await adapter.sendMessage(resolvedTarget, cleanText);

    let voiceSent = false;
    if (asVoice && adapter.sendAudio && this.tts) {
      try {
        const mp3 = await this.tts.synthesize({ text: cleanText });
        await adapter.sendAudio(resolvedTarget, mp3);
        voiceSent = true;
      } catch {
        // Text message was already delivered; keep voiceSent=false
      }
    }

    const preview = `${voiceSent ? "🔊 " : ""}${cleanText}`.slice(0, 140);
    this.pushActivity({
      channelId,
      peerId: resolvedTarget || channelId,
      peerName:
        resolvedTarget === "self" ? "Yo (Auto-chat)" : resolvedTarget || CHANNEL_LABELS[channelId],
      direction: "out",
      preview,
    });

    return {
      sent: true,
      channelId,
      target: resolvedTarget || channelId,
      voiceSent,
      preview,
    };
  }

  /**
   * Forwards proactive Cron / routine notifications to all connected channels with `forwardCron: true`.
   */
  async broadcastProactive(jobName: string, summary: string): Promise<void> {
    const text = `🔔 *${jobName}*\n${summary}`;
    for (const id of CHANNEL_IDS) {
      const cfg = this.getConfig(id);
      if (!cfg.enabled || !cfg.forwardCron) continue;
      const adapter = this.adapters.get(id)!;
      if (adapter.getSnapshot().state !== "connected") continue;

      const target = (cfg.defaultNotifyTarget.trim() || cfg.allowedPeers[0] || "").trim();
      // Teams webhook and WhatsApp Baileys self-chat work even with empty target
      if (!target && id !== "teams" && !(id === "whatsapp" && cfg.whatsappMode === "baileys")) {
        continue;
      }

      try {
        await adapter.sendMessage(target, text);
        this.pushActivity({
          channelId: id,
          peerId: target || id,
          peerName: `Rutina: ${jobName}`,
          direction: "out",
          preview: summary.slice(0, 140),
        });
      } catch {
        // Never fail cron job due to a transient external channel error
      }
    }
  }

  isPeerAuthorized(config: ChannelConfig, peerId: string, isSelfChat?: boolean): boolean {
    if (config.id === "whatsapp" && isSelfChat && config.whatsappAllowSelfChat) {
      return true;
    }
    const normalizedPeer = peerId.trim().toLowerCase();
    if (config.allowedPeers.length === 0) return false;
    return config.allowedPeers.some((allowed) => {
      const a = allowed.trim().toLowerCase();
      return a === "*" || a === normalizedPeer || a.replace(/^\+/, "") === normalizedPeer.replace(/^\+/, "");
    });
  }

  async handleInbound(msg: InboundChannelMessage): Promise<void> {
    const config = this.getConfig(msg.channelId);
    const authorized = this.isPeerAuthorized(config, msg.peerId, msg.isSelfChat);

    if (!authorized) {
      this.pushActivity({
        channelId: msg.channelId,
        peerId: msg.peerId,
        peerName: msg.peerName,
        direction: "blocked",
        preview: msg.text.slice(0, 140),
      });

      // Friendly pairing hint for Telegram / Discord DMs when allowlist is empty
      if (config.allowedPeers.length === 0 && (msg.channelId === "telegram" || msg.channelId === "discord")) {
        try {
          await msg.reply(
            `🔒 Acceso restringido en GLaDOS.\nTu ID detectado es: ${msg.peerId}\nAutorízalo en GLaDOS → Canales → ${CHANNEL_LABELS[msg.channelId]} para empezar a hablar conmigo.`
          );
        } catch {
          // ignore
        }
      }
      return;
    }

    this.pushActivity({
      channelId: msg.channelId,
      peerId: msg.peerId,
      peerName: msg.peerName,
      direction: "in",
      preview: `${msg.isVoiceMessage ? "🎤 " : ""}${msg.text}`.slice(0, 140),
    });

    // Save defaultNotifyTarget automatically if empty so Cron notifications know where to reach you
    if (!config.defaultNotifyTarget.trim()) {
      this.configs.set(msg.channelId, {
        ...config,
        defaultNotifyTarget: msg.replyTargetId,
      });
      this.persist();
    }

    const sessionKey = `${msg.channelId}:${msg.peerId}`;
    let sessionId = this.peerSessions.get(sessionKey);
    if (sessionId && !this.database.getSession(sessionId)) {
      sessionId = undefined;
    }
    if (!sessionId) {
      const created = this.database.createSession({
        title: `[${CHANNEL_LABELS[msg.channelId]}] ${msg.peerName}`,
        agentName: config.agentName || "glados",
        modelOverride: config.modelOverride ?? undefined,
      });
      sessionId = created.id;
      this.peerSessions.set(sessionKey, sessionId);
      this.persist();
    }

    try {
      const replyText = await this.turnExecutor({
        channelId: msg.channelId,
        sessionId,
        text: msg.text,
        config,
      });
      const finalReply = replyText.trim() || "(Sin respuesta textual)";
      await msg.reply(finalReply);

      // Optional Neural TTS voice reply (default: reply with voice when user sent a voice note)
      const wantsVoiceReply =
        config.replyWithVoice === "always" ||
        (config.replyWithVoice === "on_voice" && Boolean(msg.isVoiceMessage));
      if (wantsVoiceReply && msg.replyAudio && this.tts) {
        try {
          const mp3 = await this.tts.synthesize({ text: finalReply });
          await msg.replyAudio(mp3);
        } catch {
          // Text reply already succeeded; ignore transient audio upload error
        }
      }

      this.pushActivity({
        channelId: msg.channelId,
        peerId: msg.peerId,
        peerName: msg.peerName,
        direction: "out",
        preview: finalReply.slice(0, 140),
      });
    } catch (err) {
      const errMsg = `Error en GLaDOS: ${err instanceof Error ? err.message : String(err)}`;
      try {
        await msg.reply(errMsg);
      } catch {
        // ignore
      }
    }
  }

  getWhatsAppAdapter(): WhatsAppChannelAdapter {
    return this.adapters.get("whatsapp") as WhatsAppChannelAdapter;
  }

  getTeamsAdapter(): TeamsChannelAdapter {
    return this.adapters.get("teams") as TeamsChannelAdapter;
  }

  async handleTeamsWebhook(activity: TeamsBotActivity): Promise<{ handled: boolean }> {
    return this.getTeamsAdapter().handleInboundActivity(activity);
  }

  startAllEnabledBackground(): void {
    for (const id of CHANNEL_IDS) {
      const cfg = this.getConfig(id);
      if (cfg.enabled) {
        void this.adapters
          .get(id)!
          .start()
          .catch(() => {});
      }
    }
  }

  async stopAll(): Promise<void> {
    await Promise.all(CHANNEL_IDS.map((id) => this.adapters.get(id)!.stop()));
  }
}

