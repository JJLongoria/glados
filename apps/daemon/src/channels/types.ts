import type { ChannelConfig, ChannelConnectionState, ChannelId } from "@glados/shared";

export interface InboundChannelMessage {
  channelId: ChannelId;
  peerId: string;
  peerName: string;
  replyTargetId: string;
  text: string;
  isSelfChat?: boolean;
  isVoiceMessage?: boolean;
  reply: (text: string) => Promise<void>;
  replyAudio?: (mp3Buffer: Buffer, caption?: string) => Promise<void>;
}

export interface ChannelRuntimeSnapshot {
  state: ChannelConnectionState;
  accountLabel: string | null;
  error: string | null;
  qrDataUrl: string | null;
  qrKind?: "whatsapp_link" | "telegram_botfather" | "telegram_pair" | null;
  pairingUrl?: string | null;
  connectedAt: string | null;
}

export interface ChannelAdapterContext {
  getConfig: () => ChannelConfig;
  getSecret: (key: string) => string | undefined;
  onInbound: (msg: InboundChannelMessage) => Promise<void>;
  transcribeAudio?: (bytes: Uint8Array, mimeType?: string) => Promise<string>;
  onPairingAuthorized?: (peerId: string, peerName: string, replyTargetId: string) => Promise<void>;
  onStateChange?: () => void;
}

export interface ChannelAdapter {
  readonly id: ChannelId;
  readonly webhookPath: string | null;
  getSnapshot(): ChannelRuntimeSnapshot;
  start(): Promise<void>;
  stop(): Promise<void>;
  sendMessage(targetId: string, text: string): Promise<void>;
  sendAudio?(targetId: string, mp3Buffer: Buffer): Promise<void>;
  resetAuth?(): Promise<void>;
}

/**
 * Splits long replies cleanly on newline / space boundaries for platform message limits.
 */
export function splitTextChunks(text: string, maxLen: number): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const chunks: string[] = [];
  let remaining = cleaned;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf("\n", maxLen);
    if (splitAt < maxLen * 0.4) {
      splitAt = remaining.lastIndexOf(" ", maxLen);
    }
    if (splitAt < maxLen * 0.3) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

