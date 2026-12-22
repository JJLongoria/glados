import { z } from "zod";

export * from "./acoustic-wake.js";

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

export const ReasoningEffortSchema = z.enum([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "on",
]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const WebSearchProviderSchema = z.enum([
  "auto",
  "duckduckgo",
  "searxng",
  "tavily",
  "brave",
]);
export type WebSearchProvider = z.infer<typeof WebSearchProviderSchema>;

export const GladosConfigSchema = z.object({
  setupCompleted: z.boolean().default(false),
  defaultModel: z.string().default("google/gemini-2.5-flash"),
  fastModel: z.string().optional(),
  vaultPath: z.string().default(""),
  workspacePath: z.string().default(""),
  projectsRootPath: z.string().default(""),
  permissionMode: PermissionModeSchema.default("ask"),
  port: z.number().int().min(1024).max(65535).default(4242),
  providers: z.record(z.string(), ProviderEntrySchema).default({}),
  autoCompactEnabled: z.boolean().default(true),
  autoCompactThresholdPercent: z.number().min(40).max(95).default(80),
  keepRecentMessages: z.number().int().min(2).max(30).default(8),
  systemAgentModels: z.record(z.string(), z.string()).default({}),
  systemAgentEfforts: z.record(z.string(), ReasoningEffortSchema).default({}),
  webSearchProvider: WebSearchProviderSchema.default("auto"),
  webSearchSearxngUrl: z.string().default(""),
  dailyCostAlertUsd: z.number().min(0).default(0),
  vaultSemanticSearchEnabled: z.boolean().default(true),
  privacyShieldEnabled: z.boolean().default(true),
  privacyShieldRedactPii: z.boolean().default(false),
  janitorAutoEnabled: z.boolean().default(true),
  janitorScreenshotsDays: z.number().int().min(1).max(365).default(7),
  janitorToolResultsDays: z.number().int().min(1).max(365).default(14),
  janitorTranscriptsDays: z.number().int().min(7).max(3650).default(90),
  activeOutputStyle: z.string().nullable().default(null),
  autoMemoryEnabled: z.boolean().default(true),
  autoMemoryAutoApprove: z.boolean().default(false),
  browserAllowedDomains: z.array(z.string()).default([]),
  browserBlockedDomains: z.array(z.string()).default([]),
  heartbeatEnabled: z.boolean().default(false),
  heartbeatIntervalMinutes: z.number().int().min(1).max(1440).default(30),
  heartbeatActiveStart: z.string().default("08:00"),
  heartbeatActiveEnd: z.string().default("22:00"),
  heartbeatFilePath: z.string().default("_memory/HEARTBEAT.md"),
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

export const AgentKindSchema = z.enum(["core", "system_worker", "custom"]);
export type AgentKind = z.infer<typeof AgentKindSchema>;

export const AgentDefinitionSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,40}$/, "Lowercase alphanumeric, hyphens or underscores only"),
  displayName: z.string().min(1),
  description: z.string().min(1),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  tools: z.array(z.string()).default([]),
  instructions: z.string().min(1),
  isSystem: z.boolean().default(false),
  kind: AgentKindSchema.default("custom"),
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

export const ChatMessageBlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reasoning"), text: z.string() }),
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("tool"), toolCallId: z.string() }),
  z.object({ kind: z.literal("subagent"), subagentId: z.string() }),
]);
export type ChatMessageBlock = z.infer<typeof ChatMessageBlockSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
  reasoning: z.string().optional(),
  agentName: z.string().optional(),
  model: z.string().optional(),
  toolCalls: z.array(ToolCallRecordSchema).optional(),
  subagents: z.array(SubagentActivitySchema).optional(),
  blocks: z.array(ChatMessageBlockSchema).optional(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  agentName: z.string().default("glados"),
  modelOverride: z.string().optional(),
  projectId: z.string().nullable().optional(),
  planMode: z.boolean().optional(),
  workflowsEnabled: z.boolean().optional(),
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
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
  workflowTemplateId: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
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
  matchMode: z.enum(["fts", "semantic", "hybrid"]).optional(),
  semanticScore: z.number().optional(),
});
export type VaultSearchResult = z.infer<typeof VaultSearchResultSchema>;

export const VaultSemanticStatusSchema = z.object({
  enabled: z.boolean(),
  ready: z.boolean(),
  loading: z.boolean(),
  indexing: z.boolean(),
  model: z.string(),
  indexedNotes: z.number().int().nonnegative(),
  totalNotes: z.number().int().nonnegative(),
  lastIndexedAt: z.string().nullable(),
  error: z.string().nullable(),
});
export type VaultSemanticStatus = z.infer<typeof VaultSemanticStatusSchema>;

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
    planMode: z.boolean().optional(),
    workflowsEnabled: z.boolean().optional(),
    reasoningEffort: ReasoningEffortSchema.optional(),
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
  z.object({
    type: z.literal("chat.question_respond"),
    requestId: z.string().min(1),
    status: z.enum(["submitted", "cancelled"]),
    answers: z.record(z.string(), z.unknown()).default({}),
    otherTexts: z.record(z.string(), z.string()).optional(),
    additionalContext: z.string().optional(),
  }),
]);
export type ClientWsMessage = z.infer<typeof ClientWsMessageSchema>;

// ============================================================================
// Interactive User Questions & Multi-Page Forms (`ask_user` — Phase 24)
// ============================================================================

export const AskUserFieldTypeSchema = z.enum([
  "single_select",
  "multi_select",
  "text",
  "textarea",
  "select",
  "boolean",
  "number",
]);
export type AskUserFieldType = z.infer<typeof AskUserFieldTypeSchema>;

export const AskUserOptionSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  recommended: z.boolean().optional(),
});
export type AskUserOption = z.infer<typeof AskUserOptionSchema>;

export const AskUserFieldSchema = z.object({
  id: z.string().min(1),
  type: AskUserFieldTypeSchema,
  label: z.string().min(1),
  description: z.string().optional(),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  defaultValue: z.union([z.string(), z.array(z.string()), z.boolean(), z.number()]).optional(),
  options: z.array(AskUserOptionSchema).optional(),
  allowOther: z.boolean().optional(),
  otherPlaceholder: z.string().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
});
export type AskUserField = z.infer<typeof AskUserFieldSchema>;

export const AskUserPageSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  fields: z.array(AskUserFieldSchema).min(1),
});
export type AskUserPage = z.infer<typeof AskUserPageSchema>;

export const AskUserFormRequestSchema = z.object({
  requestId: z.string().min(1),
  sessionId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  submitLabel: z.string().optional(),
  allowSkip: z.boolean().default(true),
  pages: z.array(AskUserPageSchema).min(1),
  createdAt: z.string(),
});
export type AskUserFormRequest = z.infer<typeof AskUserFormRequestSchema>;

export const AskUserResponseSchema = z.object({
  requestId: z.string().min(1),
  status: z.enum(["submitted", "cancelled"]),
  answers: z.record(z.string(), z.unknown()).default({}),
  otherTexts: z.record(z.string(), z.string()).optional(),
  additionalContext: z.string().optional(),
  submittedAt: z.string(),
});
export type AskUserResponse = z.infer<typeof AskUserResponseSchema>;

// ============================================================================
// Tool Forge — Dynamic Agent-Created Sandboxed Tools (Phase 25)
// ============================================================================

export const ForgedToolCapabilitySchema = z.enum([
  "crypto",
  "fs_read",
  "fs_write",
  "http_get",
  "http_post",
  "vault_read",
  "vault_write",
]);
export type ForgedToolCapability = z.infer<typeof ForgedToolCapabilitySchema>;

export const ForgedToolStatusSchema = z.enum(["draft", "approved", "disabled"]);
export type ForgedToolStatus = z.infer<typeof ForgedToolStatusSchema>;

export const ForgedToolTestCaseSchema = z.object({
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
  expectContains: z.string().optional(),
  expectJsonKey: z.string().optional(),
  expectError: z.boolean().optional(),
});
export type ForgedToolTestCase = z.infer<typeof ForgedToolTestCaseSchema>;

export const ForgedToolTestResultSchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  durationMs: z.number().nonnegative(),
  output: z.string().optional(),
  error: z.string().optional(),
});
export type ForgedToolTestResult = z.infer<typeof ForgedToolTestResultSchema>;

export const ForgedToolTestSummarySchema = z.object({
  ranAt: z.string(),
  passed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  allPassed: z.boolean(),
  results: z.array(ForgedToolTestResultSchema),
});
export type ForgedToolTestSummary = z.infer<typeof ForgedToolTestSummarySchema>;

export const ForgedToolDefinitionSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Use lowercase alphanumeric, hyphens, or underscores"),
  fullName: z.string(),
  description: z.string().min(1),
  parametersSchema: z.record(z.string(), z.unknown()).default({
    type: "object",
    properties: {},
  }),
  code: z.string().min(1),
  capabilities: z.array(ForgedToolCapabilitySchema).default([]),
  readOnly: z.boolean().default(true),
  requiresApproval: z.boolean().default(false),
  status: ForgedToolStatusSchema.default("draft"),
  scope: z.enum(["global", "project"]).default("global"),
  testCases: z.array(ForgedToolTestCaseSchema).default([]),
  lastTestSummary: ForgedToolTestSummarySchema.optional(),
  createdBy: z.enum(["agent", "user"]).default("user"),
  filePath: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type ForgedToolDefinition = z.infer<typeof ForgedToolDefinitionSchema>;

export const ForgedToolExecutionLogSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  argsPreview: z.string(),
  ok: z.boolean(),
  outputPreview: z.string(),
  durationMs: z.number().nonnegative(),
  createdAt: z.string(),
});
export type ForgedToolExecutionLog = z.infer<typeof ForgedToolExecutionLogSchema>;

// ============================================================================
// OmniDoc — Universal Pure-TS Markdown Converter (Phase 26)
// ============================================================================

export const OmniDocFormatSchema = z.enum([
  "pdf",
  "docx",
  "xlsx",
  "csv",
  "pptx",
  "epub",
  "html",
  "markdown",
  "text",
  "youtube",
  "github",
  "reddit",
  "twitter",
  "bluesky",
  "hackernews",
  "wikipedia",
  "audio",
  "video",
  "image",
]);
export type OmniDocFormat = z.infer<typeof OmniDocFormatSchema>;

export const OmniDocMetadataSchema = z.object({
  title: z.string(),
  format: OmniDocFormatSchema,
  source: z.string(),
  sourceKind: z.enum(["file", "url", "upload"]),
  author: z.string().optional(),
  siteName: z.string().optional(),
  publishedAt: z.string().optional(),
  language: z.string().optional(),
  pageCount: z.number().int().nonnegative().optional(),
  durationSeconds: z.number().nonnegative().optional(),
  sheetNames: z.array(z.string()).optional(),
  wordCount: z.number().int().nonnegative(),
  charCount: z.number().int().nonnegative(),
  tokenEstimate: z.number().int().nonnegative(),
  warnings: z.array(z.string()).default([]),
});
export type OmniDocMetadata = z.infer<typeof OmniDocMetadataSchema>;

export const OmniDocConvertResultSchema = z.object({
  markdown: z.string(),
  bodyMarkdown: z.string(),
  metadata: OmniDocMetadataSchema,
  savedVaultPath: z.string().nullable().default(null),
});
export type OmniDocConvertResult = z.infer<typeof OmniDocConvertResultSchema>;

export const OmniDocCapabilitiesSchema = z.object({
  formats: z.array(OmniDocFormatSchema),
  whisperReady: z.boolean(),
  whisperModel: z.string(),
  hasFfmpeg: z.boolean(),
  hasYtDlp: z.boolean(),
});
export type OmniDocCapabilities = z.infer<typeof OmniDocCapabilitiesSchema>;

// ============================================================================
// PageIndex — Native Vectorless Reasoning-Based Tree RAG (Phase 27)
// ============================================================================

export const PageIndexDocSchema = z.object({
  id: z.string(),
  title: z.string(),
  source: z.string(),
  format: OmniDocFormatSchema,
  summary: z.string(),
  pageCount: z.number().int().nonnegative(),
  nodeCount: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
  tokenEstimate: z.number().int().nonnegative(),
  summarizerMode: z.enum(["llm", "extractive"]).default("extractive"),
  vaultPath: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PageIndexDoc = z.infer<typeof PageIndexDocSchema>;

export interface PageIndexNodeSummary {
  id: string;
  docId: string;
  nodeId: string;
  parentNodeId: string | null;
  orderIndex: number;
  level: number;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  tokenEstimate: number;
  summary: string;
  children?: PageIndexNodeSummary[];
}

export const PageIndexNodeDetailSchema = z.object({
  id: z.string(),
  docId: z.string(),
  nodeId: z.string(),
  parentNodeId: z.string().nullable(),
  orderIndex: z.number().int().nonnegative(),
  level: z.number().int().nonnegative(),
  title: z.string(),
  pageStart: z.number().int().positive().nullable(),
  pageEnd: z.number().int().positive().nullable(),
  tokenEstimate: z.number().int().nonnegative(),
  summary: z.string(),
  content: z.string(),
});
export type PageIndexNodeDetail = z.infer<typeof PageIndexNodeDetailSchema>;

export const PageIndexCitationSchema = z.object({
  docId: z.string(),
  docTitle: z.string(),
  nodeId: z.string(),
  title: z.string(),
  pageStart: z.number().int().positive().nullable(),
  pageEnd: z.number().int().positive().nullable(),
  quote: z.string(),
  relevanceReason: z.string(),
});
export type PageIndexCitation = z.infer<typeof PageIndexCitationSchema>;

export const PageIndexQueryResultSchema = z.object({
  query: z.string(),
  docIds: z.array(z.string()),
  answer: z.string(),
  reasoningTrace: z.string(),
  selectedNodeIds: z.array(z.string()),
  citations: z.array(PageIndexCitationSchema),
  mode: z.enum(["llm", "lexical_reasoning"]),
  durationMs: z.number().nonnegative(),
});
export type PageIndexQueryResult = z.infer<typeof PageIndexQueryResultSchema>;

// ============================================================================
// Auto-Learning (/learn) & Auto-Memory over Vault (Phase 28 — Hermes write_approval)
// ============================================================================

export const MemoryProposalKindSchema = z.enum(["memory", "skill"]);
export type MemoryProposalKind = z.infer<typeof MemoryProposalKindSchema>;

export const MemoryProposalCategorySchema = z.enum([
  "preference",
  "decision",
  "correction",
  "context",
  "procedure",
]);
export type MemoryProposalCategory = z.infer<typeof MemoryProposalCategorySchema>;

export const MemoryProposalStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type MemoryProposalStatus = z.infer<typeof MemoryProposalStatusSchema>;

export const MemoryProposalSchema = z.object({
  id: z.string(),
  kind: MemoryProposalKindSchema,
  category: MemoryProposalCategorySchema.default("context"),
  title: z.string().min(1),
  summary: z.string().min(1),
  targetPath: z.string().min(1),
  content: z.string().min(1),
  tags: z.array(z.string()).default([]),
  sourceSessionId: z.string().nullable().default(null),
  sourceRef: z.string().nullable().default(null),
  confidence: z.number().min(0).max(1).default(0.8),
  status: MemoryProposalStatusSchema.default("pending"),
  createdAt: z.string(),
  resolvedAt: z.string().nullable().default(null),
});
export type MemoryProposal = z.infer<typeof MemoryProposalSchema>;

export const AutoMemoryStatusSchema = z.object({
  enabled: z.boolean(),
  autoApprove: z.boolean(),
  memoryIndexPath: z.string(),
  memoryIndexExists: z.boolean(),
  memoryIndexEntries: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  approvedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
});
export type AutoMemoryStatus = z.infer<typeof AutoMemoryStatusSchema>;

// ============================================================================
// Native CDP Browser Engine (Phase 29 — Chrome/Edge Local, @e1/@e2 Refs)
// ============================================================================

export const BrowserElementRefSchema = z.object({
  ref: z.string(),
  role: z.string(),
  name: z.string(),
  tag: z.string(),
  value: z.string().optional(),
  href: z.string().optional(),
  checked: z.boolean().optional(),
  disabled: z.boolean().optional(),
});
export type BrowserElementRef = z.infer<typeof BrowserElementRefSchema>;

export const BrowserSnapshotSchema = z.object({
  sessionId: z.string(),
  url: z.string(),
  title: z.string(),
  elements: z.array(BrowserElementRefSchema),
  totalElements: z.number().int().nonnegative().optional(),
  elementsTruncated: z.boolean().optional(),
  textPreview: z.string(),
  totalTextChars: z.number().int().nonnegative().optional(),
  textTruncated: z.boolean().optional(),
  capturedAt: z.string(),
});
export type BrowserSnapshot = z.infer<typeof BrowserSnapshotSchema>;

export const BrowserSessionInfoSchema = z.object({
  sessionId: z.string(),
  url: z.string(),
  title: z.string(),
  headless: z.boolean(),
  port: z.number().int(),
  createdAt: z.string(),
  lastUsedAt: z.string(),
});
export type BrowserSessionInfo = z.infer<typeof BrowserSessionInfoSchema>;

export const BrowserEngineStatusSchema = z.object({
  available: z.boolean(),
  browserName: z.string().nullable(),
  executablePath: z.string().nullable(),
  activeSessions: z.array(BrowserSessionInfoSchema),
  allowedDomains: z.array(z.string()),
  blockedDomains: z.array(z.string()),
});
export type BrowserEngineStatus = z.infer<typeof BrowserEngineStatusSchema>;

// ============================================================================
// Reactive Automations: Webhooks (Global & Project), File Watchers & Heartbeat (Phase 30)
// ============================================================================

export const WebhookActionModeSchema = z.enum(["agent", "workflow", "vault_note"]);
export type WebhookActionMode = z.infer<typeof WebhookActionModeSchema>;

export const WebhookDefinitionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,60}$/),
  description: z.string().default(""),
  projectId: z.string().nullable().default(null),
  secretPreview: z.string(),
  enabled: z.boolean().default(true),
  actionMode: WebhookActionModeSchema.default("agent"),
  promptTemplate: z.string().default(""),
  agentName: z.string().default("glados"),
  modelOverride: z.string().nullable().default(null),
  workflowTemplateId: z.string().nullable().default(null),
  vaultFolder: z.string().default("Inbox/Webhooks"),
  indexPageIndex: z.boolean().default(false),
  allowMutations: z.boolean().default(false),
  notifyChannels: z.boolean().default(true),
  speakResult: z.boolean().default(false),
  appendToDaily: z.boolean().default(false),
  lastTriggeredAt: z.string().nullable().default(null),
  lastStatus: z.enum(["ok", "skipped", "error"]).nullable().default(null),
  lastError: z.string().nullable().default(null),
  triggerCount: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WebhookDefinition = z.infer<typeof WebhookDefinitionSchema>;

export const FileWatcherActionModeSchema = z.enum(["omnidoc_vault", "agent", "workflow"]);
export type FileWatcherActionMode = z.infer<typeof FileWatcherActionModeSchema>;

export const FileWatcherDefinitionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  watchPath: z.string().min(1),
  projectId: z.string().nullable().default(null),
  recursive: z.boolean().default(false),
  extensions: z.array(z.string()).default([".pdf", ".docx", ".xlsx", ".pptx", ".md", ".txt"]),
  debounceMs: z.number().int().min(200).max(30_000).default(1500),
  enabled: z.boolean().default(true),
  actionMode: FileWatcherActionModeSchema.default("omnidoc_vault"),
  vaultFolder: z.string().default("Inbox/Watched"),
  indexPageIndex: z.boolean().default(false),
  promptTemplate: z.string().default(""),
  agentName: z.string().default("glados"),
  modelOverride: z.string().nullable().default(null),
  workflowTemplateId: z.string().nullable().default(null),
  allowMutations: z.boolean().default(false),
  notifyChannels: z.boolean().default(false),
  speakResult: z.boolean().default(false),
  appendToDaily: z.boolean().default(true),
  lastTriggeredAt: z.string().nullable().default(null),
  lastFile: z.string().nullable().default(null),
  lastStatus: z.enum(["ok", "skipped", "error"]).nullable().default(null),
  lastError: z.string().nullable().default(null),
  triggerCount: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FileWatcherDefinition = z.infer<typeof FileWatcherDefinitionSchema>;

export const AutomationSourceTypeSchema = z.enum(["webhook", "watcher", "heartbeat"]);
export type AutomationSourceType = z.infer<typeof AutomationSourceTypeSchema>;

export const AutomationRunStatusSchema = z.enum(["ok", "skipped", "error"]);
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;

export const AutomationRunSchema = z.object({
  id: z.string(),
  sourceType: AutomationSourceTypeSchema,
  sourceId: z.string(),
  sourceName: z.string(),
  projectId: z.string().nullable().default(null),
  triggerSummary: z.string().default(""),
  status: AutomationRunStatusSchema,
  output: z.string().default(""),
  error: z.string().nullable().default(null),
  sessionId: z.string().nullable().default(null),
  durationMs: z.number().nonnegative().default(0),
  createdAt: z.string(),
});
export type AutomationRun = z.infer<typeof AutomationRunSchema>;

export const HeartbeatCheckTypeSchema = z.enum([
  "always",
  "file_exists",
  "dir_has_files",
  "git_dirty",
  "http_status",
  "vault_contains",
  "memory_pending",
]);
export type HeartbeatCheckType = z.infer<typeof HeartbeatCheckTypeSchema>;

export const HeartbeatRuleSchema = z.object({
  id: z.string(),
  title: z.string(),
  checkType: HeartbeatCheckTypeSchema,
  checkTarget: z.string().default(""),
  prompt: z.string().default(""),
  projectId: z.string().nullable().default(null),
  agentName: z.string().default("glados"),
  enabled: z.boolean().default(true),
  notifyChannels: z.boolean().default(true),
  speakResult: z.boolean().default(false),
  appendToDaily: z.boolean().default(false),
  sourceFile: z.string().default("_memory/HEARTBEAT.md"),
});
export type HeartbeatRule = z.infer<typeof HeartbeatRuleSchema>;

export const HeartbeatRuleEvaluationSchema = z.object({
  ruleId: z.string(),
  title: z.string(),
  checkType: HeartbeatCheckTypeSchema,
  checkTarget: z.string().default(""),
  conditionMet: z.boolean(),
  conditionDetail: z.string().default(""),
  status: z.enum(["triggered", "skipped", "error"]),
  output: z.string().default(""),
  durationMs: z.number().nonnegative().default(0),
});
export type HeartbeatRuleEvaluation = z.infer<typeof HeartbeatRuleEvaluationSchema>;

export const HeartbeatStatusSchema = z.object({
  enabled: z.boolean(),
  intervalMinutes: z.number().int().positive(),
  activeStart: z.string(),
  activeEnd: z.string(),
  withinActiveHours: z.boolean(),
  filePath: z.string(),
  fileExists: z.boolean(),
  content: z.string(),
  rules: z.array(HeartbeatRuleSchema),
  lastRunAt: z.string().nullable().default(null),
  nextRunAt: z.string().nullable().default(null),
  lastTriggeredCount: z.number().int().nonnegative().default(0),
  lastEvaluations: z.array(HeartbeatRuleEvaluationSchema).default([]),
});
export type HeartbeatStatus = z.infer<typeof HeartbeatStatusSchema>;

// ============================================================================
// Artifacts / Live Canvas (Phase 13)
// ============================================================================

export const ArtifactTypeSchema = z.enum([
  "html",
  "mermaid",
  "svg",
  "markdown",
  "code",
  "csv",
  "json",
]);
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;

export const ArtifactAuthorSchema = z.enum(["assistant", "user"]);
export type ArtifactAuthor = z.infer<typeof ArtifactAuthorSchema>;

export const ArtifactVersionSchema = z.object({
  version: z.number().int().positive(),
  title: z.string(),
  content: z.string(),
  language: z.string().nullable().default(null),
  summary: z.string().nullable().default(null),
  author: ArtifactAuthorSchema.default("assistant"),
  createdAt: z.string(),
});
export type ArtifactVersion = z.infer<typeof ArtifactVersionSchema>;

export const ArtifactSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  projectId: z.string().nullable().default(null),
  title: z.string().min(1),
  type: ArtifactTypeSchema,
  language: z.string().nullable().default(null),
  content: z.string(),
  version: z.number().int().positive(),
  lastEditedBy: ArtifactAuthorSchema.default("assistant"),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

// ============================================================================
// Interactive Plan Mode, Live Checklist & Inline Comments (Phase 18)
// ============================================================================

export const PlanStepStatusSchema = z.enum([
  "pending",
  "in_progress",
  "done",
  "skipped",
  "failed",
]);
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;

export const PlanStepSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  status: PlanStepStatusSchema.default("pending"),
  note: z.string().optional(),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const PlanStatusSchema = z.enum([
  "draft",
  "review",
  "approved",
  "executing",
  "completed",
]);
export type PlanStatus = z.infer<typeof PlanStatusSchema>;

export const PlanCommentSchema = z.object({
  id: z.string(),
  planId: z.string(),
  stepId: z.string().nullable().default(null),
  quotedText: z.string(),
  comment: z.string().min(1),
  resolved: z.boolean().default(false),
  createdAt: z.string(),
});
export type PlanComment = z.infer<typeof PlanCommentSchema>;

export const PlanVersionSchema = z.object({
  version: z.number().int().positive(),
  title: z.string(),
  summary: z.string(),
  content: z.string(),
  steps: z.array(PlanStepSchema),
  author: ArtifactAuthorSchema.default("assistant"),
  note: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type PlanVersion = z.infer<typeof PlanVersionSchema>;

export const SessionPlanSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  projectId: z.string().nullable().default(null),
  title: z.string().min(1),
  summary: z.string().default(""),
  content: z.string(),
  steps: z.array(PlanStepSchema).default([]),
  comments: z.array(PlanCommentSchema).default([]),
  status: PlanStatusSchema.default("review"),
  version: z.number().int().positive().default(1),
  lastEditedBy: ArtifactAuthorSchema.default("assistant"),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SessionPlan = z.infer<typeof SessionPlanSchema>;

// ============================================================================
// Code Intelligence & Deterministic Code Graph (Phase 20)
// ============================================================================

export const CodeSymbolKindSchema = z.enum([
  "file",
  "class",
  "interface",
  "type",
  "enum",
  "function",
  "method",
  "const",
  "table",
  "schema",
  "doc",
  "config",
]);
export type CodeSymbolKind = z.infer<typeof CodeSymbolKindSchema>;

export const CodeEdgeKindSchema = z.enum([
  "imports",
  "calls",
  "extends",
  "implements",
  "defines",
  "references_table",
  "documents",
]);
export type CodeEdgeKind = z.infer<typeof CodeEdgeKindSchema>;

export const CodeSymbolNodeSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: CodeSymbolKindSchema,
  filePath: z.string(),
  language: z.string(),
  line: z.number().int().positive(),
  endLine: z.number().int().positive(),
  exported: z.boolean().default(false),
  community: z.string(),
  degree: z.number().int().nonnegative().default(0),
  inDegree: z.number().int().nonnegative().default(0),
  outDegree: z.number().int().nonnegative().default(0),
  signature: z.string().optional(),
});
export type CodeSymbolNode = z.infer<typeof CodeSymbolNodeSchema>;

export const CodeGraphEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  kind: CodeEdgeKindSchema,
  explanation: z.string(),
  line: z.number().int().positive().optional(),
});
export type CodeGraphEdge = z.infer<typeof CodeGraphEdgeSchema>;

export const CodeGraphCommunitySchema = z.object({
  id: z.string(),
  label: z.string(),
  fileCount: z.number().int().nonnegative(),
  symbolCount: z.number().int().nonnegative(),
});
export type CodeGraphCommunity = z.infer<typeof CodeGraphCommunitySchema>;

export const CodeGraphOverviewSchema = z.object({
  rootPath: z.string(),
  indexedAt: z.string(),
  fileCount: z.number().int().nonnegative(),
  symbolCount: z.number().int().nonnegative(),
  edgeCount: z.number().int().nonnegative(),
  languages: z.record(z.string(), z.number().int().nonnegative()),
  communities: z.array(CodeGraphCommunitySchema),
  hubs: z.array(CodeSymbolNodeSchema),
});
export type CodeGraphOverview = z.infer<typeof CodeGraphOverviewSchema>;

export const CodeGraphSnapshotSchema = z.object({
  overview: CodeGraphOverviewSchema,
  nodes: z.array(CodeSymbolNodeSchema),
  edges: z.array(CodeGraphEdgeSchema),
});
export type CodeGraphSnapshot = z.infer<typeof CodeGraphSnapshotSchema>;

export const CodeImpactResultSchema = z.object({
  target: CodeSymbolNodeSchema,
  incoming: z.array(
    z.object({
      node: CodeSymbolNodeSchema,
      edge: CodeGraphEdgeSchema,
      hops: z.number().int().positive(),
    })
  ),
  outgoing: z.array(
    z.object({
      node: CodeSymbolNodeSchema,
      edge: CodeGraphEdgeSchema,
      hops: z.number().int().positive(),
    })
  ),
  affectedFiles: z.array(z.string()),
});
export type CodeImpactResult = z.infer<typeof CodeImpactResultSchema>;

export const CodeDiagnosticSchema = z.object({
  filePath: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  severity: z.enum(["error", "warning", "info"]),
  code: z.string().optional(),
  source: z.string(),
  message: z.string(),
});
export type CodeDiagnostic = z.infer<typeof CodeDiagnosticSchema>;

// ============================================================================
// Dynamic Workflows & Parallel Subagent Orchestration / UltraCode (Phase 21)
// ============================================================================

export const WorkflowRunStatusSchema = z.enum([
  "running",
  "paused_approval",
  "completed",
  "failed",
  "cancelled",
]);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>;

export const WorkflowApprovalGateSchema = z.object({
  id: z.string(),
  resumeToken: z.string(),
  title: z.string(),
  summary: z.string().default(""),
  preview: z.string().optional(),
  risk: z.enum(["low", "medium", "high"]).default("medium"),
  status: z.enum(["pending", "approved", "rejected"]).default("pending"),
  note: z.string().optional(),
  requestedAt: z.string(),
  decidedAt: z.string().optional(),
});
export type WorkflowApprovalGate = z.infer<typeof WorkflowApprovalGateSchema>;

export const WorkflowSteeringNoteSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.string(),
});
export type WorkflowSteeringNote = z.infer<typeof WorkflowSteeringNoteSchema>;

export const WorkflowStageStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type WorkflowStageStatus = z.infer<typeof WorkflowStageStatusSchema>;

export const WorkflowWorkerStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type WorkflowWorkerStatus = z.infer<typeof WorkflowWorkerStatusSchema>;

export const WorkflowWorkerRecordSchema = z.object({
  id: z.string(),
  stageId: z.string(),
  role: z.string(),
  agentName: z.string(),
  goal: z.string(),
  model: z.string(),
  status: WorkflowWorkerStatusSchema,
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  toolCallsCount: z.number().int().nonnegative().default(0),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
  output: z.string().optional(),
  structuredOutput: z.unknown().optional(),
  worktreeUsed: z.boolean().optional(),
  worktreeFiles: z.array(z.string()).optional(),
  worktreePatch: z.string().optional(),
  worktreePatchApplied: z.boolean().optional(),
  attempts: z.number().int().positive().optional(),
  error: z.string().optional(),
});
export type WorkflowWorkerRecord = z.infer<typeof WorkflowWorkerRecordSchema>;

export const WorkflowStageRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  order: z.number().int().nonnegative(),
  status: WorkflowStageStatusSchema,
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  workerIds: z.array(z.string()).default([]),
  summary: z.string().optional(),
});
export type WorkflowStageRecord = z.infer<typeof WorkflowStageRecordSchema>;

export const WorkflowRunSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  projectId: z.string().nullable().default(null),
  name: z.string(),
  description: z.string().default(""),
  mode: z.enum(["script", "template"]).default("script"),
  status: WorkflowRunStatusSchema,
  background: z.boolean().default(false),
  maxConcurrency: z.number().int().positive().default(4),
  maxBudgetUsd: z.number().nonnegative().default(1),
  totalInputTokens: z.number().int().nonnegative().default(0),
  totalOutputTokens: z.number().int().nonnegative().default(0),
  totalCostUsd: z.number().nonnegative().default(0),
  stages: z.array(WorkflowStageRecordSchema).default([]),
  workers: z.array(WorkflowWorkerRecordSchema).default([]),
  script: z.string().optional(),
  inputs: z.record(z.string(), z.unknown()).optional(),
  phaseCache: z.record(z.string(), z.unknown()).optional(),
  pendingApproval: WorkflowApprovalGateSchema.nullable().optional(),
  approvals: z.array(WorkflowApprovalGateSchema).default([]),
  steeringNotes: z.array(WorkflowSteeringNoteSchema).default([]),
  finalOutput: z.string().optional(),
  error: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;

export const WorkflowTemplateSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(""),
  script: z.string().min(1),
  maxConcurrency: z.number().int().min(1).max(16).default(4),
  maxBudgetUsd: z.number().min(0).max(50).default(1),
  scope: z.enum(["global", "project"]).default("global"),
  origin: z.enum(["glados", "claude"]).default("glados"),
  filePath: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type WorkflowTemplate = z.infer<typeof WorkflowTemplateSchema>;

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
    type: z.literal("chat.reasoning"),
    sessionId: z.string(),
    runId: z.string(),
    text: z.string(),
    subagentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("chat.status"),
    sessionId: z.string(),
    runId: z.string(),
    phase: z.enum(["thinking", "generating_tool", "running_tool"]),
    label: z.string(),
    toolName: z.string().optional(),
    bytes: z.number().optional(),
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
    type: z.literal("chat.question"),
    sessionId: z.string(),
    form: AskUserFormRequestSchema,
  }),
  z.object({
    type: z.literal("chat.question_resolved"),
    sessionId: z.string(),
    requestId: z.string(),
    response: AskUserResponseSchema,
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
    type: z.literal("voice.prefs_updated"),
    prefs: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("chat.compacted"),
    sessionId: z.string(),
    compactionId: z.string(),
    tokensBefore: z.number(),
    tokensAfter: z.number(),
    compactedCount: z.number(),
    trigger: z.enum(["manual", "auto", "overflow"]),
    transcriptPath: z.string(),
  }),
  z.object({
    type: z.literal("chat.artifact"),
    sessionId: z.string(),
    action: z.enum(["created", "updated"]),
    artifact: ArtifactSchema,
  }),
  z.object({
    type: z.literal("chat.plan_mode"),
    sessionId: z.string(),
    enabled: z.boolean(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("chat.plan"),
    sessionId: z.string(),
    action: z.enum(["created", "updated", "step_updated", "approved", "commented"]),
    plan: SessionPlanSchema,
  }),
  z.object({
    type: z.literal("chat.workflows_mode"),
    sessionId: z.string(),
    enabled: z.boolean(),
  }),
  z.object({
    type: z.literal("workflow.started"),
    sessionId: z.string(),
    run: WorkflowRunSchema,
  }),
  z.object({
    type: z.literal("workflow.stage"),
    sessionId: z.string(),
    runId: z.string(),
    stage: WorkflowStageRecordSchema,
  }),
  z.object({
    type: z.literal("workflow.worker_update"),
    sessionId: z.string(),
    runId: z.string(),
    worker: WorkflowWorkerRecordSchema,
  }),
  z.object({
    type: z.literal("workflow.paused"),
    sessionId: z.string(),
    runId: z.string(),
    approval: WorkflowApprovalGateSchema,
    run: WorkflowRunSchema,
  }),
  z.object({
    type: z.literal("workflow.steered"),
    sessionId: z.string(),
    runId: z.string(),
    note: WorkflowSteeringNoteSchema,
  }),
  z.object({
    type: z.literal("workflow.completed"),
    sessionId: z.string(),
    runId: z.string(),
    run: WorkflowRunSchema,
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
    "session",
    "git",
    "artifacts",
    "plan",
    "code",
    "workflows",
    "forged",
    "documents",
    "browser",
  ]),
  readOnly: z.boolean(),
  requiresApproval: z.boolean(),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

// ============================================================================
// Dynamic Model Catalog & Session Context Compaction (Phase 11)
// ============================================================================

export const ModelSpecSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  modelKey: z.string(),
  name: z.string(),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive().default(8192),
  costInputPerMillion: z.number().nonnegative().optional(),
  costOutputPerMillion: z.number().nonnegative().optional(),
  vision: z.boolean().default(false),
  toolCall: z.boolean().default(true),
  reasoning: z.boolean().default(false),
  reasoningLevels: z.array(ReasoningEffortSchema).optional(),
  defaultReasoningEffort: ReasoningEffortSchema.optional(),
  source: z.enum(["models.dev", "ollama", "lmstudio", "builtin"]),
});
export type ModelSpec = z.infer<typeof ModelSpecSchema>;

export const ModelCatalogStatusSchema = z.object({
  count: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  source: z.enum(["models.dev", "builtin"]),
  lastError: z.string().nullable().default(null),
});
export type ModelCatalogStatus = z.infer<typeof ModelCatalogStatusSchema>;

export const CompactionTriggerSchema = z.enum(["manual", "auto", "overflow"]);
export type CompactionTrigger = z.infer<typeof CompactionTriggerSchema>;

export const SessionCompactionSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  cutoffMessageId: z.string(),
  summary: z.string(),
  focus: z.string().nullable().default(null),
  transcriptPath: z.string(),
  tokensBefore: z.number().int().nonnegative(),
  tokensAfter: z.number().int().nonnegative(),
  compactedCount: z.number().int().nonnegative(),
  trigger: CompactionTriggerSchema,
  modelUsed: z.string(),
  createdAt: z.string(),
});
export type SessionCompaction = z.infer<typeof SessionCompactionSchema>;

export const SessionContextStatusSchema = z.object({
  sessionId: z.string(),
  modelId: z.string(),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  specSource: z.enum(["models.dev", "ollama", "lmstudio", "builtin"]),
  estimatedTokens: z.number().int().nonnegative(),
  percentUsed: z.number().min(0),
  totalMessages: z.number().int().nonnegative(),
  activeMessages: z.number().int().nonnegative(),
  autoCompactEnabled: z.boolean(),
  autoCompactThresholdPercent: z.number(),
  latestCompaction: SessionCompactionSchema.nullable(),
});
export type SessionContextStatus = z.infer<typeof SessionContextStatusSchema>;

// ============================================================================
// Multi-Workspace / Projects & File Checkpoints / Rewind (Phase 12)
// ============================================================================

export const ProjectTypeSchema = z.enum(["software", "personal", "research"]);
export type ProjectType = z.infer<typeof ProjectTypeSchema>;

export const ProjectStackInfoSchema = z.object({
  languages: z.array(z.string()).default([]),
  frameworks: z.array(z.string()).default([]),
  packageManager: z.string().nullable().default(null),
  isGitRepo: z.boolean().default(false),
  gitBranch: z.string().nullable().default(null),
  instructionsFile: z.string().nullable().default(null),
});
export type ProjectStackInfo = z.infer<typeof ProjectStackInfoSchema>;

export const ProjectDefinitionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  rootPath: z.string().min(1),
  description: z.string().default(""),
  type: ProjectTypeSchema.default("software"),
  defaultModel: z.string().nullable().default(null),
  defaultAgent: z.string().nullable().default(null),
  stack: ProjectStackInfoSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectDefinition = z.infer<typeof ProjectDefinitionSchema>;

export const ProjectTreeEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["dir", "file"]),
  size: z.number().int().nonnegative().optional(),
  extension: z.string().optional(),
});
export type ProjectTreeEntry = z.infer<typeof ProjectTreeEntrySchema>;

export const ProjectFilePreviewSchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  isBinary: z.boolean(),
  content: z.string(),
  mtimeMs: z.number().optional(),
});
export type ProjectFilePreview = z.infer<typeof ProjectFilePreviewSchema>;

export const ProjectGitChangeSchema = z.object({
  status: z.string(),
  path: z.string(),
});
export type ProjectGitChange = z.infer<typeof ProjectGitChangeSchema>;

export const ProjectGitSummarySchema = z.object({
  isGitRepo: z.boolean(),
  branch: z.string().nullable(),
  branches: z.array(z.string()).default([]),
  remoteName: z.string().nullable().default(null),
  remoteUrl: z.string().nullable().default(null),
  upstream: z.string().nullable().default(null),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  changes: z.array(ProjectGitChangeSchema),
  staged: z.array(ProjectGitChangeSchema).default([]),
  unstaged: z.array(ProjectGitChangeSchema).default([]),
  commits: z.array(
    z.object({
      hash: z.string(),
      subject: z.string(),
      relativeDate: z.string(),
      author: z.string(),
    })
  ),
});
export type ProjectGitSummary = z.infer<typeof ProjectGitSummarySchema>;

export const ProjectGitDiffSchema = z.object({
  path: z.string(),
  staged: z.boolean(),
  isUntracked: z.boolean(),
  isBinary: z.boolean(),
  diff: z.string(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type ProjectGitDiff = z.infer<typeof ProjectGitDiffSchema>;

export const FileCheckpointSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  messageId: z.string(),
  toolName: z.string(),
  filePath: z.string(),
  existedBefore: z.boolean(),
  sizeBefore: z.number().int().nonnegative(),
  sizeAfter: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type FileCheckpoint = z.infer<typeof FileCheckpointSchema>;

export const RewindModeSchema = z.enum([
  "conversation_and_files",
  "conversation_only",
  "files_only",
]);
export type RewindMode = z.infer<typeof RewindModeSchema>;

export const RewindFileActionSchema = z.object({
  filePath: z.string(),
  action: z.enum(["restore", "delete"]),
});
export type RewindFileAction = z.infer<typeof RewindFileActionSchema>;

export const RewindPreviewSchema = z.object({
  sessionId: z.string(),
  targetMessageId: z.string(),
  messagesToRemove: z.number().int().nonnegative(),
  filesAffected: z.array(RewindFileActionSchema),
});
export type RewindPreview = z.infer<typeof RewindPreviewSchema>;

export const RewindResultSchema = z.object({
  mode: RewindModeSchema,
  removedMessages: z.number().int().nonnegative(),
  restoredFiles: z.array(z.string()),
  deletedFiles: z.array(z.string()),
  errors: z.array(z.string()),
  undoId: z.string().nullable().optional(),
  undoExpiresAt: z.string().nullable().optional(),
});
export type RewindResult = z.infer<typeof RewindResultSchema>;

export const PendingRewindUndoSchema = z.object({
  undoId: z.string(),
  sessionId: z.string(),
  mode: RewindModeSchema,
  removedMessages: z.number().int().nonnegative(),
  affectedFiles: z.number().int().nonnegative(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type PendingRewindUndo = z.infer<typeof PendingRewindUndoSchema>;

export const RewindUndoResultSchema = z.object({
  mode: RewindModeSchema,
  restoredMessages: z.number().int().nonnegative(),
  restoredFiles: z.array(z.string()),
  deletedFiles: z.array(z.string()),
  errors: z.array(z.string()),
});
export type RewindUndoResult = z.infer<typeof RewindUndoResultSchema>;

// ============================================================================
// Chat Fork & FinOps Usage Telemetry (Phase 14)
// ============================================================================

export const ForkFileModeSchema = z.enum(["keep_files", "restore_files"]);
export type ForkFileMode = z.infer<typeof ForkFileModeSchema>;

export const ForkResultSchema = z.object({
  session: ChatSessionSchema,
  fileMode: ForkFileModeSchema,
  copiedMessages: z.number().int().nonnegative(),
  copiedArtifacts: z.number().int().nonnegative(),
  restoredFiles: z.array(z.string()),
  deletedFiles: z.array(z.string()),
  errors: z.array(z.string()),
});
export type ForkResult = z.infer<typeof ForkResultSchema>;

export const FinOpsPeriodTotalsSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  requests: z.number().int().nonnegative(),
});
export type FinOpsPeriodTotals = z.infer<typeof FinOpsPeriodTotalsSchema>;

export const FinOpsDayBucketSchema = FinOpsPeriodTotalsSchema.extend({
  date: z.string(),
});
export type FinOpsDayBucket = z.infer<typeof FinOpsDayBucketSchema>;

export const FinOpsModelBucketSchema = FinOpsPeriodTotalsSchema.extend({
  modelId: z.string(),
  providerId: z.string(),
  isSubscriptionOrLocal: z.boolean(),
});
export type FinOpsModelBucket = z.infer<typeof FinOpsModelBucketSchema>;

export const FinOpsSessionBucketSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  requests: z.number().int().nonnegative(),
});
export type FinOpsSessionBucket = z.infer<typeof FinOpsSessionBucketSchema>;

export const FinOpsSummarySchema = z.object({
  days: z.number().int().positive(),
  today: FinOpsPeriodTotalsSchema,
  period: FinOpsPeriodTotalsSchema,
  dailyCostAlertUsd: z.number().nonnegative(),
  alertExceeded: z.boolean(),
  byDay: z.array(FinOpsDayBucketSchema),
  byModel: z.array(FinOpsModelBucketSchema),
  bySession: z.array(FinOpsSessionBucketSchema),
});
export type FinOpsSummary = z.infer<typeof FinOpsSummarySchema>;

// ============================================================================
// PrivacyShield & Janitor Maintenance (Phase 15)
// ============================================================================

export const PrivacyShieldEventSchema = z.object({
  timestamp: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  totalRedactions: z.number().int().nonnegative(),
  categories: z.record(z.string(), z.number().int().nonnegative()),
});
export type PrivacyShieldEvent = z.infer<typeof PrivacyShieldEventSchema>;

export const PrivacyShieldStatusSchema = z.object({
  enabled: z.boolean(),
  redactPii: z.boolean(),
  totalRedactions: z.number().int().nonnegative(),
  byCategory: z.record(z.string(), z.number().int().nonnegative()),
  recentEvents: z.array(PrivacyShieldEventSchema),
});
export type PrivacyShieldStatus = z.infer<typeof PrivacyShieldStatusSchema>;

export const PrivacyTestResultSchema = z.object({
  sanitized: z.string(),
  totalRedactions: z.number().int().nonnegative(),
  categories: z.record(z.string(), z.number().int().nonnegative()),
});
export type PrivacyTestResult = z.infer<typeof PrivacyTestResultSchema>;

export const JanitorBucketStatsSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  expiredCount: z.number().int().nonnegative(),
  expiredBytes: z.number().int().nonnegative(),
  retentionDays: z.number().int().positive(),
});
export type JanitorBucketStats = z.infer<typeof JanitorBucketStatsSchema>;

export const JanitorRunReportSchema = z.object({
  ranAt: z.string(),
  dryRun: z.boolean(),
  deletedScreenshots: z.number().int().nonnegative(),
  deletedToolResults: z.number().int().nonnegative(),
  deletedTranscripts: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
  vacuumed: z.boolean(),
  dbBytesBefore: z.number().int().nonnegative(),
  dbBytesAfter: z.number().int().nonnegative(),
  errors: z.array(z.string()),
});
export type JanitorRunReport = z.infer<typeof JanitorRunReportSchema>;

export const JanitorStatusSchema = z.object({
  autoEnabled: z.boolean(),
  dbBytes: z.number().int().nonnegative(),
  screenshots: JanitorBucketStatsSchema,
  toolResults: JanitorBucketStatsSchema,
  transcripts: JanitorBucketStatsSchema,
  totalReclaimableBytes: z.number().int().nonnegative(),
  lastRunAt: z.string().nullable(),
  lastReport: JanitorRunReportSchema.nullable(),
});
export type JanitorStatus = z.infer<typeof JanitorStatusSchema>;

// ============================================================================
// Open Agentic Standards Interoperability (Phase 16)
// ============================================================================

export const StandardOriginSchema = z.enum([
  "glados",
  "claude",
  "agents",
  "gemini",
  "cursor",
  "github",
  "user",
]);
export type StandardOrigin = z.infer<typeof StandardOriginSchema>;

export const ProjectInstructionLayerSchema = z.object({
  relativePath: z.string(),
  origin: StandardOriginSchema,
  scope: z.enum(["global", "project"]).default("project"),
  isLocal: z.boolean(),
  chars: z.number().int().nonnegative(),
  importsResolved: z.array(z.string()),
});
export type ProjectInstructionLayer = z.infer<typeof ProjectInstructionLayerSchema>;

export const ProjectModularRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  relativePath: z.string(),
  origin: StandardOriginSchema,
  scope: z.enum(["global", "project"]).default("project"),
  description: z.string(),
  globs: z.array(z.string()),
  alwaysApply: z.boolean(),
});
export type ProjectModularRule = z.infer<typeof ProjectModularRuleSchema>;

export const ProjectSlashCommandSchema = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string().nullable(),
  relativePath: z.string(),
  origin: StandardOriginSchema,
  scope: z.enum(["global", "project"]).default("project"),
  allowedTools: z.array(z.string()),
  model: z.string().nullable(),
});
export type ProjectSlashCommand = z.infer<typeof ProjectSlashCommandSchema>;

export const ProjectOutputStyleSchema = z.object({
  name: z.string(),
  description: z.string(),
  relativePath: z.string(),
  origin: StandardOriginSchema,
  scope: z.enum(["global", "project"]).default("project"),
});
export type ProjectOutputStyle = z.infer<typeof ProjectOutputStyleSchema>;

export const ProjectMcpDiscoveredServerSchema = z.object({
  name: z.string(),
  sourceFile: z.string(),
  origin: StandardOriginSchema,
  transport: McpTransportSchema,
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  envKeys: z.array(z.string()),
});
export type ProjectMcpDiscoveredServer = z.infer<typeof ProjectMcpDiscoveredServerSchema>;

export const ProjectPermissionRulesSchema = z.object({
  allow: z.array(z.string()),
  ask: z.array(z.string()),
  deny: z.array(z.string()),
  sources: z.array(z.string()),
});
export type ProjectPermissionRules = z.infer<typeof ProjectPermissionRulesSchema>;

export const HookEventNameSchema = z.enum([
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PreCompact",
  "Stop",
]);
export type HookEventName = z.infer<typeof HookEventNameSchema>;

export const HookConfigEntrySchema = z.object({
  event: HookEventNameSchema,
  matcher: z.string(),
  command: z.string(),
  timeoutMs: z.number().int().positive(),
  origin: StandardOriginSchema,
  sourceFile: z.string(),
});
export type HookConfigEntry = z.infer<typeof HookConfigEntrySchema>;

export const HookExecutionLogSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  projectRoot: z.string(),
  sessionId: z.string(),
  event: HookEventNameSchema,
  toolName: z.string().nullable(),
  matcher: z.string(),
  command: z.string(),
  exitCode: z.number().int().nullable(),
  blocked: z.boolean(),
  blockReason: z.string().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().int().nonnegative(),
});
export type HookExecutionLog = z.infer<typeof HookExecutionLogSchema>;

export const ProjectStandardsSnapshotSchema = z.object({
  projectRoot: z.string(),
  trusted: z.boolean(),
  detectedStandards: z.array(z.string()),
  instructions: z.array(ProjectInstructionLayerSchema),
  rules: z.array(ProjectModularRuleSchema),
  skills: z.array(SkillSummarySchema),
  commands: z.array(ProjectSlashCommandSchema),
  outputStyles: z.array(ProjectOutputStyleSchema).default([]),
  agents: z.array(AgentDefinitionSchema),
  mcpServers: z.array(ProjectMcpDiscoveredServerSchema),
  permissions: ProjectPermissionRulesSchema,
  hooks: z.array(HookConfigEntrySchema),
  hookLogs: z.array(HookExecutionLogSchema),
});
export type ProjectStandardsSnapshot = z.infer<typeof ProjectStandardsSnapshotSchema>;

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

// ============================================================================
// Wake Word Matching ("Hey GLaDOS" / "Oye GLaDOS") — shared pure helper
// ============================================================================

export interface WakeWordMatchResult {
  matched: boolean;
  trigger: string | null;
  command: string;
}

function stripDiacritics(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n]!;
}

const WAKE_PREFIX_FUZZY_REGEX =
  /(?:^|[\s,¡!¿?.:;])(?:hey|hei|ey|oye|oyes|hoy|oiga|olla|hola|ok|okay|despierta|escucha)\s*,?\s*([a-z]{3,10})(?:\s+([a-z]{2,4}))?/gi;

const DEFAULT_WAKE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  // Explicit trigger prefixes + GLaDOS (including real fast-speech whisper-base ES phonetic fusions)
  {
    label: "oye/hey glados",
    regex:
      /(?:^|[\s,¡!¿?.:;])(?:hey|hei|ey|oye|oyes|hoy|oiga|olla|hola|ok|okay|despierta|escucha)\s*,?\s*(?:gla\s*dos|glados|gladus|gladys|gladis|glatos|glado|clados|claudos|blados|grados|la\s*dos|el\s*lado|lados|helados|hablados|alados|llegados|llega\s*dos|dados|glaubos|glaucos|glador|claros)\b/i,
  },
  // Common full-phrase ES fusion when saying "Oye GLaDOS" fast: "a llegados" / "llega dos"
  {
    label: "oye glados (es)",
    regex: /^\s*[¡¿]?\s*(?:a\s+llegados|a\s+llega\s+dos|llega\s+dos|allegados)\b/i,
  },
  // Direct "GLaDOS, ..." at start of utterance (exact/close phonetic only, never common words like "grados"/"lados")
  {
    label: "glados",
    regex: /^\s*[¡¿]?\s*(?:gla\s*dos|glados|gladus|gladys|gladis|clados|claudos|glatos)\b/i,
  },
];

/**
 * Checks whether a Whisper/WebSpeech transcript contains a GLaDOS wake phrase
 * and extracts any trailing spoken command from the same utterance.
 */
export function matchWakeWord(
  rawTranscript: string,
  customPhrases?: string[]
): WakeWordMatchResult {
  const cleaned = rawTranscript.trim();
  if (!cleaned) {
    return { matched: false, trigger: null, command: "" };
  }

  const normalized = stripDiacritics(cleaned);

  // Build candidate regexes: user custom phrases first, then built-in Aperture wake triggers
  const candidates: Array<{ label: string; regex: RegExp }> = [];
  if (customPhrases && customPhrases.length > 0) {
    for (const rawPhrase of customPhrases) {
      const phrase = stripDiacritics(rawPhrase.trim()).toLowerCase();
      if (phrase.length < 3) continue;
      const pattern = phrase
        .split(/\s+/)
        .map((tok) => escapeRegExp(tok))
        .join("\\s+");
      candidates.push({
        label: rawPhrase.trim(),
        regex: new RegExp(`(?:^|[\\s,¡!¿?.:;])${pattern}\\b`, "i"),
      });
    }
  }
  candidates.push(...DEFAULT_WAKE_PATTERNS);

  for (const cand of candidates) {
    const m = cand.regex.exec(normalized);
    if (!m) continue;
    const matchEnd = m.index + m[0].length;
    // Slice trailing command from the original text (preserving accents/casing)
    const afterNorm = normalized.slice(matchEnd).replace(/^[\s,.:;!?¡¿-]+/, "").trim();
    const afterOrig = cleaned.slice(Math.min(cleaned.length, matchEnd)).replace(/^[\s,.:;!?¡¿-]+/, "").trim();
    const command = afterOrig.length >= afterNorm.length - 2 ? afterOrig : afterNorm;
    return {
      matched: true,
      trigger: cand.label,
      command,
    };
  }

  // Fuzzy phonetic fallback ONLY after an explicit wake prefix ("Oye <word>" with edit distance <= 2 from "glados")
  WAKE_PREFIX_FUZZY_REGEX.lastIndex = 0;
  let fm: RegExpExecArray | null;
  while ((fm = WAKE_PREFIX_FUZZY_REGEX.exec(normalized)) !== null) {
    const w1 = (fm[1] ?? "").toLowerCase();
    const w2 = (fm[2] ?? "").toLowerCase();
    const combined = w2 ? `${w1}${w2}` : "";
    const matchSingle = w1.length >= 4 && levenshtein(w1, "glados") <= 2;
    const matchCombined =
      combined.length >= 5 && combined.length <= 8 && levenshtein(combined, "glados") <= 2;
    if (matchSingle || matchCombined) {
      const consumedLen = matchSingle
        ? fm[0].length - (fm[2] ? fm[0].slice(fm[0].lastIndexOf(fm[2])).length : 0)
        : fm[0].length;
      const matchEnd = fm.index + consumedLen;
      const afterOrig = cleaned
        .slice(Math.min(cleaned.length, matchEnd))
        .replace(/^[\s,.:;!?¡¿-]+/, "")
        .trim();
      return {
        matched: true,
        trigger: "oye/hey glados (fuzzy)",
        command: afterOrig,
      };
    }
  }

  return { matched: false, trigger: null, command: "" };
}

