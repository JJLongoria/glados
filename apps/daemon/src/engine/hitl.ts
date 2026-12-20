import crypto from "node:crypto";
import type { HitlDecision, PermissionMode, ServerWsMessage } from "@glados/shared";

interface PendingRequest {
  resolve: (decision: HitlDecision) => void;
  timer: ReturnType<typeof setTimeout>;
  sessionId: string;
  toolName: string;
}

/**
 * Interactive Human-in-the-Loop (HITL) approval coordinator.
 * Pauses mutating / shell tools until the Web UI responds via WebSocket.
 */
export class HitlGate {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly sessionApprovedTools = new Map<string, Set<string>>();

  async requestApproval(params: {
    sessionId: string;
    toolName: string;
    summary: string;
    args: unknown;
    risk: "medium" | "high";
    permissionMode: PermissionMode;
    emit: (event: ServerWsMessage) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<HitlDecision> {
    if (params.permissionMode === "auto") {
      return "allow";
    }
    if (params.permissionMode === "deny") {
      return "deny";
    }

    const allowedSet = this.sessionApprovedTools.get(params.sessionId);
    if (
      allowedSet?.has(params.toolName) ||
      (params.toolName.startsWith("desktop_") && allowedSet?.has("desktop:*"))
    ) {
      return "allow";
    }

    if (params.signal?.aborted) {
      return "deny";
    }

    const requestId = crypto.randomUUID();
    const timeoutMs = params.timeoutMs ?? 120_000;

    return new Promise<HitlDecision>((resolve) => {
      const cleanup = () => {
        const entry = this.pending.get(requestId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(requestId);
        }
        params.signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        resolve("deny");
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve("deny");
      }, timeoutMs);

      this.pending.set(requestId, {
        resolve: (decision) => {
          cleanup();
          if (decision === "allow_session") {
            let set = this.sessionApprovedTools.get(params.sessionId);
            if (!set) {
              set = new Set<string>();
              this.sessionApprovedTools.set(params.sessionId, set);
            }
            set.add(params.toolName);
            // Multi-step desktop workflows need focus -> click -> type -> hotkey without deadlocking behind the focused app
            if (params.toolName.startsWith("desktop_")) {
              set.add("desktop:*");
            }
          }
          resolve(decision);
        },
        timer,
        sessionId: params.sessionId,
        toolName: params.toolName,
      });

      params.signal?.addEventListener("abort", onAbort, { once: true });

      params.emit({
        type: "hitl.request",
        sessionId: params.sessionId,
        requestId,
        toolName: params.toolName,
        summary: params.summary,
        args: params.args,
        risk: params.risk,
      });
    });
  }

  respond(requestId: string, decision: HitlDecision): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    entry.resolve(decision);
    return true;
  }

  clearSession(sessionId: string): void {
    this.sessionApprovedTools.delete(sessionId);
    for (const [id, entry] of this.pending.entries()) {
      if (entry.sessionId === sessionId) {
        entry.resolve("deny");
        this.pending.delete(id);
      }
    }
  }
}

