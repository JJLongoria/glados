import type {
  AgentDefinition,
  Artifact,
  ArtifactType,
  ArtifactVersion,
  AskUserFormRequest,
  AskUserResponse,
  AutoMemoryStatus,
  AutomationRun,
  AutomationSourceType,
  BrowserEngineStatus,
  ChannelActivity,
  ChannelConfig,
  ChannelId,
  ChannelPublicStatus,
  ChatAttachment,
  ChatMessage,
  ChatSession,
  CliStatus,
  CodeDiagnostic,
  CodeGraphSnapshot,
  CodeImpactResult,
  CronJob,
  CronRun,
  CronScheduleType,
  FileCheckpoint,
  FileWatcherActionMode,
  FileWatcherDefinition,
  FinOpsSummary,
  ForgedToolCapability,
  ForgedToolDefinition,
  ForgedToolExecutionLog,
  ForgedToolStatus,
  ForgedToolTestCase,
  ForgedToolTestSummary,
  ForkFileMode,
  ForkResult,
  GladosConfig,
  GlobalSearchResponse,
  HeartbeatRuleEvaluation,
  HeartbeatStatus,
  JanitorRunReport,
  JanitorStatus,
  LocalModelDiscovery,
  McpServerConfig,
  McpServerStatus,
  MemoryConsolidationStatus,
  MemoryProposal,
  MemoryProposalCategory,
  MemoryProposalKind,
  MemoryProposalStatus,
  ModelCatalogStatus,
  ModelSpec,
  OAuthFlowMethod,
  OAuthFlowState,
  OmniDocCapabilities,
  OmniDocConvertResult,
  PageIndexDoc,
  PageIndexNodeDetail,
  PageIndexNodeSummary,
  PageIndexQueryResult,
  PendingRewindUndo,
  PermissionMode,
  PlanComment,
  PlanStepStatus,
  PlanVersion,
  PrivacyShieldStatus,
  PrivacyTestResult,
  ProjectDefinition,
  ProjectFilePreview,
  ProjectGitDiff,
  WebhookActionMode,
  WebhookDefinition,
  ProjectGitSummary,
  ProjectStandardsSnapshot,
  ProjectTreeEntry,
  ProjectType,
  ProviderEntry,
  PublicProviderStatus,
  ReasoningEffort,
  RewindMode,
  RewindPreview,
  RewindResult,
  RewindUndoResult,
  SessionCompaction,
  SessionContextStatus,
  SessionPlan,
  SkillDefinition,
  SkillsShListing,
  SkillSummary,
  SystemTelemetry,
  ToolDescriptor,
  VaultGraph,
  VaultNote,
  VaultNoteSummary,
  VaultSearchResult,
  VaultSemanticStatus,
  WebSearchProvider,
  WindowsIntegrationStatus,
  WorkflowRun,
  WorkflowSteeringNote,
  WorkflowTemplate,
} from "@glados/shared";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getConfig: () =>
    requestJson<{ config: GladosConfig; providers: PublicProviderStatus[] }>("/api/config"),

  updateConfig: (patch: {
    setupCompleted?: boolean;
    defaultModel?: string;
    fastModel?: string;
    vaultPath?: string;
    workspacePath?: string;
    projectsRootPath?: string;
    permissionMode?: PermissionMode;
    autoCompactEnabled?: boolean;
    autoCompactThresholdPercent?: number;
    keepRecentMessages?: number;
    webSearchProvider?: WebSearchProvider;
    webSearchSearxngUrl?: string;
    dailyCostAlertUsd?: number;
    vaultSemanticSearchEnabled?: boolean;
    privacyShieldEnabled?: boolean;
    privacyShieldRedactPii?: boolean;
    janitorAutoEnabled?: boolean;
    janitorScreenshotsDays?: number;
    janitorToolResultsDays?: number;
    janitorTranscriptsDays?: number;
    activeOutputStyle?: string | null;
    autoMemoryEnabled?: boolean;
    autoMemoryAutoApprove?: boolean;
    browserAllowedDomains?: string[];
    browserBlockedDomains?: string[];
  }) =>
    requestJson<{ config: GladosConfig; providers: PublicProviderStatus[] }>("/api/config", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  upsertProvider: (id: string, entry: ProviderEntry, apiKey?: string) =>
    requestJson<{ provider: PublicProviderStatus }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ entry, apiKey }),
    }),

  deleteProviderKey: (id: string) =>
    requestJson<{ provider: PublicProviderStatus | null }>(
      `/api/providers/${encodeURIComponent(id)}/key`,
      { method: "DELETE" }
    ),

  discoverLocalModels: () =>
    requestJson<{ local: LocalModelDiscovery[]; clis: CliStatus[] }>("/api/models/discover"),

  getCliStatus: () => requestJson<{ clis: CliStatus[] }>("/api/cli/status"),

  testModel: (modelId: string) =>
    requestJson<{ ok: boolean; reply?: string; error?: string; latencyMs: number }>(
      "/api/models/test",
      {
        method: "POST",
        body: JSON.stringify({ modelId }),
      }
    ),

  getModelCatalog: (model?: string) =>
    requestJson<{ status: ModelCatalogStatus; spec: ModelSpec | null }>(
      model ? `/api/models/catalog?model=${encodeURIComponent(model)}` : "/api/models/catalog"
    ),

  refreshModelCatalog: () =>
    requestJson<{ status: ModelCatalogStatus }>("/api/models/catalog/refresh", {
      method: "POST",
    }),

  startOAuthFlow: (method: OAuthFlowMethod) =>
    requestJson<{ flow: OAuthFlowState }>("/api/auth/oauth/start", {
      method: "POST",
      body: JSON.stringify({ method }),
    }),

  pollOAuthFlow: (flowId: string) =>
    requestJson<{ flow: OAuthFlowState }>(`/api/auth/oauth/flow/${encodeURIComponent(flowId)}`),

  cancelOAuthFlow: (flowId: string) =>
    requestJson<{ ok: boolean }>(`/api/auth/oauth/cancel/${encodeURIComponent(flowId)}`, {
      method: "POST",
    }),

  importGhCliToken: () =>
    requestJson<{ ok: boolean; label?: string; error?: string }>("/api/auth/oauth/gh-import", {
      method: "POST",
    }),

  logoutOAuth: (providerId: string) =>
    requestJson<{ ok: boolean; providers: PublicProviderStatus[] }>(
      `/api/auth/oauth/${encodeURIComponent(providerId)}`,
      { method: "DELETE" }
    ),

  getTools: () => requestJson<{ tools: ToolDescriptor[] }>("/api/tools"),

  getModelSpec: (modelId: string) =>
    requestJson<{ spec: ModelSpec }>(
      `/api/models/spec?model=${encodeURIComponent(modelId)}`
    ),

  listAgents: () => requestJson<{ agents: AgentDefinition[] }>("/api/agents"),

  saveAgent: (agent: Omit<AgentDefinition, "isSystem" | "filePath" | "kind">) =>
    requestJson<{ agent: AgentDefinition }>(`/api/agents/${encodeURIComponent(agent.name)}`, {
      method: "PUT",
      body: JSON.stringify(agent),
    }),

  setSystemAgentModel: (
    name: string,
    model: string | null,
    reasoningEffort?: ReasoningEffort | null
  ) =>
    requestJson<{ agent: AgentDefinition }>(
      `/api/agents/system/${encodeURIComponent(name)}/model`,
      {
        method: "PATCH",
        body: JSON.stringify({ model, reasoningEffort }),
      }
    ),

  deleteAgent: (name: string) =>
    requestJson<{ ok: boolean }>(`/api/agents/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  listSessions: () => requestJson<{ sessions: ChatSession[] }>("/api/sessions"),

  createSession: (params?: {
    title?: string;
    agentName?: string;
    modelOverride?: string;
    projectId?: string | null;
  }) =>
    requestJson<{ session: ChatSession }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(params ?? {}),
    }),

  updateSession: (
    id: string,
    patch: {
      title?: string;
      agentName?: string;
      modelOverride?: string | null;
      projectId?: string | null;
      reasoningEffort?: ReasoningEffort | null;
    }
  ) =>
    requestJson<{ session: ChatSession }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteSession: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  getSessionMessages: (id: string) =>
    requestJson<{
      session: ChatSession;
      messages: ChatMessage[];
      compactions?: SessionCompaction[];
    }>(`/api/sessions/${encodeURIComponent(id)}/messages`),

  getSessionContext: (id: string, model?: string) =>
    requestJson<{ status: SessionContextStatus; compactions: SessionCompaction[] }>(
      `/api/sessions/${encodeURIComponent(id)}/context${
        model ? `?model=${encodeURIComponent(model)}` : ""
      }`
    ),

  compactSession: (id: string, payload?: { focus?: string; modelOverride?: string }) =>
    requestJson<{
      compaction: SessionCompaction;
      status: SessionContextStatus;
      compactions: SessionCompaction[];
    }>(`/api/sessions/${encodeURIComponent(id)}/compact`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),

  readSessionTranscript: (id: string, transcriptPath?: string, offset = 1, limit = 400) =>
    requestJson<{ filePath: string; totalLines: number; content: string }>(
      `/api/sessions/${encodeURIComponent(id)}/transcript?offset=${offset}&limit=${limit}${
        transcriptPath ? `&path=${encodeURIComponent(transcriptPath)}` : ""
      }`
    ),

  listSessionCheckpoints: (id: string) =>
    requestJson<{ checkpoints: FileCheckpoint[] }>(
      `/api/sessions/${encodeURIComponent(id)}/checkpoints`
    ),

  previewRewind: (id: string, messageId: string) =>
    requestJson<{ preview: RewindPreview }>(
      `/api/sessions/${encodeURIComponent(id)}/rewind/preview?messageId=${encodeURIComponent(messageId)}`
    ),

  executeRewind: (id: string, targetMessageId: string, mode: RewindMode) =>
    requestJson<{
      result: RewindResult;
      messages: ChatMessage[];
      compactions: SessionCompaction[];
      checkpoints: FileCheckpoint[];
      pendingUndo?: PendingRewindUndo | null;
    }>(`/api/sessions/${encodeURIComponent(id)}/rewind`, {
      method: "POST",
      body: JSON.stringify({ targetMessageId, mode }),
    }),

  getPendingRewindUndo: (id: string) =>
    requestJson<{ undo: PendingRewindUndo | null }>(
      `/api/sessions/${encodeURIComponent(id)}/rewind/undo`
    ),

  undoRewind: (id: string, undoId: string) =>
    requestJson<{
      result: RewindUndoResult;
      messages: ChatMessage[];
      compactions: SessionCompaction[];
      checkpoints: FileCheckpoint[];
      pendingUndo?: PendingRewindUndo | null;
    }>(`/api/sessions/${encodeURIComponent(id)}/rewind/undo`, {
      method: "POST",
      body: JSON.stringify({ undoId }),
    }),

  forkSession: (
    id: string,
    payload: { targetMessageId: string; fileMode: ForkFileMode; title?: string }
  ) =>
    requestJson<{ result: ForkResult }>(`/api/sessions/${encodeURIComponent(id)}/fork`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getFinOpsSummary: (days = 30) =>
    requestJson<{ summary: FinOpsSummary }>(`/api/finops/summary?days=${days}`),

  getWebSearchStatus: () =>
    requestJson<{
      provider: WebSearchProvider;
      searxngUrl: string;
      hasTavilyKey: boolean;
      hasBraveKey: boolean;
    }>("/api/websearch/status"),

  saveWebSearchKeys: (payload: {
    tavilyApiKey?: string | null;
    braveApiKey?: string | null;
  }) =>
    requestJson<{ hasTavilyKey: boolean; hasBraveKey: boolean }>("/api/websearch/keys", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  listSessionArtifacts: (sessionId: string) =>
    requestJson<{ artifacts: Artifact[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/artifacts`
    ),

  listProjectArtifacts: (projectId: string) =>
    requestJson<{ artifacts: Artifact[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/artifacts`
    ),

  createArtifact: (
    sessionId: string,
    payload: {
      title: string;
      type: ArtifactType;
      content: string;
      language?: string | null;
      summary?: string;
    }
  ) =>
    requestJson<{ artifact: Artifact }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/artifacts`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  getArtifactWithVersions: (artifactId: string) =>
    requestJson<{ artifact: Artifact; versions: ArtifactVersion[] }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}`
    ),

  updateArtifact: (
    artifactId: string,
    payload: { title?: string; content: string; summary?: string }
  ) =>
    requestJson<{ artifact: Artifact; versions: ArtifactVersion[] }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      }
    ),

  deleteArtifact: (artifactId: string) =>
    requestJson<{ ok: boolean }>(`/api/artifacts/${encodeURIComponent(artifactId)}`, {
      method: "DELETE",
    }),

  setSessionPlanMode: (sessionId: string, enabled: boolean, reason?: string) =>
    requestJson<{ session: ChatSession; planMode: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan-mode`,
      {
        method: "PUT",
        body: JSON.stringify({ enabled, reason }),
      }
    ),

  setSessionWorkflowsMode: (sessionId: string, enabled: boolean) =>
    requestJson<{ session: ChatSession; workflowsEnabled: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/workflows-mode`,
      {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      }
    ),

  listPendingQuestions: (sessionId: string) =>
    requestJson<{ questions: AskUserFormRequest[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/pending-questions`
    ),

  respondToQuestion: (
    requestId: string,
    payload: {
      status: "submitted" | "cancelled";
      answers: Record<string, unknown>;
      otherTexts?: Record<string, string>;
      additionalContext?: string;
    }
  ) =>
    requestJson<{ ok: boolean; response: AskUserResponse }>(
      `/api/questions/${encodeURIComponent(requestId)}/respond`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  listWorkflowRuns: (params?: { sessionId?: string; projectId?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set("sessionId", params.sessionId);
    if (params?.projectId) qs.set("projectId", params.projectId);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<{ runs: WorkflowRun[] }>(`/api/workflows/runs${suffix}`);
  },

  getWorkflowRun: (runId: string) =>
    requestJson<{ run: WorkflowRun }>(`/api/workflows/runs/${encodeURIComponent(runId)}`),

  cancelWorkflowRun: (runId: string) =>
    requestJson<{ ok: boolean; cancelled: boolean; run: WorkflowRun | null }>(
      `/api/workflows/runs/${encodeURIComponent(runId)}/cancel`,
      { method: "POST" }
    ),

  steerWorkflowRun: (runId: string, text: string) =>
    requestJson<{ note: WorkflowSteeringNote; run: WorkflowRun }>(
      `/api/workflows/runs/${encodeURIComponent(runId)}/steer`,
      {
        method: "POST",
        body: JSON.stringify({ text }),
      }
    ),

  resumeWorkflowRun: (
    runId: string,
    payload: { resumeToken: string; decision: "approve" | "reject"; note?: string }
  ) =>
    requestJson<{ run: WorkflowRun }>(
      `/api/workflows/runs/${encodeURIComponent(runId)}/resume`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  applyWorkflowWorkerPatch: (runId: string, workerId: string) =>
    requestJson<{ applied: Array<{ path: string; action: string }>; run: WorkflowRun }>(
      `/api/workflows/runs/${encodeURIComponent(runId)}/workers/${encodeURIComponent(workerId)}/apply-patch`,
      { method: "POST" }
    ),

  listWorkflowTemplates: (projectId?: string) =>
    requestJson<{ templates: WorkflowTemplate[] }>(
      projectId
        ? `/api/workflows/templates?projectId=${encodeURIComponent(projectId)}`
        : "/api/workflows/templates"
    ),

  saveWorkflowTemplate: (payload: {
    id?: string;
    name: string;
    description?: string;
    script: string;
    maxConcurrency?: number;
    maxBudgetUsd?: number;
    scope?: "global" | "project";
    projectId?: string | null;
  }) =>
    requestJson<{ template: WorkflowTemplate }>("/api/workflows/templates", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteWorkflowTemplate: (id: string, scope: "global" | "project", projectId?: string) => {
    const qs = new URLSearchParams({ scope });
    if (projectId) qs.set("projectId", projectId);
    return requestJson<{ ok: boolean }>(
      `/api/workflows/templates/${encodeURIComponent(id)}?${qs.toString()}`,
      { method: "DELETE" }
    );
  },

  getSessionPlan: (sessionId: string) =>
    requestJson<{
      planMode: boolean;
      plan: SessionPlan | null;
      plans: SessionPlan[];
      versions: PlanVersion[];
    }>(`/api/sessions/${encodeURIComponent(sessionId)}/plan`),

  getPlanWithVersions: (planId: string) =>
    requestJson<{ plan: SessionPlan; versions: PlanVersion[] }>(
      `/api/plans/${encodeURIComponent(planId)}`
    ),

  updatePlan: (
    planId: string,
    payload: { title?: string; summary?: string; content?: string; note?: string }
  ) =>
    requestJson<{ plan: SessionPlan; versions: PlanVersion[] }>(
      `/api/plans/${encodeURIComponent(planId)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      }
    ),

  updatePlanStep: (
    planId: string,
    stepId: string,
    payload: { status: PlanStepStatus; note?: string }
  ) =>
    requestJson<{ plan: SessionPlan }>(
      `/api/plans/${encodeURIComponent(planId)}/steps/${encodeURIComponent(stepId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    ),

  addPlanComment: (
    planId: string,
    payload: { stepId?: string | null; quotedText: string; comment: string }
  ) =>
    requestJson<{ plan: SessionPlan; comment: PlanComment }>(
      `/api/plans/${encodeURIComponent(planId)}/comments`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  deletePlanComment: (planId: string, commentId: string) =>
    requestJson<{ plan: SessionPlan }>(
      `/api/plans/${encodeURIComponent(planId)}/comments/${encodeURIComponent(commentId)}`,
      { method: "DELETE" }
    ),

  approvePlan: (planId: string) =>
    requestJson<{ plan: SessionPlan; planMode: boolean }>(
      `/api/plans/${encodeURIComponent(planId)}/approve`,
      { method: "POST" }
    ),

  saveArtifactToVault: (artifactId: string, notePath?: string) =>
    requestJson<{ note: VaultNote }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/save-to-vault`,
      {
        method: "POST",
        body: JSON.stringify(notePath ? { notePath } : {}),
      }
    ),

  saveArtifactToProject: (
    artifactId: string,
    payload: { projectId?: string | null; relativePath: string }
  ) =>
    requestJson<{ savedPath: string; relativePath: string }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/save-to-project`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  listProjects: () => requestJson<{ projects: ProjectDefinition[] }>("/api/projects"),

  createProject: (payload: {
    name: string;
    rootPath?: string;
    description?: string;
    type?: ProjectType;
    defaultModel?: string | null;
    defaultAgent?: string | null;
  }) =>
    requestJson<{ project: ProjectDefinition }>("/api/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  cloneProjectFromGit: (payload: {
    repoUrl: string;
    parentDir?: string;
    folderName?: string;
    branch?: string;
    name?: string;
    description?: string;
    type?: ProjectType;
    defaultModel?: string | null;
    defaultAgent?: string | null;
  }) =>
    requestJson<{ project: ProjectDefinition }>("/api/projects/clone", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateProject: (
    id: string,
    patch: Partial<{
      name: string;
      rootPath: string;
      description: string;
      type: ProjectType;
      defaultModel: string | null;
      defaultAgent: string | null;
    }>
  ) =>
    requestJson<{ project: ProjectDefinition }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteProject: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  pickProjectFolder: (initialDir?: string) =>
    requestJson<{ path: string | null; error?: string }>("/api/projects/pick-folder", {
      method: "POST",
      body: JSON.stringify(initialDir ? { initialDir } : {}),
    }),

  getProjectTree: (id: string, relPath = "", showHidden = false) =>
    requestJson<{ path: string; entries: ProjectTreeEntry[] }>(
      `/api/projects/${encodeURIComponent(id)}/tree?path=${encodeURIComponent(relPath)}&hidden=${showHidden ? "1" : "0"}`
    ),

  readProjectFile: (id: string, relPath: string) =>
    requestJson<{ file: ProjectFilePreview }>(
      `/api/projects/${encodeURIComponent(id)}/file?path=${encodeURIComponent(relPath)}`
    ),

  writeProjectFile: (
    id: string,
    payload: { path: string; content: string; expectedMtimeMs?: number }
  ) =>
    requestJson<{ file: ProjectFilePreview }>(
      `/api/projects/${encodeURIComponent(id)}/file`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      }
    ),

  createProjectEntry: (
    id: string,
    payload: { path: string; kind: "file" | "dir"; content?: string }
  ) =>
    requestJson<{
      entry: { path: string; name: string; kind: "file" | "dir"; parentPath: string };
    }>(`/api/projects/${encodeURIComponent(id)}/entry`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  renameProjectEntry: (id: string, payload: { fromPath: string; toPath: string }) =>
    requestJson<{
      entry: { fromPath: string; toPath: string; name: string; kind: "file" | "dir" };
    }>(`/api/projects/${encodeURIComponent(id)}/entry`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteProjectEntry: (id: string, relPath: string) =>
    requestJson<{ ok: boolean; deletedPath: string; kind: "file" | "dir" }>(
      `/api/projects/${encodeURIComponent(id)}/entry?path=${encodeURIComponent(relPath)}`,
      { method: "DELETE" }
    ),

  getProjectInstructions: (id: string) =>
    requestJson<{ fileName: string; exists: boolean; content: string }>(
      `/api/projects/${encodeURIComponent(id)}/instructions`
    ),

  saveProjectInstructions: (id: string, content: string, fileName?: string) =>
    requestJson<{ fileName: string; exists: boolean; content: string }>(
      `/api/projects/${encodeURIComponent(id)}/instructions`,
      {
        method: "PUT",
        body: JSON.stringify({ content, fileName }),
      }
    ),

  getProjectGit: (id: string) =>
    requestJson<{ git: ProjectGitSummary }>(
      `/api/projects/${encodeURIComponent(id)}/git`
    ),

  getProjectGitDiff: (id: string, relPath: string, staged = false) =>
    requestJson<{ diff: ProjectGitDiff }>(
      `/api/projects/${encodeURIComponent(id)}/git/diff?path=${encodeURIComponent(relPath)}&staged=${staged ? "1" : "0"}`
    ),

  stageProjectGitFile: (id: string, relPath: string, action: "stage" | "unstage") =>
    requestJson<{ git: ProjectGitSummary }>(
      `/api/projects/${encodeURIComponent(id)}/git/stage`,
      {
        method: "POST",
        body: JSON.stringify({ path: relPath, action }),
      }
    ),

  initProjectGit: (id: string, payload?: { defaultBranch?: string; remoteUrl?: string }) =>
    requestJson<{ git: ProjectGitSummary; message: string }>(
      `/api/projects/${encodeURIComponent(id)}/git/init`,
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      }
    ),

  setProjectGitRemote: (id: string, payload: { url: string; name?: string }) =>
    requestJson<{ git: ProjectGitSummary; remoteUrl: string }>(
      `/api/projects/${encodeURIComponent(id)}/git/remote`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  commitProjectGit: (id: string, payload: { message: string; stageAll?: boolean }) =>
    requestJson<{ git: ProjectGitSummary; output: string }>(
      `/api/projects/${encodeURIComponent(id)}/git/commit`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  pushProjectGit: (id: string) =>
    requestJson<{ git: ProjectGitSummary; output: string }>(
      `/api/projects/${encodeURIComponent(id)}/git/push`,
      { method: "POST" }
    ),

  pullProjectGit: (id: string) =>
    requestJson<{ git: ProjectGitSummary; output: string }>(
      `/api/projects/${encodeURIComponent(id)}/git/pull`,
      { method: "POST" }
    ),

  checkoutProjectGitBranch: (id: string, payload: { name: string; create?: boolean }) =>
    requestJson<{ git: ProjectGitSummary; branch: string }>(
      `/api/projects/${encodeURIComponent(id)}/git/branch`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  getProjectCodeGraph: (id: string, opts?: { refresh?: boolean; view?: "files" | "symbols" }) =>
    requestJson<{ graph: CodeGraphSnapshot }>(
      `/api/projects/${encodeURIComponent(id)}/code-graph?refresh=${opts?.refresh ? "1" : "0"}&view=${opts?.view ?? "files"}`
    ),

  getProjectCodeImpact: (id: string, target: string, hops = 2) =>
    requestJson<{ impact: CodeImpactResult | null }>(
      `/api/projects/${encodeURIComponent(id)}/code-graph/impact?target=${encodeURIComponent(target)}&hops=${hops}`
    ),

  getProjectDiagnostics: (id: string, subdir?: string) =>
    requestJson<{
      runner: string;
      checkedConfigs: string[];
      diagnostics: CodeDiagnostic[];
      note?: string;
    }>(
      `/api/projects/${encodeURIComponent(id)}/diagnostics${
        subdir ? `?subdir=${encodeURIComponent(subdir)}` : ""
      }`
    ),

  getWorkspaceStandards: (projectId?: string) =>
    requestJson<{ standards: ProjectStandardsSnapshot }>(
      projectId
        ? `/api/standards/workspace?projectId=${encodeURIComponent(projectId)}`
        : "/api/standards/workspace"
    ),

  getProjectStandards: (id: string) =>
    requestJson<{ standards: ProjectStandardsSnapshot }>(
      `/api/projects/${encodeURIComponent(id)}/standards`
    ),

  setProjectTrust: (id: string, trusted: boolean) =>
    requestJson<{ standards: ProjectStandardsSnapshot }>(
      `/api/projects/${encodeURIComponent(id)}/standards/trust`,
      {
        method: "PUT",
        body: JSON.stringify({ trusted }),
      }
    ),

  saveProjectPermissions: (
    id: string,
    payload: { allow: string[]; ask: string[]; deny: string[]; scope?: "local" | "shared" }
  ) =>
    requestJson<{ filePath: string; standards: ProjectStandardsSnapshot }>(
      `/api/projects/${encodeURIComponent(id)}/standards/permissions`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      }
    ),

  importProjectMcpServers: (id: string) =>
    requestJson<{ imported: string[]; count: number }>(
      `/api/projects/${encodeURIComponent(id)}/standards/mcp/import`,
      { method: "POST" }
    ),

  listVaultNotes: () =>
    requestJson<{ vaultPath: string; notes: VaultNoteSummary[]; folders: string[] }>(
      "/api/vault/notes"
    ),

  createVaultFolder: (path: string) =>
    requestJson<{ folder: string; folders: string[] }>("/api/vault/folders", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),

  moveVaultNote: (fromPath: string, toPath: string) =>
    requestJson<{ note: VaultNote }>("/api/vault/move", {
      method: "POST",
      body: JSON.stringify({ fromPath, toPath }),
    }),

  getVaultGraph: (opts?: { tags?: boolean; phantoms?: boolean }) =>
    requestJson<{ graph: VaultGraph }>(
      `/api/vault/graph?tags=${opts?.tags ? "1" : "0"}&phantoms=${opts?.phantoms === false ? "0" : "1"}`
    ),

  searchVault: (query: string) =>
    requestJson<{ results: VaultSearchResult[] }>(
      `/api/vault/search?q=${encodeURIComponent(query)}`
    ),

  readVaultNote: (notePath: string) =>
    requestJson<{ note: VaultNote }>(`/api/vault/note?path=${encodeURIComponent(notePath)}`),

  writeVaultNote: (notePath: string, content: string) =>
    requestJson<{ note: VaultNote }>("/api/vault/note", {
      method: "PUT",
      body: JSON.stringify({ path: notePath, content }),
    }),

  deleteVaultNote: (notePath: string) =>
    requestJson<{ ok: boolean }>(`/api/vault/note?path=${encodeURIComponent(notePath)}`, {
      method: "DELETE",
    }),

  reindexVault: () => requestJson<{ ok: boolean; count: number }>("/api/vault/reindex", { method: "POST" }),

  getVaultSemanticStatus: () =>
    requestJson<{ status: VaultSemanticStatus }>("/api/vault/semantic/status"),

  indexVaultSemantic: (force = false) =>
    requestJson<{
      embedded: number;
      skipped: number;
      total: number;
      status: VaultSemanticStatus;
    }>("/api/vault/semantic/index", {
      method: "POST",
      body: JSON.stringify({ force }),
    }),

  getPrivacyStatus: () =>
    requestJson<{ status: PrivacyShieldStatus }>("/api/privacy/status"),

  testPrivacyShield: (text: string, redactPii?: boolean) =>
    requestJson<{ result: PrivacyTestResult }>("/api/privacy/test", {
      method: "POST",
      body: JSON.stringify({ text, redactPii }),
    }),

  getJanitorStatus: () =>
    requestJson<{ status: JanitorStatus }>("/api/system/janitor/status"),

  runJanitor: (opts?: { vacuum?: boolean; dryRun?: boolean }) =>
    requestJson<{ report: JanitorRunReport; status: JanitorStatus }>("/api/system/janitor/run", {
      method: "POST",
      body: JSON.stringify(opts ?? { vacuum: true }),
    }),

  getConsolidationStatus: () =>
    requestJson<{ status: MemoryConsolidationStatus }>("/api/vault/consolidate/status"),

  runMemoryConsolidation: (opts?: { hours?: number; force?: boolean }) =>
    requestJson<{
      status: MemoryConsolidationStatus;
      summary: string;
      notesTouched: string[];
      messagesAnalyzed: number;
      sessionsAnalyzed: number;
      skipped: boolean;
    }>("/api/vault/consolidate", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),

  setNightlyConsolidation: (enabled: boolean, cronExpr?: string) =>
    requestJson<{ status: MemoryConsolidationStatus }>("/api/vault/consolidate/schedule", {
      method: "POST",
      body: JSON.stringify({ enabled, cronExpr }),
    }),

  globalSearch: (query: string, limit = 6) =>
    requestJson<GlobalSearchResponse>(
      `/api/search?q=${encodeURIComponent(query)}&limit=${limit}`
    ),

  getSystemTelemetry: () =>
    requestJson<{ telemetry: SystemTelemetry }>("/api/system/telemetry"),

  getVoiceStatus: () =>
    requestJson<{
      ready: boolean;
      loading: boolean;
      model: string;
      cacheDir: string;
      error: string | null;
    }>("/api/voice/status"),

  warmupVoice: () =>
    requestJson<{ ok: boolean }>("/api/voice/warmup", { method: "POST" }),

  setVoiceModel: (model: string) =>
    requestJson<{
      ok: boolean;
      status: {
        ready: boolean;
        loading: boolean;
        model: string;
        cacheDir: string;
        error: string | null;
      };
    }>("/api/voice/model", {
      method: "POST",
      body: JSON.stringify({ model }),
    }),

  listNeuralVoices: () =>
    requestJson<{
      available: boolean;
      voices: Array<{ id: string; label: string; lang: string; gender: "female" | "male" }>;
    }>("/api/voice/tts/voices"),

  getVoicePrefs: () =>
    requestJson<{ prefs: Record<string, unknown> | null }>("/api/voice/prefs"),

  saveVoicePrefsRemote: (prefs: Record<string, unknown>) =>
    requestJson<{ ok: boolean; prefs: Record<string, unknown> }>("/api/voice/prefs", {
      method: "PUT",
      body: JSON.stringify({ prefs }),
    }),

  synthesizeNeuralSpeech: async (
    payload: { text: string; voice?: string; rate?: number; pitch?: number },
    signal?: AbortSignal
  ): Promise<ArrayBuffer> => {
    const res = await fetch("/api/voice/tts/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || `Neural TTS failed (${res.status})`);
    }
    return res.arrayBuffer();
  },

  getOverlayStatus: () =>
    requestJson<{
      available: boolean;
      running: boolean;
      pid: number | null;
      error: string | null;
    }>("/api/overlay/status"),

  startOverlay: (origin?: string) =>
    requestJson<{
      available: boolean;
      running: boolean;
      pid: number | null;
      error: string | null;
    }>("/api/overlay/start", {
      method: "POST",
      body: JSON.stringify(origin ? { origin } : {}),
    }),

  stopOverlay: () =>
    requestJson<{
      available: boolean;
      running: boolean;
      pid: number | null;
      error: string | null;
    }>("/api/overlay/stop", { method: "POST" }),

  listSkills: () =>
    requestJson<{ skills: SkillSummary[]; skillsDir: string }>("/api/skills"),

  getSkill: (name: string) =>
    requestJson<{ skill: SkillDefinition }>(`/api/skills/${encodeURIComponent(name)}`),

  saveSkill: (
    name: string,
    payload: {
      description: string;
      instructions: string;
      tags?: string[];
      enabled?: boolean;
    }
  ) =>
    requestJson<{ skill: SkillDefinition }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  importSkill: (rawMarkdown: string, fallbackName?: string) =>
    requestJson<{ skill: SkillDefinition }>("/api/skills/import", {
      method: "POST",
      body: JSON.stringify({ rawMarkdown, fallbackName }),
    }),

  toggleSkill: (name: string, enabled: boolean) =>
    requestJson<{ skill: SkillDefinition }>(
      `/api/skills/${encodeURIComponent(name)}/toggle`,
      {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      }
    ),

  deleteSkill: (name: string) =>
    requestJson<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  searchSkillsRegistry: (query: string, limit = 15) =>
    requestJson<{ query: string; results: SkillsShListing[] }>(
      `/api/skills/registry/search?q=${encodeURIComponent(query)}&limit=${limit}`
    ),

  installSkillFromRegistry: (spec: string) =>
    requestJson<{
      skill: SkillDefinition;
      installedFiles: string[];
      sourceUrl: string;
    }>("/api/skills/registry/install", {
      method: "POST",
      body: JSON.stringify({ spec }),
    }),

  listMcpServers: () =>
    requestJson<{ servers: McpServerStatus[]; configFile: string }>("/api/mcp/servers"),

  saveMcpServer: (name: string, config: McpServerConfig & { autoConnect?: boolean }) =>
    requestJson<{ server: McpServerStatus }>(`/api/mcp/servers/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(config),
    }),

  importMcpJson: (rawJson: string, autoConnect = true) =>
    requestJson<{ servers: McpServerStatus[] }>("/api/mcp/import", {
      method: "POST",
      body: JSON.stringify({ rawJson, autoConnect }),
    }),

  connectMcpServer: (name: string) =>
    requestJson<{ server: McpServerStatus }>(
      `/api/mcp/servers/${encodeURIComponent(name)}/connect`,
      { method: "POST" }
    ),

  disconnectMcpServer: (name: string) =>
    requestJson<{ server: McpServerStatus }>(
      `/api/mcp/servers/${encodeURIComponent(name)}/disconnect`,
      { method: "POST" }
    ),

  toggleMcpServer: (name: string, enabled: boolean) =>
    requestJson<{ server: McpServerStatus }>(
      `/api/mcp/servers/${encodeURIComponent(name)}/toggle`,
      {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      }
    ),

  deleteMcpServer: (name: string) =>
    requestJson<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  listCronJobs: () => requestJson<{ jobs: CronJob[]; runs: CronRun[] }>("/api/cron/jobs"),

  createCronJob: (payload: {
    name: string;
    prompt: string;
    scheduleType: CronScheduleType;
    cronExpr?: string | null;
    runAt?: string | null;
    delayMinutes?: number;
    enabled?: boolean;
    agentName?: string;
    modelOverride?: string | null;
    allowMutations?: boolean;
    speakResult?: boolean;
    openHud?: boolean;
    appendToDaily?: boolean;
    workflowTemplateId?: string | null;
    projectId?: string | null;
  }) =>
    requestJson<{ job: CronJob }>("/api/cron/jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateCronJob: (
    id: string,
    patch: Partial<{
      name: string;
      prompt: string;
      scheduleType: CronScheduleType;
      cronExpr: string | null;
      runAt: string | null;
      delayMinutes: number;
      enabled: boolean;
      agentName: string;
      modelOverride: string | null;
      allowMutations: boolean;
      speakResult: boolean;
      openHud: boolean;
      appendToDaily: boolean;
      workflowTemplateId: string | null;
      projectId: string | null;
    }>
  ) =>
    requestJson<{ job: CronJob }>(`/api/cron/jobs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  toggleCronJob: (id: string, enabled: boolean) =>
    requestJson<{ job: CronJob }>(`/api/cron/jobs/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),

  runCronJobNow: (id: string) =>
    requestJson<{ run: CronRun; job: CronJob }>(`/api/cron/jobs/${encodeURIComponent(id)}/run`, {
      method: "POST",
    }),

  deleteCronJob: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/cron/jobs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listChannels: () =>
    requestJson<{ channels: ChannelPublicStatus[]; activity: ChannelActivity[] }>("/api/channels"),

  updateChannel: (
    id: ChannelId,
    config: Partial<Omit<ChannelConfig, "id">>,
    secrets?: Record<string, string | null>
  ) =>
    requestJson<{ channel: ChannelPublicStatus }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ config, secrets }),
    }),

  connectChannel: (id: ChannelId) =>
    requestJson<{ channel: ChannelPublicStatus }>(
      `/api/channels/${encodeURIComponent(id)}/connect`,
      { method: "POST" }
    ),

  disconnectChannel: (id: ChannelId) =>
    requestJson<{ channel: ChannelPublicStatus }>(
      `/api/channels/${encodeURIComponent(id)}/disconnect`,
      { method: "POST" }
    ),

  authorizeChannelPeer: (id: ChannelId, peerId: string) =>
    requestJson<{ channel: ChannelPublicStatus }>(
      `/api/channels/${encodeURIComponent(id)}/authorize`,
      {
        method: "POST",
        body: JSON.stringify({ peerId }),
      }
    ),

  resetChannelAuth: (id: ChannelId) =>
    requestJson<{ channel: ChannelPublicStatus }>(
      `/api/channels/${encodeURIComponent(id)}/reset-auth`,
      { method: "POST" }
    ),

  sendChannelTest: (id: ChannelId, targetId?: string, text?: string) =>
    requestJson<{ ok: boolean }>(`/api/channels/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify({ targetId, text }),
    }),

  getWindowsIntegration: () =>
    requestJson<{ status: WindowsIntegrationStatus }>("/api/system/windows"),

  setWindowsAutoStart: (enabled: boolean) =>
    requestJson<{ status: WindowsIntegrationStatus }>("/api/system/windows/autostart", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),

  setWindowsShortcut: (target: "desktop" | "start_menu", enabled: boolean) =>
    requestJson<{ status: WindowsIntegrationStatus }>("/api/system/windows/shortcuts", {
      method: "POST",
      body: JSON.stringify({ target, enabled }),
    }),

  listForgedTools: (projectId?: string) => {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return requestJson<{ tools: ForgedToolDefinition[]; logs: ForgedToolExecutionLog[] }>(
      `/api/forge/tools${qs}`
    );
  },

  saveForgedTool: (payload: {
    name: string;
    description: string;
    parametersSchema?: Record<string, unknown>;
    code: string;
    capabilities: ForgedToolCapability[];
    readOnly?: boolean;
    requiresApproval?: boolean;
    status?: ForgedToolStatus;
    scope?: "global" | "project";
    projectId?: string;
    testCases?: ForgedToolTestCase[];
  }) =>
    requestJson<{ tool: ForgedToolDefinition }>("/api/forge/tools", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  testForgedTool: (
    name: string,
    payload?: {
      scope?: "global" | "project";
      projectId?: string;
      customArgs?: Record<string, unknown>;
    }
  ) =>
    requestJson<{ tool: ForgedToolDefinition; summary: ForgedToolTestSummary }>(
      `/api/forge/tools/${encodeURIComponent(name)}/test`,
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      }
    ),

  setForgedToolStatus: (
    name: string,
    status: ForgedToolStatus,
    opts?: { scope?: "global" | "project"; projectId?: string }
  ) =>
    requestJson<{ tool: ForgedToolDefinition }>(
      `/api/forge/tools/${encodeURIComponent(name)}/status`,
      {
        method: "PATCH",
        body: JSON.stringify({ status, ...opts }),
      }
    ),

  deleteForgedTool: (name: string, opts?: { scope?: "global" | "project"; projectId?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.scope) qs.set("scope", opts.scope);
    if (opts?.projectId) qs.set("projectId", opts.projectId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<{ ok: boolean }>(`/api/forge/tools/${encodeURIComponent(name)}${suffix}`, {
      method: "DELETE",
    });
  },

  uploadChatAttachment: async (file: File): Promise<ChatAttachment> => {
    const prepared = await prepareOmniDocUploadFile(file);
    const res = await requestJson<{ attachment: ChatAttachment }>("/api/chat/attachments", {
      method: "POST",
      body: JSON.stringify({
        name: prepared.fileName,
        mimeType: prepared.mimeType,
        dataBase64: prepared.dataBase64,
      }),
    });
    return res.attachment;
  },

  getOmniDocCapabilities: () =>
    requestJson<{ capabilities: OmniDocCapabilities }>("/api/omnidoc/capabilities"),

  convertOmniDoc: (payload: {
    source?: string;
    fileName?: string;
    mimeType?: string;
    dataBase64?: string;
    saveToVault?: boolean;
    vaultFolder?: string;
    titleOverride?: string;
    language?: string;
    describeImages?: boolean;
    includeFrontmatter?: boolean;
    indexPageIndex?: boolean;
    useLlmSummaries?: boolean;
  }) =>
    requestJson<{ result: OmniDocConvertResult; pageIndexDoc?: PageIndexDoc | null }>(
      "/api/omnidoc/convert",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  convertOmniDocFile: async (
    file: File,
    opts?: {
      saveToVault?: boolean;
      vaultFolder?: string;
      titleOverride?: string;
      language?: string;
      describeImages?: boolean;
      includeFrontmatter?: boolean;
      indexPageIndex?: boolean;
      useLlmSummaries?: boolean;
    }
  ): Promise<{ result: OmniDocConvertResult; pageIndexDoc?: PageIndexDoc | null }> => {
    const prepared = await prepareOmniDocUploadFile(file);
    return requestJson<{ result: OmniDocConvertResult; pageIndexDoc?: PageIndexDoc | null }>(
      "/api/omnidoc/convert",
      {
        method: "POST",
        body: JSON.stringify({
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          dataBase64: prepared.dataBase64,
          ...opts,
        }),
      }
    );
  },

  listPageIndexDocs: (projectId?: string) => {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return requestJson<{ docs: PageIndexDoc[] }>(`/api/pageindex/docs${qs}`);
  },

  indexPageIndexDoc: (payload: {
    source?: string;
    vaultNotePath?: string;
    markdown?: string;
    title?: string;
    projectId?: string | null;
    saveToVault?: boolean;
    vaultFolder?: string;
    language?: string;
    useLlmSummaries?: boolean;
  }) =>
    requestJson<{
      doc: PageIndexDoc;
      tree: PageIndexNodeSummary[];
      flatNodes: PageIndexNodeSummary[];
    }>("/api/pageindex/index", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  indexPageIndexFile: async (
    file: File,
    opts?: {
      title?: string;
      projectId?: string | null;
      saveToVault?: boolean;
      vaultFolder?: string;
      language?: string;
      useLlmSummaries?: boolean;
    }
  ) => {
    const prepared = await prepareOmniDocUploadFile(file);
    return requestJson<{
      doc: PageIndexDoc;
      tree: PageIndexNodeSummary[];
      flatNodes: PageIndexNodeSummary[];
    }>("/api/pageindex/index", {
      method: "POST",
      body: JSON.stringify({
        fileName: prepared.fileName,
        mimeType: prepared.mimeType,
        dataBase64: prepared.dataBase64,
        ...opts,
      }),
    });
  },

  getPageIndexTree: (docId: string) =>
    requestJson<{
      doc: PageIndexDoc;
      flatNodes: PageIndexNodeSummary[];
      tree: PageIndexNodeSummary[];
    }>(`/api/pageindex/docs/${encodeURIComponent(docId)}`),

  getPageIndexNode: (docId: string, nodeId: string) =>
    requestJson<{ node: PageIndexNodeDetail }>(
      `/api/pageindex/docs/${encodeURIComponent(docId)}/nodes/${encodeURIComponent(nodeId)}`
    ),

  queryPageIndex: (payload: {
    query: string;
    docId?: string;
    projectId?: string;
    maxNodes?: number;
    useLlm?: boolean;
  }) =>
    requestJson<{ result: PageIndexQueryResult }>("/api/pageindex/query", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deletePageIndexDoc: (docId: string) =>
    requestJson<{ ok: boolean }>(`/api/pageindex/docs/${encodeURIComponent(docId)}`, {
      method: "DELETE",
    }),

  getAutoMemoryStatus: () =>
    requestJson<{ status: AutoMemoryStatus }>("/api/memory/auto/status"),

  listMemoryProposals: (opts?: {
    status?: MemoryProposalStatus | "all";
    kind?: MemoryProposalKind;
  }) => {
    const qs = new URLSearchParams();
    if (opts?.status) qs.set("status", opts.status);
    if (opts?.kind) qs.set("kind", opts.kind);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<{ proposals: MemoryProposal[]; status: AutoMemoryStatus | null }>(
      `/api/memory/auto/proposals${suffix}`
    );
  },

  createMemoryProposal: (payload: {
    kind?: MemoryProposalKind;
    title: string;
    summary: string;
    content: string;
    category?: MemoryProposalCategory;
    targetPath?: string;
    tags?: string[];
    forcePending?: boolean;
  }) =>
    requestJson<{
      proposal: MemoryProposal;
      autoApproved: boolean;
      status: AutoMemoryStatus;
    }>("/api/memory/auto/proposals", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  approveMemoryProposal: (
    id: string,
    edits?: {
      title?: string;
      summary?: string;
      targetPath?: string;
      content?: string;
      tags?: string[];
      category?: MemoryProposalCategory;
    }
  ) =>
    requestJson<{
      proposal: MemoryProposal;
      appliedTarget: string;
      status: AutoMemoryStatus;
    }>(`/api/memory/auto/proposals/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: JSON.stringify(edits ?? {}),
    }),

  rejectMemoryProposal: (id: string) =>
    requestJson<{ proposal: MemoryProposal; status: AutoMemoryStatus }>(
      `/api/memory/auto/proposals/${encodeURIComponent(id)}/reject`,
      { method: "POST" }
    ),

  deleteMemoryProposal: (id: string) =>
    requestJson<{ ok: boolean; status: AutoMemoryStatus }>(
      `/api/memory/auto/proposals/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),

  learnDistillSkill: (payload: {
    sessionId?: string;
    topic?: string;
    source?: string;
    forcePending?: boolean;
  }) =>
    requestJson<{
      proposal: MemoryProposal;
      autoApproved: boolean;
      mode: "llm" | "deterministic";
      status: AutoMemoryStatus;
    }>("/api/memory/auto/learn", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getBrowserStatus: () =>
    requestJson<{ status: BrowserEngineStatus }>("/api/browser/status"),

  closeBrowserSession: (sessionId: string) =>
    requestJson<{ ok: boolean; status: BrowserEngineStatus }>(
      `/api/browser/sessions/${encodeURIComponent(sessionId)}/close`,
      { method: "POST" }
    ),

  closeAllBrowserSessions: () =>
    requestJson<{ closed: number; status: BrowserEngineStatus }>("/api/browser/close-all", {
      method: "POST",
    }),

  // Phase 30: Reactive Automations — Webhooks (Global & Project), Watchers, Heartbeat
  listWebhooks: (filter?: { projectId?: string; scope?: "all" | "global" | "project" }) => {
    const params = new URLSearchParams();
    if (filter?.projectId) params.set("projectId", filter.projectId);
    if (filter?.scope) params.set("scope", filter.scope);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return requestJson<{ webhooks: WebhookDefinition[] }>(`/api/automations/webhooks${qs}`);
  },

  createWebhook: (payload: {
    name: string;
    slug?: string;
    description?: string;
    projectId?: string | null;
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
  }) =>
    requestJson<{ webhook: WebhookDefinition; secret: string }>("/api/automations/webhooks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateWebhook: (
    id: string,
    payload: Partial<{
      name: string;
      slug: string;
      description: string;
      projectId: string | null;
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
    }>
  ) =>
    requestJson<{ webhook: WebhookDefinition }>(
      `/api/automations/webhooks/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),

  deleteWebhook: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/automations/webhooks/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  revealWebhookSecret: (id: string) =>
    requestJson<{ webhook: WebhookDefinition; secret: string }>(
      `/api/automations/webhooks/${encodeURIComponent(id)}/secret`
    ),

  rotateWebhookSecret: (id: string) =>
    requestJson<{ webhook: WebhookDefinition; secret: string }>(
      `/api/automations/webhooks/${encodeURIComponent(id)}/rotate-secret`,
      { method: "POST" }
    ),

  testWebhook: (id: string, payload?: unknown, event?: string) =>
    requestJson<{ ok: boolean; error?: string; webhook?: WebhookDefinition; run?: AutomationRun }>(
      `/api/automations/webhooks/${encodeURIComponent(id)}/test`,
      { method: "POST", body: JSON.stringify({ payload, event }) }
    ),

  listFileWatchers: (filter?: { projectId?: string; scope?: "all" | "global" | "project" }) => {
    const params = new URLSearchParams();
    if (filter?.projectId) params.set("projectId", filter.projectId);
    if (filter?.scope) params.set("scope", filter.scope);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return requestJson<{ watchers: FileWatcherDefinition[] }>(`/api/automations/watchers${qs}`);
  },

  createFileWatcher: (payload: {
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
  }) =>
    requestJson<{ watcher: FileWatcherDefinition }>("/api/automations/watchers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateFileWatcher: (
    id: string,
    payload: Partial<{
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
    }>
  ) =>
    requestJson<{ watcher: FileWatcherDefinition }>(
      `/api/automations/watchers/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),

  deleteFileWatcher: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/automations/watchers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  scanFileWatcher: (id: string) =>
    requestJson<{ ok: boolean; count: number; runs: AutomationRun[] }>(
      `/api/automations/watchers/${encodeURIComponent(id)}/scan`,
      { method: "POST" }
    ),

  getHeartbeat: () =>
    requestJson<{ heartbeat: HeartbeatStatus }>("/api/automations/heartbeat"),

  updateHeartbeat: (payload: {
    enabled?: boolean;
    intervalMinutes?: number;
    activeStart?: string;
    activeEnd?: string;
    filePath?: string;
    content?: string;
  }) =>
    requestJson<{ heartbeat: HeartbeatStatus }>("/api/automations/heartbeat", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  runHeartbeatNow: (force = true) =>
    requestJson<{
      result: {
        ranAt: string;
        skippedOutsideActiveHours: boolean;
        triggeredCount: number;
        evaluations: HeartbeatRuleEvaluation[];
        runs: AutomationRun[];
      };
      heartbeat: HeartbeatStatus;
    }>("/api/automations/heartbeat/run", {
      method: "POST",
      body: JSON.stringify({ force }),
    }),

  listAutomationRuns: (filter?: {
    sourceType?: AutomationSourceType;
    sourceId?: string;
    projectId?: string;
    limit?: number;
  }) => {
    const params = new URLSearchParams();
    if (filter?.sourceType) params.set("sourceType", filter.sourceType);
    if (filter?.sourceId) params.set("sourceId", filter.sourceId);
    if (filter?.projectId) params.set("projectId", filter.projectId);
    if (filter?.limit) params.set("limit", String(filter.limit));
    const qs = params.toString() ? `?${params.toString()}` : "";
    return requestJson<{ runs: AutomationRun[] }>(`/api/automations/runs${qs}`);
  },

  transcribeAudio: async (pcm16: Int16Array, lang = "spanish") => {
    const body = pcm16.buffer.slice(
      pcm16.byteOffset,
      pcm16.byteOffset + pcm16.byteLength
    ) as ArrayBuffer;
    const res = await fetch(`/api/voice/transcribe?lang=${encodeURIComponent(lang)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
    });
    const data = (await res.json().catch(() => ({}))) as {
      text?: string;
      durationMs?: number;
      model?: string;
      audioSeconds?: number;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `Transcription failed (${res.status})`);
    }
    return {
      text: data.text ?? "",
      durationMs: data.durationMs ?? 0,
      model: data.model ?? "whisper",
      audioSeconds: data.audioSeconds ?? 0,
    };
  },
};

export function getWsUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`No se pudo leer ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function encodeMono16kWavBytes(samples: Float32Array): Uint8Array {
  const sampleRate = 16000;
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);
  let pos = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }
  return new Uint8Array(buf);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Decodes browser-supported audio/video files (MP3, M4A, MP4, WebM, MOV, etc.) via WebAudio API
 * into 16kHz mono WAV so the local Whisper STT engine transcribes them with zero ffmpeg required.
 */
async function prepareOmniDocUploadFile(
  file: File
): Promise<{ fileName: string; mimeType: string; dataBase64: string }> {
  const lower = (file.name || "").toLowerCase();
  const mime = (file.type || "").toLowerCase();
  const isBrowserDecodableMedia =
    (/\.(mp3|m4a|aac|flac|mp4|webm|mov|m4v)$/.test(lower) ||
      (mime.startsWith("audio/") && !/wav|ogg|opus/.test(mime)) ||
      mime.startsWith("video/")) &&
    typeof window !== "undefined" &&
    "AudioContext" in window;

  if (isBrowserDecodableMedia) {
    try {
      const arrayBuf = await file.arrayBuffer();
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        const channels = decoded.numberOfChannels;
        const length = decoded.length;
        const mono = new Float32Array(length);
        for (let ch = 0; ch < channels; ch++) {
          const data = decoded.getChannelData(ch);
          for (let i = 0; i < length; i++) {
            mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / channels;
          }
        }
        // Downsample to 16kHz for compact upload & direct Whisper consumption
        const ratio = decoded.sampleRate / 16000;
        const outLen = Math.max(1, Math.round(mono.length / ratio));
        const down = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const srcIdx = i * ratio;
          const i0 = Math.floor(srcIdx);
          const i1 = Math.min(mono.length - 1, i0 + 1);
          const frac = srcIdx - i0;
          down[i] = (mono[i0] ?? 0) * (1 - frac) + (mono[i1] ?? 0) * frac;
        }
        const wavBytes = encodeMono16kWavBytes(down);
        return {
          fileName: file.name || "audio.wav",
          mimeType: "audio/wav",
          dataBase64: `data:audio/wav;base64,${uint8ToBase64(wavBytes)}`,
        };
      } finally {
        await ctx.close().catch(() => {});
      }
    } catch {
      // Fall back to sending raw file (daemon will use ffmpeg if available)
    }
  }

  const dataBase64 = await readFileAsDataUrl(file);
  return {
    fileName: file.name || "documento.bin",
    mimeType: file.type || "application/octet-stream",
    dataBase64,
  };
}

