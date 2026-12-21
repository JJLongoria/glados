import fs from "node:fs";
import path from "node:path";
import type {
  FileCheckpoint,
  ForkFileMode,
  ForkResult,
  RewindFileAction,
  RewindMode,
  RewindPreview,
  RewindResult,
} from "@glados/shared";
import type { GladosDatabase, StoredFileCheckpoint } from "../db/database.js";

const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024; // 2 MB cap per file snapshot

/**
 * Manages lightweight per-turn file snapshots and Claude Code–style 3-mode Rewind:
 * - `conversation_and_files`: restores files to that point AND trims messages after it
 * - `conversation_only`: trims messages after that point while keeping current disk files
 * - `files_only`: restores disk files to that point while keeping the full chat history
 */
export class CheckpointManager {
  constructor(private readonly database: GladosDatabase) {}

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
    const plan = this.computeRewindPlan(sessionId, targetMessageId);
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const errors: string[] = [];
    let removedMessages = 0;

    if (mode === "conversation_and_files" || mode === "files_only") {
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

    if (mode === "conversation_and_files" || mode === "conversation_only") {
      removedMessages = this.database.truncateMessagesByIds(
        sessionId,
        plan.messagesToRemoveIds
      );
    }

    return {
      mode,
      removedMessages,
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

