import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ChatMessage,
  FileCheckpoint,
  ForkFileMode,
  ForkResult,
  PendingRewindUndo,
  RewindFileAction,
  RewindMode,
  RewindPreview,
  RewindResult,
  RewindUndoResult,
  SessionCompaction,
} from "@glados/shared";
import type { GladosDatabase, StoredFileCheckpoint } from "../db/database.js";

const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024; // 2 MB cap per file snapshot
const DEFAULT_UNDO_TTL_MS = 15 * 60 * 1000; // 15 minutes grace window to undo a Rewind

interface PreRewindFileSnapshot {
  filePath: string;
  existedBeforeRewind: boolean;
  contentBeforeRewind: string | null;
}

interface RewindUndoSnapshot {
  undoId: string;
  sessionId: string;
  mode: RewindMode;
  createdAt: string;
  expiresAt: string;
  removedMessages: ChatMessage[];
  removedCompactions: SessionCompaction[];
  removedCheckpoints: StoredFileCheckpoint[];
  preRewindFiles: PreRewindFileSnapshot[];
}

/**
 * Manages lightweight per-turn file snapshots and Claude Code–style 3-mode Rewind:
 * - `conversation_and_files`: restores files to that point AND trims messages after it
 * - `conversation_only`: trims messages after that point while keeping current disk files
 * - `files_only`: restores disk files to that point while keeping the full chat history
 *
 * Also retains an automatic grace-period Undo snapshot (default 15 minutes) right before
 * every destructive Rewind so the user can inspect the result and recover messages + disk
 * files with a single click if they rewound too far.
 */
export class CheckpointManager {
  private readonly undoSnapshots = new Map<string, RewindUndoSnapshot>();

  constructor(
    private readonly database: GladosDatabase,
    private readonly undoTtlMs: number = DEFAULT_UNDO_TTL_MS
  ) {}

  private pruneExpiredUndos(): void {
    const now = Date.now();
    for (const [id, snap] of this.undoSnapshots.entries()) {
      if (Date.parse(snap.expiresAt) <= now) {
        this.undoSnapshots.delete(id);
      }
    }
  }

  clearSessionUndo(sessionId: string): void {
    for (const [id, snap] of this.undoSnapshots.entries()) {
      if (snap.sessionId === sessionId) {
        this.undoSnapshots.delete(id);
      }
    }
  }

  getPendingUndo(sessionId: string): PendingRewindUndo | null {
    this.pruneExpiredUndos();
    let latest: RewindUndoSnapshot | null = null;
    for (const snap of this.undoSnapshots.values()) {
      if (snap.sessionId !== sessionId) continue;
      if (!latest || snap.createdAt > latest.createdAt) {
        latest = snap;
      }
    }
    if (!latest) return null;
    return {
      undoId: latest.undoId,
      sessionId: latest.sessionId,
      mode: latest.mode,
      removedMessages: latest.removedMessages.length,
      affectedFiles: latest.preRewindFiles.length,
      createdAt: latest.createdAt,
      expiresAt: latest.expiresAt,
    };
  }

  recordMutation(params: {
    sessionId: string;
    messageId: string;
    toolName: string;
    filePath: string;
    existedBefore: boolean;
    beforeContent: string | null;
    afterContent: string | null;
  }): FileCheckpoint | null {
    const beforeSize = params.beforeContent ? Buffer.byteLength(params.beforeContent, "utf8") : 0;
    const afterSize = params.afterContent ? Buffer.byteLength(params.afterContent, "utf8") : 0;
    if (beforeSize > MAX_CHECKPOINT_BYTES || afterSize > MAX_CHECKPOINT_BYTES) {
      return null;
    }

    const stored = this.database.recordFileCheckpoint({
      sessionId: params.sessionId,
      messageId: params.messageId,
      toolName: params.toolName,
      filePath: path.resolve(params.filePath),
      existedBefore: params.existedBefore,
      beforeContent: params.beforeContent,
      afterContent: params.afterContent,
    });

    const { beforeContent: _b, afterContent: _a, ...pub } = stored;
    return pub;
  }

  listSessionCheckpoints(sessionId: string): FileCheckpoint[] {
    return this.database.listFileCheckpoints(sessionId).map((cp) => {
      const { beforeContent: _b, afterContent: _a, ...pub } = cp;
      return pub;
    });
  }

  /**
   * Computes which messages and which files would be affected by rewinding to `targetMessageId`.
   * Rule (matching Claude Code):
   * - If `targetMessageId` is a USER message: reverts that user's assistant response + all subsequent turns (including files modified during that user's turn!).
   * - If `targetMessageId` is an ASSISTANT message: keeps that assistant message and its file changes, reverting all turns strictly AFTER it.
   */
  private computeRewindPlan(sessionId: string, targetMessageId: string): {
    messagesToRemove: ChatMessage[];
    messagesToRemoveIds: string[];
    checkpointsToUndo: StoredFileCheckpoint[];
    earliestCheckpointByFile: Map<string, StoredFileCheckpoint>;
  } {
    const allMessages = this.database.getMessages(sessionId);
    const targetIdx = allMessages.findIndex((m) => m.id === targetMessageId);
    if (targetIdx === -1) {
      throw new Error(`Mensaje no encontrado en la sesión: ${targetMessageId}`);
    }

    const targetMsg = allMessages[targetIdx]!;
    const messagesToRemove = allMessages.slice(targetIdx + 1);
    const messagesToRemoveIds = messagesToRemove.map((m) => m.id);
    const removedSet = new Set(messagesToRemoveIds);

    // Checkpoints are anchored to the user message that triggered the turn.
    // Rewinding to a user message undoes edits made in response to THAT user message and later ones.
    // Rewinding to an assistant message undoes edits made by turns strictly after that assistant message.
    const affectedAnchorIds = new Set<string>(removedSet);
    if (targetMsg.role === "user") {
      affectedAnchorIds.add(targetMsg.id);
    }

    const allCheckpoints = this.database.listFileCheckpoints(sessionId);
    const checkpointsToUndo = allCheckpoints.filter((cp) => {
      if (affectedAnchorIds.has(cp.messageId)) return true;
      return cp.createdAt > targetMsg.createdAt;
    });

    // For each file modified after the rewind point, keep the EARLIEST checkpoint (closest to the rewind point)
    // because restoring its `beforeContent` / `existedBefore` restores the exact disk state at that point!
    const earliestCheckpointByFile = new Map<string, StoredFileCheckpoint>();
    for (const cp of checkpointsToUndo) {
      const normPath = path.resolve(cp.filePath);
      if (!earliestCheckpointByFile.has(normPath)) {
        earliestCheckpointByFile.set(normPath, cp);
      }
    }

    return {
      messagesToRemove,
      messagesToRemoveIds,
      checkpointsToUndo,
      earliestCheckpointByFile,
    };
  }

  previewRewind(sessionId: string, targetMessageId: string): RewindPreview {
    const plan = this.computeRewindPlan(sessionId, targetMessageId);
    const filesAffected: RewindFileAction[] = [];

    for (const [filePath, cp] of plan.earliestCheckpointByFile.entries()) {
      filesAffected.push({
        filePath,
        action: cp.existedBefore ? "restore" : "delete",
      });
    }

    return {
      sessionId,
      targetMessageId,
      messagesToRemove: plan.messagesToRemoveIds.length,
      filesAffected,
    };
  }

  executeRewind(sessionId: string, targetMessageId: string, mode: RewindMode): RewindResult {
    this.pruneExpiredUndos();
    const plan = this.computeRewindPlan(sessionId, targetMessageId);
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const errors: string[] = [];
    let removedMessages = 0;

    const touchesFiles = mode === "conversation_and_files" || mode === "files_only";
    const touchesMessages = mode === "conversation_and_files" || mode === "conversation_only";

    // Capture full pre-rewind state right before mutating disk or SQLite so the user can Undo cleanly
    const preRewindFiles: PreRewindFileSnapshot[] = [];
    if (touchesFiles) {
      for (const filePath of plan.earliestCheckpointByFile.keys()) {
        try {
          if (fs.existsSync(filePath)) {
            const buf = fs.readFileSync(filePath);
            if (buf.length <= MAX_CHECKPOINT_BYTES) {
              preRewindFiles.push({
                filePath,
                existedBeforeRewind: true,
                contentBeforeRewind: buf.toString("utf8"),
              });
            }
          } else {
            preRewindFiles.push({
              filePath,
              existedBeforeRewind: false,
              contentBeforeRewind: null,
            });
          }
        } catch {
          // If unreadable before rewind, skip file snapshot (rewind error will also be captured below)
        }
      }
    }

    const removedSet = new Set(plan.messagesToRemoveIds);
    const removedMessagesSnapshot = touchesMessages ? plan.messagesToRemove : [];
    const removedCompactionsSnapshot = touchesMessages
      ? this.database.listCompactions(sessionId).filter((c) => removedSet.has(c.cutoffMessageId))
      : [];
    const removedCheckpointsSnapshot = touchesFiles ? plan.checkpointsToUndo : [];

    if (touchesFiles) {
      for (const [filePath, cp] of plan.earliestCheckpointByFile.entries()) {
        try {
          if (cp.existedBefore) {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, cp.beforeContent ?? "", "utf8");
            restoredFiles.push(filePath);
          } else {
            if (fs.existsSync(filePath)) {
              fs.unlinkSync(filePath);
            }
            deletedFiles.push(filePath);
          }
        } catch (err) {
          errors.push(
            `${filePath}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      this.database.deleteFileCheckpointsByIds(plan.checkpointsToUndo.map((c) => c.id));
    }

    if (touchesMessages) {
      removedMessages = this.database.truncateMessagesByIds(
        sessionId,
        plan.messagesToRemoveIds
      );
    }

    let undoId: string | null = null;
    let undoExpiresAt: string | null = null;
    const anythingChanged =
      removedMessages > 0 ||
      restoredFiles.length > 0 ||
      deletedFiles.length > 0 ||
      removedCheckpointsSnapshot.length > 0;

    if (anythingChanged) {
      undoId = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      undoExpiresAt = new Date(Date.now() + this.undoTtlMs).toISOString();
      this.undoSnapshots.set(undoId, {
        undoId,
        sessionId,
        mode,
        createdAt,
        expiresAt: undoExpiresAt,
        removedMessages: removedMessagesSnapshot,
        removedCompactions: removedCompactionsSnapshot,
        removedCheckpoints: removedCheckpointsSnapshot,
        preRewindFiles,
      });
    }

    return {
      mode,
      removedMessages,
      restoredFiles,
      deletedFiles,
      errors,
      undoId,
      undoExpiresAt,
    };
  }

  /**
   * Reverses a recent Rewind within its grace window, restoring removed messages,
   * compactions, file checkpoints, and exact pre-rewind disk contents.
   */
  undoRewind(sessionId: string, undoId: string): RewindUndoResult {
    this.pruneExpiredUndos();
    const snap = this.undoSnapshots.get(undoId);
    if (!snap || snap.sessionId !== sessionId) {
      throw new Error(
        "El periodo para deshacer este Rewind ha expirado o ya fue utilizado."
      );
    }

    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const errors: string[] = [];

    for (const fileSnap of snap.preRewindFiles) {
      try {
        if (fileSnap.existedBeforeRewind) {
          fs.mkdirSync(path.dirname(fileSnap.filePath), { recursive: true });
          fs.writeFileSync(fileSnap.filePath, fileSnap.contentBeforeRewind ?? "", "utf8");
          restoredFiles.push(fileSnap.filePath);
        } else {
          if (fs.existsSync(fileSnap.filePath)) {
            fs.unlinkSync(fileSnap.filePath);
          }
          deletedFiles.push(fileSnap.filePath);
        }
      } catch (err) {
        errors.push(
          `${fileSnap.filePath}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (snap.removedCheckpoints.length > 0) {
      this.database.restoreFileCheckpoints(snap.removedCheckpoints);
    }

    const restoredMessages =
      snap.removedMessages.length > 0 || snap.removedCompactions.length > 0
        ? this.database.restoreTruncatedMessages(
            sessionId,
            snap.removedMessages,
            snap.removedCompactions
          )
        : 0;

    this.undoSnapshots.delete(undoId);

    return {
      mode: snap.mode,
      restoredMessages,
      restoredFiles,
      deletedFiles,
      errors,
    };
  }

  /**
   * Claude Code–style Chat Fork: creates a parallel branch session starting from `targetMessageId`,
   * letting the user choose whether to keep current disk files (`keep_files`) or restore disk
   * files to the exact checkpoint at that message (`restore_files`).
   */
  forkSession(
    sourceSessionId: string,
    targetMessageId: string,
    fileMode: ForkFileMode,
    customTitle?: string
  ): ForkResult {
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const errors: string[] = [];

    if (fileMode === "restore_files") {
      const plan = this.computeRewindPlan(sourceSessionId, targetMessageId);
      for (const [filePath, cp] of plan.earliestCheckpointByFile.entries()) {
        try {
          if (cp.existedBefore) {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, cp.beforeContent ?? "", "utf8");
            restoredFiles.push(filePath);
          } else {
            if (fs.existsSync(filePath)) {
              fs.unlinkSync(filePath);
            }
            deletedFiles.push(filePath);
          }
        } catch (err) {
          errors.push(`${filePath}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    const forked = this.database.forkSession(sourceSessionId, targetMessageId, customTitle);
    return {
      session: forked.session,
      fileMode,
      copiedMessages: forked.copiedMessages,
      copiedArtifacts: forked.copiedArtifacts,
      restoredFiles,
      deletedFiles,
      errors,
    };
  }
}

