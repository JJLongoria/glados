import WebSocket from "ws";
import {
  splitTextChunks,
  type ChannelAdapter,
  type ChannelAdapterContext,
  type ChannelRuntimeSnapshot,
} from "./types.js";

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";

// GUILDS (1<<0) | GUILD_MESSAGES (1<<9) | DIRECT_MESSAGES (1<<12) | MESSAGE_CONTENT (1<<15)
const DISCORD_INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15);

interface DiscordGatewayPayload {
  op: number;
  t?: string | null;
  s?: number | null;
  d?: unknown;
}

interface DiscordMessageEvent {
  id: string;
  channel_id: string;
  guild_id?: string;
  content?: string;
  author?: {
    id: string;
    username: string;
    global_name?: string | null;
    bot?: boolean;
  };
  mentions?: Array<{ id: string }>;
}

/**
 * Discord Bot Gateway v10 adapter using existing `ws` + `fetch` (zero extra deps).
 */
export class DiscordChannelAdapter implements ChannelAdapter {
  readonly id = "discord" as const;
  readonly webhookPath = null;

  private state: ChannelRuntimeSnapshot = {
    state: "disconnected",
    accountLabel: null,
    error: null,
    qrDataUrl: null,
    connectedAt: null,
  };

  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSeq: number | null = null;
  private botUserId: string | null = null;
  private stopped = true;

  constructor(private readonly ctx: ChannelAdapterContext) {}

  getSnapshot(): ChannelRuntimeSnapshot {
    return { ...this.state };
  }

  private getToken(): string {
    const token = this.ctx.getSecret("botToken")?.trim();
    if (!token) {
      throw new Error("Falta el Bot Token de Discord (Discord Developer Portal → Bot).");
    }
    return token;
  }

  async start(): Promise<void> {
    await this.stop();
    const token = this.getToken();
    this.stopped = false;
    this.state = {
      state: "connecting",
      accountLabel: null,
      error: null,
      qrDataUrl: null,
      connectedAt: null,
    };

    // Validate token first via REST /users/@me so errors surface immediately
    const meRes = await fetch(`${DISCORD_API_BASE}/users/@me`, {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!meRes.ok) {
      const msg = `Discord token inválido (${meRes.status} ${meRes.statusText})`;
      this.state = { state: "error", accountLabel: null, error: msg, qrDataUrl: null, connectedAt: null };
      throw new Error(msg);
    }
    const me = (await meRes.json()) as { id: string; username: string };
    this.botUserId = me.id;
    this.state.accountLabel = `@${me.username}`;

    this.connectGateway(token);
  }

  private connectGateway(token: string): void {
    if (this.stopped) return;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    const ws = new WebSocket(DISCORD_GATEWAY_URL);
    this.ws = ws;

    ws.on("message", (raw) => {
      let payload: DiscordGatewayPayload;
      try {
        payload = JSON.parse(raw.toString("utf8")) as DiscordGatewayPayload;
      } catch {
        return;
      }

      if (typeof payload.s === "number") {
        this.lastSeq = payload.s;
      }

      // OP 10: HELLO -> start heartbeat & send IDENTIFY
      if (payload.op === 10 && payload.d && typeof payload.d === "object") {
        const interval = Number((payload.d as { heartbeat_interval?: number }).heartbeat_interval ?? 41250);
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ op: 1, d: this.lastSeq }));
          }
        }, interval);

        ws.send(
          JSON.stringify({
            op: 2,
            d: {
              token,
              intents: DISCORD_INTENTS,
              properties: { os: process.platform, browser: "glados", device: "glados" },
            },
          })
        );
        return;
      }

      // OP 0: Dispatch events
      if (payload.op === 0 && payload.t === "READY") {
        this.state.state = "connected";
        this.state.error = null;
        this.state.connectedAt = new Date().toISOString();
        return;
      }

      if (payload.op === 0 && payload.t === "MESSAGE_CREATE" && payload.d) {
        void this.handleMessageEvent(token, payload.d as DiscordMessageEvent);
      }
    });

    ws.on("close", (code) => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.stopped) return;

      // 4014 = Disallowed intents (Message Content Intent not enabled in Discord portal)
      if (code === 4014) {
        this.state.state = "error";
        this.state.error =
          'Activa "Message Content Intent" en Discord Developer Portal → Bot → Privileged Gateway Intents.';
        return;
      }
      if (code === 4004) {
        this.state.state = "error";
        this.state.error = "Autenticación rechazada por Discord (4004). Revisa el Bot Token.";
        return;
      }

      this.state.state = "connecting";
      this.reconnectTimer = setTimeout(() => this.connectGateway(token), 4000);
    });

    ws.on("error", (err) => {
      if (!this.stopped) {
        this.state.error = err.message;
      }
    });
  }

  private async handleMessageEvent(token: string, msg: DiscordMessageEvent): Promise<void> {
    if (!msg.author || msg.author.bot) return;
    if (this.botUserId && msg.author.id === this.botUserId) return;

    const cfg = this.ctx.getConfig();
    let content = (msg.content ?? "").trim();
    if (!content) return;

    const isGuild = Boolean(msg.guild_id);
    if (isGuild && cfg.discordRequireMentionInGuilds && this.botUserId) {
      const mentioned = msg.mentions?.some((m) => m.id === this.botUserId) ?? false;
      if (!mentioned) return;
      content = content.replace(new RegExp(`<@!?${this.botUserId}>`, "g"), "").trim();
      if (!content) return;
    }

    // Send typing indicator
    void fetch(`${DISCORD_API_BASE}/channels/${msg.channel_id}/typing`, {
      method: "POST",
      headers: { Authorization: `Bot ${token}` },
    }).catch(() => {});

    const peerName = msg.author.global_name || `@${msg.author.username}`;

    await this.ctx.onInbound({
      channelId: "discord",
      peerId: msg.author.id,
      peerName,
      replyTargetId: msg.channel_id,
      text: content,
      reply: async (replyText) => {
        await this.sendMessage(msg.channel_id, replyText);
      },
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.state = {
      state: "disconnected",
      accountLabel: null,
      error: null,
      qrDataUrl: null,
      connectedAt: null,
    };
  }

  async sendMessage(targetId: string, text: string): Promise<void> {
    const token = this.getToken();
    const channelId = targetId.trim();
    if (!channelId) {
      throw new Error("Falta el Channel ID de destino para Discord.");
    }
    const chunks = splitTextChunks(text, 1950);
    for (const chunk of chunks) {
      const res = await fetch(`${DISCORD_API_BASE}/channels/${encodeURIComponent(channelId)}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bot ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: chunk }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(`Discord send failed (${res.status}): ${errBody.slice(0, 200)}`);
      }
    }
  }
}

