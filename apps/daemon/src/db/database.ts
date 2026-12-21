import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  Artifact,
  ArtifactAuthor,
  ArtifactType,
  ArtifactVersion,
  ChatMessage,
  ChatMessageBlock,
  ChatSession,
  CompactionTrigger,
  CronJob,
  CronRun,
  CronScheduleType,
  FileCheckpoint,
  GlobalSearchChatHit,
  SessionCompaction,
  SubagentActivity,
  ToolCallRecord,
} from "@glados/shared";

interface ArtifactRow {
  id: string;
  session_id: string;
  project_id: string | null;
  title: string;
  type: ArtifactType;
  language: string | null;
  content: string;
  version: number;
  last_edited_by: ArtifactAuthor | null;
  created_at: string;
  updated_at: string;
}

interface ArtifactVersionRow {
  id: string;
  artifact_id: string;
  version: number;
  title: string;
  content: string;
  language: string | null;
  summary: string | null;
  author: ArtifactAuthor | null;
  created_at: string;
}

interface FileCheckpointRow {
  id: string;
  session_id: string;
  message_id: string;
  tool_name: string;
  file_path: string;
  existed_before: number;
  before_content: string | null;
  after_content: string | null;
  created_at: string;
}

export interface StoredFileCheckpoint extends FileCheckpoint {
  beforeContent: string | null;
  afterContent: string | null;
}

interface CompactionRow {
  id: string;
  session_id: string;
  cutoff_message_id: string;
  summary: string;
  focus: string | null;
  transcript_path: string;
  tokens_before: number;
  tokens_after: number;
  compacted_count: number;
  trigger: CompactionTrigger;
  model_used: string;
  created_at: string;
}

interface CronJobRow {
  id: string;
  name: string;
  prompt: string;
  schedule_type: CronScheduleType;
  cron_expr: string | null;
  run_at: string | null;
  enabled: number;
  agent_name: string;
  model_override: string | null;
  allow_mutations: number;
  speak_result: number;
  open_hud: number;
  append_to_daily: number;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: "ok" | "error" | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface CronRunRow {
  id: string;
  job_id: string;
  job_name: string;
  session_id: string | null;
  status: "ok" | "error";
  output: string;
  error: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
}

interface SessionRow {
  id: string;
  title: string;
  agent_name: string;
  model_override: string | null;
  project_id: string | null;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  agent_name: string | null;
  model: string | null;
  tool_calls_json: string | null;
  subagents_json: string | null;
  blocks_json: string | null;
  created_at: string;
}

/**
 * Local SQLite database backed by Node's built-in `node:sqlite` with FTS5.
 * Stores chat sessions, messages (FTS5-indexed), and Obsidian vault search/backlinks index.
 */
export class GladosDatabase {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT 'glados',
        model_override TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        agent_name TEXT,
        model TEXT,
        tool_calls_json TEXT,
        subagents_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_session_created
        ON messages(session_id, created_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        message_id UNINDEXED,
        session_id UNINDEXED,
        content
      );

      CREATE TABLE IF NOT EXISTS vault_notes (
        path TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        frontmatter_json TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        size INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(
        path UNINDEXED,
        title,
        tags,
        content
      );

      CREATE TABLE IF NOT EXISTS vault_links (
        source_path TEXT NOT NULL,
        target_key TEXT NOT NULL,
        PRIMARY KEY (source_path, target_key)
      );

      CREATE INDEX IF NOT EXISTS idx_vault_links_target
        ON vault_links(target_key);

      CREATE TABLE IF NOT EXISTS cron_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        schedule_type TEXT NOT NULL,
        cron_expr TEXT,
        run_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        agent_name TEXT NOT NULL DEFAULT 'glados',
        model_override TEXT,
        allow_mutations INTEGER NOT NULL DEFAULT 0,
        speak_result INTEGER NOT NULL DEFAULT 0,
        open_hud INTEGER NOT NULL DEFAULT 0,
        append_to_daily INTEGER NOT NULL DEFAULT 0,
        last_run_at TEXT,
        next_run_at TEXT,
        last_status TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cron_runs (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES cron_jobs(id) ON DELETE CASCADE,
        job_name TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL,
        output TEXT NOT NULL,
        error TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_cron_runs_job_started
        ON cron_runs(job_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS session_compactions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        cutoff_message_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        focus TEXT,
        transcript_path TEXT NOT NULL,
        tokens_before INTEGER NOT NULL,
        tokens_after INTEGER NOT NULL,
        compacted_count INTEGER NOT NULL,
        trigger TEXT NOT NULL,
        model_used TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_session_compactions_session_created
        ON session_compactions(session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS file_checkpoints (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        existed_before INTEGER NOT NULL,
        before_content TEXT,
        after_content TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_file_checkpoints_session_created
        ON file_checkpoints(session_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT,
        title TEXT NOT NULL,
        type TEXT NOT NULL,
        language TEXT,
        content TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_artifacts_session_updated
        ON artifacts(session_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS artifact_versions (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        language TEXT,
        summary TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_artifact_versions_artifact_ver
        ON artifact_versions(artifact_id, version DESC);
    `);

    // Idempotent column migrations for existing SQLite databases
    const cols = this.db
      .prepare(`PRAGMA table_info(sessions)`)
      .all() as unknown as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "project_id")) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN project_id TEXT;`);
    }

    const msgCols = this.db
      .prepare(`PRAGMA table_info(messages)`)
      .all() as unknown as Array<{ name: string }>;
    if (!msgCols.some((c) => c.name === "blocks_json")) {
      this.db.exec(`ALTER TABLE messages ADD COLUMN blocks_json TEXT;`);
    }

    const artCols = this.db
      .prepare(`PRAGMA table_info(artifacts)`)
      .all() as unknown as Array<{ name: string }>;
    if (!artCols.some((c) => c.name === "last_edited_by")) {
      this.db.exec(`ALTER TABLE artifacts ADD COLUMN last_edited_by TEXT NOT NULL DEFAULT 'assistant';`);
    }

    const artVerCols = this.db
      .prepare(`PRAGMA table_info(artifact_versions)`)
      .all() as unknown as Array<{ name: string }>;
    if (!artVerCols.some((c) => c.name === "author")) {
      this.db.exec(`ALTER TABLE artifact_versions ADD COLUMN author TEXT NOT NULL DEFAULT 'assistant';`);
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  // ==========================================================================
  // Sessions
  // ==========================================================================

  createSession(params?: {
    title?: string;
    agentName?: string;
    modelOverride?: string;
    projectId?: string | null;
  }): ChatSession {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const title = params?.title?.trim() || "Nueva prueba";
    const agentName = params?.agentName || "glados";
    const modelOverride = params?.modelOverride ?? null;
    const projectId = params?.projectId ?? null;

    this.db
      .prepare(
        `INSERT INTO sessions (id, title, agent_name, model_override, project_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, title, agentName, modelOverride, projectId, now, now);

    return {
      id,
      title,
      agentName,
      modelOverride: modelOverride ?? undefined,
      projectId,
      createdAt: now,
      updatedAt: now,
    };
  }

  listSessions(): ChatSession[] {
    const rows = this.db
      .prepare(`SELECT * FROM sessions ORDER BY updated_at DESC`)
      .all() as unknown as SessionRow[];
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      agentName: row.agent_name,
      modelOverride: row.model_override ?? undefined,
      projectId: row.project_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  getSession(id: string): ChatSession | undefined {
    const row = this.db
      .prepare(`SELECT * FROM sessions WHERE id = ?`)
      .get(id) as unknown as SessionRow | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      title: row.title,
      agentName: row.agent_name,
      modelOverride: row.model_override ?? undefined,
      projectId: row.project_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  updateSession(
    id: string,
    patch: {
      title?: string;
      agentName?: string;
      modelOverride?: string | null;
      projectId?: string | null;
    }
  ): ChatSession | undefined {
    const existing = this.getSession(id);
    if (!existing) return undefined;
    const now = new Date().toISOString();
    const title = patch.title ?? existing.title;
    const agentName = patch.agentName ?? existing.agentName;
    const modelOverride =
      patch.modelOverride === undefined
        ? existing.modelOverride ?? null
        : patch.modelOverride;
    const projectId =
      patch.projectId === undefined ? existing.projectId ?? null : patch.projectId;

    this.db
      .prepare(
        `UPDATE sessions SET title = ?, agent_name = ?, model_override = ?, project_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(title, agentName, modelOverride, projectId, now, id);

    return this.getSession(id);
  }

  deleteSession(id: string): void {
    this.db.prepare(`DELETE FROM messages_fts WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  // ==========================================================================
  // Messages
  // ==========================================================================

  appendMessage(input: {
    sessionId: string;
    role: "user" | "assistant" | "system";
    content: string;
    agentName?: string;
    model?: string;
    toolCalls?: ToolCallRecord[];
    subagents?: SubagentActivity[];
    blocks?: ChatMessageBlock[];
  }): ChatMessage {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const toolCallsJson =
      input.toolCalls && input.toolCalls.length > 0 ? JSON.stringify(input.toolCalls) : null;
    const subagentsJson =
      input.subagents && input.subagents.length > 0 ? JSON.stringify(input.subagents) : null;
    const blocksJson =
      input.blocks && input.blocks.length > 0 ? JSON.stringify(input.blocks) : null;

    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, agent_name, model, tool_calls_json, subagents_json, blocks_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.role,
        input.content,
        input.agentName ?? null,
        input.model ?? null,
        toolCallsJson,
        subagentsJson,
        blocksJson,
        now
      );

    this.db
      .prepare(`INSERT INTO messages_fts (message_id, session_id, content) VALUES (?, ?, ?)`)
      .run(id, input.sessionId, input.content);

    this.db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(now, input.sessionId);

    return {
      id,
      sessionId: input.sessionId,
      role: input.role,
      content: input.content,
      agentName: input.agentName,
      model: input.model,
      toolCalls: input.toolCalls,
      subagents: input.subagents,
      blocks: input.blocks,
      createdAt: now,
    };
  }

  getMessages(sessionId: string): ChatMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as unknown as MessageRow[];

    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      role: row.role,
      content: row.content,
      agentName: row.agent_name ?? undefined,
      model: row.model ?? undefined,
      toolCalls: row.tool_calls_json
        ? (JSON.parse(row.tool_calls_json) as ToolCallRecord[])
        : undefined,
      subagents: row.subagents_json
        ? (JSON.parse(row.subagents_json) as SubagentActivity[])
        : undefined,
      blocks: row.blocks_json
        ? (JSON.parse(row.blocks_json) as ChatMessageBlock[])
        : undefined,
      createdAt: row.created_at,
    }));
  }

  searchMessages(query: string, limit = 10): Array<{ sessionId: string; snippet: string }> {
    const sanitized = sanitizeFtsQuery(query);
    if (!sanitized) return [];
    const rows = this.db
      .prepare(
        `SELECT session_id, snippet(messages_fts, 2, '[', ']', '...', 18) AS snippet
         FROM messages_fts
         WHERE messages_fts MATCH ?
         ORDER BY bm25(messages_fts)
         LIMIT ?`
      )
      .all(sanitized, limit) as unknown as Array<{ session_id: string; snippet: string }>;

    return rows.map((r) => ({ sessionId: r.session_id, snippet: r.snippet }));
  }

  searchMessagesDetailed(query: string, limit = 10): GlobalSearchChatHit[] {
    const sanitized = sanitizeFtsQuery(query);
    if (!sanitized) return [];
    const rows = this.db
      .prepare(
        `SELECT
           m.id AS message_id,
           m.session_id AS session_id,
           s.title AS session_title,
           m.role AS role,
           snippet(messages_fts, 2, '[', ']', '...', 18) AS snippet,
           m.created_at AS created_at
         FROM messages_fts
         JOIN messages m ON m.id = messages_fts.message_id
         JOIN sessions s ON s.id = m.session_id
         WHERE messages_fts MATCH ?
         ORDER BY bm25(messages_fts), m.created_at DESC
         LIMIT ?`
      )
      .all(sanitized, limit) as unknown as Array<{
      message_id: string;
      session_id: string;
      session_title: string;
      role: "user" | "assistant" | "system";
      snippet: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      messageId: r.message_id,
      sessionId: r.session_id,
      sessionTitle: r.session_title,
      role: r.role,
      snippet: r.snippet,
      createdAt: r.created_at,
    }));
  }

  getStats(): { sessionsCount: number; messagesCount: number } {
    const sRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM sessions`).get() as unknown as {
      cnt: number;
    };
    const mRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM messages`).get() as unknown as {
      cnt: number;
    };
    return {
      sessionsCount: Number(sRow?.cnt ?? 0),
      messagesCount: Number(mRow?.cnt ?? 0),
    };
  }

  countMessagesSince(sinceIso?: string | null): { sessionsCount: number; messagesCount: number } {
    const row = sinceIso
      ? (this.db
          .prepare(
            `SELECT COUNT(*) AS msg_cnt, COUNT(DISTINCT m.session_id) AS sess_cnt
             FROM messages m
             JOIN sessions s ON s.id = m.session_id
             WHERE m.role IN ('user', 'assistant')
               AND m.created_at > ?
               AND s.title NOT LIKE '[Memoria]%'`
          )
          .get(sinceIso) as unknown as { msg_cnt: number; sess_cnt: number })
      : (this.db
          .prepare(
            `SELECT COUNT(*) AS msg_cnt, COUNT(DISTINCT m.session_id) AS sess_cnt
             FROM messages m
             JOIN sessions s ON s.id = m.session_id
             WHERE m.role IN ('user', 'assistant')
               AND s.title NOT LIKE '[Memoria]%'`
          )
          .get() as unknown as { msg_cnt: number; sess_cnt: number });

    return {
      messagesCount: Number(row?.msg_cnt ?? 0),
      sessionsCount: Number(row?.sess_cnt ?? 0),
    };
  }

  getRecentConversationsForConsolidation(options?: {
    sinceIso?: string | null;
    maxSessions?: number;
    maxMessagesPerSession?: number;
  }): Array<{
    sessionId: string;
    title: string;
    updatedAt: string;
    messages: Array<{ role: "user" | "assistant"; content: string; createdAt: string }>;
  }> {
    const sinceIso = options?.sinceIso ?? null;
    const maxSessions = options?.maxSessions ?? 12;
    const maxPerSession = options?.maxMessagesPerSession ?? 24;

    const sessionRows = sinceIso
      ? (this.db
          .prepare(
            `SELECT DISTINCT s.id, s.title, s.updated_at
             FROM sessions s
             JOIN messages m ON m.session_id = s.id
             WHERE m.role IN ('user', 'assistant')
               AND m.created_at > ?
               AND s.title NOT LIKE '[Memoria]%'
             ORDER BY s.updated_at DESC
             LIMIT ?`
          )
          .all(sinceIso, maxSessions) as unknown as Array<{
          id: string;
          title: string;
          updated_at: string;
        }>)
      : (this.db
          .prepare(
            `SELECT DISTINCT s.id, s.title, s.updated_at
             FROM sessions s
             JOIN messages m ON m.session_id = s.id
             WHERE m.role IN ('user', 'assistant')
               AND s.title NOT LIKE '[Memoria]%'
             ORDER BY s.updated_at DESC
             LIMIT ?`
          )
          .all(maxSessions) as unknown as Array<{
          id: string;
          title: string;
          updated_at: string;
        }>);

    const result: Array<{
      sessionId: string;
      title: string;
      updatedAt: string;
      messages: Array<{ role: "user" | "assistant"; content: string; createdAt: string }>;
    }> = [];

    for (const s of sessionRows) {
      const msgRows = sinceIso
        ? (this.db
            .prepare(
              `SELECT role, content, created_at
               FROM messages
               WHERE session_id = ? AND role IN ('user', 'assistant') AND created_at > ?
               ORDER BY created_at DESC
               LIMIT ?`
            )
            .all(s.id, sinceIso, maxPerSession) as unknown as Array<{
            role: "user" | "assistant";
            content: string;
            created_at: string;
          }>)
        : (this.db
            .prepare(
              `SELECT role, content, created_at
               FROM messages
               WHERE session_id = ? AND role IN ('user', 'assistant')
               ORDER BY created_at DESC
               LIMIT ?`
            )
            .all(s.id, maxPerSession) as unknown as Array<{
            role: "user" | "assistant";
            content: string;
            created_at: string;
          }>);

      if (msgRows.length === 0) continue;
      result.push({
        sessionId: s.id,
        title: s.title,
        updatedAt: s.updated_at,
        messages: msgRows
          .reverse()
          .map((m) => ({
            role: m.role,
            content: m.content.slice(0, 1200),
            createdAt: m.created_at,
          })),
      });
    }

    return result;
  }

  // ==========================================================================
  // Cron Jobs & Runs
  // ==========================================================================

  private mapCronJobRow(row: CronJobRow): CronJob {
    return {
      id: row.id,
      name: row.name,
      prompt: row.prompt,
      scheduleType: row.schedule_type,
      cronExpr: row.cron_expr,
      runAt: row.run_at,
      enabled: row.enabled === 1,
      agentName: row.agent_name,
      modelOverride: row.model_override,
      allowMutations: row.allow_mutations === 1,
      speakResult: row.speak_result === 1,
      openHud: row.open_hud === 1,
      appendToDaily: row.append_to_daily === 1,
      lastRunAt: row.last_run_at,
      nextRunAt: row.next_run_at,
      lastStatus: row.last_status,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapCronRunRow(row: CronRunRow): CronRun {
    return {
      id: row.id,
      jobId: row.job_id,
      jobName: row.job_name,
      sessionId: row.session_id,
      status: row.status,
      output: row.output,
      error: row.error,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms,
    };
  }

  listCronJobs(): CronJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM cron_jobs ORDER BY enabled DESC, created_at DESC`)
      .all() as unknown as CronJobRow[];
    return rows.map((r) => this.mapCronJobRow(r));
  }

  getCronJob(id: string): CronJob | undefined {
    const row = this.db
      .prepare(`SELECT * FROM cron_jobs WHERE id = ?`)
      .get(id) as unknown as CronJobRow | undefined;
    return row ? this.mapCronJobRow(row) : undefined;
  }

  createCronJob(input: {
    name: string;
    prompt: string;
    scheduleType: CronScheduleType;
    cronExpr?: string | null;
    runAt?: string | null;
    enabled?: boolean;
    agentName?: string;
    modelOverride?: string | null;
    allowMutations?: boolean;
    speakResult?: boolean;
    openHud?: boolean;
    appendToDaily?: boolean;
    nextRunAt?: string | null;
  }): CronJob {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO cron_jobs (
          id, name, prompt, schedule_type, cron_expr, run_at, enabled,
          agent_name, model_override, allow_mutations, speak_result, open_hud,
          append_to_daily, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.prompt,
        input.scheduleType,
        input.cronExpr ?? null,
        input.runAt ?? null,
        input.enabled === false ? 0 : 1,
        input.agentName ?? "glados",
        input.modelOverride ?? null,
        input.allowMutations ? 1 : 0,
        input.speakResult ? 1 : 0,
        input.openHud ? 1 : 0,
        input.appendToDaily ? 1 : 0,
        input.nextRunAt ?? null,
        now,
        now
      );
    return this.getCronJob(id)!;
  }

  updateCronJob(
    id: string,
    patch: Partial<{
      name: string;
      prompt: string;
      scheduleType: CronScheduleType;
      cronExpr: string | null;
      runAt: string | null;
      enabled: boolean;
      agentName: string;
      modelOverride: string | null;
      allowMutations: boolean;
      speakResult: boolean;
      openHud: boolean;
      appendToDaily: boolean;
      lastRunAt: string | null;
      nextRunAt: string | null;
      lastStatus: "ok" | "error" | null;
      lastError: string | null;
    }>
  ): CronJob | undefined {
    const current = this.getCronJob(id);
    if (!current) return undefined;
    const merged: CronJob = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `UPDATE cron_jobs SET
          name = ?, prompt = ?, schedule_type = ?, cron_expr = ?, run_at = ?,
          enabled = ?, agent_name = ?, model_override = ?, allow_mutations = ?,
          speak_result = ?, open_hud = ?, append_to_daily = ?,
          last_run_at = ?, next_run_at = ?, last_status = ?, last_error = ?,
          updated_at = ?
         WHERE id = ?`
      )
      .run(
        merged.name,
        merged.prompt,
        merged.scheduleType,
        merged.cronExpr,
        merged.runAt,
        merged.enabled ? 1 : 0,
        merged.agentName,
        merged.modelOverride,
        merged.allowMutations ? 1 : 0,
        merged.speakResult ? 1 : 0,
        merged.openHud ? 1 : 0,
        merged.appendToDaily ? 1 : 0,
        merged.lastRunAt,
        merged.nextRunAt,
        merged.lastStatus,
        merged.lastError,
        merged.updatedAt,
        id
      );
    return this.getCronJob(id);
  }

  deleteCronJob(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM cron_jobs WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  recordCronRun(input: {
    jobId: string;
    jobName: string;
    sessionId?: string | null;
    status: "ok" | "error";
    output: string;
    error?: string | null;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
  }): CronRun {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO cron_runs (
          id, job_id, job_name, session_id, status, output, error,
          started_at, finished_at, duration_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.jobId,
        input.jobName,
        input.sessionId ?? null,
        input.status,
        input.output,
        input.error ?? null,
        input.startedAt,
        input.finishedAt,
        input.durationMs
      );
    // Keep at most 100 recent runs total to avoid unbounded growth
    this.db
      .prepare(
        `DELETE FROM cron_runs WHERE id NOT IN (
          SELECT id FROM cron_runs ORDER BY started_at DESC LIMIT 100
        )`
      )
      .run();
    const row = this.db
      .prepare(`SELECT * FROM cron_runs WHERE id = ?`)
      .get(id) as unknown as CronRunRow;
    return this.mapCronRunRow(row);
  }

  listCronRuns(jobId?: string, limit = 30): CronRun[] {
    const rows = jobId
      ? (this.db
          .prepare(`SELECT * FROM cron_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT ?`)
          .all(jobId, limit) as unknown as CronRunRow[])
      : (this.db
          .prepare(`SELECT * FROM cron_runs ORDER BY started_at DESC LIMIT ?`)
          .all(limit) as unknown as CronRunRow[]);
    return rows.map((r) => this.mapCronRunRow(r));
  }

  // ==========================================================================
  // Session Compactions (Phase 11 — Non-destructive context checkpoints)
  // ==========================================================================

  private mapCompactionRow(row: CompactionRow): SessionCompaction {
    return {
      id: row.id,
      sessionId: row.session_id,
      cutoffMessageId: row.cutoff_message_id,
      summary: row.summary,
      focus: row.focus,
      transcriptPath: row.transcript_path,
      tokensBefore: Number(row.tokens_before),
      tokensAfter: Number(row.tokens_after),
      compactedCount: Number(row.compacted_count),
      trigger: row.trigger,
      modelUsed: row.model_used,
      createdAt: row.created_at,
    };
  }

  recordCompaction(input: {
    sessionId: string;
    cutoffMessageId: string;
    summary: string;
    focus?: string | null;
    transcriptPath: string;
    tokensBefore: number;
    tokensAfter: number;
    compactedCount: number;
    trigger: CompactionTrigger;
    modelUsed: string;
  }): SessionCompaction {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO session_compactions (
          id, session_id, cutoff_message_id, summary, focus, transcript_path,
          tokens_before, tokens_after, compacted_count, trigger, model_used, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.cutoffMessageId,
        input.summary,
        input.focus ?? null,
        input.transcriptPath,
        input.tokensBefore,
        input.tokensAfter,
        input.compactedCount,
        input.trigger,
        input.modelUsed,
        now
      );

    const row = this.db
      .prepare(`SELECT * FROM session_compactions WHERE id = ?`)
      .get(id) as unknown as CompactionRow;
    return this.mapCompactionRow(row);
  }

  getLatestCompaction(sessionId: string): SessionCompaction | null {
    const row = this.db
      .prepare(
        `SELECT * FROM session_compactions WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(sessionId) as unknown as CompactionRow | undefined;
    return row ? this.mapCompactionRow(row) : null;
  }

  listCompactions(sessionId: string): SessionCompaction[] {
    const rows = this.db
      .prepare(`SELECT * FROM session_compactions WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as unknown as CompactionRow[];
    return rows.map((r) => this.mapCompactionRow(r));
  }

  // ==========================================================================
  // File Checkpoints & Session Truncation (Phase 12 — Claude Code Rewind)
  // ==========================================================================

  private mapCheckpointRow(row: FileCheckpointRow): StoredFileCheckpoint {
    return {
      id: row.id,
      sessionId: row.session_id,
      messageId: row.message_id,
      toolName: row.tool_name,
      filePath: row.file_path,
      existedBefore: row.existed_before === 1,
      sizeBefore: row.before_content ? Buffer.byteLength(row.before_content, "utf8") : 0,
      sizeAfter: row.after_content ? Buffer.byteLength(row.after_content, "utf8") : 0,
      beforeContent: row.before_content,
      afterContent: row.after_content,
      createdAt: row.created_at,
    };
  }

  recordFileCheckpoint(input: {
    sessionId: string;
    messageId: string;
    toolName: string;
    filePath: string;
    existedBefore: boolean;
    beforeContent: string | null;
    afterContent: string | null;
  }): StoredFileCheckpoint {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO file_checkpoints (
          id, session_id, message_id, tool_name, file_path, existed_before,
          before_content, after_content, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.messageId,
        input.toolName,
        input.filePath,
        input.existedBefore ? 1 : 0,
        input.beforeContent,
        input.afterContent,
        now
      );
    const row = this.db
      .prepare(`SELECT * FROM file_checkpoints WHERE id = ?`)
      .get(id) as unknown as FileCheckpointRow;
    return this.mapCheckpointRow(row);
  }

  listFileCheckpoints(sessionId: string): StoredFileCheckpoint[] {
    const rows = this.db
      .prepare(`SELECT * FROM file_checkpoints WHERE session_id = ? ORDER BY created_at ASC`)
      .all(sessionId) as unknown as FileCheckpointRow[];
    return rows.map((r) => this.mapCheckpointRow(r));
  }

  deleteFileCheckpointsByIds(ids: string[]): void {
    const stmt = this.db.prepare(`DELETE FROM file_checkpoints WHERE id = ?`);
    for (const id of ids) {
      stmt.run(id);
    }
  }

  truncateMessagesByIds(sessionId: string, messageIds: string[]): number {
    if (messageIds.length === 0) return 0;
    const delMsg = this.db.prepare(`DELETE FROM messages WHERE session_id = ? AND id = ?`);
    const delFts = this.db.prepare(`DELETE FROM messages_fts WHERE session_id = ? AND message_id = ?`);
    const delComp = this.db.prepare(
      `DELETE FROM session_compactions WHERE session_id = ? AND cutoff_message_id = ?`
    );
    let removed = 0;
    for (const id of messageIds) {
      const res = delMsg.run(sessionId, id);
      delFts.run(sessionId, id);
      delComp.run(sessionId, id);
      removed += Number(res.changes);
    }
    this.db
      .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), sessionId);
    return removed;
  }

  // ==========================================================================
  // Versioned Artifacts / Live Canvas (Phase 13)
  // ==========================================================================

  private mapArtifactRow(row: ArtifactRow): Artifact {
    return {
      id: row.id,
      sessionId: row.session_id,
      projectId: row.project_id ?? null,
      title: row.title,
      type: row.type,
      language: row.language ?? null,
      content: row.content,
      version: row.version,
      lastEditedBy: row.last_edited_by ?? "assistant",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapArtifactVersionRow(row: ArtifactVersionRow): ArtifactVersion {
    return {
      version: row.version,
      title: row.title,
      content: row.content,
      language: row.language ?? null,
      summary: row.summary ?? null,
      author: row.author ?? "assistant",
      createdAt: row.created_at,
    };
  }

  createArtifact(input: {
    sessionId: string;
    projectId?: string | null;
    title: string;
    type: ArtifactType;
    language?: string | null;
    content: string;
    summary?: string | null;
    author?: ArtifactAuthor;
  }): Artifact {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const author: ArtifactAuthor = input.author ?? "assistant";
    this.db
      .prepare(
        `INSERT INTO artifacts (
          id, session_id, project_id, title, type, language, content, version, last_edited_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.projectId ?? null,
        input.title.trim(),
        input.type,
        input.language ?? null,
        input.content,
        author,
        now,
        now
      );

    this.db
      .prepare(
        `INSERT INTO artifact_versions (
          id, artifact_id, version, title, content, language, summary, author, created_at
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        id,
        input.title.trim(),
        input.content,
        input.language ?? null,
        input.summary ?? "Versión inicial",
        author,
        now
      );

    return this.getArtifact(id)!;
  }

  updateArtifact(
    id: string,
    patch: {
      title?: string;
      type?: ArtifactType;
      language?: string | null;
      content: string;
      summary?: string | null;
      author?: ArtifactAuthor;
    }
  ): Artifact {
    const existing = this.getArtifact(id);
    if (!existing) throw new Error(`Artifact not found: ${id}`);

    const nextVersion = existing.version + 1;
    const nextTitle = patch.title?.trim() || existing.title;
    const nextType = patch.type ?? existing.type;
    const nextLanguage = patch.language !== undefined ? patch.language : existing.language;
    const author: ArtifactAuthor = patch.author ?? "assistant";
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE artifacts
         SET title = ?, type = ?, language = ?, content = ?, version = ?, last_edited_by = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextTitle, nextType, nextLanguage ?? null, patch.content, nextVersion, author, now, id);

    this.db
      .prepare(
        `INSERT INTO artifact_versions (
          id, artifact_id, version, title, content, language, summary, author, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        id,
        nextVersion,
        nextTitle,
        patch.content,
        nextLanguage ?? null,
        patch.summary ?? (author === "user" ? `Edición manual v${nextVersion}` : `Actualización v${nextVersion}`),
        author,
        now
      );

    return this.getArtifact(id)!;
  }

  getArtifact(id: string): Artifact | undefined {
    const row = this.db
      .prepare(`SELECT * FROM artifacts WHERE id = ?`)
      .get(id) as unknown as ArtifactRow | undefined;
    return row ? this.mapArtifactRow(row) : undefined;
  }

  listArtifacts(sessionId: string): Artifact[] {
    const rows = this.db
      .prepare(`SELECT * FROM artifacts WHERE session_id = ? ORDER BY updated_at DESC`)
      .all(sessionId) as unknown as ArtifactRow[];
    return rows.map((r) => this.mapArtifactRow(r));
  }

  listProjectArtifacts(projectId: string): Artifact[] {
    const rows = this.db
      .prepare(`SELECT * FROM artifacts WHERE project_id = ? ORDER BY updated_at DESC`)
      .all(projectId) as unknown as ArtifactRow[];
    return rows.map((r) => this.mapArtifactRow(r));
  }

  listArtifactVersions(artifactId: string): ArtifactVersion[] {
    const rows = this.db
      .prepare(`SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC`)
      .all(artifactId) as unknown as ArtifactVersionRow[];
    return rows.map((r) => this.mapArtifactVersionRow(r));
  }

  deleteArtifact(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM artifacts WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }
}

export function sanitizeFtsQuery(input: string): string {
  const tokens = input
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return "";
  return tokens.map((token) => `"${token.replace(/"/g, "")}"*`).join(" OR ");
}

