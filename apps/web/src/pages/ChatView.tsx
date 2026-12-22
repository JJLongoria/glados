import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ClipboardList,
  Clock,
  Cpu,
  FileArchive,
  FileCode2,
  FileText,
  FolderKanban,
  GitBranch,
  GitFork,
  Hammer,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import type {
  AgentDefinition,
  Artifact,
  AskUserFormRequest,
  ChatAttachment,
  ChatMessage,
  ChatMessageBlock,
  ChatSession,
  DesktopMode,
  ForkFileMode,
  GladosConfig,
  HitlDecision,
  ModelSpec,
  PendingRewindUndo,
  PermissionMode,
  PlanVersion,
  ProjectDefinition,
  ProjectSlashCommand,
  PublicProviderStatus,
  ReasoningEffort,
  RewindMode,
  RewindPreview,
  ServerWsMessage,
  SessionCompaction,
  SessionContextStatus,
  SessionPlan,
  SkillSummary,
  SubagentActivity,
  ToolCallRecord,
  WorkflowRun,
  WorkflowTemplate,
} from "@glados/shared";
import { api } from "../api.js";
import { useVoice } from "../hooks/useVoice.js";
import { ArtifactCanvas } from "../components/ArtifactCanvas.js";
import { PlanCanvas } from "../components/PlanCanvas.js";
import { RichMarkdown, type OpenInCanvasRequest } from "../components/RichMarkdown.js";
import { WorkflowsPanel } from "../components/WorkflowsPanel.js";
import { InteractiveQuestionCard } from "../components/InteractiveQuestionCard.js";

interface PendingHitl {
  requestId: string;
  sessionId: string;
  toolName: string;
  summary: string;
  args: unknown;
  risk: "medium" | "high";
}

interface ChatViewProps {
  config: GladosConfig;
  providers: PublicProviderStatus[];
  agents: AgentDefinition[];
  projects: ProjectDefinition[];
  projectScope?: ProjectDefinition;
  isVisible?: boolean;
  onRefreshConfig: () => Promise<void>;
  onOpenProjects?: (projectId?: string) => void;
  onOpenToolForge?: (toolName?: string) => void;
  sendWs: (payload: unknown) => void;
  subscribeWs: (handler: (msg: ServerWsMessage) => void) => () => void;
  wsConnected: boolean;
  externalSelectSession?: { id: string; nonce: number } | null;
  externalNewSessionNonce?: number;
  externalRefreshSessionsNonce?: number;
  externalNewProjectChat?: { project: ProjectDefinition; nonce: number } | null;
  externalInjectText?: { text: string; nonce: number } | null;
  hideSessionsSidebar?: boolean;
  onSessionsSync?: (sessions: ChatSession[], activeSessionId: string | null) => void;
  onActiveSessionChange?: (sessionId: string, mode: "push" | "replace") => void;
  onCanvasOpenChange?: (open: boolean) => void;
}

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  on: "On",
};

function ReasoningBlock({ text, live = false }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(live);
  if (!text.trim()) return null;
  return (
    <div className="rounded-xl border border-indigo-700/40 bg-[#0d1120] text-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[#13192e] cursor-pointer"
      >
        <span className="flex items-center gap-2 text-indigo-200 font-medium">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          )}
          <Brain className={`w-3.5 h-3.5 text-indigo-300 shrink-0 ${live ? "animate-pulse" : ""}`} />
          <span>{live ? "Razonando…" : "Razonamiento"}</span>
        </span>
        <span className="text-[10px] font-mono text-slate-500">
          {text.length.toLocaleString()} car.
        </span>
      </button>
      {open && (
        <div className="px-3.5 py-2.5 border-t border-indigo-900/50 bg-[#090c16] text-[11px] font-mono text-indigo-100/80 whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto">
          {text}
        </div>
      )}
    </div>
  );
}

function ToolCallCard({
  item,
  onOpenArtifact,
  onOpenPlan,
  onOpenWorkflow,
  onOpenToolForge,
}: {
  item: ToolCallRecord;
  onOpenArtifact?: (artifactId: string) => void;
  onOpenPlan?: () => void;
  onOpenWorkflow?: (runId?: string) => void;
  onOpenToolForge?: (toolName?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const done = item.result !== undefined;

  const workflowMeta = useMemo(() => {
    if (!done || item.isError || item.toolName !== "workflow_run") {
      return null;
    }
    try {
      const parsed = JSON.parse(item.result ?? "{}") as {
        workflowRunId?: string;
        name?: string;
        status?: string;
        background?: boolean;
        stagesCount?: number;
        workersCount?: number;
        totalCostUsd?: number;
      };
      if (parsed.workflowRunId) return parsed;
    } catch {
      // ignore non-JSON output
    }
    return null;
  }, [done, item.isError, item.result, item.toolName]);

  const forgeDraftMeta = useMemo(() => {
    if (!done || item.isError || item.toolName !== "tool_forge_create") {
      return null;
    }
    try {
      const parsed = JSON.parse(item.result ?? "{}") as {
        action?: string;
        name?: string;
        fullName?: string;
        status?: string;
        scope?: string;
        capabilities?: string[];
        testCasesCount?: number;
      };
      if (parsed.action === "forged_tool_draft_saved" && parsed.name) {
        return parsed;
      }
    } catch {
      // ignore non-JSON output
    }
    return null;
  }, [done, item.isError, item.result, item.toolName]);

  const askUserMeta = useMemo(() => {
    if (!done || item.isError || item.toolName !== "ask_user") {
      return null;
    }
    try {
      const parsed = JSON.parse(item.result ?? "{}") as {
        status?: string;
        title?: string;
        additionalContext?: string;
        summary?: Array<{ id: string; label: string; display: string }>;
      };
      if (parsed.status === "submitted" || parsed.status === "cancelled") {
        return parsed;
      }
    } catch {
      // ignore non-JSON output
    }
    return null;
  }, [done, item.isError, item.result, item.toolName]);

  const planMeta = useMemo(() => {
    if (
      !done ||
      item.isError ||
      (item.toolName !== "plan_create" && item.toolName !== "plan_update")
    ) {
      return null;
    }
    try {
      const parsed = JSON.parse(item.result ?? "{}") as {
        planId?: string;
        title?: string;
        version?: number;
        steps?: Array<{ id: string }>;
      };
      if (parsed.planId) return parsed;
    } catch {
      // ignore non-JSON output
    }
    return null;
  }, [done, item.isError, item.result, item.toolName]);

  const artifactMeta = useMemo(() => {
    if (
      !done ||
      item.isError ||
      (item.toolName !== "artifact_create" && item.toolName !== "artifact_update")
    ) {
      return null;
    }
    try {
      const parsed = JSON.parse(item.result ?? "{}") as {
        artifactId?: string;
        title?: string;
        version?: number;
        type?: string;
      };
      if (parsed.artifactId) return parsed;
    } catch {
      // ignore non-JSON output
    }
    return null;
  }, [done, item.isError, item.result, item.toolName]);

  if (forgeDraftMeta) {
    return (
      <div className="rounded-xl border border-[#ff8c1a]/70 bg-[#1a130c] px-3.5 py-2.5 text-xs flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Hammer className="w-4 h-4 text-[#ff8c1a] shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-amber-100 truncate font-mono">
              {forgeDraftMeta.fullName || `forge_${forgeDraftMeta.name}`}
            </div>
            <div className="text-[10px] text-amber-200/75 font-mono">
              Borrador (pendiente de aprobación humana) · {forgeDraftMeta.scope ?? "global"} ·{" "}
              {forgeDraftMeta.capabilities?.length
                ? `caps: ${forgeDraftMeta.capabilities.join(", ")}`
                : "sin permisos extra"}{" "}
              · {forgeDraftMeta.testCasesCount ?? 0} tests
            </div>
          </div>
        </div>
        {onOpenToolForge && (
          <button
            type="button"
            onClick={() => onOpenToolForge(forgeDraftMeta.name)}
            className="px-2.5 py-1 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-bold shrink-0 cursor-pointer"
          >
            Revisar y Aprobar
          </button>
        )}
      </div>
    );
  }

  if (askUserMeta) {
    return (
      <div className="rounded-xl border border-cyan-700/50 bg-[#0c1420] px-3.5 py-2.5 text-xs space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <HelpCircle className="w-4 h-4 text-[#00c8ff] shrink-0" />
            <span className="font-semibold text-cyan-100 truncate">
              {askUserMeta.title || "Respuestas del usuario"}
            </span>
          </div>
          <span
            className={`text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0 ${
              askUserMeta.status === "submitted"
                ? "bg-emerald-950/60 border border-emerald-600/50 text-emerald-200"
                : "bg-slate-800 text-slate-400"
            }`}
          >
            {askUserMeta.status === "submitted" ? "Respondido" : "Omitido"}
          </span>
        </div>
        {askUserMeta.status === "submitted" &&
          askUserMeta.summary &&
          askUserMeta.summary.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-[#1b2940]">
              {askUserMeta.summary
                .filter((row) => row.id !== "__additional_context__")
                .map((row) => (
                  <div key={row.id} className="flex items-start justify-between gap-3 text-[11px]">
                    <span className="text-slate-400">{row.label}:</span>
                    <span className="text-slate-100 font-medium text-right">{row.display}</span>
                  </div>
                ))}
            </div>
          )}
        {askUserMeta.additionalContext && (
          <div className="pt-1 border-t border-[#1b2940] text-[11px] text-amber-200/90">
            <span className="text-slate-400">Contexto adicional: </span>
            {askUserMeta.additionalContext}
          </div>
        )}
      </div>
    );
  }

  if (workflowMeta?.workflowRunId && onOpenWorkflow) {
    const isPaused = workflowMeta.status === "paused_approval";
    const isBg = Boolean(workflowMeta.background);
    return (
      <div
        className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center justify-between gap-3 ${
          isPaused
            ? "border-[#ff8c1a] bg-[#1a130c]"
            : "border-cyan-500/60 bg-[#0d1622]"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Workflow
            className={`w-4 h-4 shrink-0 ${isPaused ? "text-[#ff8c1a] animate-pulse" : "text-[#00c8ff]"}`}
          />
          <div className="min-w-0">
            <div className="font-semibold text-cyan-100 truncate">
              {workflowMeta.name || "Workflow"}
            </div>
            <div className="text-[10px] text-slate-400 font-mono">
              {isPaused
                ? "Pausado esperando aprobación (Approval Gate)"
                : isBg
                  ? "Ejecutándose en segundo plano · Sigue chateando sin esperar"
                  : `${workflowMeta.stagesCount ?? 0} fases · ${workflowMeta.workersCount ?? 0} workers · $${(workflowMeta.totalCostUsd ?? 0).toFixed(4)}`}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onOpenWorkflow(workflowMeta.workflowRunId)}
          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 cursor-pointer ${
            isPaused
              ? "bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11]"
              : "bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11]"
          }`}
        >
          {isPaused ? "Revisar y Aprobar" : "Ver Workflow"}
        </button>
      </div>
    );
  }

  if (planMeta?.planId && onOpenPlan) {
    return (
      <div className="rounded-xl border border-violet-500/60 bg-[#141122] px-3.5 py-2.5 text-xs flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <ClipboardList className="w-4 h-4 text-violet-400 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-violet-100 truncate">
              {planMeta.title || "Plan de ejecución"}
            </div>
            <div className="text-[10px] text-slate-400 font-mono">
              Plan v{planMeta.version ?? 1} · {planMeta.steps?.length ?? 0} pasos · Revisión interactiva
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onOpenPlan()}
          className="px-2.5 py-1 rounded-lg bg-violet-500 hover:bg-violet-400 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
        >
          Abrir Plan
        </button>
      </div>
    );
  }

  if (artifactMeta?.artifactId && onOpenArtifact) {
    return (
      <div className="rounded-xl border border-[#ff8c1a]/50 bg-[#15120e] px-3.5 py-2.5 text-xs flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Sparkles className="w-4 h-4 text-[#ff8c1a] shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-amber-100 truncate">
              {artifactMeta.title || "Artifact"}
            </div>
            <div className="text-[10px] text-slate-400 font-mono">
              {artifactMeta.type ?? "artifact"} · v{artifactMeta.version ?? 1} · Live Canvas
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onOpenArtifact(artifactMeta.artifactId!)}
          className="px-2.5 py-1 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-semibold shrink-0 cursor-pointer"
        >
          Abrir en Canvas
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[#252e40] bg-[#0d1017] text-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between hover:bg-[#141925] cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
          <Wrench className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
          <span className="font-mono text-cyan-200 truncate">{item.toolName}</span>
          {item.subagentId && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-950/60 border border-cyan-800/50 text-cyan-300">
              sub:{item.subagentId}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {item.durationMs !== undefined && (
            <span className="text-[11px] text-slate-500">{item.durationMs}ms</span>
          )}
          {!done ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff8c1a]" />
          ) : item.isError ? (
            <X className="w-3.5 h-3.5 text-red-400" />
          ) : (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          )}
        </div>
      </button>

      {open && (
        <div className="px-3 py-2.5 border-t border-[#252e40] space-y-2 bg-[#090b10]">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Args</div>
            <pre className="text-[11px] text-slate-300 overflow-x-auto whitespace-pre-wrap break-all">
              {JSON.stringify(item.args, null, 2)}
            </pre>
          </div>
          {item.result !== undefined && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">
                Resultado
              </div>
              <pre
                className={`text-[11px] overflow-x-auto whitespace-pre-wrap break-words max-h-64 ${
                  item.isError ? "text-red-300" : "text-slate-300"
                }`}
              >
                {item.result}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SubagentBadge({ sub }: { sub: SubagentActivity }) {
  return (
    <div className="rounded-lg border border-cyan-800/50 bg-cyan-950/20 px-3 py-2 text-xs flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <GitBranch className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
          <span className="font-semibold text-cyan-200">@{sub.agentName}</span>
          <span className="text-[10px] font-mono text-slate-400">{sub.model}</span>
        </div>
        <p className="text-slate-300 mt-1 line-clamp-2">{sub.goal}</p>
      </div>
      <div className="shrink-0">
        {sub.status === "running" ? (
          <Loader2 className="w-4 h-4 animate-spin text-[#00c8ff]" />
        ) : sub.status === "error" ? (
          <X className="w-4 h-4 text-red-400" />
        ) : (
          <Check className="w-4 h-4 text-emerald-400" />
        )}
      </div>
    </div>
  );
}

export function ChatView({
  config,
  providers,
  agents,
  projects,
  projectScope,
  isVisible = true,
  onRefreshConfig,
  onOpenProjects,
  onOpenToolForge,
  sendWs,
  subscribeWs,
  wsConnected,
  externalSelectSession,
  externalNewSessionNonce,
  externalRefreshSessionsNonce,
  externalNewProjectChat,
  externalInjectText,
  hideSessionsSidebar = false,
  onSessionsSync,
  onActiveSessionChange,
  onCanvasOpenChange,
}: ChatViewProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const nextSessionNavModeRef = useRef<"push" | "replace">("replace");
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);

  // Interactive Plan Mode, Live Checklist & Inline Review Comments (Phase 18)
  const [planMode, setPlanMode] = useState(false);
  const [activePlan, setActivePlan] = useState<SessionPlan | null>(null);
  const [planVersions, setPlanVersions] = useState<PlanVersion[]>([]);
  const [planPanelOpen, setPlanPanelOpen] = useState(false);
  const [checklistBarExpanded, setChecklistBarExpanded] = useState(false);

  // Dynamic Workflows / UltraCode (Phase 21) — independent of Effort & Plan Mode
  const [workflowsEnabled, setWorkflowsEnabled] = useState(false);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [workflowPanelOpen, setWorkflowPanelOpen] = useState(false);
  const [selectedWorkflowRunId, setSelectedWorkflowRunId] = useState<string | null>(null);
  const [canvasWidthPx, setCanvasWidthPx] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("glados.canvasWidthPx"));
      if (Number.isFinite(saved) && saved >= 340 && saved <= 1200) return saved;
    } catch {
      // ignore storage errors
    }
    return 560;
  });
  const [isResizingCanvas, setIsResizingCanvas] = useState(false);
  const chatRootRef = useRef<HTMLDivElement>(null);
  const [compactions, setCompactions] = useState<SessionCompaction[]>([]);
  const [contextStatus, setContextStatus] = useState<SessionContextStatus | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [compactDialogOpen, setCompactDialogOpen] = useState(false);
  const [compactFocus, setCompactFocus] = useState("");
  const [expandedCompactions, setExpandedCompactions] = useState<Record<string, boolean>>({});
  const [transcriptModal, setTranscriptModal] = useState<{
    filePath: string;
    totalLines: number;
    content: string;
  } | null>(null);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedAgent, setSelectedAgent] = useState<string>(projectScope?.defaultAgent || "glados");
  const [modelOverride, setModelOverride] = useState<string>(projectScope?.defaultModel || "");
  const [reasoningEffort, setReasoningEffort] = useState<"" | ReasoningEffort>("");
  const [activeModelSpec, setActiveModelSpec] = useState<ModelSpec | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projectScope?.id || "");
  const [slashCommands, setSlashCommands] = useState<ProjectSlashCommand[]>([]);
  const [slashSkills, setSlashSkills] = useState<SkillSummary[]>([]);
  const [sessionFilter, setSessionFilter] = useState<"all" | "global" | "projects">("all");
  const [rewindModal, setRewindModal] = useState<{
    targetMessage: ChatMessage;
    preview: RewindPreview;
    selectedMode: RewindMode;
  } | null>(null);
  const [rewinding, setRewinding] = useState(false);
  const [forkModal, setForkModal] = useState<{
    targetMessage: ChatMessage;
    preview: RewindPreview;
    title: string;
    selectedFileMode: ForkFileMode;
  } | null>(null);
  const [forking, setForking] = useState(false);
  const [rewindNotice, setRewindNotice] = useState<string | null>(null);
  const [pendingUndo, setPendingUndo] = useState<PendingRewindUndo | null>(null);
  const [undoRemainingSec, setUndoRemainingSec] = useState(0);
  const [undoingRewind, setUndoingRewind] = useState(false);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(config.permissionMode);
  const [desktopMode, setDesktopMode] = useState<DesktopMode>("off");
  const [voiceSettingsOpen, setVoiceSettingsOpen] = useState(false);
  const [killNotice, setKillNotice] = useState(false);

  // Live streaming state
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamAgent, setStreamAgent] = useState("glados");
  const [streamModel, setStreamModel] = useState(config.defaultModel);
  const [liveTools, setLiveTools] = useState<ToolCallRecord[]>([]);
  const [liveSubagents, setLiveSubagents] = useState<SubagentActivity[]>([]);
  const [liveBlocks, setLiveBlocks] = useState<ChatMessageBlock[]>([]);
  const [streamStatus, setStreamStatus] = useState<string>("Pensando respuesta…");
  const [streamElapsedSec, setStreamElapsedSec] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [pendingHitl, setPendingHitl] = useState<PendingHitl | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<AskUserFormRequest | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const sendTextRef = useRef<(text: string) => void>(() => {});
  const sentFromHereRef = useRef(false);
  const lastEscRef = useRef<number>(0);

  const voice = useVoice({
    onFinalTranscript: (transcript) => {
      sendTextRef.current(transcript);
    },
  });

  // Kill Switch: pressing Escape twice within 600ms aborts streaming, desktop control & TTS
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const now = Date.now();
      if (now - lastEscRef.current < 600) {
        if (activeSessionId) {
          sendWs({ type: "chat.abort", sessionId: activeSessionId });
        }
        voice.stopSpeaking();
    sentFromHereRef.current = true;
        voice.stopListening();
        setKillNotice(true);
        setTimeout(() => setKillNotice(false), 2200);
      }
      lastEscRef.current = now;
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSessionId, sendWs, voice]);

  const availableModels = useMemo(() => {
    const set = new Set<string>([config.defaultModel]);
    if (config.fastModel) set.add(config.fastModel);
    for (const p of providers) {
      for (const m of p.defaultModels) {
        set.add(`${p.id}/${m}`);
      }
    }
    return [...set];
  }, [config.defaultModel, config.fastModel, providers]);

  const loadSessions = async (selectId?: string) => {
    const res = await api.listSessions();
    const scoped = projectScope
      ? res.sessions.filter((s) => s.projectId === projectScope.id)
      : res.sessions;

    if (scoped.length === 0) {
      const created = await api.createSession({
        title: projectScope ? `${projectScope.name} · Hilo 1` : "Nueva prueba",
        agentName: projectScope?.defaultAgent || "glados",
        modelOverride: projectScope?.defaultModel || undefined,
        projectId: projectScope ? projectScope.id : null,
      });
      setSessions([created.session]);
      setActiveSessionId(created.session.id);
      setMessages([]);
      setCompactions([]);
      return;
    }
    setSessions(scoped);
    const keepCurrent = activeSessionId && scoped.some((s) => s.id === activeSessionId);
    const requestedId = selectId ?? (!keepCurrent ? externalSelectSession?.id : undefined);
    const targetId =
      requestedId && scoped.some((s) => s.id === requestedId)
        ? requestedId
        : keepCurrent
          ? activeSessionId
          : scoped[0]!.id;
    nextSessionNavModeRef.current = "replace";
    setActiveSessionId(targetId);
  };

  useEffect(() => {
    void loadSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectScope?.id, isVisible]);

  useEffect(() => {
    if (externalInjectText?.text) {
      setInput((prev) => {
        const trimmed = prev.trimEnd();
        return trimmed ? `${trimmed} ${externalInjectText.text}` : externalInjectText.text;
      });
    }
  }, [externalInjectText]);

  useEffect(() => {
    if (externalSelectSession?.id) {
      void loadSessions(externalSelectSession.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalSelectSession]);

  useEffect(() => {
    if (externalRefreshSessionsNonce && externalRefreshSessionsNonce > 0) {
      void loadSessions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalRefreshSessionsNonce]);

  const activeProject = useMemo(
    () => projectScope ?? projects.find((p) => p.id === selectedProjectId) ?? null,
    [projectScope, projects, selectedProjectId]
  );

  // Hydrate available `/` slash commands & skills for composer autocomplete (Phase 16)
  useEffect(() => {
    const targetProjId = projectScope?.id || selectedProjectId || undefined;
    void Promise.all([
      api.getWorkspaceStandards(targetProjId).catch(() => null),
      api.listSkills().catch(() => null),
    ]).then(([stdRes, skillsRes]) => {
      setSlashCommands(stdRes?.standards.commands ?? []);
      const merged = new Map<string, SkillSummary>();
      for (const s of skillsRes?.skills ?? []) {
        if (s.enabled) merged.set(s.name, s);
      }
      for (const s of stdRes?.standards.skills ?? []) {
        merged.set(s.name, s);
      }
      setSlashSkills([...merged.values()]);
    });
  }, [projectScope?.id, selectedProjectId]);

  const slashSuggestions = useMemo(() => {
    const trimmed = input.trimStart();
    if (!trimmed.startsWith("/") || /\s/.test(trimmed)) return [];
    const needle = trimmed.slice(1).toLowerCase();
    const items: Array<{ name: string; kind: "builtin" | "command" | "skill"; desc: string; hint?: string | null }> = [
      {
        name: "plan",
        kind: "builtin",
        desc: "Activa el Modo Plan (solo lectura) para diseñar y revisar antes de modificar nada",
        hint: "[objetivo opcional]",
      },
      {
        name: "workflow",
        kind: "builtin",
        desc: "Activa el modo Workflows / UltraCode para orquestar subagentes en paralelo",
        hint: "[objetivo opcional]",
      },
      {
        name: "compact",
        kind: "builtin",
        desc: "Compacta el historial antiguo guardando transcripción íntegra en disco",
        hint: "[enfoque opcional]",
      },
      ...slashCommands.map((c) => ({
        name: c.name,
        kind: "command" as const,
        desc: c.description,
        hint: c.argumentHint,
      })),
      ...slashSkills.map((s) => ({
        name: s.name,
        kind: "skill" as const,
        desc: s.description,
      })),
    ];
    return items
      .filter((it) => !needle || it.name.toLowerCase().includes(needle))
      .slice(0, 7);
  }, [input, slashCommands, slashSkills]);

  const visibleSessions = useMemo(() => {
    if (projectScope) return sessions;
    if (sessionFilter === "global") return sessions.filter((s) => !s.projectId);
    if (sessionFilter === "projects") return sessions.filter((s) => Boolean(s.projectId));
    return sessions;
  }, [projectScope, sessions, sessionFilter]);

  const projectById = useMemo(() => {
    const map = new Map<string, ProjectDefinition>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  useEffect(() => {
    onSessionsSync?.(sessions, activeSessionId);
  }, [sessions, activeSessionId, onSessionsSync]);

  useEffect(() => {
    if (!activeSessionId) return;
    const mode = nextSessionNavModeRef.current;
    nextSessionNavModeRef.current = "replace";
    onActiveSessionChange?.(activeSessionId, mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  useEffect(() => {
    if (externalNewSessionNonce && externalNewSessionNonce > 0) {
      void api
        .createSession({
          title: projectScope
            ? `${projectScope.name} · Hilo ${sessions.length + 1}`
            : "Nueva prueba",
          agentName: projectScope?.defaultAgent || selectedAgent,
          modelOverride: (projectScope?.defaultModel || modelOverride) || undefined,
          projectId: projectScope ? projectScope.id : selectedProjectId || null,
        })
        .then((created) => {
          setSessions((prev) => [created.session, ...prev]);
          setActiveSessionId(created.session.id);
          setMessages([]);
          setCompactions([]);
          setStreamError(null);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalNewSessionNonce]);

  useEffect(() => {
    if (!externalNewProjectChat) return;
    const { project } = externalNewProjectChat;
    void api
      .createSession({
        title: `${project.name} · Nueva prueba`,
        agentName: project.defaultAgent || "glados",
        modelOverride: project.defaultModel || undefined,
        projectId: project.id,
      })
      .then((created) => {
        setSessions((prev) => [created.session, ...prev]);
        setActiveSessionId(created.session.id);
        setSelectedProjectId(project.id);
        setSelectedAgent(project.defaultAgent || "glados");
        setModelOverride(project.defaultModel || "");
        setMessages([]);
        setCompactions([]);
      });
  }, [externalNewProjectChat]);

  const refreshContext = async (sessionId: string, model?: string) => {
    try {
      const res = await api.getSessionContext(sessionId, model || undefined);
      setContextStatus(res.status);
      setCompactions(res.compactions);
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    if (!activeSessionId) return;
    void api.getSessionMessages(activeSessionId).then((res) => {
      setMessages(res.messages);
      setCompactions(res.compactions ?? []);
      const nextModel = res.session.modelOverride ?? projectScope?.defaultModel ?? "";
      setModelOverride(nextModel);
      setReasoningEffort(res.session.reasoningEffort ?? "");
      setSelectedAgent(res.session.agentName || projectScope?.defaultAgent || "glados");
      setSelectedProjectId(projectScope ? projectScope.id : (res.session.projectId ?? ""));
      setStreamError(null);
      setRewindNotice(null);
      setPendingUndo(null);
      setPlanMode(Boolean(res.session.planMode));
      setWorkflowsEnabled(Boolean(res.session.workflowsEnabled));
      void api
        .listWorkflowRuns({ sessionId: activeSessionId, limit: 25 })
        .then((wRes) => {
          setWorkflowRuns(wRes.runs);
          setSelectedWorkflowRunId(wRes.runs[0]?.id ?? null);
        })
        .catch(() => {
          setWorkflowRuns([]);
          setSelectedWorkflowRunId(null);
        });
      void api
        .getSessionPlan(activeSessionId)
        .then((pRes) => {
          setPlanMode(pRes.planMode);
          setActivePlan(pRes.plan);
          setPlanVersions(pRes.versions ?? []);
          if (!pRes.plan) setPlanPanelOpen(false);
        })
        .catch(() => {
          setActivePlan(null);
          setPlanVersions([]);
        });
      void api
        .getPendingRewindUndo(activeSessionId)
        .then((u) => setPendingUndo(u.undo ?? null))
        .catch(() => setPendingUndo(null));
      void api
        .listPendingQuestions(activeSessionId)
        .then((qRes) => setPendingQuestion(qRes.questions[0] ?? null))
        .catch(() => setPendingQuestion(null));
      void refreshContext(activeSessionId, nextModel || config.defaultModel);
    });
    const loadArtifacts = async () => {
      try {
        const [sessRes, projRes] = await Promise.all([
          api.listSessionArtifacts(activeSessionId),
          projectScope
            ? api.listProjectArtifacts(projectScope.id).catch(() => ({ artifacts: [] as Artifact[] }))
            : Promise.resolve({ artifacts: [] as Artifact[] }),
        ]);
        const mergedMap = new Map<string, Artifact>();
        for (const a of sessRes.artifacts) mergedMap.set(a.id, a);
        for (const a of projRes.artifacts) {
          if (!mergedMap.has(a.id)) mergedMap.set(a.id, a);
        }
        const merged = [...mergedMap.values()].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt)
        );
        setArtifacts(merged);
        if (merged.length === 0) {
          setSelectedArtifactId(null);
        } else {
          setSelectedArtifactId((prev) =>
            prev && merged.some((a) => a.id === prev) ? prev : merged[0]!.id
          );
        }
      } catch {
        setArtifacts([]);
      }
    };
    void loadArtifacts();
  }, [activeSessionId, config.defaultModel, projectScope?.id]);

  useEffect(() => {
    onCanvasOpenChange?.(canvasOpen || planPanelOpen || workflowPanelOpen);
  }, [canvasOpen, planPanelOpen, workflowPanelOpen, onCanvasOpenChange]);

  useEffect(() => {
    if (!activeSessionId) return;
    void refreshContext(activeSessionId, modelOverride || config.defaultModel);
  }, [activeSessionId, modelOverride, config.defaultModel]);

  const effectiveActiveAgent = useMemo(
    () => agents.find((a) => a.name === selectedAgent),
    [agents, selectedAgent]
  );

  const effectiveActiveModelId = useMemo(
    () =>
      modelOverride.trim() ||
      projectScope?.defaultModel?.trim() ||
      effectiveActiveAgent?.model?.trim() ||
      config.defaultModel,
    [modelOverride, projectScope?.defaultModel, effectiveActiveAgent?.model, config.defaultModel]
  );

  useEffect(() => {
    let cancelled = false;
    void api
      .getModelSpec(effectiveActiveModelId)
      .then((res) => {
        if (!cancelled) setActiveModelSpec(res.spec);
      })
      .catch(() => {
        if (!cancelled) setActiveModelSpec(null);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveActiveModelId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamText, liveTools, liveSubagents, liveBlocks, pendingQuestion]);

  // Live countdown for grace-period Rewind Undo banner
  useEffect(() => {
    if (!pendingUndo) {
      setUndoRemainingSec(0);
      return;
    }
    const computeRemaining = () =>
      Math.max(0, Math.ceil((Date.parse(pendingUndo.expiresAt) - Date.now()) / 1000));
    const initial = computeRemaining();
    setUndoRemainingSec(initial);
    if (initial <= 0) {
      setPendingUndo(null);
      return;
    }
    const timer = setInterval(() => {
      const rem = computeRemaining();
      setUndoRemainingSec(rem);
      if (rem <= 0) {
        setPendingUndo(null);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [pendingUndo]);

  // Live elapsed seconds ticker while GLaDOS is streaming/generating
  useEffect(() => {
    if (!isStreaming) {
      setStreamElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setStreamElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [isStreaming]);

  // Interactive drag-resize handler for the Chat <-> Live Canvas splitter
  useEffect(() => {
    if (!isResizingCanvas) return;
    const onMove = (e: MouseEvent) => {
      const root = chatRootRef.current;
      if (!root) return;
      const rect = root.getBoundingClientRect();
      const maxWidth = Math.max(420, Math.floor(rect.width * 0.72));
      const next = Math.max(340, Math.min(maxWidth, Math.round(rect.right - e.clientX)));
      setCanvasWidthPx(next);
    };
    const onUp = () => {
      setIsResizingCanvas(false);
      try {
        localStorage.setItem("glados.canvasWidthPx", String(canvasWidthPx));
      } catch {
        // ignore storage errors
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isResizingCanvas, canvasWidthPx]);

  useEffect(() => {
    return subscribeWs((msg) => {
      if (msg.type === "hitl.request") {
        setPendingHitl({
          requestId: msg.requestId,
          sessionId: msg.sessionId,
          toolName: msg.toolName,
          summary: msg.summary,
          args: msg.args,
          risk: msg.risk,
        });
        return;
      }

      if (msg.type === "chat.question") {
        if (msg.sessionId === activeSessionId) {
          setPendingQuestion(msg.form);
          setStreamStatus("Esperando tus respuestas…");
        }
        return;
      }

      if (msg.type === "chat.question_resolved") {
        setPendingQuestion((prev) =>
          prev && prev.requestId === msg.requestId ? null : prev
        );
        return;
      }

      if (
        msg.type === "desktop.highlight" ||
        msg.type === "overlay.command" ||
        msg.type === "cron.notification" ||
        msg.type === "voice.prefs_updated"
      ) {
        return;
      }

      if (msg.type === "chat.compacted") {
        if (msg.sessionId === activeSessionId) {
          void refreshContext(activeSessionId, modelOverride || config.defaultModel);
        }
        return;
      }

      if (msg.type === "chat.artifact") {
        if (msg.sessionId === activeSessionId) {
          setArtifacts((prev) => {
            const rest = prev.filter((a) => a.id !== msg.artifact.id);
            return [msg.artifact, ...rest];
          });
          setSelectedArtifactId(msg.artifact.id);
          setPlanPanelOpen(false);
          setWorkflowPanelOpen(false);
          setCanvasOpen(true);
        }
        return;
      }

      if (msg.type === "chat.workflows_mode") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowsEnabled(msg.enabled);
        }
        setSessions((prev) =>
          prev.map((s) => (s.id === msg.sessionId ? { ...s, workflowsEnabled: msg.enabled } : s))
        );
        return;
      }

      if (msg.type === "workflow.started") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)]);
          setSelectedWorkflowRunId(msg.run.id);
          setCanvasOpen(false);
          setPlanPanelOpen(false);
          setWorkflowPanelOpen(true);
        }
        return;
      }

      if (msg.type === "workflow.stage") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowRuns((prev) =>
            prev.map((r) => {
              if (r.id !== msg.runId) return r;
              const idx = r.stages.findIndex((s) => s.id === msg.stage.id);
              const nextStages =
                idx >= 0
                  ? r.stages.map((s, i) => (i === idx ? msg.stage : s))
                  : [...r.stages, msg.stage];
              return { ...r, stages: nextStages };
            })
          );
        }
        return;
      }

      if (msg.type === "workflow.worker_update") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowRuns((prev) =>
            prev.map((r) => {
              if (r.id !== msg.runId) return r;
              const idx = r.workers.findIndex((w) => w.id === msg.worker.id);
              const nextWorkers =
                idx >= 0
                  ? r.workers.map((w, i) => (i === idx ? msg.worker : w))
                  : [...r.workers, msg.worker];
              const totalInputTokens = nextWorkers.reduce((s, w) => s + (w.inputTokens ?? 0), 0);
              const totalOutputTokens = nextWorkers.reduce((s, w) => s + (w.outputTokens ?? 0), 0);
              const totalCostUsd = nextWorkers.reduce((s, w) => s + (w.estimatedCostUsd ?? 0), 0);
              return {
                ...r,
                workers: nextWorkers,
                totalInputTokens,
                totalOutputTokens,
                totalCostUsd,
              };
            })
          );
        }
        return;
      }

      if (msg.type === "workflow.paused") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)]);
          setSelectedWorkflowRunId(msg.run.id);
          setCanvasOpen(false);
          setPlanPanelOpen(false);
          setWorkflowPanelOpen(true);
        }
        return;
      }

      if (msg.type === "workflow.steered") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowRuns((prev) =>
            prev.map((r) =>
              r.id === msg.runId
                ? {
                    ...r,
                    steeringNotes: [
                      ...(r.steeringNotes ?? []).filter((n) => n.id !== msg.note.id),
                      msg.note,
                    ],
                  }
                : r
            )
          );
        }
        return;
      }

      if (msg.type === "workflow.completed") {
        if (msg.sessionId === activeSessionId) {
          setWorkflowRuns((prev) => [msg.run, ...prev.filter((r) => r.id !== msg.run.id)]);
        }
        return;
      }

      if (msg.type === "chat.plan_mode") {
        if (msg.sessionId === activeSessionId) {
          setPlanMode(msg.enabled);
        }
        setSessions((prev) =>
          prev.map((s) => (s.id === msg.sessionId ? { ...s, planMode: msg.enabled } : s))
        );
        return;
      }

      if (msg.type === "chat.plan") {
        if (msg.sessionId === activeSessionId) {
          setActivePlan(msg.plan);
          if (msg.action === "created" || msg.action === "updated") {
            setCanvasOpen(false);
            setWorkflowPanelOpen(false);
            setPlanPanelOpen(true);
            void api
              .getPlanWithVersions(msg.plan.id)
              .then((res) => setPlanVersions(res.versions))
              .catch(() => {});
          }
        }
        return;
      }

      if (msg.sessionId !== activeSessionId) return;

      switch (msg.type) {
        case "chat.started":
          setIsStreaming(true);
          setStreamText("");
          setLiveTools([]);
          setLiveSubagents([]);
          setLiveBlocks([]);
          setStreamStatus("Pensando respuesta…");
          setStreamElapsedSec(0);
          setStreamError(null);
          setStreamAgent(msg.agentName);
          setStreamModel(msg.model);
          break;

        case "chat.status":
          setStreamStatus(msg.label);
          break;

        case "chat.reasoning":
          if (!msg.subagentId) {
            setStreamStatus("Razonando…");
            setLiveBlocks((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.kind === "reasoning") {
                return [...prev.slice(0, -1), { kind: "reasoning", text: last.text + msg.text }];
              }
              return [...prev, { kind: "reasoning", text: msg.text }];
            });
          }
          break;

        case "chat.delta":
          if (!msg.subagentId) {
            setStreamText((prev) => prev + msg.text);
            setLiveBlocks((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.kind === "text") {
                return [...prev.slice(0, -1), { kind: "text", text: last.text + msg.text }];
              }
              return [...prev, { kind: "text", text: msg.text }];
            });
          }
          break;

        case "chat.tool_start":
          setLiveTools((prev) => [
            ...prev,
            {
              toolCallId: msg.toolCallId,
              toolName: msg.toolName,
              args: msg.args,
              subagentId: msg.subagentId,
            },
          ]);
          if (!msg.subagentId) {
            setLiveBlocks((prev) => [...prev, { kind: "tool", toolCallId: msg.toolCallId }]);
          }
          break;

        case "chat.tool_result":
          setLiveTools((prev) =>
            prev.map((item) =>
              item.toolCallId === msg.toolCallId
                ? {
                    ...item,
                    result: msg.result,
                    isError: msg.isError,
                    durationMs: msg.durationMs,
                  }
                : item
            )
          );
          break;

        case "chat.subagent_start":
          setLiveSubagents((prev) => [
            ...prev,
            {
              subagentId: msg.subagentId,
              agentName: msg.agentName,
              goal: msg.goal,
              model: msg.model,
              status: "running",
            },
          ]);
          setLiveBlocks((prev) => [...prev, { kind: "subagent", subagentId: msg.subagentId }]);
          break;

        case "chat.subagent_end":
          setLiveSubagents((prev) =>
            prev.map((sub) =>
              sub.subagentId === msg.subagentId
                ? {
                    ...sub,
                    summary: msg.summary,
                    isError: msg.isError,
                    status: msg.isError ? "error" : "completed",
                  }
                : sub
            )
          );
          break;

        case "chat.done":
          setIsStreaming(false);
          setStreamText("");
          setLiveTools([]);
          setLiveSubagents([]);
          setLiveBlocks([]);
          setMessages((prev) => [...prev, msg.message]);
          if (sentFromHereRef.current) {
            sentFromHereRef.current = false;
            voice.speak(msg.message.content);
          }
          void api.listSessions().then((r) => {
            setSessions(
              projectScope
                ? r.sessions.filter((s) => s.projectId === projectScope.id)
                : r.sessions
            );
          });
          if (activeSessionId) {
            void refreshContext(activeSessionId, modelOverride || config.defaultModel);
          }
          break;

        case "chat.error":
          sentFromHereRef.current = false;
          setIsStreaming(false);
          setStreamError(msg.error);
          break;
      }
    });
  }, [activeSessionId, subscribeWs]);

  const handleNewSession = async () => {
    const targetProject = projectScope ?? activeProject;
    const created = await api.createSession({
      title: targetProject ? `${targetProject.name} · Hilo ${sessions.length + 1}` : "Nueva prueba",
      agentName: projectScope?.defaultAgent || selectedAgent,
      modelOverride: (projectScope?.defaultModel || modelOverride) || undefined,
      projectId: projectScope ? projectScope.id : (selectedProjectId || null),
    });
    setSessions((prev) => [created.session, ...prev]);
    nextSessionNavModeRef.current = "push";
    setActiveSessionId(created.session.id);
    setMessages([]);
    setCompactions([]);
    setStreamError(null);
  };

  const handleProjectChange = (nextProjectId: string) => {
    setSelectedProjectId(nextProjectId);
    if (activeSessionId) {
      void api.updateSession(activeSessionId, { projectId: nextProjectId || null }).then((r) => {
        setSessions((prev) => prev.map((s) => (s.id === r.session.id ? r.session : s)));
      });
    }
  };

  const handleOpenRewind = async (targetMessage: ChatMessage) => {
    if (!activeSessionId || isStreaming || targetMessage.id.startsWith("local-")) return;
    setStreamError(null);
    try {
      const res = await api.previewRewind(activeSessionId, targetMessage.id);
      setRewindModal({
        targetMessage,
        preview: res.preview,
        selectedMode:
          res.preview.filesAffected.length > 0 ? "conversation_and_files" : "conversation_only",
      });
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmRewind = async (mode: RewindMode) => {
    if (!activeSessionId || !rewindModal || rewinding) return;
    setRewinding(true);
    setStreamError(null);
    try {
      const res = await api.executeRewind(activeSessionId, rewindModal.targetMessage.id, mode);
      setMessages(res.messages);
      setCompactions(res.compactions);
      setRewindModal(null);
      const parts: string[] = [];
      if (res.result.removedMessages > 0) {
        parts.push(`${res.result.removedMessages} mensaje(s) revertido(s)`);
      }
      if (res.result.restoredFiles.length > 0) {
        parts.push(`${res.result.restoredFiles.length} fichero(s) restaurado(s)`);
      }
      if (res.result.deletedFiles.length > 0) {
        parts.push(`${res.result.deletedFiles.length} fichero(s) nuevo(s) eliminado(s)`);
      }
      if (res.result.errors.length > 0) {
        parts.push(`${res.result.errors.length} aviso(s): ${res.result.errors[0]}`);
      }
      const nextPending = res.pendingUndo ?? null;
      setPendingUndo(nextPending);
      setRewindNotice(
        parts.length > 0
          ? `Rewind completado: ${parts.join(" · ")}.`
          : "Rewind ejecutado (sin cambios pendientes después de ese punto)."
      );
      void refreshContext(activeSessionId, modelOverride || config.defaultModel);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    } finally {
      setRewinding(false);
    }
  };

  const handleUndoRewind = async () => {
    if (!activeSessionId || !pendingUndo || undoingRewind || isStreaming) return;
    setUndoingRewind(true);
    setStreamError(null);
    try {
      const res = await api.undoRewind(activeSessionId, pendingUndo.undoId);
      setMessages(res.messages);
      setCompactions(res.compactions);
      setPendingUndo(res.pendingUndo ?? null);
      const parts: string[] = [];
      if (res.result.restoredMessages > 0) {
        parts.push(`${res.result.restoredMessages} mensaje(s) recuperado(s)`);
      }
      if (res.result.restoredFiles.length > 0) {
        parts.push(`${res.result.restoredFiles.length} fichero(s) restaurado(s)`);
      }
      if (res.result.deletedFiles.length > 0) {
        parts.push(`${res.result.deletedFiles.length} fichero(s) limpiado(s)`);
      }
      if (res.result.errors.length > 0) {
        parts.push(`${res.result.errors.length} aviso(s): ${res.result.errors[0]}`);
      }
      setRewindNotice(
        parts.length > 0
          ? `Rewind deshecho: ${parts.join(" · ")}.`
          : "Rewind deshecho."
      );
      void refreshContext(activeSessionId, modelOverride || config.defaultModel);
    } catch (err) {
      setPendingUndo(null);
      setStreamError(err instanceof Error ? err.message : String(err));
    } finally {
      setUndoingRewind(false);
    }
  };

  const formatCountdown = (sec: number): string => {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  };

  const handleOpenFork = async (targetMessage: ChatMessage) => {
    if (!activeSessionId || isStreaming || targetMessage.id.startsWith("local-")) return;
    setStreamError(null);
    try {
      const res = await api.previewRewind(activeSessionId, targetMessage.id);
      const currentSess = sessions.find((s) => s.id === activeSessionId);
      const defaultTitle = `${currentSess?.title ?? "Chat"} (Fork)`;
      setForkModal({
        targetMessage,
        preview: res.preview,
        title: defaultTitle,
        selectedFileMode: "keep_files",
      });
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmFork = async (fileMode: ForkFileMode) => {
    if (!activeSessionId || !forkModal || forking) return;
    setForking(true);
    setStreamError(null);
    try {
      const res = await api.forkSession(activeSessionId, {
        targetMessageId: forkModal.targetMessage.id,
        fileMode,
        title: forkModal.title.trim() || undefined,
      });
      const created = res.result.session;
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setForkModal(null);
      const parts: string[] = [
        `${res.result.copiedMessages} mensaje(s) copiados`,
      ];
      if (res.result.copiedArtifacts > 0) {
        parts.push(`${res.result.copiedArtifacts} artifact(s)`);
      }
      if (res.result.restoredFiles.length > 0) {
        parts.push(`${res.result.restoredFiles.length} fichero(s) restaurado(s)`);
      }
      if (res.result.deletedFiles.length > 0) {
        parts.push(`${res.result.deletedFiles.length} fichero(s) eliminado(s)`);
      }
      setRewindNotice(`Rama "${created.title}" creada (${parts.join(" · ")}).`);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    } finally {
      setForking(false);
    }
  };

  const handleAgentChange = (nextAgent: string) => {
    setSelectedAgent(nextAgent);
    if (activeSessionId) {
      void api.updateSession(activeSessionId, { agentName: nextAgent });
    }
  };

  const handleModelChange = (nextModel: string) => {
    setModelOverride(nextModel);
    if (activeSessionId) {
      void api.updateSession(activeSessionId, { modelOverride: nextModel || null });
    }
  };

  const handleMakeDefaultModel = async () => {
    if (!modelOverride) return;
    await api.updateConfig({ defaultModel: modelOverride });
    await onRefreshConfig();
  };

  const handleManualCompact = async () => {
    if (!activeSessionId || compacting || isStreaming) return;
    setCompacting(true);
    setStreamError(null);
    try {
      const res = await api.compactSession(activeSessionId, {
        focus: compactFocus.trim() || undefined,
        modelOverride: modelOverride || undefined,
      });
      setContextStatus(res.status);
      setCompactions(res.compactions);
      setExpandedCompactions((prev) => ({ ...prev, [res.compaction.id]: true }));
      setCompactFocus("");
      setCompactDialogOpen(false);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    } finally {
      setCompacting(false);
    }
  };

  const handleOpenTranscript = async (transcriptPath: string) => {
    if (!activeSessionId) return;
    try {
      const res = await api.readSessionTranscript(activeSessionId, transcriptPath, 1, 450);
      setTranscriptModal(res);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    }
  };

  const formatTokenCompact = (n: number): string => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
    return String(n);
  };

  const compactionsByCutoff = useMemo(() => {
    const map = new Map<string, SessionCompaction[]>();
    for (const c of compactions) {
      const arr = map.get(c.cutoffMessageId) ?? [];
      arr.push(c);
      map.set(c.cutoffMessageId, arr);
    }
    return map;
  }, [compactions]);

  const handleDeleteSession = async (id: string) => {
    await api.deleteSession(id);
    const remaining = sessions.filter((s) => s.id !== id);
    if (remaining.length === 0) {
      await handleNewSession();
    } else {
      setSessions(remaining);
      if (activeSessionId === id) {
        setActiveSessionId(remaining[0]!.id);
      }
    }
  };

  const startRenameSession = (session: ChatSession) => {
    setRenamingSessionId(session.id);
    setRenameDraft(session.title);
  };

  const commitRenameSession = async (id: string) => {
    const trimmed = renameDraft.trim();
    setRenamingSessionId(null);
    if (!trimmed) return;
    const current = sessions.find((s) => s.id === id);
    if (!current || current.title === trimmed) return;
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title: trimmed } : s)));
    try {
      const res = await api.updateSession(id, { title: trimmed });
      setSessions((prev) => prev.map((s) => (s.id === id ? res.session : s)));
    } catch {
      // keep optimistic or reload on next fetch
    }
  };

  const addFilesAsAttachments = async (files: FileList | File[]) => {
    const list = Array.from(files).slice(0, 5);
    if (list.length === 0) return;
    setUploadingAttachment(true);
    setStreamError(null);
    try {
      const uploaded: ChatAttachment[] = [];
      for (const file of list) {
        const att = await api.uploadChatAttachment(file);
        uploaded.push(att);
      }
      setAttachments((prev) => [...prev, ...uploaded].slice(0, 6));
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingAttachment(false);
    }
  };

  const dispatchMessage = (
    rawText: string,
    overridePlanMode?: boolean,
    overrideWorkflowsEnabled?: boolean
  ) => {
    const trimmed = rawText.trim();
    if ((!trimmed && attachments.length === 0) || !activeSessionId || isStreaming || !wsConnected) {
      return;
    }

    voice.stopSpeaking();
    sentFromHereRef.current = true;

    const currentAttachments = [...attachments];
    const badges =
      currentAttachments.length > 0
        ? `${currentAttachments.map((a) => `[Adjunto: ${a.name}]`).join(" ")}\n`
        : "";
    const displayContent = `${badges}${trimmed}`.trim() || "[Adjuntos]";

    const optimisticUserMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      sessionId: activeSessionId,
      role: "user",
      content: displayContent,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    setInput("");
    setAttachments([]);
    setStreamError(null);
    setPendingUndo(null);

    const effectivePlanMode = overridePlanMode !== undefined ? overridePlanMode : planMode;
    const effectiveWorkflowsEnabled =
      overrideWorkflowsEnabled !== undefined ? overrideWorkflowsEnabled : workflowsEnabled;

    sendWs({
      type: "chat.send",
      sessionId: activeSessionId,
      content: trimmed,
      attachments: currentAttachments.length > 0 ? currentAttachments : undefined,
      agentOverride: selectedAgent !== "glados" ? selectedAgent : undefined,
      modelOverride: modelOverride || undefined,
      permissionMode,
      desktopMode,
      planMode: effectivePlanMode,
      workflowsEnabled: effectiveWorkflowsEnabled,
      reasoningEffort: reasoningEffort || undefined,
    });
  };

  const handleReasoningEffortChange = (nextEffort: "" | ReasoningEffort) => {
    setReasoningEffort(nextEffort);
    if (activeSessionId) {
      void api
        .updateSession(activeSessionId, { reasoningEffort: nextEffort || null })
        .then((r) => {
          setSessions((prev) => prev.map((s) => (s.id === r.session.id ? r.session : s)));
        })
        .catch(() => {});
    }
  };

  const handleTogglePlanMode = async () => {
    if (!activeSessionId) return;
    const next = !planMode;
    setPlanMode(next);
    try {
      await api.setSessionPlanMode(
        activeSessionId,
        next,
        next ? "Activado manualmente por el usuario" : "Desactivado manualmente por el usuario"
      );
    } catch {
      setPlanMode(!next);
    }
  };

  const handleOpenBlockInCanvas = async (req: OpenInCanvasRequest) => {
    if (!activeSessionId) return;
    // Reuse existing artifact if identical content & type already exists in this session
    const existing = artifacts.find(
      (a) => a.type === req.type && a.content === req.content
    );
    if (existing) {
      setSelectedArtifactId(existing.id);
      setPlanPanelOpen(false);
      setWorkflowPanelOpen(false);
      setCanvasOpen(true);
      return;
    }
    try {
      const res = await api.createArtifact(activeSessionId, {
        title: req.title,
        type: req.type,
        content: req.content,
        language: req.language ?? null,
        summary: "Abierto desde un bloque del chat",
      });
      setArtifacts((prev) => [
        res.artifact,
        ...prev.filter((a) => a.id !== res.artifact.id),
      ]);
      setSelectedArtifactId(res.artifact.id);
      setPlanPanelOpen(false);
      setWorkflowPanelOpen(false);
      setCanvasOpen(true);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleWorkflowsMode = async () => {
    if (!activeSessionId) return;
    const next = !workflowsEnabled;
    setWorkflowsEnabled(next);
    try {
      await api.setSessionWorkflowsMode(activeSessionId, next);
    } catch {
      setWorkflowsEnabled(!next);
    }
  };

  const refreshSessionWorkflowRuns = async () => {
    if (!activeSessionId) return;
    const res = await api.listWorkflowRuns({ sessionId: activeSessionId, limit: 25 });
    setWorkflowRuns(res.runs);
    if (!selectedWorkflowRunId && res.runs[0]) {
      setSelectedWorkflowRunId(res.runs[0].id);
    }
  };

  const handleLaunchWorkflowTemplate = (tpl: WorkflowTemplate) => {
    setWorkflowsEnabled(true);
    if (activeSessionId) {
      void api.setSessionWorkflowsMode(activeSessionId, true).catch(() => {});
    }
    dispatchMessage(
      `Ejecuta la plantilla de workflow "${tpl.id}" (${tpl.name}) usando workflow_run con templateId="${tpl.id}" y devuélveme la síntesis final.`,
      undefined,
      true
    );
  };

  const handleApproveAndExecutePlan = async () => {
    if (!activePlan || !activeSessionId) return;
    const res = await api.approvePlan(activePlan.id);
    setActivePlan(res.plan);
    setPlanMode(false);
    const execPrompt = `He aprobado el plan "${res.plan.title}" (v${res.plan.version}). Ejecútalo paso a paso siguiendo el checklist y actualiza el progreso de cada paso en tiempo real con \`plan_update_step\` (\`in_progress\` al empezar cada paso y \`done\` al completarlo).`;
    dispatchMessage(execPrompt, false);
  };

  sendTextRef.current = dispatchMessage;

  const handleSend = () => {
    dispatchMessage(input);
  };

  const handleAbort = () => {
    if (!activeSessionId) return;
    sendWs({ type: "chat.abort", sessionId: activeSessionId });
  };

  const handleHitlDecision = (decision: HitlDecision) => {
    if (!pendingHitl) return;
    sendWs({
      type: "hitl.respond",
      requestId: pendingHitl.requestId,
      decision,
    });
    setPendingHitl(null);
  };

  const handleQuestionResponse = (payload: {
    requestId: string;
    status: "submitted" | "cancelled";
    answers: Record<string, unknown>;
    otherTexts?: Record<string, string>;
    additionalContext?: string;
  }) => {
    setPendingQuestion(null);
    if (wsConnected) {
      sendWs({
        type: "chat.question_respond",
        requestId: payload.requestId,
        status: payload.status,
        answers: payload.answers,
        otherTexts: payload.otherTexts,
        additionalContext: payload.additionalContext,
      });
    } else {
      void api.respondToQuestion(payload.requestId, payload).catch(() => {});
    }
  };

  return (
    <div ref={chatRootRef} className="flex h-full min-h-0">
      {/* Sessions Sidebar (hidden when hosted inside VSCode-style Project Workspace Activity Bar) */}
      {!hideSessionsSidebar && (
      <aside className={`${projectScope ? "w-52" : "w-60"} shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col`}>
        <div className="p-3 border-b border-[#252e40] space-y-2">
          <button
            type="button"
            onClick={() => void handleNewSession()}
            className="w-full py-2 px-3 rounded-lg bg-[#171c28] hover:bg-[#1e2636] border border-[#252e40] hover:border-[#ff8c1a]/70 text-xs font-medium text-slate-200 flex items-center justify-center gap-2 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#ff8c1a]" />
            {projectScope ? "Nuevo hilo" : "Nueva conversación"}
          </button>

          {!projectScope && (
            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#090b10] border border-[#1d2536] text-[10px]">
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "global", label: "Global" },
                  { id: "projects", label: "Proyectos" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSessionFilter(f.id)}
                  className={`py-1 rounded-md font-medium transition cursor-pointer ${
                    sessionFilter === f.id
                      ? "bg-[#1a2232] text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {visibleSessions.map((session) => {
            const active = session.id === activeSessionId;
            const sessProject = !projectScope && session.projectId ? projectById.get(session.projectId) : undefined;
            return (
              <div
                key={session.id}
                onClick={() => {
                  nextSessionNavModeRef.current = "push";
                  setActiveSessionId(session.id);
                }}
                className={`group flex items-center justify-between px-3 py-2 rounded-lg text-xs cursor-pointer transition ${
                  active
                    ? "bg-[#1a2232] text-white border border-[#ff8c1a]/50"
                    : "text-slate-400 hover:bg-[#151a25] hover:text-slate-200 border border-transparent"
                }`}
              >
                <div className="min-w-0 flex-1 pr-1">
                  {renamingSessionId === session.id ? (
                    <input
                      autoFocus
                      type="text"
                      value={renameDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => void commitRenameSession(session.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void commitRenameSession(session.id);
                        } else if (e.key === "Escape") {
                          setRenamingSessionId(null);
                        }
                      }}
                      className="w-full px-1.5 py-0.5 rounded bg-[#090b10] border border-[#00c8ff] text-xs text-white focus:outline-none"
                    />
                  ) : (
                    <div
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startRenameSession(session);
                      }}
                      title="Doble clic para renombrar"
                      className="truncate"
                    >
                      {session.title}
                    </div>
                  )}
                  {sessProject && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenProjects?.(sessProject.id);
                      }}
                      title={`Abrir espacio de trabajo de ${sessProject.name}`}
                      className="text-[10px] text-cyan-300/80 hover:text-cyan-200 font-mono truncate flex items-center gap-1 mt-0.5 cursor-pointer"
                    >
                      <FolderKanban className="w-2.5 h-2.5 shrink-0" />
                      {sessProject.name}
                    </button>
                  )}
                </div>
                {renamingSessionId !== session.id && (
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startRenameSession(session);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-[#00c8ff] p-0.5 cursor-pointer"
                      title="Renombrar conversación"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteSession(session.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-red-400 p-0.5 cursor-pointer"
                      title="Eliminar sesión"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </aside>
      )}

      {/* Main Chat Pane */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Session Controls Header */}
        <header className="px-5 py-3 border-b border-[#252e40] bg-[#11151e]/90 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            {/* Active Project / Workspace selector (only in global Console mode) */}
            {!projectScope && (
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => onOpenProjects?.(selectedProjectId || undefined)}
                  title={
                    activeProject
                      ? `Abrir el espacio de trabajo completo de ${activeProject.name}`
                      : "Gestionar proyectos y workspaces"
                  }
                  className="text-emerald-400 hover:text-emerald-300 cursor-pointer"
                >
                  <FolderKanban className="w-4 h-4" />
                </button>
                <select
                  value={selectedProjectId}
                  onChange={(e) => handleProjectChange(e.target.value)}
                  title={
                    activeProject
                      ? `Proyecto activo: ${activeProject.rootPath}`
                      : `Workspace global: ${config.workspacePath}`
                  }
                  className="bg-[#171c28] border border-[#252e40] rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-400 max-w-44"
                >
                  <option value="">Workspace global</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {activeProject?.stack?.isGitRepo && activeProject.stack.gitBranch && (
                  <span
                    className="hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-950/50 border border-emerald-700/50 text-[10px] font-mono text-emerald-200"
                    title={`Rama Git activa en ${activeProject.name}`}
                  >
                    <GitBranch className="w-3 h-3" />
                    {activeProject.stack.gitBranch}
                  </span>
                )}
                {activeProject?.stack?.instructionsFile && (
                  <span
                    className="hidden xl:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#162030] border border-cyan-700/50 text-[10px] font-mono text-cyan-200"
                    title={`Instrucciones locales cargadas desde ${activeProject.stack.instructionsFile}`}
                  >
                    <FileCode2 className="w-3 h-3" />
                    {activeProject.stack.instructionsFile}
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5 text-xs">
              <Bot className="w-4 h-4 text-[#ff8c1a]" />
              <select
                value={selectedAgent}
                onChange={(e) => handleAgentChange(e.target.value)}
                className="bg-[#171c28] border border-[#252e40] rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-[#ff8c1a]"
              >
                {agents
                  .filter((a) => a.kind !== "system_worker")
                  .map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name === "glados" ? "GLaDOS (Orquestadora)" : `@${a.name} — ${a.displayName}`}
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <Cpu className="w-4 h-4 text-[#00c8ff]" />
              <select
                value={modelOverride}
                onChange={(e) => handleModelChange(e.target.value)}
                className="bg-[#171c28] border border-[#252e40] rounded-lg px-2.5 py-1.5 text-xs text-slate-100 font-mono focus:outline-none focus:border-[#00c8ff] max-w-64"
              >
                <option value="">Por defecto ({config.defaultModel})</option>
                {availableModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              {modelOverride && modelOverride !== config.defaultModel && (
                <button
                  type="button"
                  onClick={() => void handleMakeDefaultModel()}
                  className="px-2 py-1 rounded-md bg-[#171c28] hover:bg-[#1f283a] border border-[#00c8ff]/50 text-[11px] text-cyan-200 cursor-pointer"
                  title="Establecer este modelo como modelo global por defecto de GLaDOS"
                >
                  Fijar por defecto
                </button>
              )}
            </div>

            {/* Phase 19: Dynamic Reasoning Effort Selector (only shown when active model supports it) */}
            {activeModelSpec?.reasoningLevels && activeModelSpec.reasoningLevels.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs">
                <Brain className="w-3.5 h-3.5 text-indigo-300" />
                <select
                  value={
                    reasoningEffort && activeModelSpec.reasoningLevels.includes(reasoningEffort)
                      ? reasoningEffort
                      : ""
                  }
                  onChange={(e) =>
                    handleReasoningEffortChange(e.target.value as "" | ReasoningEffort)
                  }
                  title={`Nivel de razonamiento compatible con ${activeModelSpec.name}`}
                  className="bg-[#151a2a] border border-indigo-700/50 rounded-lg px-2 py-1.5 text-xs text-indigo-100 focus:outline-none focus:border-indigo-400"
                >
                  <option value="">
                    Esfuerzo: Auto (
                    {effectiveActiveAgent?.reasoningEffort
                      ? `${EFFORT_LABELS[effectiveActiveAgent.reasoningEffort]} · agente`
                      : activeModelSpec.defaultReasoningEffort
                        ? EFFORT_LABELS[activeModelSpec.defaultReasoningEffort]
                        : "modelo"}
                    )
                  </option>
                  {activeModelSpec.reasoningLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      Esfuerzo: {EFFORT_LABELS[lvl]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Phase 21: Dynamic Workflows / UltraCode Independent Toggle & Live Panel Trigger */}
            <button
              type="button"
              onClick={() => void handleToggleWorkflowsMode()}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                workflowsEnabled
                  ? "bg-cyan-950/60 border-[#00c8ff] text-cyan-100 shadow-[0_0_12px_rgba(0,200,255,0.25)]"
                  : "bg-[#151a25] border-[#252e40] hover:border-[#00c8ff]/60 text-slate-300 hover:text-white"
              }`}
              title={
                workflowsEnabled
                  ? "Modo Workflows / UltraCode ACTIVO (independiente del nivel de esfuerzo): pulsa para desactivar"
                  : "Activar Workflows / UltraCode para orquestar subagentes paralelos (independiente del nivel de esfuerzo)"
              }
            >
              <Workflow className={`w-3.5 h-3.5 ${workflowsEnabled ? "text-[#00c8ff]" : "text-slate-400"}`} />
              {workflowsEnabled ? "Workflows: ON" : "Workflows"}
            </button>

            {(workflowsEnabled || workflowRuns.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setCanvasOpen(false);
                  setPlanPanelOpen(false);
                  setWorkflowPanelOpen((v) => !v);
                }}
                className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                  workflowPanelOpen
                    ? "bg-[#00c8ff]/20 border-[#00c8ff] text-cyan-100"
                    : "bg-[#151a25] border-cyan-800/60 hover:border-[#00c8ff] text-cyan-200"
                }`}
                title="Abrir o cerrar el panel de Workflows y plantillas en vivo"
              >
                {workflowRuns.some((r) => r.status === "paused_approval") ? (
                  <ShieldAlert className="w-3.5 h-3.5 animate-pulse text-[#ff8c1a]" />
                ) : workflowRuns.some((r) => r.status === "running") ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00c8ff]" />
                ) : (
                  <Workflow className="w-3.5 h-3.5 text-[#00c8ff]" />
                )}
                Runs{workflowRuns.length > 0 ? ` (${workflowRuns.length})` : ""}
              </button>
            )}

            {/* Phase 18: Interactive Plan Mode Toggle & Plan Panel Trigger */}
            <button
              type="button"
              onClick={() => void handleTogglePlanMode()}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                planMode
                  ? "bg-violet-950/60 border-violet-400 text-violet-100 shadow-[0_0_12px_rgba(167,139,250,0.25)]"
                  : "bg-[#151a25] border-[#252e40] hover:border-violet-500/60 text-slate-300 hover:text-white"
              }`}
              title={
                planMode
                  ? "Modo Plan ACTIVO (solo lectura): pulsa para salir"
                  : "Activar Modo Plan (solo lectura) para diseñar y revisar un plan antes de modificar nada"
              }
            >
              <ClipboardList className={`w-3.5 h-3.5 ${planMode ? "text-violet-300" : "text-slate-400"}`} />
              {planMode ? "Plan: ON" : "Modo Plan"}
            </button>

            {activePlan && (
              <button
                type="button"
                onClick={() => {
                  setCanvasOpen(false);
                  setWorkflowPanelOpen(false);
                  setPlanPanelOpen((v) => !v);
                }}
                className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                  planPanelOpen
                    ? "bg-violet-500/20 border-violet-400 text-violet-100"
                    : "bg-[#151a25] border-violet-700/50 hover:border-violet-400 text-violet-200"
                }`}
                title={`Abrir o cerrar el plan "${activePlan.title}"`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-violet-300" />
                Plan v{activePlan.version}
                {activePlan.steps.length > 0 && (
                  <span className="font-mono text-[10px] text-violet-300">
                    ({activePlan.steps.filter((s) => s.status === "done").length}/{activePlan.steps.length})
                  </span>
                )}
              </button>
            )}

            {/* Live Canvas / Artifacts Toggle (always accessible in Console & Projects) */}
            <button
              type="button"
              onClick={() => {
                if (!selectedArtifactId && artifacts[0]) {
                  setSelectedArtifactId(artifacts[0].id);
                }
                setPlanPanelOpen(false);
                setWorkflowPanelOpen(false);
                setCanvasOpen((v) => !v);
              }}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                canvasOpen
                  ? "bg-[#ff8c1a]/20 border-[#ff8c1a] text-amber-200"
                  : "bg-[#151a25] border-[#252e40] hover:border-[#ff8c1a]/60 text-slate-200"
              }`}
              title="Abrir o cerrar el panel lateral Live Canvas (ver o crear artifacts)"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#ff8c1a]" />
              Canvas{artifacts.length > 0 ? ` (${artifacts.length})` : ""}
            </button>

            {/* Live Context Window Meter + Compact Trigger */}
            {contextStatus && (
              <div className="relative flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={compacting || isStreaming}
                  onClick={() => setCompactDialogOpen((v) => !v)}
                  className="px-2.5 py-1 rounded-lg bg-[#151a25] hover:bg-[#1b2232] border border-[#252e40] hover:border-[#00c8ff]/60 flex items-center gap-2 text-[11px] cursor-pointer disabled:opacity-50"
                  title={`Contexto activo de ${contextStatus.modelId} (fuente: ${contextStatus.specSource}) · Haz clic para compactar o escribe /compact`}
                >
                  <Minimize2
                    className={`w-3.5 h-3.5 ${
                      compacting
                        ? "animate-spin text-[#ff8c1a]"
                        : contextStatus.percentUsed >= 80
                          ? "text-red-400"
                          : contextStatus.percentUsed >= 60
                            ? "text-amber-400"
                            : "text-[#00c8ff]"
                    }`}
                  />
                  <div className="flex flex-col items-start leading-none gap-1">
                    <span className="font-mono text-slate-200">
                      ~{formatTokenCompact(contextStatus.estimatedTokens)} /{" "}
                      {formatTokenCompact(contextStatus.contextWindow)}{" "}
                      <span className="text-slate-400">({contextStatus.percentUsed}%)</span>
                    </span>
                    <div className="w-24 h-1 rounded-full bg-[#0b0d11] overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          contextStatus.percentUsed >= 80
                            ? "bg-red-500"
                            : contextStatus.percentUsed >= 60
                              ? "bg-amber-400"
                              : "bg-emerald-400"
                        }`}
                        style={{ width: `${Math.max(2, Math.min(100, contextStatus.percentUsed))}%` }}
                      />
                    </div>
                  </div>
                </button>

                {compactDialogOpen && (
                  <div className="absolute right-0 top-11 z-40 w-80 p-3.5 rounded-xl bg-[#11151e] border border-[#2a354b] shadow-2xl space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white flex items-center gap-1.5">
                        <Minimize2 className="w-3.5 h-3.5 text-[#00c8ff]" />
                        Compactar contexto
                      </span>
                      <button
                        type="button"
                        onClick={() => setCompactDialogOpen(false)}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      El agente <code className="text-cyan-300">system-compactor</code> resumirá los mensajes antiguos y archivará la transcripción completa en disco para que nunca se pierda ningún detalle.
                    </p>
                    <input
                      type="text"
                      value={compactFocus}
                      onChange={(e) => setCompactFocus(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleManualCompact();
                        }
                      }}
                      placeholder="Enfoque opcional (ej. decisiones de API)…"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
                    />
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>
                        Activos: {contextStatus.activeMessages}/{contextStatus.totalMessages} msgs
                      </span>
                      <span>Fuente: {contextStatus.specSource}</span>
                    </div>
                    <button
                      type="button"
                      disabled={compacting || contextStatus.activeMessages < 2}
                      onClick={() => void handleManualCompact()}
                      className="w-full py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      {compacting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {compacting ? "Compactando…" : "Compactar ahora"}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Desktop Control Mode (Skydive/Freefall v1) */}
            <div className="flex items-center gap-1.5 text-xs">
              <Monitor
                className={`w-3.5 h-3.5 ${
                  desktopMode === "off"
                    ? "text-slate-500"
                    : desktopMode === "drive"
                      ? "text-red-400"
                      : "text-[#00c8ff]"
                }`}
              />
              <select
                value={desktopMode}
                onChange={(e) => setDesktopMode(e.target.value as DesktopMode)}
                title="Control de escritorio Windows (Esc x2 = parada de emergencia)"
                className={`rounded-lg px-2.5 py-1.5 text-xs border focus:outline-none ${
                  desktopMode === "off"
                    ? "bg-[#171c28] border-[#252e40] text-slate-400"
                    : desktopMode === "observe"
                      ? "bg-cyan-950/40 border-cyan-600/60 text-cyan-200"
                      : desktopMode === "confirm"
                        ? "bg-amber-950/40 border-amber-500/60 text-amber-200"
                        : "bg-red-950/50 border-red-500/70 text-red-200"
                }`}
              >
                <option value="off">Escritorio: OFF</option>
                <option value="observe">Escritorio: Observar</option>
                <option value="confirm">Escritorio: Confirmar (HITL)</option>
                <option value="drive">Escritorio: Control Total</option>
              </select>
            </div>

            {/* Voice Output Toggle + Settings */}
            <div className="relative flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  if (voice.speaking) {
                    voice.stopSpeaking();
                  } else {
                    voice.setVoiceOutputEnabled((v) => !v);
                  }
                }}
                className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                  voice.speaking
                    ? "bg-[#ff8c1a]/20 border-[#ff8c1a] text-amber-200"
                    : voice.voiceOutputEnabled
                      ? "bg-emerald-950/40 border-emerald-600/60 text-emerald-200"
                      : "bg-[#171c28] border-[#252e40] text-slate-400"
                }`}
                title={voice.speaking ? "Detener voz de GLaDOS" : "Activar/desactivar respuestas habladas"}
              >
                {voice.voiceOutputEnabled || voice.speaking ? (
                  <Volume2 className="w-3.5 h-3.5" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5" />
                )}
                {voice.speaking ? "Hablando…" : voice.voiceOutputEnabled ? "Voz: ON" : "Voz: OFF"}
              </button>

              <button
                type="button"
                onClick={() => setVoiceSettingsOpen((v) => !v)}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-400 hover:text-white cursor-pointer"
                title="Ajustes de voz de GLaDOS"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>

              {voiceSettingsOpen && (
                <div className="absolute right-0 top-10 z-40 w-80 p-4 rounded-xl bg-[#11151e] border border-[#252e40] shadow-2xl space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">Voz de GLaDOS (Neural TTS)</span>
                    <button
                      type="button"
                      onClick={() => setVoiceSettingsOpen(false)}
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Motor de voz</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => voice.setTtsEngine("edge-neural")}
                        className={`py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                          voice.ttsEngine === "edge-neural"
                            ? "bg-cyan-950/70 border-[#00c8ff] text-cyan-200"
                            : "bg-[#151a25] border-[#252e40] text-slate-400"
                        }`}
                      >
                        Neural (Edge)
                      </button>
                      <button
                        type="button"
                        onClick={() => voice.setTtsEngine("browser")}
                        className={`py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                          voice.ttsEngine === "browser"
                            ? "bg-amber-950/60 border-[#ff8c1a] text-amber-200"
                            : "bg-[#151a25] border-[#252e40] text-slate-400"
                        }`}
                      >
                        Local (Windows)
                      </button>
                    </div>
                  </div>

                  {voice.ttsEngine === "edge-neural" ? (
                    <>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Voz neuronal (sin API keys)
                        </label>
                        <select
                          value={voice.neuralVoice}
                          onChange={(e) => voice.setNeuralVoice(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-slate-200"
                        >
                          {voice.neuralVoices.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <label className="flex items-center gap-2 text-amber-200 cursor-pointer pt-0.5">
                        <input
                          type="checkbox"
                          checked={voice.gladosEffect}
                          onChange={(e) => voice.setGladosEffect(e.target.checked)}
                          className="accent-[#ff8c1a]"
                        />
                        <span>Filtro vocal Aperture / GLaDOS (tiempo real)</span>
                      </label>
                    </>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Voz del sistema (offline)
                      </label>
                      <select
                        value={voice.selectedVoiceUri}
                        onChange={(e) => voice.setSelectedVoiceUri(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg bg-[#151a25] border border-[#252e40] text-xs text-slate-200"
                      >
                        {voice.voices.map((v) => (
                          <option key={v.voiceURI} value={v.voiceURI}>
                            {v.name} ({v.lang})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-slate-400">
                        Velocidad ({voice.rate.toFixed(2)})
                      </label>
                      <input
                        type="range"
                        min={0.75}
                        max={1.5}
                        step={0.05}
                        value={voice.rate}
                        onChange={(e) => voice.setRate(Number(e.target.value))}
                        className="w-full accent-[#ff8c1a]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400">
                        Tono ({voice.pitch.toFixed(2)})
                      </label>
                      <input
                        type="range"
                        min={0.6}
                        max={1.4}
                        step={0.04}
                        value={voice.pitch}
                        onChange={(e) => voice.setPitch(Number(e.target.value))}
                        className="w-full accent-[#00c8ff]"
                      />
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={voice.handsFreeMode}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        voice.setHandsFreeMode(checked);
                        if (checked) voice.setVoiceOutputEnabled(true);
                      }}
                      className="accent-[#ff8c1a]"
                    />
                    <span>Modo manos libres (vuelve a escuchar al terminar)</span>
                  </label>

                  <button
                    type="button"
                    onClick={() =>
                      voice.speak(
                        "Hola sujeto de pruebas. Módulo neuronal de síntesis de voz de Aperture Science en línea.",
                        true
                      )
                    }
                    className="w-full py-1.5 rounded-lg bg-[#171c28] hover:bg-[#222b3d] border border-[#00c8ff]/50 text-cyan-200 font-medium cursor-pointer"
                  >
                    Probar voz ahora
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setPermissionMode((m) => (m === "ask" ? "auto" : "ask"))}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                permissionMode === "ask"
                  ? "bg-amber-950/30 border-amber-600/50 text-amber-300"
                  : "bg-cyan-950/30 border-cyan-600/50 text-cyan-300"
              }`}
              title="Cambia entre pedir aprobación HITL o ejecución autónoma"
            >
              <Shield className="w-3.5 h-3.5" />
              {permissionMode === "ask" ? "HITL" : "Auto"}
            </button>
          </div>
        </header>

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-5">
          {messages.length === 0 && !isStreaming && (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-lg mx-auto">
              <div className="w-16 h-16 rounded-full bg-[#161b26] border-2 border-[#ff8c1a] flex items-center justify-center glados-eye-pulse mb-4">
                <div className="w-6 h-6 rounded-full bg-[#ff8c1a]" />
              </div>
              <h2 className="text-lg font-semibold text-white">
                {projectScope ? projectScope.name : '"Oh. Eres tú. Qué sorpresa."'}
              </h2>
              <p className="text-sm text-slate-400 mt-2">
                {projectScope ? (
                  <>
                    Espacio de trabajo aislado en{" "}
                    <code className="text-cyan-300 text-xs">{projectScope.rootPath}</code>. Haz clic
                    en cualquier archivo del explorador para verlo o citarlo con{" "}
                    <code className="text-amber-300">@ruta</code>.
                  </>
                ) : (
                  <>
                    Soy <span className="text-[#ff8c1a] font-medium">GLaDOS</span>. Puedo trabajar en tu
                    workspace, recordar cosas en tu Vault Obsidian, lanzar subagentes en paralelo o
                    delegar en <code className="text-cyan-300">@coder</code> y{" "}
                    <code className="text-cyan-300">@researcher</code>.
                  </>
                )}
              </p>
              <div className="grid grid-cols-2 gap-2 mt-5 w-full text-left">
                {(projectScope
                  ? [
                      "Analiza la arquitectura y estructura de carpetas de este proyecto",
                      "Revisa git_status y git_diff y dime qué cambios hay pendientes",
                      "Propón o actualiza las reglas del proyecto en GLADOS.md",
                      "Busca posibles mejoras, deuda técnica o bugs en el código principal",
                    ]
                  : [
                      "Inspecciona el workspace actual y dime qué proyecto hay aquí",
                      "Recuerda en mi Vault que prefiero respuestas concisas en español",
                      "Usa @researcher para resumir las notas que hay en el Vault",
                      "Lanza un subagente para listar todos los archivos TypeScript",
                    ]
                ).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => setInput(prompt)}
                    className="p-3 rounded-xl bg-[#11151e] border border-[#252e40] hover:border-[#ff8c1a]/60 text-xs text-slate-300 cursor-pointer transition"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => {
            const attachedCompactions = compactionsByCutoff.get(msg.id) ?? [];
            return (
              <div key={msg.id} className="space-y-4">
                <div
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`group max-w-3xl rounded-2xl px-4 py-3 text-sm ${
                      msg.role === "user"
                        ? "bg-[#1c2436] border border-[#2e3b54] text-slate-100"
                        : "bg-[#11151e] border border-[#252e40] text-slate-200 w-full"
                    }`}
                  >
                    {msg.role === "user" && !isStreaming && !msg.id.startsWith("local-") && (
                      <div className="flex items-center justify-end gap-2.5 mb-1 -mt-0.5">
                        <button
                          type="button"
                          onClick={() => void handleOpenFork(msg)}
                          className="opacity-45 group-hover:opacity-100 text-[10px] text-slate-300 hover:text-[#00c8ff] flex items-center gap-1 cursor-pointer transition"
                          title="Bifurcar conversación en una nueva rama desde este mensaje"
                        >
                          <GitFork className="w-3 h-3" />
                          Fork
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleOpenRewind(msg)}
                          className="opacity-45 group-hover:opacity-100 text-[10px] text-slate-300 hover:text-[#ff8c1a] flex items-center gap-1 cursor-pointer transition"
                          title="Rewind estilo Claude Code hasta este mensaje (deshace respuesta y/o ficheros posteriores)"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Rewind
                        </button>
                      </div>
                    )}

                    {msg.role === "assistant" && (
                      <div className="flex items-center justify-between text-[11px] text-slate-400 mb-2 pb-1.5 border-b border-[#1d2433]">
                        <span className="font-semibold text-[#ff8c1a] uppercase tracking-wider">
                          {msg.agentName ?? "GLaDOS"}
                        </span>
                        <div className="flex items-center gap-2">
                          {msg.model && <span className="font-mono text-slate-500">{msg.model}</span>}
                          {!isStreaming && !msg.id.startsWith("local-") && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleOpenFork(msg)}
                                className="text-slate-400 hover:text-[#00c8ff] cursor-pointer"
                                title="Bifurcar conversación desde aquí (Chat Fork)"
                              >
                                <GitFork className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleOpenRewind(msg)}
                                className="text-slate-400 hover:text-[#ff8c1a] cursor-pointer"
                                title="Rewind estilo Claude Code hasta este punto"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {voice.ttsSupported && (
                            <button
                              type="button"
                              onClick={() => voice.speak(msg.content, true)}
                              className="text-slate-400 hover:text-[#00c8ff] cursor-pointer"
                              title="Leer esta respuesta en voz alta"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {msg.role === "assistant" && msg.blocks && msg.blocks.length > 0 ? (
                      <div className="space-y-3">
                        {msg.blocks.map((block, bIdx) => {
                          if (block.kind === "reasoning") {
                            return <ReasoningBlock key={`r-${bIdx}`} text={block.text} />;
                          }
                          if (block.kind === "text") {
                            return (
                              <RichMarkdown
                                key={`t-${bIdx}`}
                                onOpenInCanvas={(req) => void handleOpenBlockInCanvas(req)}
                              >
                                {block.text}
                              </RichMarkdown>
                            );
                          }
                          if (block.kind === "tool") {
                            const tc = msg.toolCalls?.find((t) => t.toolCallId === block.toolCallId);
                            if (!tc) return null;
                            return (
                              <ToolCallCard
                                key={tc.toolCallId}
                                item={tc}
                                onOpenArtifact={(artifactId) => {
                                  setSelectedArtifactId(artifactId);
                                  setPlanPanelOpen(false);
                                  setWorkflowPanelOpen(false);
                                  setCanvasOpen(true);
                                }}
                                onOpenPlan={() => {
                                  setCanvasOpen(false);
                                  setWorkflowPanelOpen(false);
                                  setPlanPanelOpen(true);
                                }}
                                onOpenWorkflow={(runId) => {
                                  if (runId) setSelectedWorkflowRunId(runId);
                                  setCanvasOpen(false);
                                  setPlanPanelOpen(false);
                                  setWorkflowPanelOpen(true);
                                }}
                                onOpenToolForge={onOpenToolForge}
                              />
                            );
                          }
                          const sub = msg.subagents?.find((s) => s.subagentId === block.subagentId);
                          return sub ? <SubagentBadge key={sub.subagentId} sub={sub} /> : null;
                        })}
                      </div>
                    ) : (
                      <>
                        {msg.reasoning && (
                          <div className="mb-3">
                            <ReasoningBlock text={msg.reasoning} />
                          </div>
                        )}
                        {msg.subagents && msg.subagents.length > 0 && (
                          <div className="space-y-1.5 mb-3">
                            {msg.subagents.map((sub) => (
                              <SubagentBadge key={sub.subagentId} sub={sub} />
                            ))}
                          </div>
                        )}

                        {msg.toolCalls && msg.toolCalls.length > 0 && (
                          <div className="space-y-1.5 mb-3">
                            {msg.toolCalls.map((tc) => (
                              <ToolCallCard
                                key={tc.toolCallId}
                                item={tc}
                                onOpenArtifact={(artifactId) => {
                                  setSelectedArtifactId(artifactId);
                                  setPlanPanelOpen(false);
                                  setWorkflowPanelOpen(false);
                                  setCanvasOpen(true);
                                }}
                                onOpenPlan={() => {
                                  setCanvasOpen(false);
                                  setWorkflowPanelOpen(false);
                                  setPlanPanelOpen(true);
                                }}
                                onOpenWorkflow={(runId) => {
                                  if (runId) setSelectedWorkflowRunId(runId);
                                  setCanvasOpen(false);
                                  setPlanPanelOpen(false);
                                  setWorkflowPanelOpen(true);
                                }}
                                onOpenToolForge={onOpenToolForge}
                              />
                            ))}
                          </div>
                        )}

                        <RichMarkdown
                          onOpenInCanvas={
                            msg.role === "assistant"
                              ? (req) => void handleOpenBlockInCanvas(req)
                              : undefined
                          }
                        >
                          {msg.content}
                        </RichMarkdown>
                      </>
                    )}
                  </div>
                </div>

                {attachedCompactions.map((comp) => {
                  const isOpen = Boolean(expandedCompactions[comp.id]);
                  return (
                    <div
                      key={comp.id}
                      className="rounded-xl border border-cyan-700/50 bg-[#0d1420] overflow-hidden text-xs"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCompactions((prev) => ({ ...prev, [comp.id]: !prev[comp.id] }))
                        }
                        className="w-full px-3.5 py-2 flex items-center justify-between gap-3 hover:bg-[#131d2e] cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isOpen ? (
                            <ChevronDown className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                          )}
                          <Minimize2 className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
                          <span className="font-semibold text-cyan-200 truncate">
                            Historial compactado ({comp.compactedCount} msgs ·{" "}
                            {comp.trigger === "auto"
                              ? "automático"
                              : comp.trigger === "overflow"
                                ? "overflow"
                                : "manual"}
                            )
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-slate-400">
                          <span>
                            ~{formatTokenCompact(comp.tokensBefore)} → ~
                            {formatTokenCompact(comp.tokensAfter)}
                          </span>
                        </div>
                      </button>

                      {isOpen && (
                        <div className="px-4 py-3 border-t border-[#1e2c42] space-y-2.5 bg-[#0a0f18]">
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span className="font-mono truncate">
                              Agente: {comp.modelUsed}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleOpenTranscript(comp.transcriptPath)}
                              className="px-2.5 py-1 rounded-md bg-[#152033] hover:bg-[#1c2b44] border border-cyan-600/50 text-cyan-200 flex items-center gap-1.5 cursor-pointer shrink-0"
                            >
                              <FileArchive className="w-3.5 h-3.5" />
                              Ver transcripción original
                            </button>
                          </div>
                          <RichMarkdown className="text-xs text-slate-200">{comp.summary}</RichMarkdown>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}

          {isStreaming && (
            <div className="flex justify-start">
              <div className="max-w-3xl w-full rounded-2xl px-4 py-3 text-sm bg-[#11151e] border border-[#ff8c1a]/60 text-slate-200 space-y-3">
                <div className="flex items-center justify-between text-[11px] text-slate-400 pb-1.5 border-b border-[#1d2433]">
                  <span className="font-semibold text-[#ff8c1a] uppercase tracking-wider flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {streamAgent}
                    <span className="normal-case font-normal text-cyan-300/90">
                      · {streamStatus}
                    </span>
                  </span>
                  <span className="font-mono text-slate-500">
                    {streamElapsedSec > 0 ? `${streamElapsedSec}s · ` : ""}
                    {streamModel}
                  </span>
                </div>

                {liveBlocks.length > 0 && (
                  <div className="space-y-3">
                    {liveBlocks.map((block, bIdx) => {
                      if (block.kind === "reasoning") {
                        return <ReasoningBlock key={`lr-${bIdx}`} text={block.text} live />;
                      }
                      if (block.kind === "text") {
                        return (
                          <RichMarkdown key={`lt-${bIdx}`} streaming>
                            {block.text}
                          </RichMarkdown>
                        );
                      }
                      if (block.kind === "tool") {
                        const tc = liveTools.find((t) => t.toolCallId === block.toolCallId);
                        if (!tc) return null;
                        return (
                          <ToolCallCard
                            key={tc.toolCallId}
                            item={tc}
                            onOpenArtifact={(artifactId) => {
                              setSelectedArtifactId(artifactId);
                              setPlanPanelOpen(false);
                              setWorkflowPanelOpen(false);
                              setCanvasOpen(true);
                            }}
                            onOpenPlan={() => {
                              setCanvasOpen(false);
                              setWorkflowPanelOpen(false);
                              setPlanPanelOpen(true);
                            }}
                            onOpenWorkflow={(runId) => {
                              if (runId) setSelectedWorkflowRunId(runId);
                              setCanvasOpen(false);
                              setPlanPanelOpen(false);
                              setWorkflowPanelOpen(true);
                            }}
                            onOpenToolForge={onOpenToolForge}
                          />
                        );
                      }
                      const sub = liveSubagents.find((s) => s.subagentId === block.subagentId);
                      return sub ? <SubagentBadge key={sub.subagentId} sub={sub} /> : null;
                    })}
                  </div>
                )}

                {/* Always show live activity indicator at the bottom of the streaming card */}
                <div className="flex items-center gap-2 text-xs text-cyan-300/90 pt-1">
                  <span className="w-2 h-2 rounded-full bg-[#00c8ff] animate-pulse shrink-0" />
                  <span>{streamStatus}</span>
                  {streamElapsedSec > 0 && (
                    <span className="text-[11px] font-mono text-slate-500">
                      ({streamElapsedSec}s)
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Phase 24: Inline Interactive Multi-Page Question / Form Card (`ask_user`) */}
          {pendingQuestion && (
            <div className="flex justify-start">
              <InteractiveQuestionCard
                key={pendingQuestion.requestId}
                form={pendingQuestion}
                onSubmit={handleQuestionResponse}
              />
            </div>
          )}

          {pendingUndo && (
            <div className="max-w-3xl p-3.5 rounded-xl bg-amber-950/40 border border-[#ff8c1a]/70 text-amber-100 text-xs flex flex-wrap items-center justify-between gap-3 shadow-lg">
              <div className="flex items-center gap-2.5 min-w-0">
                <Undo2 className="w-4 h-4 text-[#ff8c1a] shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium text-amber-100">
                    {rewindNotice ??
                      `Rewind aplicado (${pendingUndo.removedMessages} mensaje(s)${
                        pendingUndo.affectedFiles > 0
                          ? ` · ${pendingUndo.affectedFiles} fichero(s)`
                          : ""
                      }).`}
                  </div>
                  <div className="text-[11px] text-amber-200/75 flex items-center gap-1.5 mt-0.5">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>
                      Puedes deshacerlo durante{" "}
                      <span className="font-mono text-amber-200 font-semibold">
                        {formatCountdown(undoRemainingSec)}
                      </span>{" "}
                      (antes de enviar un nuevo mensaje).
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={undoingRewind || isStreaming}
                  onClick={() => void handleUndoRewind()}
                  className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {undoingRewind ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Undo2 className="w-3.5 h-3.5" />
                  )}
                  Deshacer Rewind
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingUndo(null);
                    setRewindNotice(null);
                  }}
                  title="Descartar aviso"
                  className="p-1 text-amber-300/70 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {rewindNotice && !pendingUndo && (
            <div className="max-w-3xl p-3.5 rounded-xl bg-cyan-950/40 border border-cyan-700/60 text-cyan-200 text-xs flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                {rewindNotice}
              </span>
              <button
                type="button"
                onClick={() => setRewindNotice(null)}
                className="text-cyan-300 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {streamError && (
            <div className="max-w-3xl p-3.5 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
              <strong>Error:</strong> {streamError}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Claude Code-style Chat Fork Modal */}
        {forkModal && (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => !forking && setForkModal(null)}
          >
            <div
              className="w-full max-w-xl rounded-2xl bg-[#11151e] border border-[#00c8ff]/70 shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 bg-[#0d1722] border-b border-[#00c8ff]/30 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <GitFork className="w-5 h-5 text-[#00c8ff] shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-white">
                      Bifurcar conversación desde aquí (Fork)
                    </h3>
                    <p className="text-[11px] text-cyan-200/80 truncate">
                      {forkModal.targetMessage.role === "user" ? "Mensaje tuyo" : "Respuesta de GLaDOS"}:{" "}
                      {forkModal.targetMessage.content.replace(/\s+/g, " ").slice(0, 95)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={forking}
                  onClick={() => setForkModal(null)}
                  className="p-1.5 rounded-lg bg-[#1c2230] text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs">
                <div className="space-y-1.5">
                  <label className="block text-[11px] text-slate-400">
                    Nombre de la nueva rama
                  </label>
                  <input
                    type="text"
                    value={forkModal.title}
                    onChange={(e) =>
                      setForkModal((prev) => (prev ? { ...prev, title: e.target.value } : null))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                  />
                </div>

                {forkModal.preview.filesAffected.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-400">
                      Ficheros modificados después de este punto ({forkModal.preview.filesAffected.length}):
                    </div>
                    <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                      {forkModal.preview.filesAffected.map((f) => (
                        <div
                          key={f.filePath}
                          className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-[#090b10] border border-[#1f2839] font-mono text-[11px]"
                        >
                          <span className="truncate text-slate-200">{f.filePath}</span>
                          <span className="text-[10px] text-amber-300 shrink-0">
                            {f.action === "delete" ? "creado después" : "editado después"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    La conversación original se conservará intacta. El nuevo hilo heredará el historial y los artifacts hasta este punto.
                  </p>
                )}

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    disabled={forking}
                    onClick={() =>
                      setForkModal((prev) =>
                        prev ? { ...prev, selectedFileMode: "keep_files" } : null
                      )
                    }
                    className={`w-full p-3 rounded-xl border text-left transition cursor-pointer disabled:opacity-50 ${
                      forkModal.selectedFileMode === "keep_files"
                        ? "bg-[#00c8ff]/15 border-[#00c8ff] shadow-[0_0_16px_rgba(0,200,255,0.12)]"
                        : "bg-[#151b27] hover:bg-[#1a2232] border-[#2c3850]"
                    }`}
                  >
                    <div className="font-semibold text-cyan-200 flex items-center justify-between gap-2">
                      <span>1. Bifurcar manteniendo los ficheros actuales</span>
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          forkModal.selectedFileMode === "keep_files"
                            ? "border-[#00c8ff]"
                            : "border-slate-500"
                        }`}
                      >
                        {forkModal.selectedFileMode === "keep_files" && (
                          <span className="w-2 h-2 rounded-full bg-[#00c8ff]" />
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Crea una rama paralela de chat sin tocar los archivos que ya tienes en disco.
                    </p>
                  </button>

                  <button
                    type="button"
                    disabled={forking || forkModal.preview.filesAffected.length === 0}
                    onClick={() =>
                      setForkModal((prev) =>
                        prev ? { ...prev, selectedFileMode: "restore_files" } : null
                      )
                    }
                    className={`w-full p-3 rounded-xl border text-left transition cursor-pointer disabled:opacity-40 ${
                      forkModal.selectedFileMode === "restore_files"
                        ? "bg-amber-950/40 border-[#ff8c1a] shadow-[0_0_16px_rgba(255,140,26,0.12)]"
                        : "bg-[#151b27] hover:bg-[#1a2232] border-[#2c3850]"
                    }`}
                  >
                    <div className="font-semibold text-amber-200 flex items-center justify-between gap-2">
                      <span>2. Bifurcar y restaurar ficheros al checkpoint de este punto</span>
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          forkModal.selectedFileMode === "restore_files"
                            ? "border-[#ff8c1a]"
                            : "border-slate-500"
                        }`}
                      >
                        {forkModal.selectedFileMode === "restore_files" && (
                          <span className="w-2 h-2 rounded-full bg-[#ff8c1a]" />
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Devuelve los ficheros en disco al estado exacto de este mensaje antes de explorar el nuevo enfoque.
                    </p>
                  </button>
                </div>
              </div>

              <div className="px-5 py-3.5 bg-[#0e121a] border-t border-[#252e40] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={forking}
                  onClick={() => setForkModal(null)}
                  className="px-3.5 py-2 rounded-lg bg-[#171c28] hover:bg-[#222b3e] text-xs text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={forking}
                  onClick={() => void handleConfirmFork(forkModal.selectedFileMode)}
                  className="px-4 py-2 rounded-lg bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {forking ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <GitFork className="w-3.5 h-3.5" />
                  )}
                  Crear Fork
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Claude Code-style 3-Mode Rewind Modal */}
        {rewindModal && (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => !rewinding && setRewindModal(null)}
          >
            <div
              className="w-full max-w-xl rounded-2xl bg-[#11151e] border border-[#ff8c1a]/70 shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 bg-[#171310] border-b border-[#ff8c1a]/30 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <RotateCcw className="w-5 h-5 text-[#ff8c1a] shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-white">
                      Rewind hasta este punto
                    </h3>
                    <p className="text-[11px] text-amber-200/80 truncate">
                      {rewindModal.targetMessage.role === "user" ? "Mensaje tuyo" : "Respuesta de GLaDOS"}:{" "}
                      {rewindModal.targetMessage.content.replace(/\s+/g, " ").slice(0, 95)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={rewinding}
                  onClick={() => setRewindModal(null)}
                  className="p-1.5 rounded-lg bg-[#1c2230] text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="p-3 rounded-xl bg-[#0b0e15] border border-[#252e40]">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">
                      Mensajes posteriores
                    </div>
                    <div className="text-base font-semibold text-white mt-0.5">
                      {rewindModal.preview.messagesToRemove}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0b0e15] border border-[#252e40]">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">
                      Ficheros modificados
                    </div>
                    <div className="text-base font-semibold text-[#00c8ff] mt-0.5">
                      {rewindModal.preview.filesAffected.length}
                    </div>
                  </div>
                </div>

                {rewindModal.preview.filesAffected.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-400 font-medium">
                      Checkpoints de disco afectados:
                    </div>
                    <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                      {rewindModal.preview.filesAffected.map((f) => (
                        <div
                          key={f.filePath}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#1f2839] font-mono text-[11px]"
                        >
                          <span className="truncate text-slate-200">{f.filePath}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                              f.action === "delete"
                                ? "bg-red-950/60 text-red-300 border border-red-700/60"
                                : "bg-cyan-950/60 text-cyan-200 border border-cyan-700/60"
                            }`}
                          >
                            {f.action === "delete" ? "Eliminar nuevo" : "Restaurar"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    No hay ficheros modificados por <code className="text-slate-300">fs_write</code> / <code className="text-slate-300">fs_edit</code> después de este punto.
                  </p>
                )}

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    disabled={rewinding}
                    onClick={() =>
                      setRewindModal((prev) =>
                        prev ? { ...prev, selectedMode: "conversation_and_files" } : null
                      )
                    }
                    className={`w-full p-3 rounded-xl border text-left transition cursor-pointer disabled:opacity-50 ${
                      rewindModal.selectedMode === "conversation_and_files"
                        ? "bg-[#ff8c1a]/15 border-[#ff8c1a] shadow-[0_0_16px_rgba(255,140,26,0.12)]"
                        : "bg-[#151b27] hover:bg-[#1c2434] border-[#2c3850]"
                    }`}
                  >
                    <div className="font-semibold text-amber-200 flex items-center justify-between gap-2">
                      <span>1. Conversación y ficheros</span>
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          rewindModal.selectedMode === "conversation_and_files"
                            ? "border-[#ff8c1a]"
                            : "border-slate-500"
                        }`}
                      >
                        {rewindModal.selectedMode === "conversation_and_files" && (
                          <span className="w-2 h-2 rounded-full bg-[#ff8c1a]" />
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Recorta el chat hasta este mensaje y devuelve los ficheros en disco al estado exacto de ese checkpoint.
                    </p>
                  </button>

                  <button
                    type="button"
                    disabled={rewinding}
                    onClick={() =>
                      setRewindModal((prev) =>
                        prev ? { ...prev, selectedMode: "conversation_only" } : null
                      )
                    }
                    className={`w-full p-3 rounded-xl border text-left transition cursor-pointer disabled:opacity-50 ${
                      rewindModal.selectedMode === "conversation_only"
                        ? "bg-[#1d273b] border-slate-300 shadow-[0_0_16px_rgba(148,163,184,0.12)]"
                        : "bg-[#151b27] hover:bg-[#1c2434] border-[#2c3850]"
                    }`}
                  >
                    <div className="font-semibold text-slate-100 flex items-center justify-between gap-2">
                      <span>2. Solo conversación (mantener ficheros)</span>
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          rewindModal.selectedMode === "conversation_only"
                            ? "border-white"
                            : "border-slate-500"
                        }`}
                      >
                        {rewindModal.selectedMode === "conversation_only" && (
                          <span className="w-2 h-2 rounded-full bg-white" />
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Limpia el historial posterior para reintentar otro enfoque sin tocar los cambios que ya están en disco.
                    </p>
                  </button>

                  <button
                    type="button"
                    disabled={rewinding || rewindModal.preview.filesAffected.length === 0}
                    onClick={() =>
                      setRewindModal((prev) =>
                        prev ? { ...prev, selectedMode: "files_only" } : null
                      )
                    }
                    className={`w-full p-3 rounded-xl border text-left transition cursor-pointer disabled:opacity-40 ${
                      rewindModal.selectedMode === "files_only"
                        ? "bg-cyan-950/40 border-[#00c8ff] shadow-[0_0_16px_rgba(0,200,255,0.12)]"
                        : "bg-[#151b27] hover:bg-[#1c2434] border-[#2c3850]"
                    }`}
                  >
                    <div className="font-semibold text-cyan-200 flex items-center justify-between gap-2">
                      <span>3. Solo ficheros (mantener conversación)</span>
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          rewindModal.selectedMode === "files_only"
                            ? "border-[#00c8ff]"
                            : "border-slate-500"
                        }`}
                      >
                        {rewindModal.selectedMode === "files_only" && (
                          <span className="w-2 h-2 rounded-full bg-[#00c8ff]" />
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Deshace los cambios en disco hasta este punto conservando toda la conversación como referencia.
                    </p>
                  </button>
                </div>
              </div>

              <div className="px-5 py-3.5 bg-[#0e121a] border-t border-[#252e40] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <Undo2 className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                  Tendrás 15 min para deshacer el Rewind si cambias de opinión.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={rewinding}
                    onClick={() => setRewindModal(null)}
                    className="px-3.5 py-2 rounded-lg bg-[#171c28] hover:bg-[#222b3e] text-xs text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={rewinding}
                    onClick={() => void handleConfirmRewind(rewindModal.selectedMode)}
                    className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {rewinding ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="w-3.5 h-3.5" />
                    )}
                    Confirmar Rewind
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Archived Transcript Modal */}
        {transcriptModal && (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-6"
            onClick={() => setTranscriptModal(null)}
          >
            <div
              className="w-full max-w-4xl max-h-[82vh] rounded-2xl bg-[#0e121a] border border-[#2a354b] shadow-2xl flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-[#252e40] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    <FileArchive className="w-4 h-4 text-[#00c8ff]" />
                    Transcripción completa archivada
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">
                    {transcriptModal.filePath} ({transcriptModal.totalLines} líneas)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTranscriptModal(null)}
                  className="p-1.5 rounded-lg bg-[#171c28] text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <pre className="flex-1 overflow-auto p-4 text-[11px] font-mono text-slate-300 whitespace-pre-wrap leading-relaxed">
                {transcriptModal.content}
              </pre>
            </div>
          </div>
        )}

        {/* Input Composer (supports drag-and-drop & Ctrl+V image/PDF attachments) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (e.dataTransfer.files?.length) {
              void addFilesAsAttachments(e.dataTransfer.files);
            }
          }}
          className={`p-4 border-t bg-[#0e121a] space-y-2 transition ${
            isDragOver ? "border-[#00c8ff] bg-cyan-950/20" : "border-[#252e40]"
          }`}
        >
          {/* Phase 21: Workflows / UltraCode Active Strip */}
          {workflowsEnabled && (
            <div className="max-w-4xl mx-auto px-3 py-1.5 rounded-xl bg-cyan-950/40 border border-[#00c8ff]/50 text-[11px] text-cyan-100 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <Workflow className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
                <span className="truncate">
                  <strong>Workflows / UltraCode activo</strong> — GLaDOS puede lanzar scripts sandboxed con subagentes en paralelo (independiente del nivel de esfuerzo).
                </span>
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setCanvasOpen(false);
                    setPlanPanelOpen(false);
                    setWorkflowPanelOpen(true);
                  }}
                  className="text-[10px] px-2 py-0.5 rounded bg-cyan-900/60 hover:bg-cyan-800/70 text-cyan-100 cursor-pointer"
                >
                  Panel
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleWorkflowsMode()}
                  className="text-[10px] px-2 py-0.5 rounded bg-[#162030] hover:bg-[#1e2c42] text-slate-300 hover:text-white cursor-pointer"
                >
                  Salir
                </button>
              </div>
            </div>
          )}

          {/* Phase 18: Plan Mode Read-Only Banner + Live Checklist Progress Strip */}
          {(planMode || (activePlan && activePlan.steps.length > 0)) && (
            <div className="max-w-4xl mx-auto space-y-1.5">
              {planMode && (
                <div className="px-3 py-1.5 rounded-xl bg-violet-950/45 border border-violet-500/50 text-[11px] text-violet-200 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 min-w-0">
                    <ClipboardList className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                    <span className="truncate">
                      <strong>Modo Plan activo (solo lectura)</strong> — GLaDOS explorará y diseñará el plan sin modificar ficheros hasta que lo apruebes.
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleTogglePlanMode()}
                    className="text-[10px] px-2 py-0.5 rounded bg-violet-900/60 hover:bg-violet-800/70 text-violet-100 shrink-0 cursor-pointer"
                  >
                    Salir
                  </button>
                </div>
              )}

              {activePlan && activePlan.steps.length > 0 && (
                <div className="rounded-xl bg-[#111521] border border-[#252e45] overflow-hidden text-xs">
                  <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setChecklistBarExpanded((v) => !v)}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {checklistBarExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="font-medium text-slate-200 truncate">
                        {activePlan.title}
                      </span>
                      <span className="font-mono text-[10px] text-violet-300 shrink-0">
                        {activePlan.steps.filter((s) => s.status === "done").length}/
                        {activePlan.steps.length}
                      </span>
                      {(() => {
                        const inProg = activePlan.steps.find((s) => s.status === "in_progress");
                        return inProg ? (
                          <span className="text-[11px] text-amber-300 truncate hidden sm:inline">
                            · En curso: {inProg.title}
                          </span>
                        ) : null;
                      })()}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCanvasOpen(false);
                        setPlanPanelOpen(true);
                      }}
                      className="text-[10px] px-2 py-0.5 rounded bg-[#182134] hover:bg-violet-950/70 border border-violet-600/40 text-violet-200 shrink-0 cursor-pointer"
                    >
                      Ver plan
                    </button>
                  </div>
                  {checklistBarExpanded && (
                    <div className="px-3 pb-2.5 pt-1 border-t border-[#1c2438] space-y-1 max-h-40 overflow-y-auto">
                      {activePlan.steps.map((step, i) => (
                        <div key={step.id} className="flex items-center gap-2 text-[11px]">
                          {step.status === "done" ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          ) : step.status === "in_progress" ? (
                            <Loader2 className="w-3.5 h-3.5 text-[#ff8c1a] animate-spin shrink-0" />
                          ) : (
                            <Circle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          )}
                          <span
                            className={`truncate ${
                              step.status === "done"
                                ? "text-slate-400 line-through"
                                : step.status === "in_progress"
                                  ? "text-amber-200 font-medium"
                                  : "text-slate-300"
                            }`}
                          >
                            {i + 1}. {step.title}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {(voice.listening || voice.transcribing || voice.voiceError || killNotice || desktopMode !== "off") && (
            <div className="max-w-4xl mx-auto flex items-center justify-between text-[11px] px-1">
              <div className="flex items-center gap-3">
                {(voice.listening || voice.transcribing) && (
                  <span className="text-[#ff8c1a] flex items-center gap-1.5 font-medium">
                    <span className="w-2 h-2 rounded-full bg-[#ff8c1a] animate-ping" />
                    {voice.transcribing
                      ? voice.interimTranscript || "Transcribiendo con Whisper local…"
                      : `Escuchando: ${voice.interimTranscript || "habla ahora…"}`}
                  </span>
                )}
                {voice.voiceError && <span className="text-red-400">{voice.voiceError}</span>}
                {killNotice && (
                  <span className="text-red-300 font-semibold">
                    KILL SWITCH ACTIVADO (Esc x2) — acciones detenidas
                  </span>
                )}
              </div>
              {desktopMode !== "off" && (
                <span className="text-cyan-300/80">
                  Escritorio activo ({desktopMode}) · Pulsa <kbd className="px-1 rounded bg-[#1a2232]">Esc</kbd> dos veces para parada de emergencia
                </span>
              )}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="max-w-4xl mx-auto flex flex-wrap gap-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#151a25] border border-[#2c364d] text-xs text-slate-200"
                >
                  {att.kind === "image" && att.dataBase64 ? (
                    <img
                      src={`data:${att.mimeType};base64,${att.dataBase64}`}
                      alt={att.name}
                      className="w-6 h-6 rounded object-cover"
                    />
                  ) : att.kind === "image" ? (
                    <ImageIcon className="w-3.5 h-3.5 text-[#00c8ff]" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-[#ff8c1a]" />
                  )}
                  <span className="max-w-44 truncate font-mono text-[11px]">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    className="text-slate-400 hover:text-red-300 cursor-pointer"
                    title="Quitar adjunto"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.pdf,.docx,.xlsx,.xls,.ods,.pptx,.epub,.html,.htm,.txt,.md,.json,.csv,.tsv,.ts,.tsx,.js,.py,.log,.mp3,.wav,.ogg,.opus,.m4a,.mp4,.webm,.mov"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void addFilesAsAttachments(e.target.files);
                e.target.value = "";
              }
            }}
          />

          {slashSuggestions.length > 0 && !isStreaming && (
            <div className="max-w-4xl mx-auto rounded-xl bg-[#111622] border border-[#2a364d] shadow-2xl overflow-hidden">
              <div className="px-3 py-1.5 border-b border-[#1f293b] text-[10px] text-slate-400 flex items-center justify-between">
                <span>Comandos y Skills disponibles (clic o Tab para insertar)</span>
                <span className="font-mono text-slate-500">{slashSuggestions.length}</span>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-[#1a2232]">
                {slashSuggestions.map((item) => (
                  <button
                    key={`${item.kind}-${item.name}`}
                    type="button"
                    onClick={() => setInput(`/${item.name} `)}
                    className="w-full px-3 py-2 text-left hover:bg-[#192235] flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-xs text-[#00c8ff] font-semibold">
                        /{item.name}
                      </span>
                      {item.hint && (
                        <span className="font-mono text-[11px] text-slate-500 ml-1.5">
                          {item.hint}
                        </span>
                      )}
                      <div className="text-[11px] text-slate-400 truncate">{item.desc}</div>
                    </div>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded font-mono shrink-0 ${
                        item.kind === "command"
                          ? "bg-amber-950/60 text-amber-200"
                          : item.kind === "skill"
                            ? "bg-purple-950/60 text-purple-200"
                            : "bg-cyan-950/60 text-cyan-200"
                      }`}
                    >
                      {item.kind === "command"
                        ? "comando"
                        : item.kind === "skill"
                          ? "skill"
                          : "nativo"}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="max-w-4xl mx-auto flex items-end gap-2">
            <button
              type="button"
              disabled={!voice.sttSupported || voice.transcribing || isStreaming || !wsConnected}
              onClick={voice.toggleListening}
              title={
                voice.sttSupported
                  ? voice.transcribing
                    ? "Transcribiendo con Whisper local…"
                    : voice.listening
                      ? "Detener micrófono"
                      : "Hablar con GLaDOS (Voz)"
                  : "Tu navegador no soporta reconocimiento de voz"
              }
              className={`h-11 w-11 shrink-0 rounded-xl border flex items-center justify-center transition disabled:opacity-40 cursor-pointer ${
                voice.transcribing
                  ? "bg-amber-500/20 border-[#ff8c1a] text-[#ff8c1a]"
                  : voice.listening
                    ? "bg-[#ff8c1a] border-[#ff8c1a] text-[#0b0d11] glados-eye-pulse"
                    : "bg-[#151a25] border-[#252e40] hover:border-[#00c8ff] text-slate-200"
              }`}
            >
              {voice.transcribing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : voice.listening ? (
                <MicOff className="w-4 h-4" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              disabled={uploadingAttachment || isStreaming || !wsConnected}
              onClick={() => fileInputRef.current?.click()}
              title="Adjuntar imagen, PDF o texto (o arrastra / pega con Ctrl+V)"
              className="h-11 w-11 shrink-0 rounded-xl border bg-[#151a25] border-[#252e40] hover:border-[#ff8c1a] text-slate-200 flex items-center justify-center transition disabled:opacity-40 cursor-pointer"
            >
              {uploadingAttachment ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#00c8ff]" />
              ) : (
                <Paperclip className="w-4 h-4" />
              )}
            </button>

            <textarea
              rows={2}
              value={voice.listening && voice.interimTranscript ? voice.interimTranscript : input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                const files: File[] = [];
                for (const item of Array.from(e.clipboardData?.items ?? [])) {
                  if (item.kind === "file") {
                    const f = item.getAsFile();
                    if (f) files.push(f);
                  }
                }
                if (files.length > 0) {
                  e.preventDefault();
                  void addFilesAsAttachments(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Tab" && slashSuggestions.length > 0) {
                  e.preventDefault();
                  setInput(`/${slashSuggestions[0]!.name} `);
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                wsConnected
                  ? "Escribe, pega captura (Ctrl+V), arrastra PDF/Office/Audio/Vídeo/imagen o pulsa el micro…"
                  : "Reconectando con el daemon GLaDOS…"
              }
              className="flex-1 resize-none rounded-xl bg-[#151a25] border border-[#252e40] focus:border-[#ff8c1a] px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={handleAbort}
                className="h-11 px-4 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-4 h-4" />
                Detener
              </button>
            ) : (
              <button
                type="button"
                disabled={(!input.trim() && attachments.length === 0) || !wsConnected}
                onClick={handleSend}
                className="h-11 px-4 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-sm font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                Enviar
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live Workflows / UltraCode Side Panel (Phase 21) with shared drag-resize splitter */}
      {workflowPanelOpen && !planPanelOpen && !canvasOpen && (
        <>
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizingCanvas(true);
            }}
            title="Arrastra para redimensionar el panel de Workflows"
            className={`w-1.5 shrink-0 cursor-col-resize relative group transition-colors ${
              isResizingCanvas
                ? "bg-[#00c8ff]"
                : "bg-[#252e40] hover:bg-[#00c8ff]"
            }`}
          >
            <div className="absolute inset-y-0 -left-1 -right-1" />
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-10 rounded-full bg-slate-400/50 group-hover:bg-white transition-colors" />
          </div>
          <WorkflowsPanel
            runs={workflowRuns}
            selectedRunId={selectedWorkflowRunId}
            onSelectRun={(id) => setSelectedWorkflowRunId(id)}
            onRefreshRuns={refreshSessionWorkflowRuns}
            onClose={() => setWorkflowPanelOpen(false)}
            projectId={activeProject?.id ?? null}
            onLaunchTemplate={handleLaunchWorkflowTemplate}
            widthPx={canvasWidthPx}
          />
        </>
      )}

      {/* Interactive Plan Review Side Panel (Phase 18) with shared drag-resize splitter */}
      {planPanelOpen && activePlan && (
        <>
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizingCanvas(true);
            }}
            title="Arrastra para redimensionar el panel del Plan"
            className={`w-1.5 shrink-0 cursor-col-resize relative group transition-colors ${
              isResizingCanvas
                ? "bg-violet-400"
                : "bg-[#252e40] hover:bg-violet-400"
            }`}
          >
            <div className="absolute inset-y-0 -left-1 -right-1" />
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-10 rounded-full bg-slate-400/50 group-hover:bg-white transition-colors" />
          </div>
          <PlanCanvas
            plan={activePlan}
            versions={planVersions}
            planMode={planMode}
            isStreaming={isStreaming}
            widthPx={canvasWidthPx}
            onClose={() => setPlanPanelOpen(false)}
            onPlanChange={(updated, versions) => {
              setActivePlan(updated);
              if (versions) setPlanVersions(versions);
            }}
            onSubmitCommentsForRefinement={(promptText) => {
              dispatchMessage(promptText, true);
            }}
            onApproveAndExecute={handleApproveAndExecutePlan}
          />
        </>
      )}

      {/* Live Canvas Side Panel (Phase 13) with interactive drag-resize splitter */}
      {canvasOpen && !planPanelOpen && (
        <>
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizingCanvas(true);
            }}
            title="Arrastra para redimensionar el Live Canvas"
            className={`w-1.5 shrink-0 cursor-col-resize relative group transition-colors ${
              isResizingCanvas
                ? "bg-[#ff8c1a]"
                : "bg-[#252e40] hover:bg-[#00c8ff]"
            }`}
          >
            <div className="absolute inset-y-0 -left-1 -right-1" />
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-10 rounded-full bg-slate-400/50 group-hover:bg-white transition-colors" />
          </div>
          <ArtifactCanvas
            sessionId={activeSessionId}
            artifacts={artifacts}
            selectedArtifactId={selectedArtifactId}
            onSelectArtifact={(id) => setSelectedArtifactId(id)}
            onClose={() => setCanvasOpen(false)}
            onCreated={(created) => {
              setArtifacts((prev) => [
                created,
                ...prev.filter((a) => a.id !== created.id),
              ]);
              setSelectedArtifactId(created.id);
            }}
            onUpdated={(updated) => {
              setArtifacts((prev) => [
                updated,
                ...prev.filter((a) => a.id !== updated.id),
              ]);
              setSelectedArtifactId(updated.id);
            }}
            onDeleted={(deletedId) => {
              setArtifacts((prev) => {
                const remaining = prev.filter((a) => a.id !== deletedId);
                if (remaining.length === 0) {
                  setSelectedArtifactId(null);
                } else if (selectedArtifactId === deletedId) {
                  setSelectedArtifactId(remaining[0]!.id);
                }
                return remaining;
              });
            }}
            activeProject={activeProject}
            widthPx={canvasWidthPx}
            isResizing={isResizingCanvas}
          />
        </>
      )}

      {/* HITL Approval Modal */}
      {pendingHitl && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[#11151e] border border-[#ff8c1a] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#1a1410] border-b border-[#ff8c1a]/40 flex items-center gap-3">
              <ShieldAlert className="w-5 h-5 text-[#ff8c1a] shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Aprobación requerida ({pendingHitl.toolName})
                </h3>
                <p className="text-xs text-amber-200/80">{pendingHitl.summary}</p>
              </div>
            </div>
            <div className="p-5">
              <pre className="p-3 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-slate-300 overflow-x-auto max-h-60 whitespace-pre-wrap break-all">
                {JSON.stringify(pendingHitl.args, null, 2)}
              </pre>
            </div>
            <div className="px-5 py-3.5 bg-[#0e121a] border-t border-[#252e40] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleHitlDecision("deny")}
                className="px-3.5 py-2 rounded-lg bg-[#1a202e] hover:bg-red-950/60 border border-[#2c3548] hover:border-red-500 text-xs font-medium text-slate-200 cursor-pointer"
              >
                Rechazar
              </button>
              <button
                type="button"
                onClick={() => handleHitlDecision("allow_session")}
                className="px-3.5 py-2 rounded-lg bg-cyan-950/50 hover:bg-cyan-900/60 border border-cyan-600/60 text-xs font-medium text-cyan-200 cursor-pointer"
              >
                {pendingHitl.toolName.startsWith("desktop_")
                  ? "Permitir escritorio esta sesión"
                  : `Permitir ${pendingHitl.toolName} esta sesión`}
              </button>
              <button
                type="button"
                onClick={() => handleHitlDecision("allow")}
                className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-xs font-semibold text-[#0b0d11] cursor-pointer"
              >
                Permitir una vez
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

