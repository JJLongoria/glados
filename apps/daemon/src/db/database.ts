import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  Artifact,
  ArtifactAuthor,
  ArtifactType,
  ArtifactVersion,
  AutomationRun,
  AutomationRunStatus,
  AutomationSourceType,
  ChatMessage,
  ChatMessageBlock,
  ChatSession,
  CompactionTrigger,
  CronJob,
  CronRun,
  CronScheduleType,
  FileCheckpoint,
  FileWatcherActionMode,
  FileWatcherDefinition,
  FinOpsSummary,
  GlobalSearchChatHit,
  MemoryProposal,
  MemoryProposalCategory,
  MemoryProposalKind,
  MemoryProposalStatus,
  OmniDocFormat,
  PageIndexDoc,
  PageIndexNodeDetail,
  PageIndexNodeSummary,
  PlanComment,
  PlanStatus,
  PlanStep,
  PlanStepStatus,
  PlanVersion,
  ReasoningEffort,
  SessionCompaction,
  SessionPlan,
  SubagentActivity,
  ToolCallRecord,
  WebhookActionMode,
  WebhookDefinition,
  WorkflowApprovalGate,
  WorkflowRun,
  WorkflowRunStatus,
  WorkflowStageRecord,
  WorkflowSteeringNote,
  WorkflowWorkerRecord,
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
  workflow_template_id: string | null;
  project_id: string | null;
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
  plan_mode: number | null;
  workflows_enabled: number | null;
  reasoning_effort: ReasoningEffort | null;
  created_at: string;
  updated_at: string;
}

interface WorkflowRunRow {
  id: string;
  session_id: string;
  project_id: string | null;
  name: string;
  description: string;
  mode: "script" | "template";
  status: WorkflowRunStatus;
  background: number | null;
  max_concurrency: number;
  max_budget_usd: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost_usd: number;
  stages_json: string;
  workers_json: string;
  script: string | null;
  inputs_json: string | null;
  phase_cache_json: string | null;
  pending_approval_json: string | null;
  approvals_json: string | null;
  steering_notes_json: string | null;
  final_output: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface SessionPlanRow {
  id: string;
  session_id: string;
  project_id: string | null;
  title: string;
  summary: string;
  content: string;
  steps_json: string;
  comments_json: string;
  status: PlanStatus;
  version: number;
  last_edited_by: ArtifactAuthor | null;
  created_at: string;
  updated_at: string;
}

interface PlanVersionRow {
  id: string;
  plan_id: string;
  version: number;
  title: string;
  summary: string;
  content: string;
  steps_json: string;
  author: ArtifactAuthor | null;
  note: string | null;
  created_at: string;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning: string | null;
  agent_name: string | null;
  model: string | null;
  tool_calls_json: string | null;
  subagents_json: string | null;
  blocks_json: string | null;
  created_at: string;
}

export interface StoredVaultEmbedding {
  path: string;
  model: string;
  contentHash: string;
  dim: number;
  vector: Uint8Array;
  updatedAt: string;
}

/**
 * Local SQLite database backed by Node's built-in `node:sqlite` with FTS5.
 * Stores chat sessions, messages (FTS5-indexed), and Obsidian vault search/backlinks index.
 */
export class GladosDatabase {
  readonly db: DatabaseSync;
  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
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

      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        project_id TEXT,
        agent_name TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        is_subscription_or_local INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_usage_events_created
        ON usage_events(created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_usage_events_session
        ON usage_events(session_id);

      CREATE TABLE IF NOT EXISTS vault_embeddings (
        path TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        dim INTEGER NOT NULL,
        vector_blob BLOB NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_plans (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        comments_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'review',
        version INTEGER NOT NULL DEFAULT 1,
        last_edited_by TEXT NOT NULL DEFAULT 'assistant',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_session_plans_session_updated
        ON session_plans(session_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS plan_versions (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES session_plans(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        author TEXT NOT NULL DEFAULT 'assistant',
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_plan_versions_plan_ver
        ON plan_versions(plan_id, version DESC);

      CREATE TABLE IF NOT EXISTS code_graph_files (
        root_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        language TEXT NOT NULL,
        parsed_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (root_path, file_path)
      );

      CREATE INDEX IF NOT EXISTS idx_code_graph_files_root
        ON code_graph_files(root_path);

      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        project_id TEXT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'script',
        status TEXT NOT NULL DEFAULT 'running',
        max_concurrency INTEGER NOT NULL DEFAULT 4,
        max_budget_usd REAL NOT NULL DEFAULT 1.0,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        stages_json TEXT NOT NULL DEFAULT '[]',
        workers_json TEXT NOT NULL DEFAULT '[]',
        final_output TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_runs_session_created
        ON workflow_runs(session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS page_index_docs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        source TEXT NOT NULL,
        format TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        page_count INTEGER NOT NULL DEFAULT 0,
        node_count INTEGER NOT NULL DEFAULT 0,
        word_count INTEGER NOT NULL DEFAULT 0,
        token_estimate INTEGER NOT NULL DEFAULT 0,
        summarizer_mode TEXT NOT NULL DEFAULT 'extractive',
        vault_path TEXT,
        project_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_page_index_docs_updated
        ON page_index_docs(updated_at DESC);

      CREATE TABLE IF NOT EXISTS page_index_nodes (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES page_index_docs(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        parent_node_id TEXT,
        order_index INTEGER NOT NULL,
        level INTEGER NOT NULL,
        title TEXT NOT NULL,
        page_start INTEGER,
        page_end INTEGER,
        token_estimate INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT ''
      );

      CREATE INDEX IF NOT EXISTS idx_page_index_nodes_doc_order
        ON page_index_nodes(doc_id, order_index ASC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_page_index_nodes_doc_nodeid
        ON page_index_nodes(doc_id, node_id);

      CREATE TABLE IF NOT EXISTS memory_proposals (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'context',
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        target_path TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_session_id TEXT,
        source_ref TEXT,
        confidence REAL NOT NULL DEFAULT 0.8,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_memory_proposals_status_created
        ON memory_proposals(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        scope_key TEXT NOT NULL DEFAULT '__global__',
        description TEXT NOT NULL DEFAULT '',
        project_id TEXT,
        secret TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        action_mode TEXT NOT NULL DEFAULT 'agent',
        prompt_template TEXT NOT NULL DEFAULT '',
        agent_name TEXT NOT NULL DEFAULT 'glados',
        model_override TEXT,
        workflow_template_id TEXT,
        vault_folder TEXT NOT NULL DEFAULT 'Inbox/Webhooks',
        index_page_index INTEGER NOT NULL DEFAULT 0,
        allow_mutations INTEGER NOT NULL DEFAULT 0,
        notify_channels INTEGER NOT NULL DEFAULT 1,
        speak_result INTEGER NOT NULL DEFAULT 0,
        append_to_daily INTEGER NOT NULL DEFAULT 0,
        last_triggered_at TEXT,
        last_status TEXT,
        last_error TEXT,
        trigger_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_webhooks_scope_slug
        ON webhooks(scope_key, slug);

      CREATE INDEX IF NOT EXISTS idx_webhooks_project
        ON webhooks(project_id);

      CREATE TABLE IF NOT EXISTS file_watchers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        watch_path TEXT NOT NULL,
        project_id TEXT,
        recursive INTEGER NOT NULL DEFAULT 0,
        extensions_json TEXT NOT NULL DEFAULT '[]',
        debounce_ms INTEGER NOT NULL DEFAULT 1500,
        enabled INTEGER NOT NULL DEFAULT 1,
        action_mode TEXT NOT NULL DEFAULT 'omnidoc_vault',
        vault_folder TEXT NOT NULL DEFAULT 'Inbox/Watched',
        index_page_index INTEGER NOT NULL DEFAULT 0,
        prompt_template TEXT NOT NULL DEFAULT '',
        agent_name TEXT NOT NULL DEFAULT 'glados',
        model_override TEXT,
        workflow_template_id TEXT,
        allow_mutations INTEGER NOT NULL DEFAULT 0,
        notify_channels INTEGER NOT NULL DEFAULT 0,
        speak_result INTEGER NOT NULL DEFAULT 0,
        append_to_daily INTEGER NOT NULL DEFAULT 1,
        last_triggered_at TEXT,
        last_file TEXT,
        last_status TEXT,
        last_error TEXT,
        trigger_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_file_watchers_project
        ON file_watchers(project_id);

      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_name TEXT NOT NULL,
        project_id TEXT,
        trigger_summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        output TEXT NOT NULL DEFAULT '',
        error TEXT,
        session_id TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_automation_runs_source_created
        ON automation_runs(source_type, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_automation_runs_project_created
        ON automation_runs(project_id, created_at DESC);
    `);

    // Idempotent column migrations for existing SQLite databases
    const cols = this.db
      .prepare(`PRAGMA table_info(sessions)`)
      .all() as unknown as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "project_id")) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN project_id TEXT;`);
    }
    if (!cols.some((c) => c.name === "plan_mode")) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN plan_mode INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!cols.some((c) => c.name === "workflows_enabled")) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN workflows_enabled INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!cols.some((c) => c.name === "reasoning_effort")) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN reasoning_effort TEXT;`);
    }

    const msgCols = this.db
      .prepare(`PRAGMA table_info(messages)`)
      .all() as unknown as Array<{ name: string }>;
    if (!msgCols.some((c) => c.name === "blocks_json")) {
      this.db.exec(`ALTER TABLE messages ADD COLUMN blocks_json TEXT;`);
    }
    if (!msgCols.some((c) => c.name === "reasoning")) {
      this.db.exec(`ALTER TABLE messages ADD COLUMN reasoning TEXT;`);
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

    // Idempotent migrations for Phase 21.5 (Workflows Pro + Cron Workflows)
    const wfCols = this.db
      .prepare(`PRAGMA table_info(workflow_runs)`)
      .all() as unknown as Array<{ name: string }>;
    const addWfCol = (col: string, def: string) => {
      if (!wfCols.some((c) => c.name === col)) {
        this.db.exec(`ALTER TABLE workflow_runs ADD COLUMN ${col} ${def};`);
      }
    };
    addWfCol("background", "INTEGER NOT NULL DEFAULT 0");
    addWfCol("script", "TEXT");
    addWfCol("inputs_json", "TEXT");
    addWfCol("phase_cache_json", "TEXT");
    addWfCol("pending_approval_json", "TEXT");
    addWfCol("approvals_json", "TEXT");
    addWfCol("steering_notes_json", "TEXT");

    const cronCols = this.db
      .prepare(`PRAGMA table_info(cron_jobs)`)
      .all() as unknown as Array<{ name: string }>;
    if (!cronCols.some((c) => c.name === "workflow_template_id")) {
      this.db.exec(`ALTER TABLE cron_jobs ADD COLUMN workflow_template_id TEXT;`);
    }
    if (!cronCols.some((c) => c.name === "project_id")) {
      this.db.exec(`ALTER TABLE cron_jobs ADD COLUMN project_id TEXT;`);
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
      planMode: false,
      workflowsEnabled: false,
      reasoningEffort: null,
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
      planMode: Boolean(row.plan_mode),
      workflowsEnabled: Boolean(row.workflows_enabled),
      reasoningEffort: row.reasoning_effort ?? null,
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
      planMode: Boolean(row.plan_mode),
      workflowsEnabled: Boolean(row.workflows_enabled),
      reasoningEffort: row.reasoning_effort ?? null,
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
      planMode?: boolean;
      workflowsEnabled?: boolean;
      reasoningEffort?: ReasoningEffort | null;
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
    const planMode =
      patch.planMode === undefined ? (existing.planMode ? 1 : 0) : patch.planMode ? 1 : 0;
    const workflowsEnabled =
      patch.workflowsEnabled === undefined
        ? existing.workflowsEnabled
          ? 1
          : 0
        : patch.workflowsEnabled
          ? 1
          : 0;
    const reasoningEffort =
      patch.reasoningEffort === undefined
        ? existing.reasoningEffort ?? null
        : patch.reasoningEffort;

    this.db
      .prepare(
        `UPDATE sessions SET title = ?, agent_name = ?, model_override = ?, project_id = ?, plan_mode = ?, workflows_enabled = ?, reasoning_effort = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        title,
        agentName,
        modelOverride,
        projectId,
        planMode,
        workflowsEnabled,
        reasoningEffort,
        now,
        id
      );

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
    reasoning?: string;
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
        `INSERT INTO messages (id, session_id, role, content, reasoning, agent_name, model, tool_calls_json, subagents_json, blocks_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.role,
        input.content,
        input.reasoning?.trim() || null,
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
      reasoning: input.reasoning?.trim() || undefined,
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
      reasoning: row.reasoning ?? undefined,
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
      workflowTemplateId: row.workflow_template_id ?? null,
      projectId: row.project_id ?? null,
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
    workflowTemplateId?: string | null;
    projectId?: string | null;
    nextRunAt?: string | null;
  }): CronJob {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO cron_jobs (
          id, name, prompt, schedule_type, cron_expr, run_at, enabled,
          agent_name, model_override, allow_mutations, speak_result, open_hud,
          append_to_daily, workflow_template_id, project_id, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        input.workflowTemplateId ?? null,
        input.projectId ?? null,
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
      workflowTemplateId: string | null;
      projectId: string | null;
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
          workflow_template_id = ?, project_id = ?,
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
        merged.workflowTemplateId ?? null,
        merged.projectId ?? null,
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

  restoreFileCheckpoints(checkpoints: StoredFileCheckpoint[]): void {
    if (checkpoints.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO file_checkpoints (
        id, session_id, message_id, tool_name, file_path, existed_before,
        before_content, after_content, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const cp of checkpoints) {
      stmt.run(
        cp.id,
        cp.sessionId,
        cp.messageId,
        cp.toolName,
        cp.filePath,
        cp.existedBefore ? 1 : 0,
        cp.beforeContent,
        cp.afterContent,
        cp.createdAt
      );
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

  restoreTruncatedMessages(
    sessionId: string,
    messages: ChatMessage[],
    compactions: SessionCompaction[]
  ): number {
    const insertMsg = this.db.prepare(
      `INSERT OR IGNORE INTO messages (
        id, session_id, role, content, agent_name, model,
        tool_calls_json, subagents_json, blocks_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const delFts = this.db.prepare(
      `DELETE FROM messages_fts WHERE session_id = ? AND message_id = ?`
    );
    const insertFts = this.db.prepare(
      `INSERT INTO messages_fts (message_id, session_id, content) VALUES (?, ?, ?)`
    );
    const insertComp = this.db.prepare(
      `INSERT OR IGNORE INTO session_compactions (
        id, session_id, cutoff_message_id, summary, focus, transcript_path,
        tokens_before, tokens_after, compacted_count, trigger, model_used, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let restored = 0;
    for (const msg of messages) {
      const res = insertMsg.run(
        msg.id,
        sessionId,
        msg.role,
        msg.content,
        msg.agentName ?? null,
        msg.model ?? null,
        msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
        msg.subagents ? JSON.stringify(msg.subagents) : null,
        msg.blocks ? JSON.stringify(msg.blocks) : null,
        msg.createdAt
      );
      if (Number(res.changes) > 0) {
        delFts.run(sessionId, msg.id);
        insertFts.run(msg.id, sessionId, msg.content);
        restored += 1;
      }
    }

    for (const comp of compactions) {
      insertComp.run(
        comp.id,
        sessionId,
        comp.cutoffMessageId,
        comp.summary,
        comp.focus ?? null,
        comp.transcriptPath,
        comp.tokensBefore,
        comp.tokensAfter,
        comp.compactedCount,
        comp.trigger,
        comp.modelUsed,
        comp.createdAt
      );
    }

    if (restored > 0 || compactions.length > 0) {
      this.db
        .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), sessionId);
    }
    return restored;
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

  // ==========================================================================
  // Session Forking & FinOps Usage Telemetry (Phase 14)
  // ==========================================================================

  forkSession(
    sourceSessionId: string,
    targetMessageId: string,
    customTitle?: string
  ): { session: ChatSession; copiedMessages: number; copiedArtifacts: number } {
    const sourceSession = this.getSession(sourceSessionId);
    if (!sourceSession) {
      throw new Error(`Sesión no encontrada: ${sourceSessionId}`);
    }

    const allMessages = this.getMessages(sourceSessionId);
    const targetIdx = allMessages.findIndex((m) => m.id === targetMessageId);
    if (targetIdx === -1) {
      throw new Error(`Mensaje no encontrado en la sesión: ${targetMessageId}`);
    }

    const keptMessages = allMessages.slice(0, targetIdx + 1);
    const targetCreatedAt = allMessages[targetIdx]!.createdAt;
    const forkTitle = customTitle?.trim() || `${sourceSession.title} (Fork)`;

    const forkedSession = this.createSession({
      title: forkTitle,
      agentName: sourceSession.agentName,
      modelOverride: sourceSession.modelOverride,
      projectId: sourceSession.projectId ?? null,
    });

    const idMap = new Map<string, string>();
    const insertMsg = this.db.prepare(
      `INSERT INTO messages (id, session_id, role, content, agent_name, model, tool_calls_json, subagents_json, blocks_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertFts = this.db.prepare(
      `INSERT INTO messages_fts (message_id, session_id, content) VALUES (?, ?, ?)`
    );

    for (const msg of keptMessages) {
      const newMsgId = crypto.randomUUID();
      idMap.set(msg.id, newMsgId);
      insertMsg.run(
        newMsgId,
        forkedSession.id,
        msg.role,
        msg.content,
        msg.agentName ?? null,
        msg.model ?? null,
        msg.toolCalls && msg.toolCalls.length > 0 ? JSON.stringify(msg.toolCalls) : null,
        msg.subagents && msg.subagents.length > 0 ? JSON.stringify(msg.subagents) : null,
        msg.blocks && msg.blocks.length > 0 ? JSON.stringify(msg.blocks) : null,
        msg.createdAt
      );
      insertFts.run(newMsgId, forkedSession.id, msg.content);
    }

    // Copy compactions whose cutoff message belongs to the kept prefix
    const sourceCompactions = this.listCompactions(sourceSessionId);
    const insertComp = this.db.prepare(
      `INSERT INTO session_compactions (
        id, session_id, cutoff_message_id, summary, focus, transcript_path,
        tokens_before, tokens_after, compacted_count, trigger, model_used, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const comp of sourceCompactions) {
      const mappedCutoff = idMap.get(comp.cutoffMessageId);
      if (!mappedCutoff) continue;
      insertComp.run(
        crypto.randomUUID(),
        forkedSession.id,
        mappedCutoff,
        comp.summary,
        comp.focus ?? null,
        comp.transcriptPath,
        comp.tokensBefore,
        comp.tokensAfter,
        comp.compactedCount,
        comp.trigger,
        comp.modelUsed,
        comp.createdAt
      );
    }

    // Copy file checkpoints anchored to kept messages (except target user msg if target is user)
    const targetMsg = allMessages[targetIdx]!;
    const sourceCheckpoints = this.listFileCheckpoints(sourceSessionId);
    const insertCp = this.db.prepare(
      `INSERT INTO file_checkpoints (
        id, session_id, message_id, tool_name, file_path, existed_before,
        before_content, after_content, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const cp of sourceCheckpoints) {
      if (targetMsg.role === "user" && cp.messageId === targetMsg.id) continue;
      const mappedMsgId = idMap.get(cp.messageId);
      if (!mappedMsgId) continue;
      insertCp.run(
        crypto.randomUUID(),
        forkedSession.id,
        mappedMsgId,
        cp.toolName,
        cp.filePath,
        cp.existedBefore ? 1 : 0,
        cp.beforeContent,
        cp.afterContent,
        cp.createdAt
      );
    }

    // Copy session artifacts created before the next turn after the fork point (or all if forking from the latest message)
    const nextMessageCreatedAt = allMessages[targetIdx + 1]?.createdAt ?? null;
    const sourceArtifacts = this.listArtifacts(sourceSessionId).filter((a) =>
      nextMessageCreatedAt ? a.createdAt < nextMessageCreatedAt : true
    );
    let copiedArtifacts = 0;
    const insertArt = this.db.prepare(
      `INSERT INTO artifacts (
        id, session_id, project_id, title, type, language, content, version, last_edited_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertArtVer = this.db.prepare(
      `INSERT INTO artifact_versions (
        id, artifact_id, version, title, content, language, summary, author, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const art of sourceArtifacts) {
      const newArtId = crypto.randomUUID();
      insertArt.run(
        newArtId,
        forkedSession.id,
        art.projectId ?? null,
        art.title,
        art.type,
        art.language ?? null,
        art.content,
        art.version,
        art.lastEditedBy,
        art.createdAt,
        art.updatedAt
      );
      for (const ver of this.listArtifactVersions(art.id)) {
        insertArtVer.run(
          crypto.randomUUID(),
          newArtId,
          ver.version,
          ver.title,
          ver.content,
          ver.language ?? null,
          ver.summary ?? null,
          ver.author,
          ver.createdAt
        );
      }
      copiedArtifacts++;
    }

    return {
      session: this.getSession(forkedSession.id) ?? forkedSession,
      copiedMessages: keptMessages.length,
      copiedArtifacts,
    };
  }

  recordUsageEvent(input: {
    sessionId?: string | null;
    projectId?: string | null;
    agentName: string;
    providerId: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    isSubscriptionOrLocal: boolean;
    createdAt?: string;
  }): void {
    const id = crypto.randomUUID();
    const now = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO usage_events (
          id, session_id, project_id, agent_name, provider_id, model_id,
          input_tokens, output_tokens, estimated_cost_usd, is_subscription_or_local, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId ?? null,
        input.projectId ?? null,
        input.agentName,
        input.providerId,
        input.modelId,
        Math.max(0, Math.round(input.inputTokens)),
        Math.max(0, Math.round(input.outputTokens)),
        Math.max(0, Number(input.estimatedCostUsd) || 0),
        input.isSubscriptionOrLocal ? 1 : 0,
        now
      );
  }

  getFinOpsSummary(days = 30, dailyCostAlertUsd = 0): FinOpsSummary {
    const cleanDays = Math.max(1, Math.min(365, Math.round(days)));
    const cutoffIso = new Date(Date.now() - cleanDays * 86_400_000).toISOString();
    const todayPrefix = new Date().toISOString().slice(0, 10);

    const todayRow = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
           COUNT(*) AS requests
         FROM usage_events
         WHERE substr(created_at, 1, 10) = ?`
      )
      .get(todayPrefix) as unknown as {
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      requests: number;
    };

    const periodRow = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
           COUNT(*) AS requests
         FROM usage_events
         WHERE created_at >= ?`
      )
      .get(cutoffIso) as unknown as {
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      requests: number;
    };

    const dayRows = this.db
      .prepare(
        `SELECT
           substr(created_at, 1, 10) AS day,
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
           COUNT(*) AS requests
         FROM usage_events
         WHERE created_at >= ?
         GROUP BY day
         ORDER BY day ASC`
      )
      .all(cutoffIso) as unknown as Array<{
      day: string;
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      requests: number;
    }>;

    const modelRows = this.db
      .prepare(
        `SELECT
           model_id,
           provider_id,
           MAX(is_subscription_or_local) AS is_sub_local,
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
           COUNT(*) AS requests
         FROM usage_events
         WHERE created_at >= ?
         GROUP BY model_id, provider_id
         ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC
         LIMIT 20`
      )
      .all(cutoffIso) as unknown as Array<{
      model_id: string;
      provider_id: string;
      is_sub_local: number;
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      requests: number;
    }>;

    const sessionRows = this.db
      .prepare(
        `SELECT
           u.session_id AS session_id,
           COALESCE(s.title, 'Sesión eliminada / interna') AS title,
           COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
           COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
           COALESCE(SUM(u.estimated_cost_usd), 0) AS cost_usd,
           COUNT(*) AS requests
         FROM usage_events u
         LEFT JOIN sessions s ON s.id = u.session_id
         WHERE u.created_at >= ? AND u.session_id IS NOT NULL
         GROUP BY u.session_id
         ORDER BY (SUM(u.input_tokens) + SUM(u.output_tokens)) DESC
         LIMIT 10`
      )
      .all(cutoffIso) as unknown as Array<{
      session_id: string;
      title: string;
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      requests: number;
    }>;

    const todayCost = Number(todayRow.cost_usd ?? 0);
    return {
      days: cleanDays,
      today: {
        inputTokens: Number(todayRow.input_tokens ?? 0),
        outputTokens: Number(todayRow.output_tokens ?? 0),
        costUsd: todayCost,
        requests: Number(todayRow.requests ?? 0),
      },
      period: {
        inputTokens: Number(periodRow.input_tokens ?? 0),
        outputTokens: Number(periodRow.output_tokens ?? 0),
        costUsd: Number(periodRow.cost_usd ?? 0),
        requests: Number(periodRow.requests ?? 0),
      },
      dailyCostAlertUsd,
      alertExceeded: dailyCostAlertUsd > 0 && todayCost >= dailyCostAlertUsd,
      byDay: dayRows.map((r) => ({
        date: r.day,
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        costUsd: Number(r.cost_usd),
        requests: Number(r.requests),
      })),
      byModel: modelRows.map((r) => ({
        modelId: r.model_id,
        providerId: r.provider_id,
        isSubscriptionOrLocal: r.is_sub_local === 1,
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        costUsd: Number(r.cost_usd),
        requests: Number(r.requests),
      })),
      bySession: sessionRows.map((r) => ({
        sessionId: r.session_id,
        title: r.title,
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        costUsd: Number(r.cost_usd),
        requests: Number(r.requests),
      })),
    };
  }

  // ==========================================================================
  // Vault Semantic Embeddings & SQLite Maintenance (Phase 15)
  // ==========================================================================

  upsertVaultEmbedding(input: {
    path: string;
    model: string;
    contentHash: string;
    dim: number;
    vector: Uint8Array;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO vault_embeddings (path, model, content_hash, dim, vector_blob, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(input.path, input.model, input.contentHash, input.dim, input.vector, now);
  }

  deleteVaultEmbedding(notePath: string): void {
    this.db.prepare(`DELETE FROM vault_embeddings WHERE path = ?`).run(notePath);
  }

  clearVaultEmbeddings(): void {
    this.db.exec(`DELETE FROM vault_embeddings`);
  }

  listVaultEmbeddings(model?: string): StoredVaultEmbedding[] {
    const rows = (model
      ? this.db
          .prepare(
            `SELECT path, model, content_hash, dim, vector_blob, updated_at
             FROM vault_embeddings
             WHERE model = ?`
          )
          .all(model)
      : this.db
          .prepare(
            `SELECT path, model, content_hash, dim, vector_blob, updated_at
             FROM vault_embeddings`
          )
          .all()) as unknown as Array<{
      path: string;
      model: string;
      content_hash: string;
      dim: number;
      vector_blob: Uint8Array;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      path: r.path,
      model: r.model,
      contentHash: r.content_hash,
      dim: Number(r.dim),
      vector: r.vector_blob instanceof Uint8Array ? r.vector_blob : new Uint8Array(r.vector_blob),
      updatedAt: r.updated_at,
    }));
  }

  countVaultEmbeddings(model?: string): number {
    const row = (model
      ? this.db
          .prepare(`SELECT COUNT(*) AS cnt FROM vault_embeddings WHERE model = ?`)
          .get(model)
      : this.db.prepare(`SELECT COUNT(*) AS cnt FROM vault_embeddings`).get()) as unknown as {
      cnt: number;
    };
    return Number(row?.cnt ?? 0);
  }

  listActiveCompactionTranscriptPaths(): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT transcript_path FROM session_compactions
         WHERE id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC) AS rn
             FROM session_compactions
           ) WHERE rn = 1
         )`
      )
      .all() as unknown as Array<{ transcript_path: string }>;
    return new Set(rows.map((r) => path.resolve(r.transcript_path)));
  }

  getDbSizeBytes(): number {
    if (this.dbPath === ":memory:") return 0;
    let total = 0;
    for (const suffix of ["", "-wal", "-shm"]) {
      const p = `${this.dbPath}${suffix}`;
      try {
        if (fs.existsSync(p)) total += fs.statSync(p).size;
      } catch {
        // ignore
      }
    }
    return total;
  }

  vacuum(): { bytesBefore: number; bytesAfter: number } {
    const bytesBefore = this.getDbSizeBytes();
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    this.db.exec("VACUUM;");
    const bytesAfter = this.getDbSizeBytes();
    return { bytesBefore, bytesAfter };
  }

  // ==========================================================================
  // Interactive Plan Mode, Versioned Plans, Live Checklist & Comments (Phase 18)
  // ==========================================================================

  private mapPlanRow(row: SessionPlanRow): SessionPlan {
    let steps: PlanStep[] = [];
    let comments: PlanComment[] = [];
    try {
      steps = JSON.parse(row.steps_json || "[]") as PlanStep[];
    } catch {
      steps = [];
    }
    try {
      comments = JSON.parse(row.comments_json || "[]") as PlanComment[];
    } catch {
      comments = [];
    }
    return {
      id: row.id,
      sessionId: row.session_id,
      projectId: row.project_id,
      title: row.title,
      summary: row.summary,
      content: row.content,
      steps,
      comments,
      status: row.status,
      version: Number(row.version),
      lastEditedBy: row.last_edited_by ?? "assistant",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private normalizePlanSteps(
    rawSteps: Array<{
      id?: string;
      title: string;
      description?: string;
      status?: PlanStepStatus;
      note?: string;
    }>
  ): PlanStep[] {
    const seen = new Set<string>();
    return rawSteps.map((s, idx) => {
      let id = (s.id?.trim() || `step-${idx + 1}`).replace(/[^A-Za-z0-9._-]+/g, "-");
      if (!id || seen.has(id)) {
        id = `step-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`;
      }
      seen.add(id);
      return {
        id,
        title: s.title.trim(),
        description: s.description?.trim() || undefined,
        status: s.status ?? "pending",
        note: s.note?.trim() || undefined,
      };
    });
  }

  createPlan(input: {
    sessionId: string;
    projectId?: string | null;
    title: string;
    summary?: string;
    content: string;
    steps: Array<{
      id?: string;
      title: string;
      description?: string;
      status?: PlanStepStatus;
      note?: string;
    }>;
    status?: PlanStatus;
    author?: ArtifactAuthor;
    note?: string;
  }): SessionPlan {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const steps = this.normalizePlanSteps(input.steps);
    const status: PlanStatus = input.status ?? "review";
    const author: ArtifactAuthor = input.author ?? "assistant";
    const summary = input.summary?.trim() ?? "";

    this.db
      .prepare(
        `INSERT INTO session_plans
         (id, session_id, project_id, title, summary, content, steps_json, comments_json, status, version, last_edited_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, 1, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.projectId ?? null,
        input.title.trim(),
        summary,
        input.content,
        JSON.stringify(steps),
        status,
        author,
        now,
        now
      );

    this.db
      .prepare(
        `INSERT INTO plan_versions
         (id, plan_id, version, title, summary, content, steps_json, author, note, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        id,
        input.title.trim(),
        summary,
        input.content,
        JSON.stringify(steps),
        author,
        input.note ?? "Versión inicial del plan",
        now
      );

    return this.getPlan(id)!;
  }

  getPlan(id: string): SessionPlan | undefined {
    const row = this.db
      .prepare(`SELECT * FROM session_plans WHERE id = ?`)
      .get(id) as unknown as SessionPlanRow | undefined;
    return row ? this.mapPlanRow(row) : undefined;
  }

  listSessionPlans(sessionId: string): SessionPlan[] {
    const rows = this.db
      .prepare(`SELECT * FROM session_plans WHERE session_id = ? ORDER BY updated_at DESC`)
      .all(sessionId) as unknown as SessionPlanRow[];
    return rows.map((r) => this.mapPlanRow(r));
  }

  getLatestSessionPlan(sessionId: string): SessionPlan | undefined {
    const row = this.db
      .prepare(`SELECT * FROM session_plans WHERE session_id = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(sessionId) as unknown as SessionPlanRow | undefined;
    return row ? this.mapPlanRow(row) : undefined;
  }

  listPlanVersions(planId: string): PlanVersion[] {
    const rows = this.db
      .prepare(`SELECT * FROM plan_versions WHERE plan_id = ? ORDER BY version DESC`)
      .all(planId) as unknown as PlanVersionRow[];
    return rows.map((r) => {
      let steps: PlanStep[] = [];
      try {
        steps = JSON.parse(r.steps_json || "[]") as PlanStep[];
      } catch {
        steps = [];
      }
      return {
        version: Number(r.version),
        title: r.title,
        summary: r.summary,
        content: r.content,
        steps,
        author: r.author ?? "assistant",
        note: r.note,
        createdAt: r.created_at,
      };
    });
  }

  updatePlan(
    id: string,
    patch: {
      title?: string;
      summary?: string;
      content?: string;
      steps?: Array<{
        id?: string;
        title: string;
        description?: string;
        status?: PlanStepStatus;
        note?: string;
      }>;
      status?: PlanStatus;
      author?: ArtifactAuthor;
      note?: string;
      resolveComments?: boolean;
    }
  ): SessionPlan {
    const existing = this.getPlan(id);
    if (!existing) throw new Error(`Plan not found: ${id}`);

    const now = new Date().toISOString();
    const nextVersion = existing.version + 1;
    const title = patch.title?.trim() || existing.title;
    const summary = patch.summary !== undefined ? patch.summary.trim() : existing.summary;
    const content = patch.content !== undefined ? patch.content : existing.content;
    const steps = patch.steps ? this.normalizePlanSteps(patch.steps) : existing.steps;
    const status = patch.status ?? existing.status;
    const author: ArtifactAuthor = patch.author ?? "assistant";
    const comments = patch.resolveComments
      ? existing.comments.map((c) => ({ ...c, resolved: true }))
      : existing.comments;

    this.db
      .prepare(
        `UPDATE session_plans
         SET title = ?, summary = ?, content = ?, steps_json = ?, comments_json = ?, status = ?, version = ?, last_edited_by = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        title,
        summary,
        content,
        JSON.stringify(steps),
        JSON.stringify(comments),
        status,
        nextVersion,
        author,
        now,
        id
      );

    this.db
      .prepare(
        `INSERT INTO plan_versions
         (id, plan_id, version, title, summary, content, steps_json, author, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        id,
        nextVersion,
        title,
        summary,
        content,
        JSON.stringify(steps),
        author,
        patch.note ?? (author === "user" ? "Editado por el usuario" : `Actualización v${nextVersion}`),
        now
      );

    return this.getPlan(id)!;
  }

  updatePlanStep(
    planId: string,
    stepId: string,
    status: PlanStepStatus,
    note?: string
  ): SessionPlan {
    const existing = this.getPlan(planId);
    if (!existing) throw new Error(`Plan not found: ${planId}`);

    let matched = false;
    const updatedSteps = existing.steps.map((s) => {
      if (s.id === stepId) {
        matched = true;
        return {
          ...s,
          status,
          note: note !== undefined ? note.trim() || undefined : s.note,
        };
      }
      return s;
    });

    if (!matched) {
      throw new Error(
        `Step "${stepId}" not found in plan "${existing.title}". Available step IDs: ${existing.steps.map((s) => s.id).join(", ")}`
      );
    }

    let nextPlanStatus: PlanStatus = existing.status;
    if (updatedSteps.length > 0 && updatedSteps.every((s) => s.status === "done" || s.status === "skipped")) {
      nextPlanStatus = "completed";
    } else if (
      (status === "in_progress" || status === "done") &&
      (existing.status === "approved" || existing.status === "review" || existing.status === "draft")
    ) {
      nextPlanStatus = "executing";
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE session_plans
         SET steps_json = ?, status = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(JSON.stringify(updatedSteps), nextPlanStatus, now, planId);

    return this.getPlan(planId)!;
  }

  addPlanComment(
    planId: string,
    input: { stepId?: string | null; quotedText: string; comment: string }
  ): { plan: SessionPlan; comment: PlanComment } {
    const existing = this.getPlan(planId);
    if (!existing) throw new Error(`Plan not found: ${planId}`);

    const newComment: PlanComment = {
      id: crypto.randomUUID(),
      planId,
      stepId: input.stepId ?? null,
      quotedText: input.quotedText.trim().slice(0, 500),
      comment: input.comment.trim(),
      resolved: false,
      createdAt: new Date().toISOString(),
    };

    const nextComments = [...existing.comments, newComment];
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE session_plans SET comments_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(nextComments), now, planId);

    return { plan: this.getPlan(planId)!, comment: newComment };
  }

  deletePlanComment(planId: string, commentId: string): SessionPlan {
    const existing = this.getPlan(planId);
    if (!existing) throw new Error(`Plan not found: ${planId}`);
    const nextComments = existing.comments.filter((c) => c.id !== commentId);
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE session_plans SET comments_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(nextComments), now, planId);
    return this.getPlan(planId)!;
  }

  approvePlan(planId: string): SessionPlan {
    const existing = this.getPlan(planId);
    if (!existing) throw new Error(`Plan not found: ${planId}`);
    const now = new Date().toISOString();
    const resolvedComments = existing.comments.map((c) => ({ ...c, resolved: true }));
    this.db
      .prepare(
        `UPDATE session_plans
         SET status = 'approved', comments_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(JSON.stringify(resolvedComments), now, planId);
    this.updateSession(existing.sessionId, { planMode: false });
    return this.getPlan(planId)!;
  }

  deletePlan(planId: string): boolean {
    const res = this.db.prepare(`DELETE FROM session_plans WHERE id = ?`).run(planId);
    return Number(res.changes) > 0;
  }

  // ==========================================================================
  // Code Graph Incremental File Cache (Phase 20)
  // ==========================================================================

  listCachedCodeFiles(rootPath: string): Map<
    string,
    { mtimeMs: number; size: number; language: string; parsedJson: string }
  > {
    const rows = this.db
      .prepare(
        `SELECT file_path, mtime_ms, size, language, parsed_json
         FROM code_graph_files
         WHERE root_path = ?`
      )
      .all(rootPath) as unknown as Array<{
      file_path: string;
      mtime_ms: number;
      size: number;
      language: string;
      parsed_json: string;
    }>;
    const map = new Map<
      string,
      { mtimeMs: number; size: number; language: string; parsedJson: string }
    >();
    for (const r of rows) {
      map.set(r.file_path, {
        mtimeMs: Number(r.mtime_ms),
        size: Number(r.size),
        language: r.language,
        parsedJson: r.parsed_json,
      });
    }
    return map;
  }

  upsertCachedCodeFile(input: {
    rootPath: string;
    filePath: string;
    mtimeMs: number;
    size: number;
    language: string;
    parsedJson: string;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO code_graph_files
         (root_path, file_path, mtime_ms, size, language, parsed_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.rootPath,
        input.filePath,
        input.mtimeMs,
        input.size,
        input.language,
        input.parsedJson,
        now
      );
  }

  deleteCachedCodeFile(rootPath: string, filePath: string): void {
    this.db
      .prepare(`DELETE FROM code_graph_files WHERE root_path = ? AND file_path = ?`)
      .run(rootPath, filePath);
  }

  clearCachedCodeGraph(rootPath: string): void {
    this.db.prepare(`DELETE FROM code_graph_files WHERE root_path = ?`).run(rootPath);
  }

  // ==========================================================================
  // Dynamic Workflow Runs History & Telemetry (Phase 21)
  // ==========================================================================

  private mapWorkflowRunRow(row: WorkflowRunRow): WorkflowRun {
    const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
      if (!raw) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    };
    return {
      id: row.id,
      sessionId: row.session_id,
      projectId: row.project_id,
      name: row.name,
      description: row.description,
      mode: row.mode,
      status: row.status,
      background: row.background === 1,
      maxConcurrency: Number(row.max_concurrency),
      maxBudgetUsd: Number(row.max_budget_usd),
      totalInputTokens: Number(row.total_input_tokens),
      totalOutputTokens: Number(row.total_output_tokens),
      totalCostUsd: Number(row.total_cost_usd),
      stages: parseJson<WorkflowStageRecord[]>(row.stages_json, []),
      workers: parseJson<WorkflowWorkerRecord[]>(row.workers_json, []),
      script: row.script ?? undefined,
      inputs: parseJson<Record<string, unknown> | undefined>(row.inputs_json, undefined),
      phaseCache: parseJson<Record<string, unknown> | undefined>(row.phase_cache_json, undefined),
      pendingApproval: parseJson<WorkflowApprovalGate | null>(row.pending_approval_json, null),
      approvals: parseJson<WorkflowApprovalGate[]>(row.approvals_json, []),
      steeringNotes: parseJson<WorkflowSteeringNote[]>(row.steering_notes_json, []),
      finalOutput: row.final_output ?? undefined,
      error: row.error ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at ?? undefined,
    };
  }

  upsertWorkflowRun(run: WorkflowRun): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO workflow_runs
         (id, session_id, project_id, name, description, mode, status, background, max_concurrency, max_budget_usd,
          total_input_tokens, total_output_tokens, total_cost_usd, stages_json, workers_json,
          script, inputs_json, phase_cache_json, pending_approval_json, approvals_json, steering_notes_json,
          final_output, error, created_at, updated_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.sessionId,
        run.projectId ?? null,
        run.name,
        run.description ?? "",
        run.mode,
        run.status,
        run.background ? 1 : 0,
        run.maxConcurrency,
        run.maxBudgetUsd,
        run.totalInputTokens,
        run.totalOutputTokens,
        run.totalCostUsd,
        JSON.stringify(run.stages),
        JSON.stringify(run.workers),
        run.script ?? null,
        run.inputs ? JSON.stringify(run.inputs) : null,
        run.phaseCache ? JSON.stringify(run.phaseCache) : null,
        run.pendingApproval ? JSON.stringify(run.pendingApproval) : null,
        JSON.stringify(run.approvals ?? []),
        JSON.stringify(run.steeringNotes ?? []),
        run.finalOutput ?? null,
        run.error ?? null,
        run.createdAt,
        run.updatedAt,
        run.finishedAt ?? null
      );
  }

  getWorkflowRun(id: string): WorkflowRun | undefined {
    const row = this.db
      .prepare(`SELECT * FROM workflow_runs WHERE id = ?`)
      .get(id) as unknown as WorkflowRunRow | undefined;
    return row ? this.mapWorkflowRunRow(row) : undefined;
  }

  listWorkflowRuns(filter?: {
    sessionId?: string;
    projectId?: string;
    limit?: number;
  }): WorkflowRun[] {
    const limit = Math.min(100, Math.max(1, filter?.limit ?? 30));
    if (filter?.sessionId) {
      const rows = this.db
        .prepare(`SELECT * FROM workflow_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`)
        .all(filter.sessionId, limit) as unknown as WorkflowRunRow[];
      return rows.map((r) => this.mapWorkflowRunRow(r));
    }
    if (filter?.projectId) {
      const rows = this.db
        .prepare(`SELECT * FROM workflow_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`)
        .all(filter.projectId, limit) as unknown as WorkflowRunRow[];
      return rows.map((r) => this.mapWorkflowRunRow(r));
    }
    const rows = this.db
      .prepare(`SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as unknown as WorkflowRunRow[];
    return rows.map((r) => this.mapWorkflowRunRow(r));
  }

  deleteWorkflowRun(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM workflow_runs WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==========================================================================
  // PageIndex — Vectorless Hierarchical Document Tree RAG (Phase 27)
  // ==========================================================================

  private mapPageIndexDocRow(row: Record<string, unknown>): PageIndexDoc {
    return {
      id: String(row.id),
      title: String(row.title),
      source: String(row.source),
      format: String(row.format) as OmniDocFormat,
      summary: String(row.summary ?? ""),
      pageCount: Number(row.page_count ?? 0),
      nodeCount: Number(row.node_count ?? 0),
      wordCount: Number(row.word_count ?? 0),
      tokenEstimate: Number(row.token_estimate ?? 0),
      summarizerMode:
        row.summarizer_mode === "llm" ? "llm" : "extractive",
      vaultPath: row.vault_path ? String(row.vault_path) : null,
      projectId: row.project_id ? String(row.project_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  savePageIndexDoc(doc: PageIndexDoc, nodes: PageIndexNodeDetail[]): void {
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO page_index_docs
           (id, title, source, format, summary, page_count, node_count, word_count, token_estimate,
            summarizer_mode, vault_path, project_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          doc.id,
          doc.title,
          doc.source,
          doc.format,
          doc.summary,
          doc.pageCount,
          doc.nodeCount,
          doc.wordCount,
          doc.tokenEstimate,
          doc.summarizerMode,
          doc.vaultPath ?? null,
          doc.projectId ?? null,
          doc.createdAt,
          doc.updatedAt
        );

      this.db.prepare(`DELETE FROM page_index_nodes WHERE doc_id = ?`).run(doc.id);

      const insertNode = this.db.prepare(
        `INSERT INTO page_index_nodes
         (id, doc_id, node_id, parent_node_id, order_index, level, title,
          page_start, page_end, token_estimate, summary, content)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const n of nodes) {
        insertNode.run(
          n.id,
          doc.id,
          n.nodeId,
          n.parentNodeId ?? null,
          n.orderIndex,
          n.level,
          n.title,
          n.pageStart ?? null,
          n.pageEnd ?? null,
          n.tokenEstimate,
          n.summary,
          n.content
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  listPageIndexDocs(filter?: { projectId?: string }): PageIndexDoc[] {
    const rows = filter?.projectId
      ? (this.db
          .prepare(
            `SELECT * FROM page_index_docs WHERE project_id = ? ORDER BY updated_at DESC`
          )
          .all(filter.projectId) as unknown as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM page_index_docs ORDER BY updated_at DESC`)
          .all() as unknown as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapPageIndexDocRow(r));
  }

  getPageIndexDoc(id: string): PageIndexDoc | undefined {
    const row = this.db
      .prepare(`SELECT * FROM page_index_docs WHERE id = ?`)
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapPageIndexDocRow(row) : undefined;
  }

  listPageIndexNodes(docId: string, includeContent: true): PageIndexNodeDetail[];
  listPageIndexNodes(docId: string, includeContent?: false): PageIndexNodeSummary[];
  listPageIndexNodes(
    docId: string,
    includeContent = false
  ): Array<PageIndexNodeSummary | PageIndexNodeDetail> {
    const sql = includeContent
      ? `SELECT id, doc_id, node_id, parent_node_id, order_index, level, title,
                page_start, page_end, token_estimate, summary, content
         FROM page_index_nodes WHERE doc_id = ? ORDER BY order_index ASC`
      : `SELECT id, doc_id, node_id, parent_node_id, order_index, level, title,
                page_start, page_end, token_estimate, summary
         FROM page_index_nodes WHERE doc_id = ? ORDER BY order_index ASC`;
    const rows = this.db.prepare(sql).all(docId) as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const base: PageIndexNodeSummary = {
        id: String(r.id),
        docId: String(r.doc_id),
        nodeId: String(r.node_id),
        parentNodeId: r.parent_node_id ? String(r.parent_node_id) : null,
        orderIndex: Number(r.order_index ?? 0),
        level: Number(r.level ?? 1),
        title: String(r.title ?? ""),
        pageStart: r.page_start !== null && r.page_start !== undefined ? Number(r.page_start) : null,
        pageEnd: r.page_end !== null && r.page_end !== undefined ? Number(r.page_end) : null,
        tokenEstimate: Number(r.token_estimate ?? 0),
        summary: String(r.summary ?? ""),
      };
      if (includeContent) {
        return {
          ...base,
          content: String(r.content ?? ""),
        } satisfies PageIndexNodeDetail;
      }
      return base;
    });
  }

  getPageIndexNodesByIds(docId: string, nodeIds: string[]): PageIndexNodeDetail[] {
    if (nodeIds.length === 0) return [];
    const cleanIds = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))];
    if (cleanIds.length === 0) return [];
    const placeholders = cleanIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT id, doc_id, node_id, parent_node_id, order_index, level, title,
                page_start, page_end, token_estimate, summary, content
         FROM page_index_nodes
         WHERE doc_id = ? AND node_id IN (${placeholders})
         ORDER BY order_index ASC`
      )
      .all(docId, ...cleanIds) as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      docId: String(r.doc_id),
      nodeId: String(r.node_id),
      parentNodeId: r.parent_node_id ? String(r.parent_node_id) : null,
      orderIndex: Number(r.order_index ?? 0),
      level: Number(r.level ?? 1),
      title: String(r.title ?? ""),
      pageStart: r.page_start !== null && r.page_start !== undefined ? Number(r.page_start) : null,
      pageEnd: r.page_end !== null && r.page_end !== undefined ? Number(r.page_end) : null,
      tokenEstimate: Number(r.token_estimate ?? 0),
      summary: String(r.summary ?? ""),
      content: String(r.content ?? ""),
    }));
  }

  deletePageIndexDoc(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM page_index_docs WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==========================================================================
  // Auto-Memory & Procedural /learn Proposals (Phase 28 — write_approval)
  // ==========================================================================

  private mapMemoryProposalRow(row: Record<string, unknown>): MemoryProposal {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(String(row.tags_json ?? "[]"));
      if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
    } catch {
      tags = [];
    }
    return {
      id: String(row.id),
      kind: (row.kind === "skill" ? "skill" : "memory") as MemoryProposalKind,
      category: String(row.category ?? "context") as MemoryProposalCategory,
      title: String(row.title ?? ""),
      summary: String(row.summary ?? ""),
      targetPath: String(row.target_path ?? ""),
      content: String(row.content ?? ""),
      tags,
      sourceSessionId: row.source_session_id ? String(row.source_session_id) : null,
      sourceRef: row.source_ref ? String(row.source_ref) : null,
      confidence: Number(row.confidence ?? 0.8),
      status: String(row.status ?? "pending") as MemoryProposalStatus,
      createdAt: String(row.created_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    };
  }

  saveMemoryProposal(proposal: MemoryProposal): MemoryProposal {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO memory_proposals
         (id, kind, category, title, summary, target_path, content, tags_json,
          source_session_id, source_ref, confidence, status, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        proposal.id,
        proposal.kind,
        proposal.category,
        proposal.title,
        proposal.summary,
        proposal.targetPath,
        proposal.content,
        JSON.stringify(proposal.tags ?? []),
        proposal.sourceSessionId ?? null,
        proposal.sourceRef ?? null,
        proposal.confidence,
        proposal.status,
        proposal.createdAt,
        proposal.resolvedAt ?? null
      );
    return proposal;
  }

  getMemoryProposal(id: string): MemoryProposal | undefined {
    const row = this.db
      .prepare(`SELECT * FROM memory_proposals WHERE id = ?`)
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapMemoryProposalRow(row) : undefined;
  }

  listMemoryProposals(filter?: {
    status?: MemoryProposalStatus | "all";
    kind?: MemoryProposalKind;
    limit?: number;
  }): MemoryProposal[] {
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 80));
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.status && filter.status !== "all") {
      where.push("status = ?");
      args.push(filter.status);
    }
    if (filter?.kind) {
      where.push("kind = ?");
      args.push(filter.kind);
    }
    const sql = `SELECT * FROM memory_proposals${where.length > 0 ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    args.push(limit);
    const rows = this.db.prepare(sql).all(...args) as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMemoryProposalRow(r));
  }

  countMemoryProposalsByStatus(): { pending: number; approved: number; rejected: number } {
    const rows = this.db
      .prepare(`SELECT status, COUNT(*) as cnt FROM memory_proposals GROUP BY status`)
      .all() as unknown as Array<{ status: string; cnt: number }>;
    const counts = { pending: 0, approved: 0, rejected: 0 };
    for (const r of rows) {
      if (r.status === "pending") counts.pending = Number(r.cnt ?? 0);
      else if (r.status === "approved") counts.approved = Number(r.cnt ?? 0);
      else if (r.status === "rejected") counts.rejected = Number(r.cnt ?? 0);
    }
    return counts;
  }

  deleteMemoryProposal(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM memory_proposals WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==========================================================================
  // Phase 30: Reactive Automations — Webhooks (Global & Project), Watchers, Runs
  // ==========================================================================

  private maskWebhookSecret(secret: string): string {
    if (!secret) return "";
    if (secret.length <= 12) return `${secret.slice(0, 4)}••••`;
    return `${secret.slice(0, 10)}••••${secret.slice(-4)}`;
  }

  private mapWebhookRow(row: Record<string, unknown>): {
    webhook: WebhookDefinition;
    secret: string;
  } {
    const secret = String(row.secret ?? "");
    return {
      secret,
      webhook: {
        id: String(row.id),
        name: String(row.name),
        slug: String(row.slug),
        description: String(row.description ?? ""),
        projectId: row.project_id ? String(row.project_id) : null,
        secretPreview: this.maskWebhookSecret(secret),
        enabled: Number(row.enabled) === 1,
        actionMode: (String(row.action_mode ?? "agent") as WebhookActionMode) || "agent",
        promptTemplate: String(row.prompt_template ?? ""),
        agentName: String(row.agent_name ?? "glados"),
        modelOverride: row.model_override ? String(row.model_override) : null,
        workflowTemplateId: row.workflow_template_id ? String(row.workflow_template_id) : null,
        vaultFolder: String(row.vault_folder ?? "Inbox/Webhooks"),
        indexPageIndex: Number(row.index_page_index) === 1,
        allowMutations: Number(row.allow_mutations) === 1,
        notifyChannels: Number(row.notify_channels) === 1,
        speakResult: Number(row.speak_result) === 1,
        appendToDaily: Number(row.append_to_daily) === 1,
        lastTriggeredAt: row.last_triggered_at ? String(row.last_triggered_at) : null,
        lastStatus: row.last_status
          ? (String(row.last_status) as AutomationRunStatus)
          : null,
        lastError: row.last_error ? String(row.last_error) : null,
        triggerCount: Number(row.trigger_count ?? 0),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      },
    };
  }

  createWebhook(input: {
    name: string;
    slug: string;
    description?: string;
    projectId?: string | null;
    secret?: string;
    enabled?: boolean;
    actionMode?: WebhookActionMode;
    promptTemplate?: string;
    agentName?: string;
    modelOverride?: string | null;
    workflowTemplateId?: string | null;
    vaultFolder?: string;
    indexPageIndex?: boolean;
    allowMutations?: boolean;
    notifyChannels?: boolean;
    speakResult?: boolean;
    appendToDaily?: boolean;
  }): { webhook: WebhookDefinition; secret: string } {
    const id = `wh_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const projectId = input.projectId?.trim() || null;
    const scopeKey = projectId ?? "__global__";
    const secret = input.secret?.trim() || `whsec_${crypto.randomBytes(24).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO webhooks
         (id, name, slug, scope_key, description, project_id, secret, enabled, action_mode,
          prompt_template, agent_name, model_override, workflow_template_id, vault_folder,
          index_page_index, allow_mutations, notify_channels, speak_result, append_to_daily,
          trigger_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        input.slug.trim().toLowerCase(),
        scopeKey,
        input.description?.trim() ?? "",
        projectId,
        secret,
        input.enabled === false ? 0 : 1,
        input.actionMode ?? "agent",
        input.promptTemplate ?? "",
        input.agentName?.trim() || "glados",
        input.modelOverride?.trim() || null,
        input.workflowTemplateId?.trim() || null,
        input.vaultFolder?.trim() || "Inbox/Webhooks",
        input.indexPageIndex ? 1 : 0,
        input.allowMutations ? 1 : 0,
        input.notifyChannels === false ? 0 : 1,
        input.speakResult ? 1 : 0,
        input.appendToDaily ? 1 : 0,
        now,
        now
      );
    return this.getWebhookWithSecret(id)!;
  }

  getWebhookWithSecret(id: string): { webhook: WebhookDefinition; secret: string } | undefined {
    const row = this.db
      .prepare(`SELECT * FROM webhooks WHERE id = ?`)
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapWebhookRow(row) : undefined;
  }

  findWebhookBySlug(
    slug: string,
    projectId?: string | null
  ): { webhook: WebhookDefinition; secret: string } | undefined {
    const normalized = slug.trim().toLowerCase();
    if (projectId !== undefined) {
      const scopeKey = projectId?.trim() || "__global__";
      const row = this.db
        .prepare(`SELECT * FROM webhooks WHERE scope_key = ? AND slug = ?`)
        .get(scopeKey, normalized) as unknown as Record<string, unknown> | undefined;
      return row ? this.mapWebhookRow(row) : undefined;
    }
    // Global lookup first; if none, allow unique project webhook by slug
    const globalRow = this.db
      .prepare(`SELECT * FROM webhooks WHERE scope_key = '__global__' AND slug = ?`)
      .get(normalized) as unknown as Record<string, unknown> | undefined;
    if (globalRow) return this.mapWebhookRow(globalRow);

    const matches = this.db
      .prepare(`SELECT * FROM webhooks WHERE slug = ?`)
      .all(normalized) as unknown as Array<Record<string, unknown>>;
    if (matches.length === 1 && matches[0]) {
      return this.mapWebhookRow(matches[0]);
    }
    return undefined;
  }

  listWebhooks(filter?: { projectId?: string | null; scope?: "all" | "global" | "project" }): WebhookDefinition[] {
    let rows: Array<Record<string, unknown>>;
    if (filter?.projectId) {
      rows = this.db
        .prepare(`SELECT * FROM webhooks WHERE project_id = ? ORDER BY updated_at DESC`)
        .all(filter.projectId) as unknown as Array<Record<string, unknown>>;
    } else if (filter?.scope === "global") {
      rows = this.db
        .prepare(`SELECT * FROM webhooks WHERE project_id IS NULL ORDER BY updated_at DESC`)
        .all() as unknown as Array<Record<string, unknown>>;
    } else if (filter?.scope === "project") {
      rows = this.db
        .prepare(`SELECT * FROM webhooks WHERE project_id IS NOT NULL ORDER BY updated_at DESC`)
        .all() as unknown as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare(`SELECT * FROM webhooks ORDER BY updated_at DESC`)
        .all() as unknown as Array<Record<string, unknown>>;
    }
    return rows.map((r) => this.mapWebhookRow(r).webhook);
  }

  updateWebhook(
    id: string,
    patch: Partial<{
      name: string;
      slug: string;
      description: string;
      projectId: string | null;
      secret: string;
      enabled: boolean;
      actionMode: WebhookActionMode;
      promptTemplate: string;
      agentName: string;
      modelOverride: string | null;
      workflowTemplateId: string | null;
      vaultFolder: string;
      indexPageIndex: boolean;
      allowMutations: boolean;
      notifyChannels: boolean;
      speakResult: boolean;
      appendToDaily: boolean;
      lastTriggeredAt: string | null;
      lastStatus: AutomationRunStatus | null;
      lastError: string | null;
      incrementTriggerCount: boolean;
    }>
  ): { webhook: WebhookDefinition; secret: string } | undefined {
    const existing = this.getWebhookWithSecret(id);
    if (!existing) return undefined;
    const w = existing.webhook;
    const projectId = patch.projectId !== undefined ? patch.projectId?.trim() || null : w.projectId;
    const scopeKey = projectId ?? "__global__";
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE webhooks
         SET name = ?, slug = ?, scope_key = ?, description = ?, project_id = ?, secret = ?,
             enabled = ?, action_mode = ?, prompt_template = ?, agent_name = ?, model_override = ?,
             workflow_template_id = ?, vault_folder = ?, index_page_index = ?, allow_mutations = ?,
             notify_channels = ?, speak_result = ?, append_to_daily = ?,
             last_triggered_at = ?, last_status = ?, last_error = ?, trigger_count = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : w.name,
        patch.slug !== undefined ? patch.slug.trim().toLowerCase() : w.slug,
        scopeKey,
        patch.description !== undefined ? patch.description.trim() : w.description,
        projectId,
        patch.secret !== undefined ? patch.secret.trim() : existing.secret,
        (patch.enabled !== undefined ? patch.enabled : w.enabled) ? 1 : 0,
        patch.actionMode ?? w.actionMode,
        patch.promptTemplate !== undefined ? patch.promptTemplate : w.promptTemplate,
        patch.agentName !== undefined ? patch.agentName.trim() || "glados" : w.agentName,
        patch.modelOverride !== undefined ? patch.modelOverride?.trim() || null : w.modelOverride,
        patch.workflowTemplateId !== undefined
          ? patch.workflowTemplateId?.trim() || null
          : w.workflowTemplateId,
        patch.vaultFolder !== undefined ? patch.vaultFolder.trim() || "Inbox/Webhooks" : w.vaultFolder,
        (patch.indexPageIndex !== undefined ? patch.indexPageIndex : w.indexPageIndex) ? 1 : 0,
        (patch.allowMutations !== undefined ? patch.allowMutations : w.allowMutations) ? 1 : 0,
        (patch.notifyChannels !== undefined ? patch.notifyChannels : w.notifyChannels) ? 1 : 0,
        (patch.speakResult !== undefined ? patch.speakResult : w.speakResult) ? 1 : 0,
        (patch.appendToDaily !== undefined ? patch.appendToDaily : w.appendToDaily) ? 1 : 0,
        patch.lastTriggeredAt !== undefined ? patch.lastTriggeredAt : w.lastTriggeredAt,
        patch.lastStatus !== undefined ? patch.lastStatus : w.lastStatus,
        patch.lastError !== undefined ? patch.lastError : w.lastError,
        w.triggerCount + (patch.incrementTriggerCount ? 1 : 0),
        now,
        id
      );

    return this.getWebhookWithSecret(id);
  }

  deleteWebhook(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM webhooks WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  private mapFileWatcherRow(row: Record<string, unknown>): FileWatcherDefinition {
    let extensions: string[] = [];
    try {
      const parsed = JSON.parse(String(row.extensions_json ?? "[]"));
      if (Array.isArray(parsed)) extensions = parsed.map(String);
    } catch {
      extensions = [];
    }
    return {
      id: String(row.id),
      name: String(row.name),
      watchPath: String(row.watch_path),
      projectId: row.project_id ? String(row.project_id) : null,
      recursive: Number(row.recursive) === 1,
      extensions,
      debounceMs: Number(row.debounce_ms ?? 1500),
      enabled: Number(row.enabled) === 1,
      actionMode: (String(row.action_mode ?? "omnidoc_vault") as FileWatcherActionMode) || "omnidoc_vault",
      vaultFolder: String(row.vault_folder ?? "Inbox/Watched"),
      indexPageIndex: Number(row.index_page_index) === 1,
      promptTemplate: String(row.prompt_template ?? ""),
      agentName: String(row.agent_name ?? "glados"),
      modelOverride: row.model_override ? String(row.model_override) : null,
      workflowTemplateId: row.workflow_template_id ? String(row.workflow_template_id) : null,
      allowMutations: Number(row.allow_mutations) === 1,
      notifyChannels: Number(row.notify_channels) === 1,
      speakResult: Number(row.speak_result) === 1,
      appendToDaily: Number(row.append_to_daily) === 1,
      lastTriggeredAt: row.last_triggered_at ? String(row.last_triggered_at) : null,
      lastFile: row.last_file ? String(row.last_file) : null,
      lastStatus: row.last_status
        ? (String(row.last_status) as AutomationRunStatus)
        : null,
      lastError: row.last_error ? String(row.last_error) : null,
      triggerCount: Number(row.trigger_count ?? 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  createFileWatcher(input: {
    name: string;
    watchPath: string;
    projectId?: string | null;
    recursive?: boolean;
    extensions?: string[];
    debounceMs?: number;
    enabled?: boolean;
    actionMode?: FileWatcherActionMode;
    vaultFolder?: string;
    indexPageIndex?: boolean;
    promptTemplate?: string;
    agentName?: string;
    modelOverride?: string | null;
    workflowTemplateId?: string | null;
    allowMutations?: boolean;
    notifyChannels?: boolean;
    speakResult?: boolean;
    appendToDaily?: boolean;
  }): FileWatcherDefinition {
    const id = `fw_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const extensions = (input.extensions ?? [".pdf", ".docx", ".xlsx", ".pptx", ".md", ".txt"])
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
      .map((e) => (e === "*" || e.startsWith(".") ? e : `.${e}`));

    this.db
      .prepare(
        `INSERT INTO file_watchers
         (id, name, watch_path, project_id, recursive, extensions_json, debounce_ms, enabled,
          action_mode, vault_folder, index_page_index, prompt_template, agent_name, model_override,
          workflow_template_id, allow_mutations, notify_channels, speak_result, append_to_daily,
          trigger_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        input.watchPath.trim(),
        input.projectId?.trim() || null,
        input.recursive ? 1 : 0,
        JSON.stringify(extensions),
        Math.max(200, Math.min(30_000, input.debounceMs ?? 1500)),
        input.enabled === false ? 0 : 1,
        input.actionMode ?? "omnidoc_vault",
        input.vaultFolder?.trim() || "Inbox/Watched",
        input.indexPageIndex ? 1 : 0,
        input.promptTemplate ?? "",
        input.agentName?.trim() || "glados",
        input.modelOverride?.trim() || null,
        input.workflowTemplateId?.trim() || null,
        input.allowMutations ? 1 : 0,
        input.notifyChannels ? 1 : 0,
        input.speakResult ? 1 : 0,
        input.appendToDaily === false ? 0 : 1,
        now,
        now
      );
    return this.getFileWatcher(id)!;
  }

  getFileWatcher(id: string): FileWatcherDefinition | undefined {
    const row = this.db
      .prepare(`SELECT * FROM file_watchers WHERE id = ?`)
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapFileWatcherRow(row) : undefined;
  }

  listFileWatchers(filter?: { projectId?: string | null; scope?: "all" | "global" | "project" }): FileWatcherDefinition[] {
    let rows: Array<Record<string, unknown>>;
    if (filter?.projectId) {
      rows = this.db
        .prepare(`SELECT * FROM file_watchers WHERE project_id = ? ORDER BY updated_at DESC`)
        .all(filter.projectId) as unknown as Array<Record<string, unknown>>;
    } else if (filter?.scope === "global") {
      rows = this.db
        .prepare(`SELECT * FROM file_watchers WHERE project_id IS NULL ORDER BY updated_at DESC`)
        .all() as unknown as Array<Record<string, unknown>>;
    } else if (filter?.scope === "project") {
      rows = this.db
        .prepare(`SELECT * FROM file_watchers WHERE project_id IS NOT NULL ORDER BY updated_at DESC`)
        .all() as unknown as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare(`SELECT * FROM file_watchers ORDER BY updated_at DESC`)
        .all() as unknown as Array<Record<string, unknown>>;
    }
    return rows.map((r) => this.mapFileWatcherRow(r));
  }

  updateFileWatcher(
    id: string,
    patch: Partial<{
      name: string;
      watchPath: string;
      projectId: string | null;
      recursive: boolean;
      extensions: string[];
      debounceMs: number;
      enabled: boolean;
      actionMode: FileWatcherActionMode;
      vaultFolder: string;
      indexPageIndex: boolean;
      promptTemplate: string;
      agentName: string;
      modelOverride: string | null;
      workflowTemplateId: string | null;
      allowMutations: boolean;
      notifyChannels: boolean;
      speakResult: boolean;
      appendToDaily: boolean;
      lastTriggeredAt: string | null;
      lastFile: string | null;
      lastStatus: AutomationRunStatus | null;
      lastError: string | null;
      incrementTriggerCount: boolean;
    }>
  ): FileWatcherDefinition | undefined {
    const w = this.getFileWatcher(id);
    if (!w) return undefined;
    const now = new Date().toISOString();
    const extensions =
      patch.extensions !== undefined
        ? patch.extensions
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean)
            .map((e) => (e === "*" || e.startsWith(".") ? e : `.${e}`))
        : w.extensions;

    this.db
      .prepare(
        `UPDATE file_watchers
         SET name = ?, watch_path = ?, project_id = ?, recursive = ?, extensions_json = ?,
             debounce_ms = ?, enabled = ?, action_mode = ?, vault_folder = ?, index_page_index = ?,
             prompt_template = ?, agent_name = ?, model_override = ?, workflow_template_id = ?,
             allow_mutations = ?, notify_channels = ?, speak_result = ?, append_to_daily = ?,
             last_triggered_at = ?, last_file = ?, last_status = ?, last_error = ?,
             trigger_count = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : w.name,
        patch.watchPath !== undefined ? patch.watchPath.trim() : w.watchPath,
        patch.projectId !== undefined ? patch.projectId?.trim() || null : w.projectId,
        (patch.recursive !== undefined ? patch.recursive : w.recursive) ? 1 : 0,
        JSON.stringify(extensions),
        patch.debounceMs !== undefined
          ? Math.max(200, Math.min(30_000, patch.debounceMs))
          : w.debounceMs,
        (patch.enabled !== undefined ? patch.enabled : w.enabled) ? 1 : 0,
        patch.actionMode ?? w.actionMode,
        patch.vaultFolder !== undefined ? patch.vaultFolder.trim() || "Inbox/Watched" : w.vaultFolder,
        (patch.indexPageIndex !== undefined ? patch.indexPageIndex : w.indexPageIndex) ? 1 : 0,
        patch.promptTemplate !== undefined ? patch.promptTemplate : w.promptTemplate,
        patch.agentName !== undefined ? patch.agentName.trim() || "glados" : w.agentName,
        patch.modelOverride !== undefined ? patch.modelOverride?.trim() || null : w.modelOverride,
        patch.workflowTemplateId !== undefined
          ? patch.workflowTemplateId?.trim() || null
          : w.workflowTemplateId,
        (patch.allowMutations !== undefined ? patch.allowMutations : w.allowMutations) ? 1 : 0,
        (patch.notifyChannels !== undefined ? patch.notifyChannels : w.notifyChannels) ? 1 : 0,
        (patch.speakResult !== undefined ? patch.speakResult : w.speakResult) ? 1 : 0,
        (patch.appendToDaily !== undefined ? patch.appendToDaily : w.appendToDaily) ? 1 : 0,
        patch.lastTriggeredAt !== undefined ? patch.lastTriggeredAt : w.lastTriggeredAt,
        patch.lastFile !== undefined ? patch.lastFile : w.lastFile,
        patch.lastStatus !== undefined ? patch.lastStatus : w.lastStatus,
        patch.lastError !== undefined ? patch.lastError : w.lastError,
        w.triggerCount + (patch.incrementTriggerCount ? 1 : 0),
        now,
        id
      );

    return this.getFileWatcher(id);
  }

  deleteFileWatcher(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM file_watchers WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  recordAutomationRun(input: {
    sourceType: AutomationSourceType;
    sourceId: string;
    sourceName: string;
    projectId?: string | null;
    triggerSummary: string;
    status: AutomationRunStatus;
    output: string;
    error?: string | null;
    sessionId?: string | null;
    durationMs: number;
  }): AutomationRun {
    const id = `ar_${crypto.randomUUID().slice(0, 12)}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO automation_runs
         (id, source_type, source_id, source_name, project_id, trigger_summary,
          status, output, error, session_id, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sourceType,
        input.sourceId,
        input.sourceName,
        input.projectId ?? null,
        input.triggerSummary,
        input.status,
        input.output,
        input.error ?? null,
        input.sessionId ?? null,
        Math.max(0, Math.round(input.durationMs)),
        createdAt
      );
    return {
      id,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceName: input.sourceName,
      projectId: input.projectId ?? null,
      triggerSummary: input.triggerSummary,
      status: input.status,
      output: input.output,
      error: input.error ?? null,
      sessionId: input.sessionId ?? null,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      createdAt,
    };
  }

  listAutomationRuns(filter?: {
    sourceType?: AutomationSourceType;
    sourceId?: string;
    projectId?: string | null;
    limit?: number;
  }): AutomationRun[] {
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 50));
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.sourceType) {
      where.push("source_type = ?");
      args.push(filter.sourceType);
    }
    if (filter?.sourceId) {
      where.push("source_id = ?");
      args.push(filter.sourceId);
    }
    if (filter?.projectId) {
      where.push("project_id = ?");
      args.push(filter.projectId);
    }
    const sql = `SELECT * FROM automation_runs${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    args.push(limit);
    const rows = this.db.prepare(sql).all(...args) as unknown as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      sourceType: String(row.source_type) as AutomationSourceType,
      sourceId: String(row.source_id),
      sourceName: String(row.source_name),
      projectId: row.project_id ? String(row.project_id) : null,
      triggerSummary: String(row.trigger_summary ?? ""),
      status: String(row.status) as AutomationRunStatus,
      output: String(row.output ?? ""),
      error: row.error ? String(row.error) : null,
      sessionId: row.session_id ? String(row.session_id) : null,
      durationMs: Number(row.duration_ms ?? 0),
      createdAt: String(row.created_at),
    }));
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

