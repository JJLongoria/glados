import crypto from "node:crypto";
import QRCode from "qrcode";
import {
  splitTextChunks,
  type ChannelAdapter,
  type ChannelAdapterContext,
  type ChannelRuntimeSnapshot,
} from "./types.js";

const BOTFATHER_URL = "https://t.me/BotFather";

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    caption?: string;
    voice?: {
      file_id: string;
      mime_type?: string;
      duration?: number;
    };
    audio?: {
      file_id: string;
      mime_type?: string;
      duration?: number;
    };
    from?: {
      id: number;
      is_bot?: boolean;
      first_name?: string;
      last_name?: string;
      username?: string;
    };
    chat: {
      id: number;
      type: string;
      title?: string;
      username?: string;
      first_name?: string;
    };
  };
}

/**
 * Telegram Bot API long-polling adapter (zero extra dependencies, works behind NAT/firewalls).
 */
export class TelegramChannelAdapter implements ChannelAdapter {
  readonly id = "telegram" as const;
  readonly webhookPath = null;

  private state: ChannelRuntimeSnapshot = {
    state: "disconnected",
    accountLabel: null,
    error: null,
    qrDataUrl: null,
    qrKind: "telegram_botfather",
    pairingUrl: BOTFATHER_URL,
    connectedAt: null,
  };

  private abortController: AbortController | null = null;
  private pollingLoop: Promise<void> | null = null;
  private offset = 0;
  private activePairingCode: string | null = null;
  private botFatherQrCache: string | null = null;

  constructor(private readonly ctx: ChannelAdapterContext) {
    void QRCode.toDataURL(BOTFATHER_URL, { width: 240, margin: 1 })
      .then((dataUrl) => {
        this.botFatherQrCache = dataUrl;
        if (this.state.state === "disconnected" && !this.state.qrDataUrl) {
          this.state.qrDataUrl = dataUrl;
          this.state.qrKind = "telegram_botfather";
          this.state.pairingUrl = BOTFATHER_URL;
        }
      })
      .catch(() => {});
  }

  getSnapshot(): ChannelRuntimeSnapshot {
    return { ...this.state };
  }

  private getToken(): string {
    const raw = this.ctx.getSecret("botToken")?.trim() ?? "";
    if (!raw) {
      throw new Error("Falta el Bot Token de Telegram (consíguelo en @BotFather).");
    }
    // Extract standard Telegram token even if user pasted extra @BotFather text, quotes, or leading "bot"
    const match = raw.match(/(?:^|[^0-9A-Za-z])(?:bot)?(\d{6,15}:[A-Za-z0-9_-]{20,})/);
    if (match?.[1]) {
      return match[1];
    }
    throw new Error(
      'Formato de Bot Token no válido. Copia solo el token que entrega @BotFather (formato "123456789:AAH...").'
    );
  }

  private async apiCall<T>(token: string, method: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
    };
    if (!res.ok || !json.ok) {
      if (res.status === 404 || json.description === "Not Found") {
        throw new Error(
          'Telegram devolvió "Not Found": el Bot Token es incorrecto o está incompleto. Pega el token completo de @BotFather (formato "123456789:AAH...") y pulsa Guardar y conectar.'
        );
      }
      if (res.status === 401) {
        throw new Error(
          "Telegram rechazó el Bot Token (401 Unauthorized). Comprueba que no se haya revocado en @BotFather."
        );
      }
      throw new Error(json.description || `Telegram API error (${res.status})`);
    }
    return json.result as T;
  }

  async start(): Promise<void> {
    await this.stop();
    const token = this.getToken();

    this.state = {
      state: "connecting",
      accountLabel: null,
      error: null,
      qrDataUrl: null,
      connectedAt: null,
    };

    try {
      const me = await this.apiCall<{ id: number; username?: string; first_name?: string }>(
        token,
        "getMe",
        undefined,
        AbortSignal.timeout(10_000)
      );

      let pairQr: string | null = null;
      let pairUrl: string | null = null;
      if (me.username) {
        this.activePairingCode = `pair_${crypto.randomBytes(6).toString("hex")}`;
        pairUrl = `https://t.me/${me.username}?start=${this.activePairingCode}`;
        pairQr = await QRCode.toDataURL(pairUrl, { width: 260, margin: 1 }).catch(() => null);
      }

      this.state = {
        state: "connected",
        accountLabel: me.username ? `@${me.username}` : me.first_name ?? `Bot ${me.id}`,
        error: null,
        qrDataUrl: pairQr,
        qrKind: pairQr ? "telegram_pair" : null,
        pairingUrl: pairUrl,
        connectedAt: new Date().toISOString(),
      };

      const ac = new AbortController();
      this.abortController = ac;
      this.pollingLoop = this.runPolling(token, ac.signal);
    } catch (err) {
      this.state = {
        state: "error",
        accountLabel: null,
        error: err instanceof Error ? err.message : String(err),
        qrDataUrl: this.botFatherQrCache,
        qrKind: this.botFatherQrCache ? "telegram_botfather" : null,
        pairingUrl: BOTFATHER_URL,
        connectedAt: null,
      };
      throw err;
    }
  }

  private async runPolling(token: string, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const updates = await this.apiCall<TelegramUpdate[]>(
          token,
          "getUpdates",
          {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ["message"],
          },
          signal
        );

        for (const upd of updates) {
          this.offset = Math.max(this.offset, upd.update_id + 1);
          const msg = upd.message;
          if (!msg || msg.from?.is_bot) continue;

          const chatId = String(msg.chat.id);
          const peerName =
            msg.from?.username
              ? `@${msg.from.username}`
              : [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") ||
                msg.chat.title ||
                chatId;

          let text = (msg.text ?? msg.caption ?? "").trim();
          let isVoiceMessage = false;

          // Transcribe incoming voice notes locally with Whisper
          const audioAttachment = msg.voice ?? msg.audio;
          if (!text && audioAttachment?.file_id && this.ctx.transcribeAudio) {
            void this.apiCall(token, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(
              () => {}
            );
            try {
              const fileInfo = await this.apiCall<{ file_path?: string }>(token, "getFile", {
                file_id: audioAttachment.file_id,
              });
              if (fileInfo.file_path) {
                const fileRes = await fetch(
                  `https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`,
                  { signal: AbortSignal.timeout(20_000) }
                );
                if (fileRes.ok) {
                  const audioBytes = new Uint8Array(await fileRes.arrayBuffer());
                  const transcript = await this.ctx.transcribeAudio(
                    audioBytes,
                    audioAttachment.mime_type || "audio/ogg"
                  );
                  if (transcript.trim()) {
                    text = transcript.trim();
                    isVoiceMessage = true;
                  }
                }
              }
            } catch {
              // Ignore failed voice note download/decode cleanly
            }
          }

          if (!text) continue;

          // Handle one-click QR deep-link auto-pairing: /start pair_<secret>
          if (this.activePairingCode) {
            const startMatch = text.match(/^\/start(?:@\S+)?\s+(\S+)$/i);
            if (startMatch?.[1] === this.activePairingCode) {
              this.activePairingCode = null;
              await this.ctx.onPairingAuthorized?.(chatId, peerName, chatId);
              // Rotate a fresh pairing code in case user wants to link another chat later
              const botHandle = this.state.accountLabel?.replace(/^@/, "");
              if (botHandle) {
                this.activePairingCode = `pair_${crypto.randomBytes(6).toString("hex")}`;
                const nextUrl = `https://t.me/${botHandle}?start=${this.activePairingCode}`;
                this.state.pairingUrl = nextUrl;
                this.state.qrDataUrl = await QRCode.toDataURL(nextUrl, { width: 260, margin: 1 }).catch(
                  () => null
                );
              }
              await this.sendMessage(
                chatId,
                `✅ ¡Vinculación completada, ${peerName}!\nTu Chat ID (${chatId}) ya está autorizado en GLaDOS y fijado para avisos de rutinas. Ya puedes hablar conmigo directamente por aquí.`
              );
              continue;
            }
          }

          void this.apiCall(token, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(
            () => {}
          );

          await this.ctx.onInbound({
            channelId: "telegram",
            peerId: chatId,
            peerName,
            replyTargetId: chatId,
            text,
            isVoiceMessage,
            reply: async (replyText) => {
              await this.sendMessage(chatId, replyText);
            },
            replyAudio: async (mp3Buffer) => {
              await this.sendAudio(chatId, mp3Buffer);
            },
          });
        }
      } catch (err) {
        if (signal.aborted) break;
        this.state.error = err instanceof Error ? err.message : String(err);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  async stop(): Promise<void> {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.pollingLoop = null;
    this.activePairingCode = null;
    this.state = {
      state: "disconnected",
      accountLabel: null,
      error: null,
      qrDataUrl: this.botFatherQrCache,
      qrKind: this.botFatherQrCache ? "telegram_botfather" : null,
      pairingUrl: BOTFATHER_URL,
      connectedAt: null,
    };
  }

  async sendMessage(targetId: string, text: string): Promise<void> {
    const token = this.getToken();
    const chatId = targetId.trim();
    if (!chatId) {
      throw new Error("Falta el Chat ID de destino para Telegram.");
    }
    const chunks = splitTextChunks(text, 4000);
    for (const chunk of chunks) {
      await this.apiCall(token, "sendMessage", {
        chat_id: chatId,
        text: chunk,
      });
    }
  }

  async sendAudio(targetId: string, mp3Buffer: Buffer): Promise<void> {
    const token = this.getToken();
    const chatId = targetId.trim();
    if (!chatId) return;

    const form = new FormData();
    form.append("chat_id", chatId);
    form.append("title", "GLaDOS");
    form.append("performer", "Aperture Science");
    form.append(
      "audio",
      new Blob([new Uint8Array(mp3Buffer)], { type: "audio/mpeg" }),
      "glados-reply.mp3"
    );

    const res = await fetch(`https://api.telegram.org/bot${token}/sendAudio`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Telegram sendAudio failed (${res.status}): ${errText.slice(0, 180)}`);
    }
  }
}

