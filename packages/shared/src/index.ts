import { z } from "zod";

// ============================================================================
// Providers & Models
// ============================================================================

export const ProviderTypeSchema = z.enum([
  "anthropic",
  "google",
  "openai",
  "openai-codex",
  "github-copilot",
  "claude-cli",
  "gemini-cli",
  "ollama",
  "lmstudio",
  "openrouter",
  "deepseek",
  "groq",
  "xai",
  "openai-compatible",
]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const ProviderAuthModeSchema = z.enum(["api_key", "oauth", "cli", "none"]);
export type ProviderAuthMode = z.infer<typeof ProviderAuthModeSchema>;

export const CliStatusSchema = z.object({
  providerId: z.enum(["claude-cli", "gemini-cli"]),
  binary: z.string(),
  installed: z.boolean(),
  path: z.string().optional(),
  version: z.string().optional(),
  installCommand: z.string(),
  loginCommand: z.string(),
});
export type CliStatus = z.infer<typeof CliStatusSchema>;

export const ProviderEntrySchema = z.object({
  id: z.string().min(1),
  type: ProviderTypeSchema,
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  baseUrl: z.string().optional(),
  defaultModels: z.array(z.string()).default([]),
});
export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

export const PermissionModeSchema = z.enum(["ask", "auto", "deny"]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const DesktopModeSchema = z.enum(["off", "observe", "confirm", "drive"]);
export type DesktopMode = z.infer<typeof DesktopModeSchema>;

export const GladosConfigSchema = z.object({
  setupCompleted: z.boolean().default(false),
  defaultModel: z.string().default("google/gemini-2.5-flash"),
  fastModel: z.string().optional(),
  vaultPath: z.string().default(""),
  workspacePath: z.string().default(""),
  permissionMode: PermissionModeSchema.default("ask"),
  port: z.number().int().min(1024).max(65535).default(4242),
  providers: z.record(z.string(), ProviderEntrySchema).default({}),
});
export type GladosConfig = z.infer<typeof GladosConfigSchema>;

export const PublicProviderStatusSchema = ProviderEntrySchema.extend({
  hasApiKey: z.boolean(),
  requiresApiKey: z.boolean(),
  authMode: ProviderAuthModeSchema.default("api_key"),
  oauthConnected: z.boolean().default(false),
  oauthAccountLabel: z.string().optional(),
});
export type PublicProviderStatus = z.infer<typeof PublicProviderStatusSchema>;

export const OAuthFlowMethodSchema = z.enum([
  "openai_pkce",
  "openai_device",
  "github_copilot_device",
]);
export type OAuthFlowMethod = z.infer<typeof OAuthFlowMethodSchema>;

export const OAuthFlowStateSchema = z.object({
  flowId: z.string(),
  providerId: z.string(),
  method: OAuthFlowMethodSchema,
  status: z.enum(["pending", "completed", "error", "cancelled"]),
  authUrl: z.string().optional(),
  userCode: z.string().optional(),
  message: z.string().optional(),
  accountLabel: z.string().optional(),
  error: z.string().optional(),
});
export type OAuthFlowState = z.infer<typeof OAuthFlowStateSchema>;

export const LocalModelDiscoverySchema = z.object({
  provider: z.enum(["ollama", "lmstudio"]),
  available: z.boolean(),
  baseUrl: z.string(),
  models: z.array(z.string()),
});
export type LocalModelDiscovery = z.infer<typeof LocalModelDiscoverySchema>;

// ============================================================================
// Agents
// ============================================================================

export const AgentDefinitionSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,40}$/, "Lowercase alphanumeric, hyphens or underscores only"),
  displayName: z.string().min(1),
  description: z.string().min(1),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  tools: z.array(z.string()).default([]),
  instructions: z.string().min(1),
  isSystem: z.boolean().default(false),
  filePath: z.string().optional(),
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

// ============================================================================
// Tools & Chat Transcripts
// ============================================================================

export const ToolCallRecordSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.unknown(),
  result: z.string().optional(),
  isError: z.boolean().optional(),
  durationMs: z.number().optional(),
  subagentId: z.string().optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export const SubagentActivitySchema = z.object({
  subagentId: z.string(),
  agentName: z.string(),
  goal: z.string(),
  model: z.string(),
  summary: z.string().optional(),
  isError: z.boolean().optional(),
  status: z.enum(["running", "completed", "error"]),
});
export type SubagentActivity = z.infer<typeof SubagentActivitySchema>;

export const ChatAttachmentSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  kind: z.enum(["image", "pdf", "text"]),
  size: z.number(),
  dataBase64: z.string().optional(),
  textContent: z.string().optional(),
});
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
  agentName: z.string().optional(),
  model: z.string().optional(),
  toolCalls: z.array(ToolCallRecordSchema).optional(),
  subagents: z.array(SubagentActivitySchema).optional(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  agentName: z.string().default("glados"),
  modelOverride: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ChatSession = z.infer<typeof ChatSessionSchema>;

// ============================================================================
// Dynamic Skills (agentskills.io compatible SKILL.md)
// ============================================================================

export const SkillSourceSchema = z.enum(["glados", "workspace"]);
export type SkillSource = z.infer<typeof SkillSourceSchema>;

export const SkillSummarySchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Use lowercase alphanumeric, hyphens, or underscores"),
  description: z.string().min(1),
  enabled: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
  source: SkillSourceSchema,
  filePath: z.string(),
  dirPath: z.string(),
  companionFiles: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type SkillSummary = z.infer<typeof SkillSummarySchema>;

export const SkillDefinitionSchema = SkillSummarySchema.extend({
  instructions: z.string(),
  rawMarkdown: z.string(),
});
export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

export const SkillsShListingSchema = z.object({
  id: z.string(),
  source: z.string(),
  skillId: z.string(),
  name: z.string(),
  installs: z.number().default(0),
  installSpec: z.string(),
  url: z.string(),
});
export type SkillsShListing = z.infer<typeof SkillsShListingSchema>;

// ============================================================================
// MCP (Model Context Protocol) Client Servers
// ============================================================================

export const McpTransportSchema = z.enum(["stdio", "http", "sse"]);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpServerConfigSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Use lowercase alphanumeric, hyphens, or underscores"),
  transport: McpTransportSchema,
  enabled: z.boolean().default(true),
  command: z.string().optional(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).default({}),
  requireApproval: z.boolean().default(true),
});
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const McpToolInfoSchema = z.object({
  fullName: z.string(),
  serverName: z.string(),
  originalName: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  readOnlyHint: z.boolean().optional(),
});
export type McpToolInfo = z.infer<typeof McpToolInfoSchema>;

export const McpServerStatusSchema = z.object({
  config: McpServerConfigSchema,
  status: z.enum(["disconnected", "connecting", "connected", "error"]),
  error: z.string().nullable().default(null),
  toolCount: z.number().default(0),
  tools: z.array(McpToolInfoSchema).default([]),
  connectedAt: z.string().nullable().default(null),
});
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>;

// ============================================================================
// Scheduled Tasks (Cron & Reminders)
// ============================================================================

export const CronScheduleTypeSchema = z.enum(["cron", "once"]);
export type CronScheduleType = z.infer<typeof CronScheduleTypeSchema>;

export const CronJobSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  prompt: z.string().min(1),
  scheduleType: CronScheduleTypeSchema,
  cronExpr: z.string().nullable().default(null),
  runAt: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
  agentName: z.string().default("glados"),
  modelOverride: z.string().nullable().default(null),
  allowMutations: z.boolean().default(false),
  speakResult: z.boolean().default(false),
  openHud: z.boolean().default(false),
  appendToDaily: z.boolean().default(false),
  lastRunAt: z.string().nullable().default(null),
  nextRunAt: z.string().nullable().default(null),
  lastStatus: z.enum(["ok", "error"]).nullable().default(null),
  lastError: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CronJob = z.infer<typeof CronJobSchema>;

export const CronRunSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  jobName: z.string(),
  sessionId: z.string().nullable().default(null),
  status: z.enum(["ok", "error"]),
  output: z.string(),
  error: z.string().nullable().default(null),
  startedAt: z.string(),
  finishedAt: z.string(),
  durationMs: z.number(),
});
export type CronRun = z.infer<typeof CronRunSchema>;

// ============================================================================
// External Channels (Telegram, WhatsApp, Discord, Microsoft Teams)
// ============================================================================

export const ChannelIdSchema = z.enum(["telegram", "whatsapp", "discord", "teams"]);
export type ChannelId = z.infer<typeof ChannelIdSchema>;

export const ChannelConnectionStateSchema = z.enum([
  "disconnected",
  "connecting",
  "qr_required",
  "connected",
  "error",
]);
export type ChannelConnectionState = z.infer<typeof ChannelConnectionStateSchema>;

export const ChannelConfigSchema = z.object({
  id: ChannelIdSchema,
  enabled: z.boolean().default(false),
  allowedPeers: z.array(z.string()).default([]),
  defaultNotifyTarget: z.string().default(""),
  forwardCron: z.boolean().default(true),
  allowMutations: z.boolean().default(false),
  agentName: z.string().default("glados"),
  modelOverride: z.string().nullable().default(null),
  // Channel-specific non-secret options
  whatsappMode: z.enum(["baileys", "cloud_api"]).default("baileys"),
  whatsappAllowSelfChat: z.boolean().default(true),
  whatsappPhoneNumberId: z.string().default(""),
  replyWithVoice: z.enum(["never", "on_voice", "always"]).default("on_voice"),
  discordRequireMentionInGuilds: z.boolean().default(true),
  teamsAppId: z.string().default(""),
  teamsTenantId: z.string().default(""),
});
export type ChannelConfig = z.infer<typeof ChannelConfigSchema>;

export const ChannelActivitySchema = z.object({
  id: z.string(),
  channelId: ChannelIdSchema,
  peerId: z.string(),
  peerName: z.string(),
  direction: z.enum(["in", "out", "blocked"]),
  preview: z.string(),
  timestamp: z.string(),
});
export type ChannelActivity = z.infer<typeof ChannelActivitySchema>;

export const ChannelPublicStatusSchema = z.object({
  config: ChannelConfigSchema,
  state: ChannelConnectionStateSchema,
  accountLabel: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  qrDataUrl: z.string().nullable().default(null),
  qrKind: z.enum(["whatsapp_link", "telegram_botfather", "telegram_pair"]).nullable().default(null),
  pairingUrl: z.string().nullable().default(null),
  hasSecrets: z.record(z.string(), z.boolean()).default({}),
  connectedAt: z.string().nullable().default(null),
  webhookPath: z.string().nullable().default(null),
});
export type ChannelPublicStatus = z.infer<typeof ChannelPublicStatusSchema>;

// ============================================================================
// Vault (Obsidian-compatible Markdown Memory)
// ============================================================================

export const VaultNoteSummarySchema = z.object({
  path: z.string(),
  title: z.string(),
  tags: z.array(z.string()),
  updatedAt: z.string(),
  size: z.number(),
});
export type VaultNoteSummary = z.infer<typeof VaultNoteSummarySchema>;

export const VaultNoteSchema = VaultNoteSummarySchema.extend({
  content: z.string(),
  frontmatter: z.record(z.string(), z.unknown()),
  links: z.array(z.string()),
  backlinks: z.array(z.string()),
});
export type VaultNote = z.infer<typeof VaultNoteSchema>;

export const VaultSearchResultSchema = z.object({
  path: z.string(),
  title: z.string(),
  snippet: z.string(),
  score: z.number(),
  tags: z.array(z.string()),
});
export type VaultSearchResult = z.infer<typeof VaultSearchResultSchema>;

export const VaultGraphNodeSchema = z.object({
  id: z.string(),
  path: z.string(),
  title: z.string(),
  folder: z.string(),
  topFolder: z.string(),
  tags: z.array(z.string()).default([]),
  degree: z.number().default(0),
  inDegree: z.number().default(0),
  outDegree: z.number().default(0),
  phantom: z.boolean().optional(),
});
export type VaultGraphNode = z.infer<typeof VaultGraphNodeSchema>;

export const VaultGraphEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  kind: z.enum(["wikilink", "tag"]),
  label: z.string().optional(),
});
export type VaultGraphEdge = z.infer<typeof VaultGraphEdgeSchema>;

export const VaultGraphSchema = z.object({
  nodes: z.array(VaultGraphNodeSchema),
  edges: z.array(VaultGraphEdgeSchema),
  folders: z.array(z.string()),
});
export type VaultGraph = z.infer<typeof VaultGraphSchema>;

// ============================================================================
// WebSocket Protocol
// ============================================================================

export const HitlDecisionSchema = z.enum(["allow", "allow_session", "deny"]);
export type HitlDecision = z.infer<typeof HitlDecisionSchema>;

export const ClientWsMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("chat.send"),
    sessionId: z.string().min(1),
    content: z.string(),
    attachments: z.array(ChatAttachmentSchema).optional(),
    modelOverride: z.string().optional(),
    agentOverride: z.string().optional(),
    permissionMode: PermissionModeSchema.optional(),
    desktopMode: DesktopModeSchema.optional(),
  }),
  z.object({
    type: z.literal("chat.abort"),
    sessionId: z.string().min(1),
  }),
  z.object({
    type: z.literal("hitl.respond"),
    requestId: z.string().min(1),
    decision: HitlDecisionSchema,
  }),
]);
export type ClientWsMessage = z.infer<typeof ClientWsMessageSchema>;

export const ServerWsMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("chat.started"),
    sessionId: z.string(),
    runId: z.string(),
    agentName: z.string(),
    model: z.string(),
  }),
  z.object({
    type: z.literal("chat.delta"),
    sessionId: z.string(),
    runId: z.string(),
    text: z.string(),
    subagentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("chat.tool_start"),
    sessionId: z.string(),
    runId: z.string(),
    toolCallId: z.string(),
    toolName: z.string(),
    args: z.unknown(),
    subagentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("chat.tool_result"),
    sessionId: z.string(),
    runId: z.string(),
    toolCallId: z.string(),
    toolName: z.string(),
    result: z.string(),
    isError: z.boolean().optional(),
    durationMs: z.number(),
    subagentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("chat.subagent_start"),
    sessionId: z.string(),
    runId: z.string(),
    subagentId: z.string(),
    agentName: z.string(),
    goal: z.string(),
    model: z.string(),
  }),
  z.object({
    type: z.literal("chat.subagent_end"),
    sessionId: z.string(),
    runId: z.string(),
    subagentId: z.string(),
    summary: z.string(),
    isError: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("hitl.request"),
    sessionId: z.string(),
    requestId: z.string(),
    toolName: z.string(),
    summary: z.string(),
    args: z.unknown(),
    risk: z.enum(["medium", "high"]),
  }),
  z.object({
    type: z.literal("chat.done"),
    sessionId: z.string(),
    runId: z.string(),
    message: ChatMessageSchema,
    usage: z
      .object({
        inputTokens: z.number(),
        outputTokens: z.number(),
      })
      .optional(),
  }),
  z.object({
    type: z.literal("desktop.highlight"),
    x: z.number(),
    y: z.number(),
    label: z.string().optional(),
  }),
  z.object({
    type: z.literal("overlay.command"),
    action: z.enum(["show", "hide", "quit"]),
  }),
  z.object({
    type: z.literal("cron.notification"),
    jobId: z.string(),
    runId: z.string(),
    jobName: z.string(),
    status: z.enum(["ok", "error"]),
    summary: z.string(),
    fullText: z.string(),
    speakResult: z.boolean(),
    openHud: z.boolean(),
    sessionId: z.string().nullable(),
    createdAt: z.string(),
  }),
  z.object({
    type: z.literal("chat.error"),
    sessionId: z.string(),
    runId: z.string().optional(),
    error: z.string(),
  }),
]);
export type ServerWsMessage = z.infer<typeof ServerWsMessageSchema>;

// ============================================================================
// Tool Catalog Info (for UI)
// ============================================================================

export const ToolDescriptorSchema = z.object({
  name: z.string(),
  description: z.string(),
  category: z.enum([
    "filesystem",
    "shell",
    "web",
    "vault",
    "skills",
    "cron",
    "channels",
    "desktop",
    "orchestration",
  ]),
  readOnly: z.boolean(),
  requiresApproval: z.boolean(),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

// ============================================================================
// Windows Desktop Integration (Zero-Terminal Launcher & Autostart)
// ============================================================================

export const WindowsIntegrationStatusSchema = z.object({
  supported: z.boolean(),
  autoStartEnabled: z.boolean(),
  desktopShortcutExists: z.boolean(),
  startMenuShortcutExists: z.boolean(),
  electronAvailable: z.boolean(),
  daemonBuilt: z.boolean(),
  webBuilt: z.boolean(),
  iconPath: z.string(),
  startupPath: z.string(),
  desktopPath: z.string(),
  startMenuPath: z.string(),
});
export type WindowsIntegrationStatus = z.infer<typeof WindowsIntegrationStatusSchema>;

// ============================================================================
// Memory Consolidation (Living Brain) & Global Search (Ctrl+K) + Telemetry
// ============================================================================

export const MemoryConsolidationStatusSchema = z.object({
  running: z.boolean(),
  lastRunAt: z.string().nullable().default(null),
  lastSummary: z.string().nullable().default(null),
  notesTouched: z.array(z.string()).default([]),
  messagesAnalyzed: z.number().default(0),
  sessionsAnalyzed: z.number().default(0),
  pendingMessages: z.number().default(0),
  pendingSessions: z.number().default(0),
  lastError: z.string().nullable().default(null),
  nightlyJobId: z.string().nullable().default(null),
  nightlyEnabled: z.boolean().default(false),
  nightlyCronExpr: z.string().default("30 23 * * *"),
});
export type MemoryConsolidationStatus = z.infer<typeof MemoryConsolidationStatusSchema>;

export const GlobalSearchChatHitSchema = z.object({
  sessionId: z.string(),
  sessionTitle: z.string(),
  messageId: z.string(),
  role: z.enum(["user", "assistant", "system"]),
  snippet: z.string(),
  createdAt: z.string(),
});
export type GlobalSearchChatHit = z.infer<typeof GlobalSearchChatHitSchema>;

export const GlobalSearchResponseSchema = z.object({
  query: z.string(),
  chats: z.array(GlobalSearchChatHitSchema),
  vault: z.array(VaultSearchResultSchema),
  skills: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      tags: z.array(z.string()),
      enabled: z.boolean(),
      source: SkillSourceSchema,
    })
  ),
  mcp: z.array(
    z.object({
      serverName: z.string(),
      toolName: z.string().nullable(),
      fullName: z.string(),
      description: z.string(),
      status: z.enum(["disconnected", "connecting", "connected", "error"]),
    })
  ),
  cron: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      prompt: z.string(),
      scheduleType: CronScheduleTypeSchema,
      enabled: z.boolean(),
      nextRunAt: z.string().nullable(),
    })
  ),
  agents: z.array(
    z.object({
      name: z.string(),
      displayName: z.string(),
      description: z.string(),
      model: z.string().optional(),
    })
  ),
});
export type GlobalSearchResponse = z.infer<typeof GlobalSearchResponseSchema>;

export const SystemTelemetrySchema = z.object({
  daemonOnline: z.boolean(),
  uptimeSec: z.number(),
  defaultModel: z.string(),
  vaultNotes: z.number(),
  vaultFolders: z.number(),
  sessionsCount: z.number(),
  messagesCount: z.number(),
  skillsEnabled: z.number(),
  skillsTotal: z.number(),
  mcpConnected: z.number(),
  mcpTotal: z.number(),
  mcpTools: z.number(),
  cronActive: z.number(),
  cronTotal: z.number(),
  channelsConnected: z.number(),
  channelsTotal: z.number(),
  lastConsolidationAt: z.string().nullable(),
  pendingMemoryMessages: z.number(),
});
export type SystemTelemetry = z.infer<typeof SystemTelemetrySchema>;

