import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import {
  AgentDefinitionSchema,
  ChannelIdSchema,
  type ChatAttachment,
  CronScheduleTypeSchema,
  FileWatcherActionModeSchema,
  ForgedToolCapabilitySchema,
  ForgedToolStatusSchema,
  ForgedToolTestCaseSchema,
  ForkFileModeSchema,
  type GlobalSearchResponse,
  McpServerConfigSchema,
  MemoryProposalCategorySchema,
  OAuthFlowMethodSchema,
  PermissionModeSchema,
  ArtifactTypeSchema,
  ProjectTypeSchema,
  ProviderEntrySchema,
  ReasoningEffortSchema,
  RewindModeSchema,
  type SystemTelemetry,
  WebhookActionModeSchema,
  WebSearchProviderSchema,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";
import type { SecretsStore } from "../config/secrets.js";
import type { OAuthManager } from "../auth/oauth-manager.js";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "../memory/vault.js";
import type { ModelResolver } from "../models/resolver.js";
import type { ModelCatalogService } from "../models/catalog.js";
import { detectInstalledClis } from "../models/cli-language-model.js";
import type { SessionCompactor } from "../engine/compactor.js";
import type { ProjectManager } from "../projects/manager.js";
import type { CheckpointManager } from "../engine/checkpoints.js";
import type { AgentRegistry } from "../agents/loader.js";
import type { SkillsRegistry } from "../skills/loader.js";
import { searchSkillsSh } from "../skills/skills-sh.js";
import type { ToolCatalog } from "../tools/catalog.js";
import type { ToolForgeService } from "../tools/forge.js";
import type { OmniDocService } from "../docs/omnidoc.js";
import type { PageIndexService } from "../docs/pageindex.js";
import type { AutoMemoryService } from "../memory/auto-memory.js";
import type { BrowserService } from "../browser/cdp.js";
import type { HitlGate } from "../engine/hitl.js";
import type { UserInputGate } from "../engine/user-input.js";
import type { LocalWhisperStt } from "../voice/stt.js";
import type { NeuralTtsService } from "../voice/tts.js";
import type { OverlayManager } from "../overlay/manager.js";
import type { McpManager } from "../mcp/manager.js";
import type { CronScheduler } from "../cron/scheduler.js";
import type { ReactiveAutomationService } from "../automation/reactive.js";
import type { ChannelManager } from "../channels/manager.js";
import type { TeamsBotActivity } from "../channels/teams.js";
import type { MemoryConsolidator } from "../memory/consolidator.js";
import type { WindowsIntegrationService } from "../system/windows-integration.js";
import type { PrivacyShield } from "../engine/privacy-shield.js";
import type { JanitorService } from "../system/janitor.js";
import type { ProjectStandardsService } from "../standards/manager.js";
import type { CodeGraphService } from "../code/graph.js";
import { runCodeDiagnostics } from "../code/diagnostics.js";
import type { WorkflowEngine } from "../workflows/engine.js";
import type { ReactEngine } from "../engine/react-loop.js";

export interface AppDependencies {
  configStore: ConfigStore;
  secrets: SecretsStore;
  oauthManager: OAuthManager;
  database: GladosDatabase;
  vault: VaultService;
  modelResolver: ModelResolver;
  modelCatalog?: ModelCatalogService;
  agentRegistry: AgentRegistry;
  skillsRegistry?: SkillsRegistry;
  skillsDir?: string;
  mcpManager?: McpManager;
  mcpConfigFile?: string;
  cronScheduler?: CronScheduler;
  reactiveAutomation?: ReactiveAutomationService;
  channelManager?: ChannelManager;
  memoryConsolidator?: MemoryConsolidator;
  sessionCompactor?: SessionCompactor;
  projectManager?: ProjectManager;
  checkpointManager?: CheckpointManager;
  windowsIntegration?: WindowsIntegrationService;
  privacyShield?: PrivacyShield;
  janitor?: JanitorService;
  standardsService?: ProjectStandardsService;
  codeGraphService?: CodeGraphService;
  workflowEngine?: WorkflowEngine;
  reactEngine?: ReactEngine;
  toolCatalog: ToolCatalog;
  toolForge?: ToolForgeService;
  omniDoc?: OmniDocService;
  pageIndex?: PageIndexService;
  autoMemory?: AutoMemoryService;
  browserService?: BrowserService;
  hitlGate: HitlGate;
  userInputGate?: UserInputGate;
  stt?: LocalWhisperStt;
  tts?: NeuralTtsService;
  overlayManager?: OverlayManager;
  homeDir?: string;
  broadcastWs?: (event: import("@glados/shared").ServerWsMessage) => void;
  webDistDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const ConfigPatchSchema = z.object({
  setupCompleted: z.boolean().optional(),
  defaultModel: z.string().min(3).optional(),
  fastModel: z.string().optional(),
  vaultPath: z.string().min(1).optional(),
  workspacePath: z.string().min(1).optional(),
  projectsRootPath: z.string().min(1).optional(),
  permissionMode: PermissionModeSchema.optional(),
  autoCompactEnabled: z.boolean().optional(),
  autoCompactThresholdPercent: z.number().min(40).max(95).optional(),
  keepRecentMessages: z.number().int().min(2).max(30).optional(),
  webSearchProvider: WebSearchProviderSchema.optional(),
  webSearchSearxngUrl: z.string().optional(),
  dailyCostAlertUsd: z.number().min(0).max(10_000).optional(),
  vaultSemanticSearchEnabled: z.boolean().optional(),
  privacyShieldEnabled: z.boolean().optional(),
  privacyShieldRedactPii: z.boolean().optional(),
  janitorAutoEnabled: z.boolean().optional(),
  janitorScreenshotsDays: z.number().int().min(1).max(365).optional(),
  janitorToolResultsDays: z.number().int().min(1).max(365).optional(),
  janitorTranscriptsDays: z.number().int().min(7).max(3650).optional(),
  activeOutputStyle: z.string().nullable().optional(),
  autoMemoryEnabled: z.boolean().optional(),
  autoMemoryAutoApprove: z.boolean().optional(),
  browserAllowedDomains: z.array(z.string()).optional(),
  browserBlockedDomains: z.array(z.string()).optional(),
});

const SystemAgentModelPatchSchema = z.object({
  model: z.string().nullable(),
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
});

const CompactSessionBodySchema = z.object({
  focus: z.string().max(1000).optional(),
  modelOverride: z.string().optional(),
});

const ProviderUpsertSchema = z.object({
  entry: ProviderEntrySchema,
  apiKey: z.string().optional(),
});

const ModelTestSchema = z.object({
  modelId: z.string().min(3),
});

const SessionCreateSchema = z.object({
  title: z.string().optional(),
  agentName: z.string().optional(),
  modelOverride: z.string().optional(),
  projectId: z.string().nullable().optional(),
});

const SessionPatchSchema = z.object({
  title: z.string().min(1).optional(),
  agentName: z.string().min(1).optional(),
  modelOverride: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
});

const ProjectCreateSchema = z.object({
  name: z.string().min(1),
  rootPath: z.string().optional(),
  description: z.string().optional(),
  type: ProjectTypeSchema.optional(),
  defaultModel: z.string().nullable().optional(),
  defaultAgent: z.string().nullable().optional(),
});

const ProjectPatchSchema = ProjectCreateSchema.partial();

const RewindExecuteSchema = z.object({
  targetMessageId: z.string().min(1),
  mode: RewindModeSchema,
});

const RewindUndoSchema = z.object({
  undoId: z.string().min(1),
});

const ForkExecuteSchema = z.object({
  targetMessageId: z.string().min(1),
  fileMode: ForkFileModeSchema.default("keep_files"),
  title: z.string().max(120).optional(),
});

const VaultWriteSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

const VaultFolderSchema = z.object({
  path: z.string().min(1),
});

const VaultMoveSchema = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
});

const SkillSaveSchema = z.object({
  description: z.string().min(1),
  instructions: z.string().min(1),
  tags: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

const SkillImportSchema = z.object({
  rawMarkdown: z.string().min(1),
  fallbackName: z.string().optional(),
});

const SkillToggleSchema = z.object({
  enabled: z.boolean(),
});

const SkillRegistryInstallSchema = z.object({
  spec: z.string().min(1),
});

const McpImportSchema = z.object({
  rawJson: z.string().min(1),
  autoConnect: z.boolean().optional(),
});

const McpToggleSchema = z.object({
  enabled: z.boolean(),
});

const McpToolCallSchema = z.object({
  fullName: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
});

const CronCreateSchema = z.object({
  name: z.string().min(1),
  prompt: z.string().min(1),
  scheduleType: CronScheduleTypeSchema,
  cronExpr: z.string().nullable().optional(),
  runAt: z.string().nullable().optional(),
  delayMinutes: z.number().positive().optional(),
  enabled: z.boolean().optional(),
  agentName: z.string().optional(),
  modelOverride: z.string().nullable().optional(),
  allowMutations: z.boolean().optional(),
  speakResult: z.boolean().optional(),
  openHud: z.boolean().optional(),
  appendToDaily: z.boolean().optional(),
  workflowTemplateId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
});

const CronPatchSchema = CronCreateSchema.partial();

const CronToggleSchema = z.object({
  enabled: z.boolean(),
});

const ChannelUpdateBodySchema = z.object({
  config: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.string().nullable()).optional(),
});

const ChannelAuthorizeSchema = z.object({
  peerId: z.string().min(1),
});

const ChannelTestSendSchema = z.object({
  targetId: z.string().optional(),
  text: z.string().optional(),
});

const NeuralTtsSpeakSchema = z.object({
  text: z.string().min(1),
  voice: z.string().optional(),
  rate: z.number().min(0.5).max(2).optional(),
  pitch: z.number().min(0.4).max(2).optional(),
});

const AttachmentUploadSchema = z.object({
  name: z.string().min(1).max(200),
  mimeType: z.string().default("application/octet-stream"),
  dataBase64: z.string().min(1),
});

const WindowsAutoStartSchema = z.object({
  enabled: z.boolean(),
});

const WindowsShortcutSchema = z.object({
  target: z.enum(["desktop", "start_menu"]),
  enabled: z.boolean(),
});

const ConsolidateRunSchema = z.object({
  hours: z.number().min(1).max(168).optional(),
  modelOverride: z.string().optional(),
  force: z.boolean().optional(),
});

const ConsolidateScheduleSchema = z.object({
  enabled: z.boolean(),
  cronExpr: z.string().optional(),
});

export function createHonoApp(deps: AppDependencies): Hono {
  const app = new Hono();

  app.use("/api/*", cors());

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 400);
  });

  // --------------------------------------------------------------------------
  // Health & Config
  // --------------------------------------------------------------------------

  app.get("/api/health", (c) => {
    const config = deps.configStore.get();
    return c.json({
      ok: true,
      name: "GLaDOS",
      version: "0.1.0",
      setupCompleted: config.setupCompleted,
      defaultModel: config.defaultModel,
      vaultPath: config.vaultPath,
      workspacePath: config.workspacePath,
    });
  });

  app.get("/api/config", (c) => {
    return c.json({
      config: deps.configStore.get(),
      providers: deps.configStore.listProviders(),
    });
  });

  app.patch("/api/config", async (c) => {
    const body = ConfigPatchSchema.parse(await c.req.json());
    const prevVault = deps.configStore.get().vaultPath;
    const updated = deps.configStore.update(body);
    if (body.vaultPath && path.resolve(body.vaultPath) !== path.resolve(prevVault)) {
      deps.vault.setRoot(updated.vaultPath);
    }
    return c.json({
      config: updated,
      providers: deps.configStore.listProviders(),
    });
  });

  // --------------------------------------------------------------------------
  // Providers & Models
  // --------------------------------------------------------------------------

  app.get("/api/providers", (c) => {
    return c.json({ providers: deps.configStore.listProviders() });
  });

  app.put("/api/providers/:id", async (c) => {
    const id = c.req.param("id");
    const parsed = ProviderUpsertSchema.parse(await c.req.json());
    const status = deps.configStore.upsertProvider(
      { ...parsed.entry, id },
      parsed.apiKey
    );
    return c.json({ provider: status });
  });

  app.delete("/api/providers/:id/key", (c) => {
    const id = c.req.param("id");
    deps.secrets.delete(id);
    const status = deps.configStore.getProviderStatus(id);
    return c.json({ provider: status ?? null });
  });

  app.get("/api/models/discover", async (c) => {
    const [local, clis] = await Promise.all([
      deps.modelResolver.discoverLocalModels(),
      detectInstalledClis(),
    ]);
    return c.json({ local, clis });
  });

  app.get("/api/cli/status", async (c) => {
    const clis = await detectInstalledClis();
    return c.json({ clis });
  });

  app.post("/api/models/test", async (c) => {
    const { modelId } = ModelTestSchema.parse(await c.req.json());
    const result = await deps.modelResolver.testModel(modelId);
    return c.json(result, result.ok ? 200 : 400);
  });

  app.get("/api/models/spec", (c) => {
    const modelId = c.req.query("model")?.trim() || deps.configStore.get().defaultModel;
    if (!deps.modelCatalog) {
      return c.json({
        spec: {
          id: modelId,
          providerId: modelId.split("/")[0] || "unknown",
          modelKey: modelId.split("/").slice(1).join("/") || modelId,
          name: modelId,
          contextWindow: 128_000,
          maxOutputTokens: 8192,
          vision: false,
          toolCall: true,
          reasoning: false,
          reasoningLevels: [],
          source: "builtin",
        },
      });
    }
    return c.json({ spec: deps.modelCatalog.getSpec(modelId) });
  });

  app.get("/api/models/catalog", (c) => {
    if (!deps.modelCatalog) {
      return c.json({
        status: { count: 0, updatedAt: null, source: "builtin", lastError: null },
        spec: null,
      });
    }
    const modelParam = c.req.query("model");
    return c.json({
      status: deps.modelCatalog.getStatus(),
      spec: modelParam ? deps.modelCatalog.getSpec(modelParam) : null,
    });
  });

  app.post("/api/models/catalog/refresh", async (c) => {
    if (!deps.modelCatalog) return c.json({ error: "Model catalog not initialized" }, 503);
    const status = await deps.modelCatalog.syncFromModelsDev(true);
    return c.json({ status });
  });

  // --------------------------------------------------------------------------
  // Subscription OAuth Flows (OpenAI ChatGPT Codex & GitHub Copilot)
  // --------------------------------------------------------------------------

  app.post("/api/auth/oauth/start", async (c) => {
    const body = z.object({ method: OAuthFlowMethodSchema }).parse(await c.req.json());
    const flow = await deps.oauthManager.startFlow(body.method);
    return c.json({ flow });
  });

  app.get("/api/auth/oauth/flow/:flowId", (c) => {
    const flowId = c.req.param("flowId");
    const flow = deps.oauthManager.getFlow(flowId);
    if (!flow) return c.json({ error: "OAuth flow not found" }, 404);
    return c.json({ flow });
  });

  app.post("/api/auth/oauth/cancel/:flowId", (c) => {
    const flowId = c.req.param("flowId");
    const ok = deps.oauthManager.cancelFlow(flowId);
    return c.json({ ok });
  });

  app.post("/api/auth/oauth/gh-import", async (c) => {
    const result = await deps.oauthManager.importGitHubCliToken();
    return c.json(result, result.ok ? 200 : 400);
  });

  app.delete("/api/auth/oauth/:providerId", (c) => {
    const providerId = c.req.param("providerId");
    deps.oauthManager.logout(providerId);
    return c.json({ ok: true, providers: deps.configStore.listProviders() });
  });

  // --------------------------------------------------------------------------
  // Tools & Agents
  // --------------------------------------------------------------------------

  app.get("/api/tools", (c) => {
    return c.json({ tools: deps.toolCatalog.listDescriptors() });
  });

  app.get("/api/agents", (c) => {
    return c.json({ agents: deps.agentRegistry.listAll() });
  });

  app.post("/api/agents", async (c) => {
    const parsed = AgentDefinitionSchema.omit({ isSystem: true, filePath: true, kind: true }).parse(
      await c.req.json()
    );
    const saved = deps.agentRegistry.save(parsed);
    return c.json({ agent: saved }, 201);
  });

  app.put("/api/agents/:name", async (c) => {
    const name = c.req.param("name");
    const body = (await c.req.json()) as Record<string, unknown>;
    const parsed = AgentDefinitionSchema.omit({ isSystem: true, filePath: true, kind: true }).parse({
      ...body,
      name,
    });
    const saved = deps.agentRegistry.save(parsed);
    return c.json({ agent: saved });
  });

  app.patch("/api/agents/system/:name/model", async (c) => {
    const name = c.req.param("name");
    const body = SystemAgentModelPatchSchema.parse(await c.req.json());
    const agent = deps.agentRegistry.setSystemAgentModel(
      name,
      body.model,
      body.reasoningEffort
    );
    return c.json({ agent });
  });

  app.delete("/api/agents/:name", (c) => {
    const name = c.req.param("name");
    const deleted = deps.agentRegistry.delete(name);
    if (!deleted) return c.json({ error: "Agent not found" }, 404);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Chat Sessions
  // --------------------------------------------------------------------------

  app.get("/api/sessions", (c) => {
    return c.json({ sessions: deps.database.listSessions() });
  });

  app.post("/api/sessions", async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const parsed = SessionCreateSchema.parse(raw);
    const session = deps.database.createSession(parsed);
    return c.json({ session }, 201);
  });

  app.patch("/api/sessions/:id", async (c) => {
    const id = c.req.param("id");
    const parsed = SessionPatchSchema.parse(await c.req.json());
    const updated = deps.database.updateSession(id, parsed);
    if (!updated) return c.json({ error: "Session not found" }, 404);
    return c.json({ session: updated });
  });

  app.delete("/api/sessions/:id", (c) => {
    const id = c.req.param("id");
    deps.hitlGate.clearSession(id);
    deps.checkpointManager?.clearSessionUndo(id);
    deps.database.deleteSession(id);
    return c.json({ ok: true });
  });

  app.get("/api/sessions/:id/messages", (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json({
      session,
      messages: deps.database.getMessages(id),
      compactions: deps.database.listCompactions(id),
    });
  });

  app.get("/api/sessions/:id/context", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.sessionCompactor) {
      return c.json({ error: "Session compactor not initialized" }, 503);
    }
    const modelOverride = c.req.query("model") || undefined;
    const status = await deps.sessionCompactor.getContextStatus(id, modelOverride);
    const compactions = deps.database.listCompactions(id);
    return c.json({ status, compactions });
  });

  app.post("/api/sessions/:id/compact", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.sessionCompactor) {
      return c.json({ error: "Session compactor not initialized" }, 503);
    }
    const body = CompactSessionBodySchema.parse(await c.req.json().catch(() => ({})));
    const result = await deps.sessionCompactor.compactSession({
      sessionId: id,
      modelId: body.modelOverride,
      focus: body.focus,
      trigger: "manual",
      force: true,
    });
    deps.broadcastWs?.({
      type: "chat.compacted",
      sessionId: id,
      compactionId: result.compaction.id,
      tokensBefore: result.compaction.tokensBefore,
      tokensAfter: result.compaction.tokensAfter,
      compactedCount: result.compaction.compactedCount,
      trigger: result.compaction.trigger,
      transcriptPath: result.compaction.transcriptPath,
    });
    return c.json({
      compaction: result.compaction,
      status: result.contextStatus,
      compactions: deps.database.listCompactions(id),
    });
  });

  app.get("/api/sessions/:id/transcript", (c) => {
    const id = c.req.param("id");
    if (!deps.sessionCompactor) {
      return c.json({ error: "Session compactor not initialized" }, 503);
    }
    const transcriptPath = c.req.query("path") || undefined;
    const offset = Number(c.req.query("offset") ?? 1) || 1;
    const limit = Number(c.req.query("limit") ?? 400) || 400;
    const res = deps.sessionCompactor.readTranscript({
      sessionId: id,
      transcriptPath,
      offset,
      limit,
    });
    return c.json(res);
  });

  app.get("/api/sessions/:id/checkpoints", (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.checkpointManager) {
      return c.json({ checkpoints: [] });
    }
    return c.json({ checkpoints: deps.checkpointManager.listSessionCheckpoints(id) });
  });

  app.get("/api/sessions/:id/rewind/preview", (c) => {
    const id = c.req.param("id");
    const messageId = c.req.query("messageId");
    if (!messageId) return c.json({ error: "Missing ?messageId= query param" }, 400);
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.checkpointManager) {
      return c.json({ error: "Checkpoint manager not initialized" }, 503);
    }
    const preview = deps.checkpointManager.previewRewind(id, messageId);
    return c.json({ preview });
  });

  app.post("/api/sessions/:id/rewind", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.checkpointManager) {
      return c.json({ error: "Checkpoint manager not initialized" }, 503);
    }
    const body = RewindExecuteSchema.parse(await c.req.json());
    const result = deps.checkpointManager.executeRewind(id, body.targetMessageId, body.mode);
    return c.json({
      result,
      messages: deps.database.getMessages(id),
      compactions: deps.database.listCompactions(id),
      checkpoints: deps.checkpointManager.listSessionCheckpoints(id),
      pendingUndo: deps.checkpointManager.getPendingUndo(id),
    });
  });

  app.get("/api/sessions/:id/rewind/undo", (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json({
      undo: deps.checkpointManager?.getPendingUndo(id) ?? null,
    });
  });

  app.post("/api/sessions/:id/rewind/undo", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.checkpointManager) {
      return c.json({ error: "Checkpoint manager not initialized" }, 503);
    }
    const body = RewindUndoSchema.parse(await c.req.json());
    try {
      const result = deps.checkpointManager.undoRewind(id, body.undoId);
      return c.json({
        result,
        messages: deps.database.getMessages(id),
        compactions: deps.database.listCompactions(id),
        checkpoints: deps.checkpointManager.listSessionCheckpoints(id),
        pendingUndo: deps.checkpointManager.getPendingUndo(id),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 410);
    }
  });

  app.post("/api/sessions/:id/fork", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const body = ForkExecuteSchema.parse(await c.req.json());

    if (deps.checkpointManager) {
      const result = deps.checkpointManager.forkSession(
        id,
        body.targetMessageId,
        body.fileMode,
        body.title
      );
      return c.json({ result }, 201);
    }

    const forked = deps.database.forkSession(id, body.targetMessageId, body.title);
    return c.json(
      {
        result: {
          session: forked.session,
          fileMode: "keep_files",
          copiedMessages: forked.copiedMessages,
          copiedArtifacts: forked.copiedArtifacts,
          restoredFiles: [],
          deletedFiles: [],
          errors: [],
        },
      },
      201
    );
  });

  // --------------------------------------------------------------------------
  // FinOps Usage Telemetry & Web Search Keys (Phase 14)
  // --------------------------------------------------------------------------

  app.get("/api/finops/summary", (c) => {
    const days = Number(c.req.query("days") ?? 30) || 30;
    const alertUsd = deps.configStore.get().dailyCostAlertUsd ?? 0;
    return c.json({
      summary: deps.database.getFinOpsSummary(days, alertUsd),
    });
  });

  app.get("/api/websearch/status", (c) => {
    const cfg = deps.configStore.get();
    return c.json({
      provider: cfg.webSearchProvider ?? "auto",
      searxngUrl: cfg.webSearchSearxngUrl ?? "",
      hasTavilyKey: deps.secrets.has("websearch:tavily"),
      hasBraveKey: deps.secrets.has("websearch:brave"),
    });
  });

  app.put("/api/websearch/keys", async (c) => {
    const body = z
      .object({
        tavilyApiKey: z.string().nullable().optional(),
        braveApiKey: z.string().nullable().optional(),
      })
      .parse(await c.req.json());

    if (body.tavilyApiKey !== undefined) {
      if (body.tavilyApiKey === null || body.tavilyApiKey.trim() === "") {
        deps.secrets.delete("websearch:tavily");
      } else {
        deps.secrets.set("websearch:tavily", body.tavilyApiKey.trim());
      }
    }
    if (body.braveApiKey !== undefined) {
      if (body.braveApiKey === null || body.braveApiKey.trim() === "") {
        deps.secrets.delete("websearch:brave");
      } else {
        deps.secrets.set("websearch:brave", body.braveApiKey.trim());
      }
    }
    return c.json({
      hasTavilyKey: deps.secrets.has("websearch:tavily"),
      hasBraveKey: deps.secrets.has("websearch:brave"),
    });
  });

  // --------------------------------------------------------------------------
  // Artifacts / Live Canvas (Phase 13)
  // --------------------------------------------------------------------------

  app.get("/api/sessions/:id/artifacts", (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json({ artifacts: deps.database.listArtifacts(id) });
  });

  app.post("/api/sessions/:id/artifacts", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const body = z
      .object({
        title: z.string().min(1).max(160),
        type: ArtifactTypeSchema,
        content: z.string(),
        language: z.string().nullable().optional(),
        summary: z.string().max(240).optional(),
      })
      .parse(await c.req.json());

    const artifact = deps.database.createArtifact({
      sessionId: id,
      projectId: session.projectId ?? null,
      title: body.title,
      type: body.type,
      language: body.language ?? null,
      content: body.content,
      summary: body.summary ?? "Creado manualmente por el usuario",
      author: "user",
    });
    deps.broadcastWs?.({
      type: "chat.artifact",
      sessionId: id,
      action: "created",
      artifact,
    });
    return c.json({ artifact }, 201);
  });

  app.get("/api/projects/:id/artifacts", (c) => {
    const id = c.req.param("id");
    return c.json({ artifacts: deps.database.listProjectArtifacts(id) });
  });

  app.get("/api/artifacts/:id", (c) => {
    const id = c.req.param("id");
    const artifact = deps.database.getArtifact(id);
    if (!artifact) return c.json({ error: "Artifact not found" }, 404);
    const versions = deps.database.listArtifactVersions(id);
    return c.json({ artifact, versions });
  });

  app.put("/api/artifacts/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.database.getArtifact(id);
    if (!existing) return c.json({ error: "Artifact not found" }, 404);
    const body = z
      .object({
        title: z.string().min(1).max(160).optional(),
        content: z.string(),
        summary: z.string().max(240).optional(),
      })
      .parse(await c.req.json());

    const artifact = deps.database.updateArtifact(id, {
      title: body.title,
      content: body.content,
      summary: body.summary ?? "Editado manualmente por el usuario",
      author: "user",
    });
    const versions = deps.database.listArtifactVersions(id);
    deps.broadcastWs?.({
      type: "chat.artifact",
      sessionId: artifact.sessionId,
      action: "updated",
      artifact,
    });
    return c.json({ artifact, versions });
  });

  app.delete("/api/artifacts/:id", (c) => {
    const id = c.req.param("id");
    const ok = deps.database.deleteArtifact(id);
    if (!ok) return c.json({ error: "Artifact not found" }, 404);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Interactive Plan Mode, Live Checklist & Inline Review Comments (Phase 18)
  // --------------------------------------------------------------------------

  app.put("/api/sessions/:id/plan-mode", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const body = z
      .object({
        enabled: z.boolean(),
        reason: z.string().optional(),
      })
      .parse(await c.req.json());

    const updated = deps.database.updateSession(id, { planMode: body.enabled });
    deps.broadcastWs?.({
      type: "chat.plan_mode",
      sessionId: id,
      enabled: body.enabled,
      reason: body.reason,
    });
    return c.json({ session: updated, planMode: body.enabled });
  });

  app.get("/api/sessions/:id/plan", (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const plans = deps.database.listSessionPlans(id);
    const plan = plans[0] ?? null;
    const versions = plan ? deps.database.listPlanVersions(plan.id) : [];
    return c.json({
      planMode: Boolean(session.planMode),
      plan,
      plans,
      versions,
    });
  });

  app.get("/api/plans/:id", (c) => {
    const id = c.req.param("id");
    const plan = deps.database.getPlan(id);
    if (!plan) return c.json({ error: "Plan not found" }, 404);
    const versions = deps.database.listPlanVersions(id);
    return c.json({ plan, versions });
  });

  app.put("/api/plans/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.database.getPlan(id);
    if (!existing) return c.json({ error: "Plan not found" }, 404);
    const body = z
      .object({
        title: z.string().min(1).max(180).optional(),
        summary: z.string().optional(),
        content: z.string().optional(),
        steps: z
          .array(
            z.object({
              id: z.string().optional(),
              title: z.string().min(1),
              description: z.string().optional(),
              status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]).optional(),
              note: z.string().optional(),
            })
          )
          .optional(),
        note: z.string().optional(),
      })
      .parse(await c.req.json());

    const plan = deps.database.updatePlan(id, {
      ...body,
      author: "user",
      note: body.note ?? "Editado manualmente por el usuario",
    });
    const versions = deps.database.listPlanVersions(id);
    deps.broadcastWs?.({
      type: "chat.plan",
      sessionId: plan.sessionId,
      action: "updated",
      plan,
    });
    return c.json({ plan, versions });
  });

  app.patch("/api/plans/:id/steps/:stepId", async (c) => {
    const id = c.req.param("id");
    const stepId = c.req.param("stepId");
    const body = z
      .object({
        status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]),
        note: z.string().optional(),
      })
      .parse(await c.req.json());
    try {
      const plan = deps.database.updatePlanStep(id, stepId, body.status, body.note);
      deps.broadcastWs?.({
        type: "chat.plan",
        sessionId: plan.sessionId,
        action: "step_updated",
        plan,
      });
      return c.json({ plan });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  app.post("/api/plans/:id/comments", async (c) => {
    const id = c.req.param("id");
    const body = z
      .object({
        stepId: z.string().nullable().optional(),
        quotedText: z.string().default(""),
        comment: z.string().min(1),
      })
      .parse(await c.req.json());
    try {
      const { plan, comment } = deps.database.addPlanComment(id, body);
      deps.broadcastWs?.({
        type: "chat.plan",
        sessionId: plan.sessionId,
        action: "commented",
        plan,
      });
      return c.json({ plan, comment }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  app.delete("/api/plans/:id/comments/:commentId", (c) => {
    const id = c.req.param("id");
    const commentId = c.req.param("commentId");
    try {
      const plan = deps.database.deletePlanComment(id, commentId);
      deps.broadcastWs?.({
        type: "chat.plan",
        sessionId: plan.sessionId,
        action: "commented",
        plan,
      });
      return c.json({ plan });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  app.post("/api/plans/:id/approve", (c) => {
    const id = c.req.param("id");
    try {
      const plan = deps.database.approvePlan(id);
      deps.broadcastWs?.({
        type: "chat.plan_mode",
        sessionId: plan.sessionId,
        enabled: false,
        reason: "Plan aprobado para ejecución",
      });
      deps.broadcastWs?.({
        type: "chat.plan",
        sessionId: plan.sessionId,
        action: "approved",
        plan,
      });
      return c.json({ plan, planMode: false });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  app.delete("/api/plans/:id", (c) => {
    const id = c.req.param("id");
    const ok = deps.database.deletePlan(id);
    if (!ok) return c.json({ error: "Plan not found" }, 404);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Dynamic Workflows & Parallel Subagents / UltraCode (Phase 21)
  // --------------------------------------------------------------------------

  app.get("/api/sessions/:id/pending-questions", (c) => {
    const id = c.req.param("id");
    const questions = deps.userInputGate?.listPending(id) ?? [];
    return c.json({ questions });
  });

  app.post("/api/questions/:requestId/respond", async (c) => {
    if (!deps.userInputGate) {
      return c.json({ error: "UserInputGate not initialized" }, 503);
    }
    const requestId = c.req.param("requestId");
    const body = z
      .object({
        status: z.enum(["submitted", "cancelled"]),
        answers: z.record(z.string(), z.unknown()).default({}),
        otherTexts: z.record(z.string(), z.string()).optional(),
        additionalContext: z.string().optional(),
      })
      .parse(await c.req.json());
    const result = deps.userInputGate.respond(requestId, body);
    if (!result.ok) {
      return c.json({ error: "Pending question not found or already resolved" }, 404);
    }
    return c.json({ ok: true, response: result.response });
  });

  app.put("/api/sessions/:id/workflows-mode", async (c) => {
    const id = c.req.param("id");
    const session = deps.database.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const body = z.object({ enabled: z.boolean() }).parse(await c.req.json());
    const updated = deps.database.updateSession(id, { workflowsEnabled: body.enabled });
    deps.broadcastWs?.({
      type: "chat.workflows_mode",
      sessionId: id,
      enabled: body.enabled,
    });
    return c.json({ session: updated, workflowsEnabled: body.enabled });
  });

  app.get("/api/workflows/runs", (c) => {
    const sessionId = c.req.query("sessionId") || undefined;
    const projectId = c.req.query("projectId") || undefined;
    const limit = Number(c.req.query("limit") ?? 25) || 25;
    const runs = deps.database.listWorkflowRuns({ sessionId, projectId, limit });
    return c.json({ runs });
  });

  app.get("/api/workflows/runs/:runId", (c) => {
    const run = deps.database.getWorkflowRun(c.req.param("runId"));
    if (!run) return c.json({ error: "Workflow run not found" }, 404);
    return c.json({ run });
  });

  app.post("/api/workflows/runs/:runId/cancel", (c) => {
    const runId = c.req.param("runId");
    const cancelled = deps.workflowEngine?.cancelRun(runId) ?? false;
    const run = deps.database.getWorkflowRun(runId) ?? null;
    if (cancelled && run && run.status === "cancelled") {
      deps.broadcastWs?.({
        type: "workflow.completed",
        sessionId: run.sessionId,
        runId: run.id,
        run,
      });
    }
    return c.json({ ok: cancelled, cancelled, run });
  });

  app.post("/api/workflows/runs/:runId/steer", async (c) => {
    if (!deps.workflowEngine) {
      return c.json({ error: "WorkflowEngine not initialized" }, 503);
    }
    const runId = c.req.param("runId");
    const body = z.object({ text: z.string().min(1).max(2000) }).parse(await c.req.json());
    try {
      const { note, run } = deps.workflowEngine.steerRun(runId, body.text, deps.broadcastWs);
      return c.json({ note, run });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/workflows/runs/:runId/resume", async (c) => {
    if (!deps.workflowEngine) {
      return c.json({ error: "WorkflowEngine not initialized" }, 503);
    }
    const runId = c.req.param("runId");
    const existing = deps.database.getWorkflowRun(runId);
    if (!existing) return c.json({ error: "Workflow run not found" }, 404);
    const body = z
      .object({
        resumeToken: z.string().min(1),
        decision: z.enum(["approve", "reject"]),
        note: z.string().max(1000).optional(),
      })
      .parse(await c.req.json());

    const session = deps.database.getSession(existing.sessionId);
    const project = existing.projectId ? deps.projectManager?.get(existing.projectId) : undefined;
    const wfCtx = deps.reactEngine
      ? deps.reactEngine.createWorkflowExecutionContext({
          sessionId: existing.sessionId,
          projectId: existing.projectId,
          workspaceRoot: project?.rootPath,
          modelOverride: session?.modelOverride ?? undefined,
          planMode: Boolean(session?.planMode),
          emit: (ev) => deps.broadcastWs?.(ev),
        })
      : {
          sessionId: existing.sessionId,
          projectId: existing.projectId,
          workspaceRoot: project?.rootPath ?? deps.configStore.get().workspacePath,
          defaultModel: deps.configStore.get().defaultModel,
          emit: (ev: import("@glados/shared").ServerWsMessage) => deps.broadcastWs?.(ev),
          runChildWorker: async () => {
            throw new Error("ReactEngine not available to spawn workers during resume.");
          },
          callTool: async () => ({ output: "Tool execution unavailable.", isError: true }),
        };

    try {
      const run = await deps.workflowEngine.resumeWorkflow(runId, body, wfCtx);
      return c.json({ run });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/workflows/runs/:runId/workers/:workerId/apply-patch", (c) => {
    if (!deps.workflowEngine) {
      return c.json({ error: "WorkflowEngine not initialized" }, 503);
    }
    const runId = c.req.param("runId");
    const workerId = c.req.param("workerId");
    const existing = deps.database.getWorkflowRun(runId);
    if (!existing) return c.json({ error: "Workflow run not found" }, 404);
    const project = existing.projectId ? deps.projectManager?.get(existing.projectId) : undefined;
    const workspaceRoot = project?.rootPath ?? deps.configStore.get().workspacePath;
    try {
      const { applied, run } = deps.workflowEngine.applyWorkerPatch(
        runId,
        workerId,
        workspaceRoot
      );
      return c.json({
        applied: applied.map((a) => ({ path: a.relativePath, action: a.action })),
        run,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.get("/api/workflows/templates", (c) => {
    if (!deps.workflowEngine) return c.json({ templates: [] });
    const projectId = c.req.query("projectId") || undefined;
    const project = projectId ? deps.projectManager?.get(projectId) : undefined;
    const templates = deps.workflowEngine.listTemplates(project?.rootPath);
    return c.json({ templates });
  });

  app.post("/api/workflows/templates", async (c) => {
    if (!deps.workflowEngine) {
      return c.json({ error: "WorkflowEngine not initialized" }, 503);
    }
    const body = z
      .object({
        id: z.string().optional(),
        name: z.string().min(1).max(120),
        description: z.string().optional(),
        script: z.string().min(1),
        maxConcurrency: z.number().int().min(1).max(16).optional(),
        maxBudgetUsd: z.number().min(0).max(50).optional(),
        scope: z.enum(["global", "project"]).optional(),
        projectId: z.string().optional(),
      })
      .parse(await c.req.json());
    const project = body.projectId ? deps.projectManager?.get(body.projectId) : undefined;
    const template = deps.workflowEngine.saveTemplate(body, project?.rootPath);
    return c.json({ template }, 201);
  });

  app.delete("/api/workflows/templates/:id", (c) => {
    if (!deps.workflowEngine) {
      return c.json({ error: "WorkflowEngine not initialized" }, 503);
    }
    const id = c.req.param("id");
    const scope = c.req.query("scope") === "project" ? "project" : "global";
    const projectId = c.req.query("projectId") || undefined;
    const project = projectId ? deps.projectManager?.get(projectId) : undefined;
    const ok = deps.workflowEngine.deleteTemplate(id, scope, project?.rootPath);
    if (!ok) return c.json({ error: "Template not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/artifacts/:id/save-to-vault", async (c) => {
    const id = c.req.param("id");
    const artifact = deps.database.getArtifact(id);
    if (!artifact) return c.json({ error: "Artifact not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { notePath?: string };
    const slug =
      artifact.title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "artifact";
    const notePath = body.notePath?.trim() || `Artifacts/${slug}.md`;

    const bodyMd =
      artifact.type === "markdown"
        ? artifact.content
        : `\`\`\`${artifact.language || artifact.type}\n${artifact.content}\n\`\`\``;
    const fullNote = [
      "---",
      `title: "${artifact.title.replace(/"/g, '\\"')}"`,
      `tags: [artifact, ${artifact.type}]`,
      `artifact_version: ${artifact.version}`,
      "---",
      "",
      `# ${artifact.title}`,
      "",
      bodyMd,
      "",
    ].join("\n");

    const note = deps.vault.writeNote(notePath, fullNote);
    return c.json({ note });
  });

  app.post("/api/artifacts/:id/save-to-project", async (c) => {
    const id = c.req.param("id");
    const artifact = deps.database.getArtifact(id);
    if (!artifact) return c.json({ error: "Artifact not found" }, 404);
    const body = z
      .object({
        projectId: z.string().nullable().optional(),
        relativePath: z.string().min(1),
      })
      .parse(await c.req.json());

    const targetProjectId = body.projectId ?? artifact.projectId ?? null;
    const project = targetProjectId ? deps.projectManager?.get(targetProjectId) : undefined;
    const baseRoot = path.resolve(project?.rootPath ?? deps.configStore.get().workspacePath);
    const cleanRel = body.relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    const resolvedTarget = path.resolve(baseRoot, cleanRel);
    const relCheck = path.relative(baseRoot, resolvedTarget);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      return c.json({ error: "La ruta debe estar dentro de la carpeta del proyecto." }, 400);
    }

    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
    fs.writeFileSync(resolvedTarget, artifact.content, "utf8");
    return c.json({ savedPath: resolvedTarget, relativePath: relCheck.replace(/\\/g, "/") });
  });

  // --------------------------------------------------------------------------
  // Multi-Workspace / Projects
  // --------------------------------------------------------------------------

  app.get("/api/projects", (c) => {
    if (!deps.projectManager) {
      return c.json({ projects: [] });
    }
    return c.json({ projects: deps.projectManager.list() });
  });

  app.post("/api/projects", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const body = ProjectCreateSchema.parse(await c.req.json());
    const project = deps.projectManager.create(body);
    return c.json({ project }, 201);
  });

  app.post("/api/projects/clone", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const body = z
      .object({
        repoUrl: z.string().min(1),
        parentDir: z.string().optional(),
        folderName: z.string().optional(),
        branch: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        type: ProjectTypeSchema.optional(),
        defaultModel: z.string().nullable().optional(),
        defaultAgent: z.string().nullable().optional(),
      })
      .parse(await c.req.json());
    const project = await deps.projectManager.cloneFromGit(body);
    return c.json({ project }, 201);
  });

  app.post("/api/projects/pick-folder", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const raw = (await c.req.json().catch(() => ({}))) as { initialDir?: string };
    const result = await deps.projectManager.pickFolderNative(
      typeof raw.initialDir === "string" ? raw.initialDir : undefined
    );
    return c.json(result);
  });

  app.patch("/api/projects/:id", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = ProjectPatchSchema.parse(await c.req.json());
    const project = deps.projectManager.update(id, body);
    return c.json({ project });
  });

  app.delete("/api/projects/:id", (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const ok = deps.projectManager.delete(id);
    if (!ok) return c.json({ error: "Project not found" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/projects/:id/tree", (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const relPath = c.req.query("path") ?? "";
    const showHidden = c.req.query("hidden") === "1" || c.req.query("hidden") === "true";
    const result = deps.projectManager.listDirectory(id, relPath, showHidden);
    return c.json(result);
  });

  app.get("/api/projects/:id/file", (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const relPath = c.req.query("path");
    if (!relPath) return c.json({ error: "Missing ?path= query param" }, 400);
    const file = deps.projectManager.readFilePreview(id, relPath);
    return c.json({ file });
  });

  app.put("/api/projects/:id/file", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        path: z.string().min(1),
        content: z.string(),
        expectedMtimeMs: z.number().optional(),
      })
      .parse(await c.req.json());
    try {
      const file = deps.projectManager.writeProjectFile(
        id,
        body.path,
        body.content,
        body.expectedMtimeMs
      );
      return c.json({ file });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("cambió en disco") ? 409 : 400;
      return c.json({ error: msg }, status);
    }
  });

  app.post("/api/projects/:id/entry", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        path: z.string().min(1),
        kind: z.enum(["file", "dir"]),
        content: z.string().optional(),
      })
      .parse(await c.req.json());
    try {
      const entry = deps.projectManager.createProjectEntry(
        id,
        body.path,
        body.kind,
        body.content
      );
      return c.json({ entry }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("Ya existe") ? 409 : 400;
      return c.json({ error: msg }, status);
    }
  });

  app.patch("/api/projects/:id/entry", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        fromPath: z.string().min(1),
        toPath: z.string().min(1),
      })
      .parse(await c.req.json());
    try {
      const entry = deps.projectManager.renameProjectEntry(id, body.fromPath, body.toPath);
      return c.json({ entry });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("Ya existe") ? 409 : 400;
      return c.json({ error: msg }, status);
    }
  });

  app.delete("/api/projects/:id/entry", (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const relPath = c.req.query("path");
    if (!relPath) return c.json({ error: "Missing ?path= query param" }, 400);
    try {
      const result = deps.projectManager.deleteProjectEntry(id, relPath);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.get("/api/projects/:id/instructions", (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    return c.json(deps.projectManager.getInstructionsFile(id));
  });

  app.put("/api/projects/:id/instructions", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        content: z.string(),
        fileName: z.string().optional(),
      })
      .parse(await c.req.json());
    const saved = deps.projectManager.saveInstructionsFile(id, body.content, body.fileName);
    return c.json(saved);
  });

  app.get("/api/projects/:id/git", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const git = await deps.projectManager.getGitSummary(id);
    return c.json({ git });
  });

  app.get("/api/projects/:id/git/diff", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const relPath = c.req.query("path");
    if (!relPath) return c.json({ error: "Missing ?path= query param" }, 400);
    const staged = c.req.query("staged") === "1" || c.req.query("staged") === "true";
    const diff = await deps.projectManager.getFileGitDiff(id, relPath, staged);
    return c.json({ diff });
  });

  app.post("/api/projects/:id/git/stage", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        path: z.string().min(1),
        action: z.enum(["stage", "unstage"]),
      })
      .parse(await c.req.json());
    const git = await deps.projectManager.stageGitFile(id, body.path, body.action);
    return c.json({ git });
  });

  app.post("/api/projects/:id/git/init", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        defaultBranch: z.string().optional(),
        remoteUrl: z.string().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const result = await deps.projectManager.initGitRepo(id, body);
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/projects/:id/git/remote", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        url: z.string().min(1),
        name: z.string().optional(),
      })
      .parse(await c.req.json());
    try {
      const result = await deps.projectManager.setGitRemote(id, body.url, body.name);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/projects/:id/git/commit", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        message: z.string().min(1),
        stageAll: z.boolean().optional(),
      })
      .parse(await c.req.json());
    try {
      const result = await deps.projectManager.commitGit(id, body.message, Boolean(body.stageAll));
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/projects/:id/git/push", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    try {
      const result = await deps.projectManager.pushGit(id);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/projects/:id/git/pull", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    try {
      const result = await deps.projectManager.pullGit(id);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/projects/:id/git/branch", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const id = c.req.param("id");
    const body = z
      .object({
        name: z.string().min(1),
        create: z.boolean().optional(),
      })
      .parse(await c.req.json());
    try {
      const result = await deps.projectManager.checkoutGitBranch(
        id,
        body.name,
        Boolean(body.create)
      );
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // --------------------------------------------------------------------------
  // Code Intelligence, Deterministic Code Graph & Diagnostics (Phase 20)
  // --------------------------------------------------------------------------

  app.get("/api/projects/:id/code-graph", (c) => {
    if (!deps.projectManager || !deps.codeGraphService) {
      return c.json({ error: "CodeGraphService not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const forceRefresh = c.req.query("refresh") === "1" || c.req.query("refresh") === "true";
    const view = c.req.query("view") === "symbols" ? "symbols" : "files";
    const graph = deps.codeGraphService.buildGraph(project.rootPath, { forceRefresh, view });
    return c.json({ graph });
  });

  app.get("/api/projects/:id/code-graph/impact", (c) => {
    if (!deps.projectManager || !deps.codeGraphService) {
      return c.json({ error: "CodeGraphService not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const target = c.req.query("target")?.trim();
    if (!target) return c.json({ error: "Missing ?target= query param" }, 400);
    const hops = Math.min(3, Math.max(1, Number(c.req.query("hops") ?? 2) || 2));
    const impact = deps.codeGraphService.getImpact(project.rootPath, target, hops);
    return c.json({ impact });
  });

  app.get("/api/projects/:id/diagnostics", async (c) => {
    if (!deps.projectManager) {
      return c.json({ error: "Project manager not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const subdir = c.req.query("subdir") || undefined;
    const result = await runCodeDiagnostics(project.rootPath, subdir);
    return c.json(result);
  });

  // --------------------------------------------------------------------------
  // Open Agentic Standards Interoperability (Phase 16)
  // --------------------------------------------------------------------------

  app.get("/api/standards/workspace", (c) => {
    if (!deps.standardsService) {
      return c.json({ error: "Standards service not initialized" }, 503);
    }
    const projectId = c.req.query("projectId");
    const project = projectId && deps.projectManager ? deps.projectManager.get(projectId) : undefined;
    const rootPath = project?.rootPath ?? deps.configStore.get().workspacePath;
    return c.json({ standards: deps.standardsService.resolve(rootPath).snapshot });
  });

  app.get("/api/projects/:id/standards", (c) => {
    if (!deps.projectManager || !deps.standardsService) {
      return c.json({ error: "Standards service not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    return c.json({ standards: deps.standardsService.resolve(project.rootPath).snapshot });
  });

  app.put("/api/projects/:id/standards/trust", async (c) => {
    if (!deps.projectManager || !deps.standardsService) {
      return c.json({ error: "Standards service not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = z.object({ trusted: z.boolean() }).parse(await c.req.json());
    deps.standardsService.setTrusted(project.rootPath, body.trusted);
    return c.json({ standards: deps.standardsService.resolve(project.rootPath).snapshot });
  });

  app.put("/api/projects/:id/standards/permissions", async (c) => {
    if (!deps.projectManager || !deps.standardsService) {
      return c.json({ error: "Standards service not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = z
      .object({
        allow: z.array(z.string()).default([]),
        ask: z.array(z.string()).default([]),
        deny: z.array(z.string()).default([]),
        scope: z.enum(["local", "shared"]).default("local"),
      })
      .parse(await c.req.json());
    const res = deps.standardsService.savePermissions(
      project.rootPath,
      { allow: body.allow, ask: body.ask, deny: body.deny },
      body.scope
    );
    return c.json({ filePath: res.filePath, standards: res.snapshot });
  });

  app.post("/api/projects/:id/standards/mcp/import", async (c) => {
    if (!deps.projectManager || !deps.standardsService || !deps.mcpManager) {
      return c.json({ error: "Standards or MCP manager not initialized" }, 503);
    }
    const project = deps.projectManager.get(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    if (!deps.standardsService.isTrusted(project.rootPath)) {
      return c.json(
        { error: "Confía primero en este proyecto antes de activar sus servidores .mcp.json." },
        403
      );
    }
    const configs = deps.standardsService.getDiscoveredMcpConfigs(project.rootPath);
    const imported: string[] = [];
    for (const srv of configs) {
      await deps.mcpManager.upsertServer(srv);
      imported.push(srv.name);
    }
    return c.json({ imported, count: imported.length });
  });

  // --------------------------------------------------------------------------
  // Obsidian Vault Memory
  // --------------------------------------------------------------------------

  app.get("/api/vault/notes", (c) => {
    return c.json({
      vaultPath: deps.vault.getRoot(),
      notes: deps.vault.listNotes(),
      folders: deps.vault.listFolders(),
    });
  });

  app.get("/api/vault/folders", (c) => {
    return c.json({ folders: deps.vault.listFolders() });
  });

  app.post("/api/vault/folders", async (c) => {
    const parsed = VaultFolderSchema.parse(await c.req.json());
    const folder = deps.vault.createFolder(parsed.path);
    return c.json({ folder, folders: deps.vault.listFolders() }, 201);
  });

  app.post("/api/vault/move", async (c) => {
    const parsed = VaultMoveSchema.parse(await c.req.json());
    const note = deps.vault.moveNote(parsed.fromPath, parsed.toPath);
    return c.json({ note });
  });

  app.get("/api/vault/graph", (c) => {
    const includeTagEdges = c.req.query("tags") === "1" || c.req.query("tags") === "true";
    const includePhantoms = c.req.query("phantoms") !== "0" && c.req.query("phantoms") !== "false";
    const graph = deps.vault.getGraph({ includeTagEdges, includePhantoms });
    return c.json({ graph });
  });

  app.get("/api/vault/search", async (c) => {
    const query = c.req.query("q") ?? "";
    const results = query.trim()
      ? await deps.vault.searchHybrid(query, 20, { allowModelLoad: false })
      : [];
    return c.json({ results });
  });

  app.get("/api/vault/semantic/status", (c) => {
    return c.json({ status: deps.vault.getSemanticStatus() });
  });

  app.post("/api/vault/semantic/index", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const result = await deps.vault.indexSemanticAll(Boolean(body.force));
    return c.json(result);
  });

  // --------------------------------------------------------------------------
  // PrivacyShield & Janitor Maintenance (Phase 15)
  // --------------------------------------------------------------------------

  app.get("/api/privacy/status", (c) => {
    if (!deps.privacyShield) {
      const cfg = deps.configStore.get();
      return c.json({
        status: {
          enabled: cfg.privacyShieldEnabled,
          redactPii: cfg.privacyShieldRedactPii,
          totalRedactions: 0,
          byCategory: {},
          recentEvents: [],
        },
      });
    }
    return c.json({ status: deps.privacyShield.getStatus() });
  });

  app.post("/api/privacy/test", async (c) => {
    const body = z
      .object({
        text: z.string(),
        redactPii: z.boolean().optional(),
      })
      .parse(await c.req.json());
    if (!deps.privacyShield) {
      return c.json({ error: "PrivacyShield not initialized" }, 503);
    }
    return c.json({ result: deps.privacyShield.testRedaction(body.text, body.redactPii) });
  });

  app.get("/api/system/janitor/status", (c) => {
    if (!deps.janitor) {
      return c.json({ error: "Janitor service not initialized" }, 503);
    }
    return c.json({ status: deps.janitor.getStatus() });
  });

  app.post("/api/system/janitor/run", async (c) => {
    if (!deps.janitor) {
      return c.json({ error: "Janitor service not initialized" }, 503);
    }
    const body = z
      .object({
        vacuum: z.boolean().optional(),
        dryRun: z.boolean().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    const report = deps.janitor.runCleanup({
      vacuum: body.vacuum ?? true,
      dryRun: body.dryRun ?? false,
    });
    return c.json({ report, status: deps.janitor.getStatus() });
  });

  app.get("/api/vault/note", (c) => {
    const notePath = c.req.query("path");
    if (!notePath) return c.json({ error: "Missing ?path= query param" }, 400);
    const note = deps.vault.readNote(notePath);
    if (!note) return c.json({ error: "Note not found" }, 404);
    return c.json({ note });
  });

  app.put("/api/vault/note", async (c) => {
    const parsed = VaultWriteSchema.parse(await c.req.json());
    const note = deps.vault.writeNote(parsed.path, parsed.content);
    return c.json({ note });
  });

  app.delete("/api/vault/note", (c) => {
    const notePath = c.req.query("path");
    if (!notePath) return c.json({ error: "Missing ?path= query param" }, 400);
    const ok = deps.vault.deleteNote(notePath);
    if (!ok) return c.json({ error: "Note not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/vault/reindex", (c) => {
    const count = deps.vault.reindexAll();
    return c.json({ ok: true, count });
  });

  app.get("/api/vault/consolidate/status", (c) => {
    if (!deps.memoryConsolidator) {
      return c.json({ error: "Memory consolidator not initialized" }, 503);
    }
    return c.json({ status: deps.memoryConsolidator.getStatus() });
  });

  app.post("/api/vault/consolidate", async (c) => {
    if (!deps.memoryConsolidator) {
      return c.json({ error: "Memory consolidator not initialized" }, 503);
    }
    const body = ConsolidateRunSchema.parse(await c.req.json().catch(() => ({})));
    const result = await deps.memoryConsolidator.consolidate(body);
    return c.json(result);
  });

  app.post("/api/vault/consolidate/schedule", async (c) => {
    if (!deps.memoryConsolidator) {
      return c.json({ error: "Memory consolidator not initialized" }, 503);
    }
    const body = ConsolidateScheduleSchema.parse(await c.req.json());
    const status = deps.memoryConsolidator.configureNightlySchedule(body);
    return c.json({ status });
  });

  // --------------------------------------------------------------------------
  // Global Search (Ctrl+K Command Palette) & System Telemetry
  // --------------------------------------------------------------------------

  app.get("/api/search", (c) => {
    const query = (c.req.query("q") ?? "").trim();
    const limit = Math.max(1, Math.min(20, Number(c.req.query("limit") ?? 6) || 6));
    const lower = query.toLowerCase();

    if (!query) {
      const empty: GlobalSearchResponse = {
        query: "",
        chats: [],
        vault: [],
        skills: [],
        mcp: [],
        cron: [],
        agents: [],
      };
      return c.json(empty);
    }

    // 1. Chats (FTS5 + title fallback)
    const chatHits = deps.database.searchMessagesDetailed(query, limit);
    const seenSessions = new Set(chatHits.map((h) => h.sessionId));
    if (chatHits.length < limit) {
      for (const s of deps.database.listSessions()) {
        if (chatHits.length >= limit) break;
        if (seenSessions.has(s.id)) continue;
        if (s.title.toLowerCase().includes(lower)) {
          chatHits.push({
            sessionId: s.id,
            sessionTitle: s.title,
            messageId: s.id,
            role: "system",
            snippet: `Sesión: ${s.title}`,
            createdAt: s.updatedAt,
          });
          seenSessions.add(s.id);
        }
      }
    }

    // 2. Vault (FTS5 + path/title substring fallback)
    const vaultHits = deps.vault.search(query, limit);
    const seenVault = new Set(vaultHits.map((v) => v.path));
    if (vaultHits.length < limit) {
      for (const n of deps.vault.listNotes()) {
        if (vaultHits.length >= limit) break;
        if (seenVault.has(n.path)) continue;
        if (
          n.path.toLowerCase().includes(lower) ||
          n.title.toLowerCase().includes(lower) ||
          n.tags.some((t) => t.toLowerCase().includes(lower))
        ) {
          vaultHits.push({
            path: n.path,
            title: n.title,
            snippet: n.path,
            score: 0,
            tags: n.tags,
          });
          seenVault.add(n.path);
        }
      }
    }

    // 3. Skills
    const skills = (deps.skillsRegistry ? deps.skillsRegistry.listSummaries() : [])
      .filter(
        (s) =>
          s.name.toLowerCase().includes(lower) ||
          s.description.toLowerCase().includes(lower) ||
          s.tags.some((t) => t.toLowerCase().includes(lower))
      )
      .slice(0, limit)
      .map((s) => ({
        name: s.name,
        description: s.description,
        tags: s.tags,
        enabled: s.enabled,
        source: s.source,
      }));

    // 4. MCP servers & tools
    const mcp: GlobalSearchResponse["mcp"] = [];
    if (deps.mcpManager) {
      for (const srv of deps.mcpManager.listStatuses()) {
        if (mcp.length >= limit) break;
        if (srv.config.name.toLowerCase().includes(lower)) {
          mcp.push({
            serverName: srv.config.name,
            toolName: null,
            fullName: srv.config.name,
            description: `${srv.config.transport.toUpperCase()} · ${srv.toolCount} herramientas`,
            status: srv.status,
          });
        }
        for (const t of srv.tools) {
          if (mcp.length >= limit) break;
          if (
            t.fullName.toLowerCase().includes(lower) ||
            t.originalName.toLowerCase().includes(lower) ||
            t.description.toLowerCase().includes(lower)
          ) {
            mcp.push({
              serverName: srv.config.name,
              toolName: t.originalName,
              fullName: t.fullName,
              description: t.description,
              status: srv.status,
            });
          }
        }
      }
    }

    // 5. Cron routines
    const cron = (deps.cronScheduler ? deps.cronScheduler.listJobs() : [])
      .filter(
        (j) =>
          j.name.toLowerCase().includes(lower) ||
          j.prompt.toLowerCase().includes(lower) ||
          (j.cronExpr ?? "").toLowerCase().includes(lower)
      )
      .slice(0, limit)
      .map((j) => ({
        id: j.id,
        name: j.name,
        prompt: j.prompt,
        scheduleType: j.scheduleType,
        enabled: j.enabled,
        nextRunAt: j.nextRunAt,
      }));

    // 6. Agents
    const agents = deps.agentRegistry
      .listAll()
      .filter(
        (a) =>
          a.name.toLowerCase().includes(lower) ||
          a.displayName.toLowerCase().includes(lower) ||
          a.description.toLowerCase().includes(lower)
      )
      .slice(0, limit)
      .map((a) => ({
        name: a.name,
        displayName: a.displayName,
        description: a.description,
        model: a.model,
      }));

    const payload: GlobalSearchResponse = {
      query,
      chats: chatHits,
      vault: vaultHits,
      skills,
      mcp,
      cron,
      agents,
    };
    return c.json(payload);
  });

  app.get("/api/system/telemetry", (c) => {
    const dbStats = deps.database.getStats();
    const notes = deps.vault.listNotes();
    const folders = deps.vault.listFolders();
    const skills = deps.skillsRegistry ? deps.skillsRegistry.listSummaries() : [];
    const mcpServers = deps.mcpManager ? deps.mcpManager.listStatuses() : [];
    const cronJobs = deps.cronScheduler ? deps.cronScheduler.listJobs() : [];
    const channels = deps.channelManager ? deps.channelManager.listStatuses() : [];
    const consolidation = deps.memoryConsolidator?.getStatus();

    const telemetry: SystemTelemetry = {
      daemonOnline: true,
      uptimeSec: Math.floor(process.uptime()),
      defaultModel: deps.configStore.get().defaultModel,
      vaultNotes: notes.length,
      vaultFolders: folders.length,
      sessionsCount: dbStats.sessionsCount,
      messagesCount: dbStats.messagesCount,
      skillsEnabled: skills.filter((s) => s.enabled).length,
      skillsTotal: skills.length,
      mcpConnected: mcpServers.filter((s) => s.status === "connected").length,
      mcpTotal: mcpServers.length,
      mcpTools: mcpServers.reduce((acc, s) => acc + s.toolCount, 0),
      cronActive: cronJobs.filter((j) => j.enabled).length,
      cronTotal: cronJobs.length,
      channelsConnected: channels.filter((ch) => ch.state === "connected").length,
      channelsTotal: channels.length,
      lastConsolidationAt: consolidation?.lastRunAt ?? null,
      pendingMemoryMessages: consolidation?.pendingMessages ?? 0,
    };
    return c.json({ telemetry });
  });

  // --------------------------------------------------------------------------
  // Local Voice STT (Whisper via Transformers.js)
  // --------------------------------------------------------------------------

  app.get("/api/voice/status", (c) => {
    if (!deps.stt) {
      return c.json({
        ready: false,
        loading: false,
        model: "disabled",
        cacheDir: "",
        error: "Local STT service not initialized",
      });
    }
    return c.json(deps.stt.getStatus());
  });

  app.post("/api/voice/warmup", async (c) => {
    if (!deps.stt) return c.json({ error: "Local STT not available" }, 503);
    await deps.stt.ensureLoaded();
    return c.json({ ok: true, status: deps.stt.getStatus() });
  });

  app.post("/api/voice/model", async (c) => {
    if (!deps.stt) return c.json({ error: "Local STT not available" }, 503);
    const body = z.object({ model: z.string().min(3) }).parse(await c.req.json());
    const status = await deps.stt.setModel(body.model);
    return c.json({ ok: true, status });
  });

  app.post("/api/voice/transcribe", async (c) => {
    if (!deps.stt) return c.json({ error: "Local STT not available" }, 503);
    const lang = c.req.query("lang") ?? "spanish";
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength === 0) {
      return c.json({ error: "Empty audio payload" }, 400);
    }
    if (buf.byteLength > 12 * 1024 * 1024) {
      return c.json({ error: "Audio payload too large (max 12MB)" }, 413);
    }
    const result = await deps.stt.transcribePcm16(buf, lang);
    if (result.text) {
      console.log(
        `[GLaDOS STT] ${result.audioSeconds}s -> "${result.text}" (${result.durationMs}ms)`
      );
    }
    return c.json(result);
  });

  app.get("/api/voice/tts/voices", (c) => {
    return c.json({
      available: Boolean(deps.tts),
      voices: deps.tts ? deps.tts.listVoices() : [],
    });
  });

  // Shared Voice Preferences & Acoustic Wake Templates (synced across Browser <-> Electron Overlay)
  const voicePrefsFile = deps.homeDir
    ? path.join(deps.homeDir, "voice-prefs.json")
    : null;

  app.get("/api/voice/prefs", (c) => {
    if (!voicePrefsFile || !fs.existsSync(voicePrefsFile)) {
      return c.json({ prefs: null });
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(voicePrefsFile, "utf8")) as Record<string, unknown>;
      return c.json({ prefs: parsed });
    } catch {
      return c.json({ prefs: null });
    }
  });

  app.put("/api/voice/prefs", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      prefs?: Record<string, unknown>;
    } | null;
    if (!body?.prefs || typeof body.prefs !== "object") {
      return c.json({ error: "Invalid prefs payload" }, 400);
    }
    if (voicePrefsFile) {
      fs.mkdirSync(path.dirname(voicePrefsFile), { recursive: true });
      fs.writeFileSync(voicePrefsFile, JSON.stringify(body.prefs, null, 2) + "\n", "utf8");
    }
    deps.broadcastWs?.({
      type: "voice.prefs_updated",
      prefs: body.prefs,
    });
    return c.json({ ok: true, prefs: body.prefs });
  });

  app.post("/api/voice/tts/speak", async (c) => {
    if (!deps.tts) return c.json({ error: "Neural TTS not initialized" }, 503);
    const body = NeuralTtsSpeakSchema.parse(await c.req.json());
    const mp3 = await deps.tts.synthesize({
      text: body.text,
      voice: body.voice,
      rate: body.rate,
      pitch: body.pitch,
    });
    return new Response(new Uint8Array(mp3), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      },
    });
  });

  // --------------------------------------------------------------------------
  // Multimodal Chat Attachments (Images, PDF/Office/EPUB/Audio/Video via OmniDoc, Text/Code)
  // --------------------------------------------------------------------------

  app.post("/api/chat/attachments", async (c) => {
    const body = AttachmentUploadSchema.parse(await c.req.json());
    const cleanBase64 = body.dataBase64.replace(/^data:[^;]+;base64,/, "").trim();
    const buffer = Buffer.from(cleanBase64, "base64");
    if (buffer.byteLength === 0) {
      return c.json({ error: "Archivo adjunto vacío." }, 400);
    }
    if (buffer.byteLength > 25 * 1024 * 1024) {
      return c.json({ error: "Archivo demasiado grande (máximo 25 MB)." }, 413);
    }

    const lowerName = body.name.toLowerCase();
    const mime = body.mimeType.toLowerCase();

    if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/.test(lowerName)) {
      const resolvedMime = mime.startsWith("image/")
        ? mime
        : lowerName.endsWith(".png")
          ? "image/png"
          : lowerName.endsWith(".webp")
            ? "image/webp"
            : "image/jpeg";
      const attachment: ChatAttachment = {
        id: crypto.randomUUID(),
        name: body.name,
        mimeType: resolvedMime,
        kind: "image",
        size: buffer.byteLength,
        dataBase64: cleanBase64,
      };
      return c.json({ attachment });
    }

    const isRichDoc =
      mime === "application/pdf" ||
      /\.(pdf|docx|xlsx|xls|ods|csv|tsv|pptx|epub|html?|mp3|wav|ogg|opus|m4a|flac|mp4|mkv|webm|mov)$/.test(
        lowerName
      ) ||
      mime.startsWith("audio/") ||
      mime.startsWith("video/");

    if (isRichDoc && deps.omniDoc) {
      const converted = await deps.omniDoc.convert({
        buffer,
        fileName: body.name,
        mimeType: mime,
        includeFrontmatter: false,
      });
      const clipped = converted.bodyMarkdown.slice(0, 48_000);
      const attachment: ChatAttachment = {
        id: crypto.randomUUID(),
        name: body.name,
        mimeType: mime || "application/octet-stream",
        kind: converted.metadata.format === "pdf" ? "pdf" : "text",
        size: buffer.byteLength,
        textContent:
          clipped ||
          `[Documento "${body.name}" (${converted.metadata.format}) sin texto extraíble]`,
      };
      return c.json({
        attachment,
        totalPages: converted.metadata.pageCount ?? 0,
        format: converted.metadata.format,
        warnings: converted.metadata.warnings,
      });
    }

    if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
      const { extractText } = await import("unpdf");
      const extracted = await extractText(new Uint8Array(buffer), { mergePages: true });
      const rawText = Array.isArray(extracted.text)
        ? extracted.text.join("\n\n")
        : String(extracted.text ?? "");
      const clipped = rawText.trim().slice(0, 36_000);
      const attachment: ChatAttachment = {
        id: crypto.randomUUID(),
        name: body.name,
        mimeType: "application/pdf",
        kind: "pdf",
        size: buffer.byteLength,
        textContent:
          clipped ||
          `[PDF "${body.name}" (${extracted.totalPages ?? 0} páginas) sin texto extraíble; puede ser un PDF escaneado como imagen]`,
      };
      return c.json({ attachment, totalPages: extracted.totalPages ?? 0 });
    }

    // Text / Markdown / JSON / Source code
    const textContent = buffer.toString("utf8").slice(0, 48_000);
    const attachment: ChatAttachment = {
      id: crypto.randomUUID(),
      name: body.name,
      mimeType: mime || "text/plain",
      kind: "text",
      size: buffer.byteLength,
      textContent,
    };
    return c.json({ attachment });
  });

  // --------------------------------------------------------------------------
  // OmniDoc Universal Markdown Converter (Phase 26)
  // --------------------------------------------------------------------------

  const OmniDocConvertBodySchema = z.object({
    source: z.string().optional(),
    fileName: z.string().optional(),
    mimeType: z.string().optional(),
    dataBase64: z.string().optional(),
    saveToVault: z.boolean().optional(),
    vaultFolder: z.string().optional(),
    titleOverride: z.string().optional(),
    language: z.string().optional(),
    describeImages: z.boolean().optional(),
    includeFrontmatter: z.boolean().optional(),
    indexPageIndex: z.boolean().optional(),
    useLlmSummaries: z.boolean().optional(),
  });

  app.get("/api/omnidoc/capabilities", async (c) => {
    if (!deps.omniDoc) return c.json({ error: "OmniDoc service not initialized" }, 503);
    const capabilities = await deps.omniDoc.getCapabilities();
    return c.json({ capabilities });
  });

  app.post("/api/omnidoc/convert", async (c) => {
    if (!deps.omniDoc) return c.json({ error: "OmniDoc service not initialized" }, 503);
    const body = OmniDocConvertBodySchema.parse(await c.req.json());
    let buffer: Buffer | undefined;
    if (body.dataBase64) {
      const clean = body.dataBase64.replace(/^data:[^;]+;base64,/, "").trim();
      buffer = Buffer.from(clean, "base64");
      if (buffer.byteLength > 25 * 1024 * 1024) {
        return c.json({ error: "Archivo demasiado grande (máximo 25 MB)." }, 413);
      }
    }
    const result = await deps.omniDoc.convert({
      source: body.source,
      buffer,
      fileName: body.fileName,
      mimeType: body.mimeType,
      workspaceRoot: deps.configStore.get().workspacePath,
      saveToVault: Boolean(body.saveToVault),
      vaultFolder: body.vaultFolder,
      titleOverride: body.titleOverride,
      language: body.language,
      describeImages: Boolean(body.describeImages),
      includeFrontmatter: body.includeFrontmatter,
    });

    let pageIndexDoc = null;
    if (body.indexPageIndex && deps.pageIndex) {
      const indexed = await deps.pageIndex.indexDocument({
        markdown: result.bodyMarkdown,
        title: result.metadata.title,
        source: result.metadata.source,
        format: result.metadata.format,
        useLlmSummaries: Boolean(body.useLlmSummaries),
      });
      pageIndexDoc = indexed.doc;
    }

    return c.json({ result, pageIndexDoc });
  });

  // --------------------------------------------------------------------------
  // PageIndex — Native Vectorless Reasoning-Based Tree RAG (Phase 27)
  // --------------------------------------------------------------------------

  const PageIndexIndexBodySchema = z.object({
    source: z.string().optional(),
    fileName: z.string().optional(),
    mimeType: z.string().optional(),
    dataBase64: z.string().optional(),
    vaultNotePath: z.string().optional(),
    markdown: z.string().optional(),
    title: z.string().optional(),
    projectId: z.string().nullable().optional(),
    saveToVault: z.boolean().optional(),
    vaultFolder: z.string().optional(),
    language: z.string().optional(),
    useLlmSummaries: z.boolean().optional(),
  });

  const PageIndexQueryBodySchema = z.object({
    query: z.string().min(1).max(2000),
    docId: z.string().optional(),
    projectId: z.string().optional(),
    maxNodes: z.number().int().min(1).max(10).optional(),
    useLlm: z.boolean().optional(),
  });

  app.get("/api/pageindex/docs", (c) => {
    if (!deps.pageIndex) return c.json({ docs: [] });
    const projectId = c.req.query("projectId") || undefined;
    return c.json({ docs: deps.pageIndex.listDocs(projectId ? { projectId } : undefined) });
  });

  app.post("/api/pageindex/index", async (c) => {
    if (!deps.pageIndex) return c.json({ error: "PageIndex service not initialized" }, 503);
    const body = PageIndexIndexBodySchema.parse(await c.req.json());
    let buffer: Buffer | undefined;
    if (body.dataBase64) {
      const clean = body.dataBase64.replace(/^data:[^;]+;base64,/, "").trim();
      buffer = Buffer.from(clean, "base64");
      if (buffer.byteLength > 25 * 1024 * 1024) {
        return c.json({ error: "Archivo demasiado grande (máximo 25 MB)." }, 413);
      }
    }
    const indexed = await deps.pageIndex.indexDocument({
      source: body.source,
      buffer,
      fileName: body.fileName,
      mimeType: body.mimeType,
      vaultNotePath: body.vaultNotePath,
      markdown: body.markdown,
      title: body.title,
      workspaceRoot: deps.configStore.get().workspacePath,
      projectId: body.projectId ?? null,
      saveToVault: Boolean(body.saveToVault),
      vaultFolder: body.vaultFolder,
      language: body.language,
      useLlmSummaries: Boolean(body.useLlmSummaries),
    });
    return c.json(indexed);
  });

  app.get("/api/pageindex/docs/:id", (c) => {
    if (!deps.pageIndex) return c.json({ error: "PageIndex service not initialized" }, 503);
    const data = deps.pageIndex.getTree(c.req.param("id"));
    if (!data) return c.json({ error: "PageIndex document not found" }, 404);
    return c.json(data);
  });

  app.get("/api/pageindex/docs/:id/nodes/:nodeId", (c) => {
    if (!deps.pageIndex) return c.json({ error: "PageIndex service not initialized" }, 503);
    const nodes = deps.pageIndex.readNodes(c.req.param("id"), [c.req.param("nodeId")]);
    if (!nodes[0]) return c.json({ error: "PageIndex node not found" }, 404);
    return c.json({ node: nodes[0] });
  });

  app.post("/api/pageindex/query", async (c) => {
    if (!deps.pageIndex) return c.json({ error: "PageIndex service not initialized" }, 503);
    const body = PageIndexQueryBodySchema.parse(await c.req.json());
    const result = await deps.pageIndex.query(body);
    return c.json({ result });
  });

  app.delete("/api/pageindex/docs/:id", (c) => {
    if (!deps.pageIndex) return c.json({ error: "PageIndex service not initialized" }, 503);
    const ok = deps.pageIndex.deleteDoc(c.req.param("id"));
    if (!ok) return c.json({ error: "PageIndex document not found" }, 404);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Auto-Learning (/learn) & Auto-Memory over Vault (Phase 28)
  // --------------------------------------------------------------------------

  const AutoMemoryCreateSchema = z.object({
    kind: z.enum(["memory", "skill"]).default("memory"),
    title: z.string().min(1).max(160),
    summary: z.string().min(1).max(300),
    content: z.string().min(1),
    category: MemoryProposalCategorySchema.optional(),
    targetPath: z.string().optional(),
    tags: z.array(z.string()).optional(),
    forcePending: z.boolean().optional(),
  });

  const AutoMemoryApproveSchema = z.object({
    title: z.string().min(1).max(160).optional(),
    summary: z.string().min(1).max(300).optional(),
    targetPath: z.string().min(1).optional(),
    content: z.string().min(1).optional(),
    tags: z.array(z.string()).optional(),
    category: MemoryProposalCategorySchema.optional(),
  });

  const AutoMemoryLearnSchema = z.object({
    sessionId: z.string().optional(),
    topic: z.string().optional(),
    source: z.string().optional(),
    forcePending: z.boolean().optional(),
  });

  const AutoMemoryExtractSchema = z.object({
    sessionId: z.string().min(1),
    forcePending: z.boolean().optional(),
  });

  app.get("/api/memory/auto/status", (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    return c.json({ status: deps.autoMemory.getStatus() });
  });

  app.get("/api/memory/auto/proposals", (c) => {
    if (!deps.autoMemory) return c.json({ proposals: [], status: null });
    const statusParam = c.req.query("status");
    const kindParam = c.req.query("kind");
    const status =
      statusParam === "pending" ||
      statusParam === "approved" ||
      statusParam === "rejected" ||
      statusParam === "all"
        ? statusParam
        : "pending";
    const kind = kindParam === "memory" || kindParam === "skill" ? kindParam : undefined;
    return c.json({
      proposals: deps.autoMemory.listProposals({ status, kind }),
      status: deps.autoMemory.getStatus(),
    });
  });

  app.post("/api/memory/auto/proposals", async (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    const body = AutoMemoryCreateSchema.parse(await c.req.json());
    const result =
      body.kind === "skill"
        ? deps.autoMemory.proposeSkill({
            name: body.targetPath || body.title,
            description: body.summary,
            instructions: body.content,
            tags: body.tags,
            forcePending: body.forcePending,
          })
        : deps.autoMemory.proposeMemory({
            title: body.title,
            summary: body.summary,
            content: body.content,
            category: body.category,
            targetPath: body.targetPath,
            tags: body.tags,
            forcePending: body.forcePending,
          });
    return c.json({ ...result, status: deps.autoMemory.getStatus() });
  });

  app.post("/api/memory/auto/proposals/:id/approve", async (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    const body = AutoMemoryApproveSchema.parse(await c.req.json().catch(() => ({})));
    const result = deps.autoMemory.approveProposal(c.req.param("id"), body);
    return c.json({ ...result, status: deps.autoMemory.getStatus() });
  });

  app.post("/api/memory/auto/proposals/:id/reject", (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    const proposal = deps.autoMemory.rejectProposal(c.req.param("id"));
    return c.json({ proposal, status: deps.autoMemory.getStatus() });
  });

  app.delete("/api/memory/auto/proposals/:id", (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    const ok = deps.autoMemory.deleteProposal(c.req.param("id"));
    if (!ok) return c.json({ error: "Proposal not found" }, 404);
    return c.json({ ok: true, status: deps.autoMemory.getStatus() });
  });

  app.post("/api/memory/auto/learn", async (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    const body = AutoMemoryLearnSchema.parse(await c.req.json());
    const res = await deps.autoMemory.distillSkill({
      sessionId: body.sessionId,
      topic: body.topic,
      source: body.source,
      workspaceRoot: deps.configStore.get().workspacePath,
      forcePending: body.forcePending,
    });
    return c.json({ ...res, status: deps.autoMemory.getStatus() });
  });

  app.post("/api/memory/auto/extract", async (c) => {
    if (!deps.autoMemory) return c.json({ error: "AutoMemory not initialized" }, 503);
    const body = AutoMemoryExtractSchema.parse(await c.req.json());
    const res = await deps.autoMemory.extractMemoriesFromSession({
      sessionId: body.sessionId,
      force: true,
      forcePending: body.forcePending,
    });
    return c.json({ ...res, status: deps.autoMemory.getStatus() });
  });

  // --------------------------------------------------------------------------
  // Native CDP Browser Engine (Phase 29)
  // --------------------------------------------------------------------------

  app.get("/api/browser/status", (c) => {
    if (!deps.browserService) {
      return c.json({
        status: {
          available: false,
          browserName: null,
          executablePath: null,
          activeSessions: [],
          allowedDomains: [],
          blockedDomains: [],
        },
      });
    }
    return c.json({ status: deps.browserService.getStatus() });
  });

  app.post("/api/browser/sessions/:sessionId/close", async (c) => {
    if (!deps.browserService) return c.json({ error: "BrowserService not initialized" }, 503);
    const closed = await deps.browserService.closeSession(c.req.param("sessionId"));
    return c.json({ ok: closed, status: deps.browserService.getStatus() });
  });

  app.post("/api/browser/close-all", async (c) => {
    if (!deps.browserService) return c.json({ error: "BrowserService not initialized" }, 503);
    const count = await deps.browserService.closeAll();
    return c.json({ closed: count, status: deps.browserService.getStatus() });
  });

  // --------------------------------------------------------------------------
  // Desktop Overlay Companion Control (Start / Stop from Browser)
  // --------------------------------------------------------------------------

  app.get("/api/overlay/status", (c) => {
    if (!deps.overlayManager) {
      return c.json({ available: false, running: false, pid: null, error: null });
    }
    return c.json(deps.overlayManager.getStatus());
  });

  app.post("/api/overlay/start", async (c) => {
    if (!deps.overlayManager) {
      return c.json({ error: "Overlay manager not initialized" }, 503);
    }
    const body = (await c.req.json().catch(() => ({}))) as { origin?: string };
    const status = await deps.overlayManager.start(body.origin);
    return c.json(status);
  });

  app.post("/api/overlay/stop", async (c) => {
    if (!deps.overlayManager) {
      return c.json({ error: "Overlay manager not initialized" }, 503);
    }
    const status = await deps.overlayManager.stop();
    return c.json(status);
  });

  // --------------------------------------------------------------------------
  // Dynamic Skills (agentskills.io SKILL.md + skills.sh Directory)
  // --------------------------------------------------------------------------

  app.get("/api/skills/registry/search", async (c) => {
    const query = c.req.query("q") ?? "";
    const limit = Number(c.req.query("limit") ?? 15);
    const results = await searchSkillsSh(query, Number.isFinite(limit) ? limit : 15);
    return c.json({ query, results });
  });

  app.post("/api/skills/registry/install", async (c) => {
    if (!deps.skillsRegistry) return c.json({ error: "Skills registry not initialized" }, 503);
    const body = SkillRegistryInstallSchema.parse(await c.req.json());
    const installed = await deps.skillsRegistry.installFromRegistry(body.spec);
    return c.json(installed, 201);
  });

  app.get("/api/skills", (c) => {
    const skills = deps.skillsRegistry ? deps.skillsRegistry.listSummaries() : [];
    return c.json({ skills, skillsDir: deps.skillsDir ?? "" });
  });

  app.get("/api/skills/:name", (c) => {
    if (!deps.skillsRegistry) return c.json({ error: "Skills registry not initialized" }, 503);
    const skill = deps.skillsRegistry.get(c.req.param("name"));
    if (!skill) return c.json({ error: "Skill not found" }, 404);
    return c.json({ skill });
  });

  app.put("/api/skills/:name", async (c) => {
    if (!deps.skillsRegistry) return c.json({ error: "Skills registry not initialized" }, 503);
    const body = SkillSaveSchema.parse(await c.req.json());
    const skill = deps.skillsRegistry.save({
      name: c.req.param("name"),
      description: body.description,
      instructions: body.instructions,
      tags: body.tags,
      enabled: body.enabled,
    });
    return c.json({ skill });
  });

  app.post("/api/skills/import", async (c) => {
    if (!deps.skillsRegistry) return c.json({ error: "Skills registry not initialized" }, 503);
    const body = SkillImportSchema.parse(await c.req.json());
    const skill = deps.skillsRegistry.importRawMarkdown(body.rawMarkdown, body.fallbackName);
    return c.json({ skill }, 201);
  });

  app.patch("/api/skills/:name/toggle", async (c) => {
    if (!deps.skillsRegistry) return c.json({ error: "Skills registry not initialized" }, 503);
    const body = SkillToggleSchema.parse(await c.req.json());
    const skill = deps.skillsRegistry.setEnabled(c.req.param("name"), body.enabled);
    return c.json({ skill });
  });

  app.delete("/api/skills/:name", (c) => {
    if (!deps.skillsRegistry) return c.json({ error: "Skills registry not initialized" }, 503);
    const ok = deps.skillsRegistry.delete(c.req.param("name"));
    if (!ok) return c.json({ error: "Skill not found in ~/.glados/skills" }, 404);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // MCP (Model Context Protocol) Client Servers
  // --------------------------------------------------------------------------

  app.get("/api/mcp/servers", (c) => {
    const servers = deps.mcpManager ? deps.mcpManager.listStatuses() : [];
    return c.json({ servers, configFile: deps.mcpConfigFile ?? "" });
  });

  app.put("/api/mcp/servers/:name", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const raw = (await c.req.json()) as Record<string, unknown>;
    const config = McpServerConfigSchema.parse({
      ...raw,
      name: c.req.param("name"),
    });
    const autoConnect = raw.autoConnect !== false;
    const server = await deps.mcpManager.upsertServer(config, autoConnect);
    return c.json({ server });
  });

  app.post("/api/mcp/import", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const body = McpImportSchema.parse(await c.req.json());
    const servers = await deps.mcpManager.importJson(body.rawJson, body.autoConnect ?? true);
    return c.json({ servers }, 201);
  });

  app.post("/api/mcp/servers/:name/connect", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const server = await deps.mcpManager.connect(c.req.param("name"));
    return c.json({ server });
  });

  app.post("/api/mcp/servers/:name/disconnect", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const name = c.req.param("name");
    await deps.mcpManager.disconnect(name);
    const server = deps.mcpManager.getServerStatus(name);
    if (!server) return c.json({ error: "MCP server not found" }, 404);
    return c.json({ server });
  });

  app.patch("/api/mcp/servers/:name/toggle", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const body = McpToggleSchema.parse(await c.req.json());
    const server = await deps.mcpManager.setEnabled(c.req.param("name"), body.enabled);
    return c.json({ server });
  });

  app.delete("/api/mcp/servers/:name", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const ok = await deps.mcpManager.removeServer(c.req.param("name"));
    if (!ok) return c.json({ error: "MCP server not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/mcp/tools/call", async (c) => {
    if (!deps.mcpManager) return c.json({ error: "MCP manager not initialized" }, 503);
    const body = McpToolCallSchema.parse(await c.req.json());
    const result = await deps.mcpManager.callTool(body.fullName, body.args);
    return c.json(result);
  });

  // --------------------------------------------------------------------------
  // Scheduled Tasks (Cron & Proactive Reminders)
  // --------------------------------------------------------------------------

  app.get("/api/cron/jobs", (c) => {
    if (!deps.cronScheduler) return c.json({ jobs: [], runs: [] });
    return c.json({
      jobs: deps.cronScheduler.listJobs(),
      runs: deps.cronScheduler.listRuns(undefined, 30),
    });
  });

  app.post("/api/cron/jobs", async (c) => {
    if (!deps.cronScheduler) return c.json({ error: "Cron scheduler not initialized" }, 503);
    const body = CronCreateSchema.parse(await c.req.json());
    const job = deps.cronScheduler.createJob(body);
    return c.json({ job }, 201);
  });

  app.patch("/api/cron/jobs/:id", async (c) => {
    if (!deps.cronScheduler) return c.json({ error: "Cron scheduler not initialized" }, 503);
    const body = CronPatchSchema.parse(await c.req.json());
    const job = deps.cronScheduler.updateJob(c.req.param("id"), body);
    return c.json({ job });
  });

  app.post("/api/cron/jobs/:id/toggle", async (c) => {
    if (!deps.cronScheduler) return c.json({ error: "Cron scheduler not initialized" }, 503);
    const body = CronToggleSchema.parse(await c.req.json());
    const job = deps.cronScheduler.toggleJob(c.req.param("id"), body.enabled);
    return c.json({ job });
  });

  app.post("/api/cron/jobs/:id/run", async (c) => {
    if (!deps.cronScheduler) return c.json({ error: "Cron scheduler not initialized" }, 503);
    const run = await deps.cronScheduler.runJobNow(c.req.param("id"), false);
    const job = deps.cronScheduler.findJob(c.req.param("id"));
    return c.json({ run, job });
  });

  app.delete("/api/cron/jobs/:id", (c) => {
    if (!deps.cronScheduler) return c.json({ error: "Cron scheduler not initialized" }, 503);
    const ok = deps.cronScheduler.deleteJob(c.req.param("id"));
    if (!ok) return c.json({ error: "Cron job not found" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/cron/runs", (c) => {
    if (!deps.cronScheduler) return c.json({ runs: [] });
    const jobId = c.req.query("jobId") || undefined;
    const limit = Number(c.req.query("limit") ?? 30);
    return c.json({ runs: deps.cronScheduler.listRuns(jobId, Number.isFinite(limit) ? limit : 30) });
  });

  // --------------------------------------------------------------------------
  // External Channels (Telegram, WhatsApp, Discord, Microsoft Teams)
  // --------------------------------------------------------------------------

  app.get("/api/channels/whatsapp/webhook", async (c) => {
    if (!deps.channelManager) return c.text("Not available", 503);
    const verify = await deps.channelManager.getWhatsAppAdapter().handleCloudWebhookVerify({
      mode: c.req.query("hub.mode"),
      token: c.req.query("hub.verify_token"),
      challenge: c.req.query("hub.challenge"),
    });
    if (verify.ok && verify.challenge) {
      return c.text(verify.challenge, 200);
    }
    return c.text("Forbidden", 403);
  });

  app.post("/api/channels/whatsapp/webhook", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Not available" }, 503);
    const payload = await c.req.json().catch(() => ({}));
    void deps.channelManager.getWhatsAppAdapter().handleCloudWebhookPayload(payload);
    return c.json({ ok: true });
  });

  app.post("/api/channels/teams/messages", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Not available" }, 503);
    const activity = (await c.req.json().catch(() => ({}))) as TeamsBotActivity;
    const res = await deps.channelManager.handleTeamsWebhook(activity);
    return c.json({ ok: true, handled: res.handled });
  });

  app.get("/api/channels", (c) => {
    if (!deps.channelManager) return c.json({ channels: [], activity: [] });
    return c.json({
      channels: deps.channelManager.listStatuses(),
      activity: deps.channelManager.listActivity(undefined, 35),
    });
  });

  app.put("/api/channels/:id", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Channel manager not initialized" }, 503);
    const id = ChannelIdSchema.parse(c.req.param("id"));
    const body = ChannelUpdateBodySchema.parse(await c.req.json());
    const channel = await deps.channelManager.updateChannel(id, body.config, body.secrets);
    return c.json({ channel });
  });

  app.post("/api/channels/:id/connect", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Channel manager not initialized" }, 503);
    const id = ChannelIdSchema.parse(c.req.param("id"));
    const channel = await deps.channelManager.connect(id);
    return c.json({ channel });
  });

  app.post("/api/channels/:id/disconnect", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Channel manager not initialized" }, 503);
    const id = ChannelIdSchema.parse(c.req.param("id"));
    const channel = await deps.channelManager.disconnect(id);
    return c.json({ channel });
  });

  app.post("/api/channels/:id/authorize", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Channel manager not initialized" }, 503);
    const id = ChannelIdSchema.parse(c.req.param("id"));
    const body = ChannelAuthorizeSchema.parse(await c.req.json());
    const channel = await deps.channelManager.authorizePeer(id, body.peerId);
    return c.json({ channel });
  });

  app.post("/api/channels/:id/reset-auth", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Channel manager not initialized" }, 503);
    const id = ChannelIdSchema.parse(c.req.param("id"));
    const channel = await deps.channelManager.resetAuth(id);
    return c.json({ channel });
  });

  app.post("/api/channels/:id/test", async (c) => {
    if (!deps.channelManager) return c.json({ error: "Channel manager not initialized" }, 503);
    const id = ChannelIdSchema.parse(c.req.param("id"));
    const body = ChannelTestSendSchema.parse(await c.req.json().catch(() => ({})));
    await deps.channelManager.sendTestMessage(id, body.targetId, body.text);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Windows Desktop Integration (Zero-Terminal Launcher & Autostart)
  // --------------------------------------------------------------------------

  app.get("/api/system/windows", async (c) => {
    if (!deps.windowsIntegration) {
      return c.json({ error: "Windows integration service not initialized" }, 503);
    }
    const status = await deps.windowsIntegration.getStatus();
    return c.json({ status });
  });

  app.post("/api/system/windows/autostart", async (c) => {
    if (!deps.windowsIntegration) {
      return c.json({ error: "Windows integration service not initialized" }, 503);
    }
    const body = WindowsAutoStartSchema.parse(await c.req.json());
    const status = await deps.windowsIntegration.setAutoStart(body.enabled);
    return c.json({ status });
  });

  app.post("/api/system/windows/shortcuts", async (c) => {
    if (!deps.windowsIntegration) {
      return c.json({ error: "Windows integration service not initialized" }, 503);
    }
    const body = WindowsShortcutSchema.parse(await c.req.json());
    const status =
      body.target === "desktop"
        ? await deps.windowsIntegration.setDesktopShortcut(body.enabled)
        : await deps.windowsIntegration.setStartMenuShortcut(body.enabled);
    return c.json({ status });
  });

  // --------------------------------------------------------------------------
  // Native Tool Forge (Phase 25 — Dynamic Sandboxed Tools & Human Approval)
  // --------------------------------------------------------------------------

  const ForgeSaveBodySchema = z.object({
    name: z.string().min(2).max(48),
    description: z.string().min(1).max(400),
    parametersSchema: z.record(z.unknown()).optional(),
    code: z.string().min(1).max(32_000),
    capabilities: z.array(ForgedToolCapabilitySchema).default([]),
    readOnly: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
    status: ForgedToolStatusSchema.optional(),
    scope: z.enum(["global", "project"]).optional(),
    projectId: z.string().optional(),
    testCases: z.array(ForgedToolTestCaseSchema).max(20).optional(),
  });

  const ForgeStatusBodySchema = z.object({
    status: ForgedToolStatusSchema,
    scope: z.enum(["global", "project"]).optional(),
    projectId: z.string().optional(),
  });

  const ForgeTestBodySchema = z.object({
    scope: z.enum(["global", "project"]).optional(),
    projectId: z.string().optional(),
    customArgs: z.record(z.unknown()).optional(),
  });

  const resolveForgeProjectRoot = (projectId?: string | null): string | undefined => {
    if (!projectId || !deps.projectManager) return undefined;
    return deps.projectManager.get(projectId)?.rootPath;
  };

  app.get("/api/forge/tools", (c) => {
    if (!deps.toolForge) return c.json({ tools: [], logs: [] });
    const projectRoot = resolveForgeProjectRoot(c.req.query("projectId"));
    return c.json({
      tools: deps.toolForge.listTools(projectRoot),
      logs: deps.toolForge.getExecutionLogs(30),
    });
  });

  app.post("/api/forge/tools", async (c) => {
    if (!deps.toolForge) return c.json({ error: "Tool Forge not initialized" }, 503);
    const body = ForgeSaveBodySchema.parse(await c.req.json());
    const projectRoot = resolveForgeProjectRoot(body.projectId);
    const tool = deps.toolForge.saveTool(
      {
        name: body.name,
        description: body.description,
        parametersSchema: body.parametersSchema,
        code: body.code,
        capabilities: body.capabilities,
        readOnly: body.readOnly,
        requiresApproval: body.requiresApproval,
        status: body.status ?? "draft",
        scope: body.scope ?? (projectRoot ? "project" : "global"),
        testCases: body.testCases,
        createdBy: "user",
      },
      projectRoot
    );
    return c.json({ tool });
  });

  app.post("/api/forge/tools/:name/test", async (c) => {
    if (!deps.toolForge) return c.json({ error: "Tool Forge not initialized" }, 503);
    const body = ForgeTestBodySchema.parse(await c.req.json().catch(() => ({})));
    const projectRoot = resolveForgeProjectRoot(body.projectId);
    const workspaceRoot = projectRoot ?? deps.configStore.get().workspacePath;
    const { tool, summary } = await deps.toolForge.testTool(c.req.param("name"), {
      workspaceRoot,
      projectRoot,
      scope: body.scope,
      customArgs: body.customArgs,
    });
    return c.json({ tool, summary });
  });

  app.patch("/api/forge/tools/:name/status", async (c) => {
    if (!deps.toolForge) return c.json({ error: "Tool Forge not initialized" }, 503);
    const body = ForgeStatusBodySchema.parse(await c.req.json());
    const projectRoot = resolveForgeProjectRoot(body.projectId);
    const tool = deps.toolForge.setStatus(
      c.req.param("name"),
      body.status,
      body.scope,
      projectRoot
    );
    return c.json({ tool });
  });

  app.delete("/api/forge/tools/:name", (c) => {
    if (!deps.toolForge) return c.json({ error: "Tool Forge not initialized" }, 503);
    const scopeRaw = c.req.query("scope");
    const scope = scopeRaw === "global" || scopeRaw === "project" ? scopeRaw : undefined;
    const projectRoot = resolveForgeProjectRoot(c.req.query("projectId"));
    const deleted = deps.toolForge.deleteTool(c.req.param("name"), scope, projectRoot);
    if (!deleted) return c.json({ error: "Forged tool not found" }, 404);
    return c.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Phase 30: Reactive Automations — Webhooks (Global & Project), Watchers, Heartbeat
  // --------------------------------------------------------------------------

  const WebhookBodySchema = z.object({
    name: z.string().min(1).max(120),
    slug: z.string().max(64).optional(),
    description: z.string().max(400).optional(),
    projectId: z.string().nullable().optional(),
    enabled: z.boolean().optional(),
    actionMode: WebhookActionModeSchema.optional(),
    promptTemplate: z.string().max(8000).optional(),
    agentName: z.string().optional(),
    modelOverride: z.string().nullable().optional(),
    workflowTemplateId: z.string().nullable().optional(),
    vaultFolder: z.string().max(180).optional(),
    indexPageIndex: z.boolean().optional(),
    allowMutations: z.boolean().optional(),
    notifyChannels: z.boolean().optional(),
    speakResult: z.boolean().optional(),
    appendToDaily: z.boolean().optional(),
  });

  const FileWatcherBodySchema = z.object({
    name: z.string().min(1).max(120),
    watchPath: z.string().min(1).max(500),
    projectId: z.string().nullable().optional(),
    recursive: z.boolean().optional(),
    extensions: z.array(z.string()).max(40).optional(),
    debounceMs: z.number().int().min(200).max(30_000).optional(),
    enabled: z.boolean().optional(),
    actionMode: FileWatcherActionModeSchema.optional(),
    vaultFolder: z.string().max(180).optional(),
    indexPageIndex: z.boolean().optional(),
    promptTemplate: z.string().max(8000).optional(),
    agentName: z.string().optional(),
    modelOverride: z.string().nullable().optional(),
    workflowTemplateId: z.string().nullable().optional(),
    allowMutations: z.boolean().optional(),
    notifyChannels: z.boolean().optional(),
    speakResult: z.boolean().optional(),
    appendToDaily: z.boolean().optional(),
  });

  // Public inbound authenticated webhook triggers (Global + Project-scoped)
  const handleInboundWebhook = async (
    c: Context,
    slug: string,
    projectId?: string
  ) => {
    if (!deps.reactiveAutomation) {
      return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    }
    const rawBody = await c.req.text();
    const headers: Record<string, string | undefined> = {
      "x-glados-secret": c.req.header("x-glados-secret"),
      "x-gitlab-token": c.req.header("x-gitlab-token"),
      "x-hub-signature-256": c.req.header("x-hub-signature-256"),
      authorization: c.req.header("authorization"),
      "x-github-event": c.req.header("x-github-event"),
      "x-gitlab-event": c.req.header("x-gitlab-event"),
      "x-event-type": c.req.header("x-event-type"),
      "content-type": c.req.header("content-type"),
    };
    const res = await deps.reactiveAutomation.triggerWebhook({
      slug,
      projectId,
      rawBody,
      headers,
      querySecret: c.req.query("secret") ?? null,
    });
    return c.json(
      {
        ok: res.ok,
        error: res.error,
        webhookId: res.webhook?.id,
        projectId: res.webhook?.projectId ?? null,
        run: res.run,
      },
      res.httpStatus as 200 | 401 | 403 | 404 | 500
    );
  };

  app.post("/api/webhooks/:slug", async (c) =>
    handleInboundWebhook(c, c.req.param("slug"), undefined)
  );

  app.post("/api/projects/:id/webhooks/:slug", async (c) =>
    handleInboundWebhook(c, c.req.param("slug"), c.req.param("id"))
  );

  // Management API: Webhooks
  app.get("/api/automations/webhooks", (c) => {
    if (!deps.reactiveAutomation) return c.json({ webhooks: [] });
    const projectId = c.req.query("projectId") || undefined;
    const scopeRaw = c.req.query("scope");
    const scope =
      scopeRaw === "global" || scopeRaw === "project" || scopeRaw === "all"
        ? scopeRaw
        : undefined;
    return c.json({
      webhooks: deps.reactiveAutomation.listWebhooks({ projectId, scope }),
    });
  });

  app.post("/api/automations/webhooks", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const body = WebhookBodySchema.parse(await c.req.json());
    const created = deps.reactiveAutomation.createWebhook(body);
    return c.json(created, 201);
  });

  app.patch("/api/automations/webhooks/:id", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const body = WebhookBodySchema.partial().parse(await c.req.json());
    const webhook = deps.reactiveAutomation.updateWebhook(c.req.param("id"), body);
    return c.json({ webhook });
  });

  app.delete("/api/automations/webhooks/:id", (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const deleted = deps.reactiveAutomation.deleteWebhook(c.req.param("id"));
    if (!deleted) return c.json({ error: "Webhook not found" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/automations/webhooks/:id/secret", (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    return c.json(deps.reactiveAutomation.revealWebhookSecret(c.req.param("id")));
  });

  app.post("/api/automations/webhooks/:id/rotate-secret", (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    return c.json(deps.reactiveAutomation.rotateWebhookSecret(c.req.param("id")));
  });

  app.post("/api/automations/webhooks/:id/test", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const rec = deps.reactiveAutomation.revealWebhookSecret(c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { payload?: unknown; event?: string };
    const rawBody =
      typeof body.payload === "string"
        ? body.payload
        : JSON.stringify(
            body.payload ?? { event: body.event ?? "manual.test", source: "glados-ui", ts: new Date().toISOString() },
            null,
            2
          );
    const res = await deps.reactiveAutomation.triggerWebhook({
      slug: rec.webhook.slug,
      projectId: rec.webhook.projectId ?? null,
      rawBody,
      headers: { "x-event-type": body.event ?? "manual.test" },
      skipAuth: true,
    });
    return c.json(res, res.httpStatus as 200 | 401 | 403 | 404 | 500);
  });

  // Management API: File Watchers
  app.get("/api/automations/watchers", (c) => {
    if (!deps.reactiveAutomation) return c.json({ watchers: [] });
    const projectId = c.req.query("projectId") || undefined;
    const scopeRaw = c.req.query("scope");
    const scope =
      scopeRaw === "global" || scopeRaw === "project" || scopeRaw === "all"
        ? scopeRaw
        : undefined;
    return c.json({
      watchers: deps.reactiveAutomation.listFileWatchers({ projectId, scope }),
    });
  });

  app.post("/api/automations/watchers", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const body = FileWatcherBodySchema.parse(await c.req.json());
    const watcher = deps.reactiveAutomation.createFileWatcher(body);
    return c.json({ watcher }, 201);
  });

  app.patch("/api/automations/watchers/:id", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const body = FileWatcherBodySchema.partial().parse(await c.req.json());
    const watcher = deps.reactiveAutomation.updateFileWatcher(c.req.param("id"), body);
    return c.json({ watcher });
  });

  app.delete("/api/automations/watchers/:id", (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const deleted = deps.reactiveAutomation.deleteFileWatcher(c.req.param("id"));
    if (!deleted) return c.json({ error: "File Watcher not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/automations/watchers/:id/scan", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const runs = await deps.reactiveAutomation.scanWatcherNow(c.req.param("id"));
    return c.json({ ok: true, count: runs.length, runs });
  });

  // Management API: Heartbeat (`HEARTBEAT.md`)
  app.get("/api/automations/heartbeat", (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    return c.json({ heartbeat: deps.reactiveAutomation.getHeartbeatStatus() });
  });

  app.put("/api/automations/heartbeat", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const body = z
      .object({
        enabled: z.boolean().optional(),
        intervalMinutes: z.number().int().min(1).max(1440).optional(),
        activeStart: z.string().optional(),
        activeEnd: z.string().optional(),
        filePath: z.string().optional(),
        content: z.string().optional(),
      })
      .parse(await c.req.json());

    let heartbeat = deps.reactiveAutomation.updateHeartbeatConfig(body);
    if (typeof body.content === "string") {
      heartbeat = deps.reactiveAutomation.saveHeartbeatContent(body.content);
    }
    return c.json({ heartbeat });
  });

  app.post("/api/automations/heartbeat/run", async (c) => {
    if (!deps.reactiveAutomation) return c.json({ error: "ReactiveAutomationService not initialized" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const result = await deps.reactiveAutomation.runHeartbeatCycle({ force: body.force ?? true });
    return c.json({ result, heartbeat: deps.reactiveAutomation.getHeartbeatStatus() });
  });

  // Management API: Unified Automation Runs
  app.get("/api/automations/runs", (c) => {
    if (!deps.reactiveAutomation) return c.json({ runs: [] });
    const sourceRaw = c.req.query("sourceType");
    const sourceType =
      sourceRaw === "webhook" || sourceRaw === "watcher" || sourceRaw === "heartbeat"
        ? sourceRaw
        : undefined;
    const sourceId = c.req.query("sourceId") || undefined;
    const projectId = c.req.query("projectId") || undefined;
    const limit = Number(c.req.query("limit") || 50);
    return c.json({
      runs: deps.reactiveAutomation.listRuns({ sourceType, sourceId, projectId, limit }),
    });
  });

  // --------------------------------------------------------------------------
  // Serve compiled Web SPA in production (single-port architecture + Phase 23 deep-link fallback)
  // --------------------------------------------------------------------------

  app.all("/api/*", (c) => c.json({ error: `API route not found: ${c.req.path}` }, 404));

  if (deps.webDistDir && fs.existsSync(deps.webDistDir)) {
    const distRoot = path.resolve(deps.webDistDir);
    const indexHtmlPath = path.join(distRoot, "index.html");
    app.get("*", (c) => {
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      const candidate = path.resolve(distRoot, `.${reqPath}`);
      const rel = path.relative(distRoot, candidate);
      let fileToServe = indexHtmlPath;
      let isSpaFallback = true;

      if (!rel.startsWith("..") && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        fileToServe = candidate;
        isSpaFallback = fileToServe === indexHtmlPath;
      }

      const ext = path.extname(fileToServe).toLowerCase();
      const mime = MIME_TYPES[ext] ?? "application/octet-stream";
      const content = fs.readFileSync(fileToServe);
      return new Response(content, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Cache-Control": isSpaFallback ? "no-cache" : "public, max-age=31536000, immutable",
        },
      });
    });
  }

  return app;
}

