import crypto from "node:crypto";
import type {
  AskUserFormRequest,
  AskUserPage,
  AskUserResponse,
  ServerWsMessage,
} from "@glados/shared";

interface PendingQuestionEntry {
  form: AskUserFormRequest;
  emit: (event: ServerWsMessage) => void;
  resolve: (response: AskUserResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Interactive User Input & Multi-Page Form Coordinator (`ask_user` — Phase 24).
 * Pauses an agent's turn until the user submits or cancels an inline form/wizard in the Web UI,
 * with full abort/timeout safety and pending-form rehydration across page refreshes.
 */
export class UserInputGate {
  private readonly pending = new Map<string, PendingQuestionEntry>();

  async requestInput(params: {
    sessionId: string;
    title: string;
    description?: string;
    submitLabel?: string;
    allowSkip?: boolean;
    pages: AskUserPage[];
    emit: (event: ServerWsMessage) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<AskUserResponse> {
    const requestId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    if (params.signal?.aborted) {
      return {
        requestId,
        status: "cancelled",
        answers: {},
        submittedAt: createdAt,
      };
    }

    const form: AskUserFormRequest = {
      requestId,
      sessionId: params.sessionId,
      title: params.title,
      description: params.description,
      submitLabel: params.submitLabel,
      allowSkip: params.allowSkip ?? true,
      pages: params.pages,
      createdAt,
    };

    const timeoutMs = params.timeoutMs ?? 15 * 60_000;

    return new Promise<AskUserResponse>((resolve) => {
      const cleanup = () => {
        const entry = this.pending.get(requestId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(requestId);
        }
        params.signal?.removeEventListener("abort", onAbort);
      };

      const finish = (response: AskUserResponse) => {
        cleanup();
        params.emit({
          type: "chat.question_resolved",
          sessionId: params.sessionId,
          requestId,
          response,
        });
        resolve(response);
      };

      const onAbort = () => {
        finish({
          requestId,
          status: "cancelled",
          answers: {},
          additionalContext: "Cancelado al detener la ejecución.",
          submittedAt: new Date().toISOString(),
        });
      };

      const timer = setTimeout(() => {
        finish({
          requestId,
          status: "cancelled",
          answers: {},
          additionalContext: "Tiempo de espera agotado para responder al formulario.",
          submittedAt: new Date().toISOString(),
        });
      }, timeoutMs);

      this.pending.set(requestId, {
        form,
        emit: params.emit,
        resolve: finish,
        timer,
      });

      params.signal?.addEventListener("abort", onAbort, { once: true });

      params.emit({
        type: "chat.question",
        sessionId: params.sessionId,
        form,
      });
    });
  }

  respond(
    requestId: string,
    payload: {
      status: "submitted" | "cancelled";
      answers?: Record<string, unknown>;
      otherTexts?: Record<string, string>;
      additionalContext?: string;
    }
  ): { ok: boolean; response?: AskUserResponse } {
    const entry = this.pending.get(requestId);
    if (!entry) return { ok: false };
    const response: AskUserResponse = {
      requestId,
      status: payload.status,
      answers: payload.answers ?? {},
      otherTexts: payload.otherTexts,
      additionalContext: payload.additionalContext?.trim() || undefined,
      submittedAt: new Date().toISOString(),
    };
    entry.resolve(response);
    return { ok: true, response };
  }

  listPending(sessionId?: string): AskUserFormRequest[] {
    const out: AskUserFormRequest[] = [];
    for (const entry of this.pending.values()) {
      if (!sessionId || entry.form.sessionId === sessionId) {
        out.push(entry.form);
      }
    }
    return out;
  }

  cancelSession(sessionId: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.form.sessionId === sessionId) {
        this.respond(id, { status: "cancelled" });
      }
    }
  }
}

