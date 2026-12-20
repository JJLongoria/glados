import {
  splitTextChunks,
  type ChannelAdapter,
  type ChannelAdapterContext,
  type ChannelRuntimeSnapshot,
} from "./types.js";

export interface TeamsBotActivity {
  type?: string;
  id?: string;
  text?: string;
  serviceUrl?: string;
  channelId?: string;
  from?: { id?: string; name?: string; aadObjectId?: string };
  conversation?: { id?: string; name?: string; isGroup?: boolean };
  recipient?: { id?: string; name?: string };
}

/**
 * Microsoft Teams adapter supporting:
 * 1. Outbound Workflows / Incoming Webhook URL (zero tunnel needed — ideal for proactive Cron & alerts).
 * 2. Bidirectional Microsoft Bot Framework webhook (`/api/channels/teams/messages`).
 */
export class TeamsChannelAdapter implements ChannelAdapter {
  readonly id = "teams" as const;
  readonly webhookPath = "/api/channels/teams/messages";

  private state: ChannelRuntimeSnapshot = {
    state: "disconnected",
    accountLabel: null,
    error: null,
    qrDataUrl: null,
    connectedAt: null,
  };

  private cachedBotToken: { token: string; expiresAt: number } | null = null;

  constructor(private readonly ctx: ChannelAdapterContext) {}

  getSnapshot(): ChannelRuntimeSnapshot {
    return { ...this.state };
  }

  async start(): Promise<void> {
    const cfg = this.ctx.getConfig();
    const webhookUrl = this.ctx.getSecret("webhookUrl")?.trim();
    const appPassword = this.ctx.getSecret("appPassword")?.trim();
    const hasBot = Boolean(cfg.teamsAppId.trim() && appPassword);
    const hasWebhook = Boolean(webhookUrl);

    if (!hasWebhook && !hasBot) {
      const msg =
        "Configura una URL de Workflows/Webhook de Teams (para avisos) o un App ID + App Password de Bot Framework (para chat bidireccional).";
      this.state = {
        state: "error",
        accountLabel: null,
        error: msg,
        qrDataUrl: null,
        connectedAt: null,
      };
      throw new Error(msg);
    }

    const modes: string[] = [];
    if (hasWebhook) modes.push("Webhook");
    if (hasBot) modes.push("Bot Framework");

    this.state = {
      state: "connected",
      accountLabel: `Teams (${modes.join(" + ")})`,
      error: null,
      qrDataUrl: null,
      connectedAt: new Date().toISOString(),
    };
  }

  async stop(): Promise<void> {
    this.cachedBotToken = null;
    this.state = {
      state: "disconnected",
      accountLabel: null,
      error: null,
      qrDataUrl: null,
      connectedAt: null,
    };
  }

  private async getBotFrameworkToken(): Promise<string> {
    if (this.cachedBotToken && Date.now() < this.cachedBotToken.expiresAt - 60_000) {
      return this.cachedBotToken.token;
    }

    const cfg = this.ctx.getConfig();
    const appId = cfg.teamsAppId.trim();
    const appPassword = this.ctx.getSecret("appPassword")?.trim();
    if (!appId || !appPassword) {
      throw new Error("Faltan Teams App ID o App Password para responder vía Bot Framework.");
    }

    const tenant = cfg.teamsTenantId.trim() || "botframework.com";
    const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;

    const params = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: appId,
      client_secret: appPassword,
      scope: "https://api.botframework.com/.default",
    });

    const res = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(12_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error_description?: string;
    };

    if (!res.ok || !json.access_token) {
      throw new Error(json.error_description || `Teams OAuth token error (${res.status})`);
    }

    this.cachedBotToken = {
      token: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    };
    return json.access_token;
  }

  private async replyViaBotFramework(activity: TeamsBotActivity, text: string): Promise<void> {
    if (!activity.serviceUrl || !activity.conversation?.id) {
      throw new Error("Teams activity missing serviceUrl or conversation.id");
    }
    const token = await this.getBotFrameworkToken();
    const base = activity.serviceUrl.replace(/\/+$/, "");
    const replyUrl = `${base}/v3/conversations/${encodeURIComponent(activity.conversation.id)}/activities`;

    for (const chunk of splitTextChunks(text, 3800)) {
      const res = await fetch(replyUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          type: "message",
          from: activity.recipient,
          recipient: activity.from,
          conversation: activity.conversation,
          replyToId: activity.id,
          text: chunk,
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Teams Bot reply failed (${res.status}): ${errText.slice(0, 200)}`);
      }
    }
  }

  async handleInboundActivity(activity: TeamsBotActivity): Promise<{ handled: boolean }> {
    const cfg = this.ctx.getConfig();
    if (!cfg.enabled) return { handled: false };
    if (activity.type !== "message" || !activity.text?.trim()) {
      return { handled: false };
    }

    // Strip Teams <at>BotName</at> mention tags
    const cleanText = activity.text.replace(/<at>.*?<\/at>/gi, "").trim();
    if (!cleanText) return { handled: false };

    const peerId = activity.from?.aadObjectId || activity.from?.id || "teams-user";
    const peerName = activity.from?.name || peerId;
    const convId = activity.conversation?.id || peerId;

    await this.ctx.onInbound({
      channelId: "teams",
      peerId,
      peerName,
      replyTargetId: convId,
      text: cleanText,
      reply: async (replyText) => {
        await this.replyViaBotFramework(activity, replyText);
      },
    });

    return { handled: true };
  }

  /**
   * Sends a message to Microsoft Teams via Workflows / Incoming Webhook URL (Adaptive Card).
   */
  async sendMessage(_targetId: string, text: string): Promise<void> {
    const webhookUrl = this.ctx.getSecret("webhookUrl")?.trim();
    if (!webhookUrl) {
      throw new Error(
        "Configura la URL de Workflows / Incoming Webhook de Microsoft Teams para enviar mensajes proactivos."
      );
    }

    // Adaptive Card payload compatible with Microsoft Teams Workflows (Power Automate)
    const body = {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.4",
            body: [
              {
                type: "TextBlock",
                text: "GLaDOS · Aperture Agentic OS",
                weight: "Bolder",
                size: "Medium",
                color: "Accent",
              },
              {
                type: "TextBlock",
                text: text.slice(0, 3800),
                wrap: true,
              },
            ],
          },
        },
      ],
    };

    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Teams webhook error (${res.status}): ${errText.slice(0, 200)}`);
    }
  }
}

