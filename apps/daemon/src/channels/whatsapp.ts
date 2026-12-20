import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import {
  splitTextChunks,
  type ChannelAdapter,
  type ChannelAdapterContext,
  type ChannelRuntimeSnapshot,
} from "./types.js";

function createSilentLogger(): Record<string, unknown> {
  const logger: Record<string, unknown> = {
    level: "silent",
    fatal: () => {},
    error: () => {},
    warn: () => {},
    info: () => {},
    debug: () => {},
    trace: () => {},
  };
  logger.child = () => logger;
  return logger;
}

export function normalizeWhatsAppJid(target: string): string {
  const trimmed = target.trim();
  if (!trimmed) return "";
  if (trimmed.includes("@")) return trimmed;
  const digits = trimmed.replace(/[^\d]/g, "");
  return digits ? `${digits}@s.whatsapp.net` : trimmed;
}

function stripJidDevice(jid: string): string {
  return jid.replace(/:\d+@/, "@");
}

function sockUserJid(id?: string): string {
  return id ? stripJidDevice(id) : "";
}

function extractPhoneFromJid(jid: string): string {
  return stripJidDevice(jid).split("@")[0] ?? jid;
}

interface BaileysSocketLike {
  user?: { id?: string; lid?: string; name?: string };
  ev: {
    on: (event: string, listener: (...args: unknown[]) => void) => void;
  };
  sendMessage: (
    jid: string,
    content:
      | { text: string }
      | { audio: Buffer; mimetype: string; ptt?: boolean }
  ) => Promise<{ key?: { id?: string } } | undefined>;
  end?: (err?: Error) => void;
}

/**
 * WhatsApp adapter supporting two modes:
 * 1. `baileys`: Personal WhatsApp Web linking via QR code right inside GLaDOS Web UI.
 * 2. `cloud_api`: Official Meta WhatsApp Business Cloud API webhook + Graph API v21.0.
 */
export class WhatsAppChannelAdapter implements ChannelAdapter {
  readonly id = "whatsapp" as const;
  readonly webhookPath = "/api/channels/whatsapp/webhook";

  private state: ChannelRuntimeSnapshot = {
    state: "disconnected",
    accountLabel: null,
    error: null,
    qrDataUrl: null,
    connectedAt: null,
  };

  private sock: BaileysSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private readonly authDir: string;
  private readonly sentMessageIds = new Set<string>();

  constructor(
    private readonly ctx: ChannelAdapterContext,
    channelsDir: string
  ) {
    this.authDir = path.join(channelsDir, "whatsapp-auth");
  }

  getSnapshot(): ChannelRuntimeSnapshot {
    return { ...this.state };
  }

  private rememberSentId(id?: string): void {
    if (!id) return;
    this.sentMessageIds.add(id);
    if (this.sentMessageIds.size > 250) {
      const first = this.sentMessageIds.values().next().value;
      if (first) this.sentMessageIds.delete(first);
    }
  }

  async start(): Promise<void> {
    await this.stop();
    const cfg = this.ctx.getConfig();
    this.stopped = false;

    if (cfg.whatsappMode === "cloud_api") {
      const token = this.ctx.getSecret("accessToken")?.trim();
      if (!token || !cfg.whatsappPhoneNumberId.trim()) {
        const msg =
          "Modo Cloud API requiere Access Token y Phone Number ID de Meta Developers.";
        this.state = { state: "error", accountLabel: null, error: msg, qrDataUrl: null, connectedAt: null };
        throw new Error(msg);
      }
      this.state = {
        state: "connected",
        accountLabel: `Cloud API (${cfg.whatsappPhoneNumberId})`,
        error: null,
        qrDataUrl: null,
        connectedAt: new Date().toISOString(),
      };
      return;
    }

    await this.connectBaileys();
  }

  private async connectBaileys(): Promise<void> {
    if (this.stopped) return;
    fs.mkdirSync(this.authDir, { recursive: true });

    this.state = {
      state: "connecting",
      accountLabel: null,
      error: null,
      qrDataUrl: null,
      connectedAt: null,
    };

    try {
      const baileys = await import("@whiskeysockets/baileys");
      const makeWASocket =
        (baileys.default as unknown as (opts: Record<string, unknown>) => BaileysSocketLike) ??
        (baileys.makeWASocket as unknown as (opts: Record<string, unknown>) => BaileysSocketLike);

      const { state: authState, saveCreds } = await baileys.useMultiFileAuthState(this.authDir);
      const { version } = await baileys.fetchLatestBaileysVersion().catch(() => ({
        version: [2, 3000, 1015901307] as [number, number, number],
      }));

      const silentLogger = createSilentLogger();
      const retryMap = new Map<string, number>();
      const msgRetryCounterCache = {
        get: <T>(key: string) => retryMap.get(key) as T | undefined,
        set: <T>(key: string, value: T) => {
          retryMap.set(key, Number(value));
          if (retryMap.size > 500) {
            const first = retryMap.keys().next().value;
            if (first !== undefined) retryMap.delete(first);
          }
        },
        del: (key: string) => {
          retryMap.delete(key);
        },
        flushAll: () => {
          retryMap.clear();
        },
      };

      const cachedKeys =
        typeof baileys.makeCacheableSignalKeyStore === "function"
          ? baileys.makeCacheableSignalKeyStore(authState.keys, silentLogger as never)
          : authState.keys;

      const sock = makeWASocket({
        version,
        auth: {
          creds: authState.creds,
          keys: cachedKeys,
        },
        printQRInTerminal: false,
        logger: silentLogger,
        browser: baileys.Browsers.windows("Chrome"),
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        markOnlineOnConnect: false,
        msgRetryCounterCache,
      });

      this.sock = sock;

      sock.ev.on("creds.update", () => {
        void saveCreds();
      });

      sock.ev.on("connection.update", (rawUpdate: unknown) => {
        if (this.stopped || this.sock !== sock) return;
        const update = rawUpdate as {
          connection?: string;
          qr?: string;
          lastDisconnect?: { error?: { output?: { statusCode?: number }; message?: string } };
        };

        if (update.qr) {
          void QRCode.toDataURL(update.qr, { width: 280, margin: 1 })
            .then((dataUrl) => {
              if (this.stopped || this.sock !== sock) return;
              this.state = {
                state: "qr_required",
                accountLabel: null,
                error: null,
                qrDataUrl: dataUrl,
                qrKind: "whatsapp_link",
                pairingUrl: null,
                connectedAt: null,
              };
            })
            .catch(() => {});
        }

        if (update.connection === "open") {
          const selfId = sock.user?.id ? extractPhoneFromJid(sock.user.id) : "WhatsApp";
          this.state = {
            state: "connected",
            accountLabel: sock.user?.name ? `${sock.user.name} (+${selfId})` : `+${selfId}`,
            error: null,
            qrDataUrl: null,
            qrKind: null,
            pairingUrl: null,
            connectedAt: new Date().toISOString(),
          };
        }

        if (update.connection === "close") {
          const statusCode = update.lastDisconnect?.error?.output?.statusCode;
          const loggedOut = statusCode === baileys.DisconnectReason.loggedOut;
          const restartRequired = statusCode === baileys.DisconnectReason.restartRequired;
          if (loggedOut) {
            this.state = {
              state: "error",
              accountLabel: null,
              error: "Sesión de WhatsApp cerrada desde el móvil. Pulsa 'Reiniciar QR' para vincular de nuevo.",
              qrDataUrl: null,
              qrKind: null,
              pairingUrl: null,
              connectedAt: null,
            };
            return;
          }
          this.state.state = "connecting";
          this.state.qrDataUrl = null;
          this.state.qrKind = null;
          this.reconnectTimer = setTimeout(() => {
            void this.connectBaileys();
          }, restartRequired ? 350 : 3500);
        }
      });

      sock.ev.on("messages.upsert", (rawEvt: unknown) => {
        const evt = rawEvt as {
          type?: string;
          messages?: Array<{
            key?: { id?: string; remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean };
            pushName?: string;
            message?: {
              conversation?: string;
              extendedTextMessage?: { text?: string };
              imageMessage?: { caption?: string };
              audioMessage?: { mimetype?: string; ptt?: boolean; seconds?: number };
            };
          }>;
        };
        if (evt.type !== "notify" || !Array.isArray(evt.messages)) return;

        const cfg = this.ctx.getConfig();
        const selfIdentifiers = new Set<string>();
        if (sock.user?.id) selfIdentifiers.add(extractPhoneFromJid(sock.user.id));
        if (sock.user?.lid) selfIdentifiers.add(extractPhoneFromJid(sock.user.lid));

        for (const msg of evt.messages) {
          const msgId = msg.key?.id;
          const remoteJid = msg.key?.remoteJid;
          if (!remoteJid || remoteJid === "status@broadcast") continue;
          if (msgId && this.sentMessageIds.has(msgId)) continue;

          const cleanRemoteJid = stripJidDevice(remoteJid);
          const remoteKey = extractPhoneFromJid(cleanRemoteJid);
          const altKey = msg.key?.remoteJidAlt ? extractPhoneFromJid(msg.key.remoteJidAlt) : "";
          const isSelfChat = Boolean(
            (remoteKey && selfIdentifiers.has(remoteKey)) ||
              (altKey && selfIdentifiers.has(altKey))
          );

          // Ignore our own outbound messages to other people (only allow fromMe in Self-Chat!)
          if (msg.key?.fromMe && !(isSelfChat && cfg.whatsappAllowSelfChat)) {
            continue;
          }

          // Preserve @lid suffix for modern WhatsApp privacy JIDs so sendMessage never sends @s.whatsapp.net for a LID
          const peerId = cleanRemoteJid.endsWith("@lid") ? cleanRemoteJid : remoteKey;
          const peerName = isSelfChat ? "Yo (Auto-chat)" : msg.pushName || `+${remoteKey}`;

          const rawText = (
            msg.message?.conversation ??
            msg.message?.extendedTextMessage?.text ??
            msg.message?.imageMessage?.caption ??
            ""
          ).trim();

          if (rawText) {
            void this.ctx.onInbound({
              channelId: "whatsapp",
              peerId,
              peerName,
              replyTargetId: cleanRemoteJid,
              text: rawText,
              isSelfChat,
              reply: async (replyText) => {
                await this.sendMessage(cleanRemoteJid, replyText);
              },
              replyAudio: async (mp3Buffer) => {
                await this.sendAudio(cleanRemoteJid, mp3Buffer);
              },
            });
            continue;
          }

          // Voice note / audio message -> download via Baileys & transcribe locally with Whisper
          if (msg.message?.audioMessage && this.ctx.transcribeAudio) {
            const mime = msg.message.audioMessage.mimetype || "audio/ogg; codecs=opus";
            void (async () => {
              try {
                const buf = (await baileys.downloadMediaMessage(
                  msg as never,
                  "buffer",
                  {}
                )) as Buffer;
                if (!buf || buf.length === 0) return;
                const transcript = await this.ctx.transcribeAudio!(new Uint8Array(buf), mime);
                if (!transcript.trim()) return;
                await this.ctx.onInbound({
                  channelId: "whatsapp",
                  peerId,
                  peerName,
                  replyTargetId: cleanRemoteJid,
                  text: transcript.trim(),
                  isSelfChat,
                  isVoiceMessage: true,
                  reply: async (replyText) => {
                    await this.sendMessage(cleanRemoteJid, replyText);
                  },
                  replyAudio: async (mp3Buffer) => {
                    await this.sendAudio(cleanRemoteJid, mp3Buffer);
                  },
                });
              } catch {
                // Ignore failed media download cleanly
              }
            })();
          }
        }
      });
    } catch (err) {
      this.state = {
        state: "error",
        accountLabel: null,
        error: err instanceof Error ? err.message : String(err),
        qrDataUrl: null,
        connectedAt: null,
      };
      throw err;
    }
  }

  async handleCloudWebhookVerify(query: {
    mode?: string;
    token?: string;
    challenge?: string;
  }): Promise<{ ok: boolean; challenge?: string }> {
    const expected = this.ctx.getSecret("verifyToken")?.trim();
    if (query.mode === "subscribe" && expected && query.token === expected && query.challenge) {
      return { ok: true, challenge: query.challenge };
    }
    return { ok: false };
  }

  async handleCloudWebhookPayload(payload: unknown): Promise<void> {
    const cfg = this.ctx.getConfig();
    if (!cfg.enabled || cfg.whatsappMode !== "cloud_api") return;

    const obj = payload as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
            messages?: Array<{
              from?: string;
              type?: string;
              text?: { body?: string };
            }>;
          };
        }>;
      }>;
    };

    for (const entry of obj.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const val = change.value;
        const contacts = val?.contacts ?? [];
        for (const msg of val?.messages ?? []) {
          if (msg.type !== "text" || !msg.from || !msg.text?.body?.trim()) continue;
          const from = msg.from;
          const contact = contacts.find((c) => c.wa_id === from);
          const peerName = contact?.profile?.name || `+${from}`;

          await this.ctx.onInbound({
            channelId: "whatsapp",
            peerId: from,
            peerName,
            replyTargetId: from,
            text: msg.text.body.trim(),
            reply: async (replyText) => {
              await this.sendMessage(from, replyText);
            },
          });
        }
      }
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.end?.();
      } catch {
        // ignore
      }
      this.sock = null;
    }
    this.state = {
      state: "disconnected",
      accountLabel: null,
      error: null,
      qrDataUrl: null,
      connectedAt: null,
    };
  }

  async resetAuth(): Promise<void> {
    await this.stop();
    fs.rmSync(this.authDir, { recursive: true, force: true });
  }

  async sendMessage(targetId: string, text: string): Promise<void> {
    const cfg = this.ctx.getConfig();

    if (cfg.whatsappMode === "cloud_api") {
      const token = this.ctx.getSecret("accessToken")?.trim();
      const phoneNumberId = cfg.whatsappPhoneNumberId.trim();
      if (!token || !phoneNumberId) {
        throw new Error("Configura Access Token y Phone Number ID de WhatsApp Cloud API.");
      }
      const recipient = targetId.replace(/[^\d]/g, "");
      if (!recipient) throw new Error("Número de destino inválido para WhatsApp Cloud API.");

      for (const chunk of splitTextChunks(text, 3900)) {
        const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: recipient,
            type: "text",
            text: { body: chunk },
          }),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`WhatsApp Cloud API error (${res.status}): ${errText.slice(0, 200)}`);
        }
      }
      return;
    }

    // Baileys personal WhatsApp Web
    if (!this.sock || this.state.state !== "connected") {
      throw new Error("WhatsApp no está conectado. Escanea el código QR primero.");
    }

    const trimmed = targetId.trim();
    const rawTarget =
      !trimmed || trimmed.toLowerCase() === "self"
        ? sockUserJid(this.sock.user?.id)
        : trimmed;
    const jid = normalizeWhatsAppJid(rawTarget);
    if (!jid) {
      throw new Error("Indica un número con prefijo (ej. 34612345678) o déjalo vacío para enviar a tu Auto-chat.");
    }

    for (const chunk of splitTextChunks(text, 3900)) {
      const sent = await this.sock.sendMessage(jid, { text: chunk });
      this.rememberSentId(sent?.key?.id);
    }
  }

  async sendAudio(targetId: string, mp3Buffer: Buffer): Promise<void> {
    if (!this.sock || this.state.state !== "connected") return;
    const trimmed = targetId.trim();
    const rawTarget =
      !trimmed || trimmed.toLowerCase() === "self"
        ? sockUserJid(this.sock.user?.id)
        : trimmed;
    const jid = normalizeWhatsAppJid(rawTarget);
    if (!jid) return;
    const sent = await this.sock.sendMessage(jid, {
      audio: mp3Buffer,
      mimetype: "audio/mpeg",
      ptt: false,
    });
    this.rememberSentId(sent?.key?.id);
  }
}

