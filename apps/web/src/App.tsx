import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  BookOpen,
  Bot,
  CalendarClock,
  Cpu,
  FolderKanban,
  Hammer,
  Layers,
  Loader2,
  MessageSquare,
  Plug,
  Radio,
  Search,
  Settings,
  Sparkles,
  Volume2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type {
  AgentDefinition,
  GladosConfig,
  ProjectDefinition,
  PublicProviderStatus,
  ServerWsMessage,
  ToolDescriptor,
} from "@glados/shared";
import { api, getWsUrl } from "./api.js";
import {
  applyRemoteVoicePrefs,
  speakTextWithSavedPrefs,
  syncVoicePrefsWithDaemon,
} from "./hooks/useVoice.js";
import { SetupWizard } from "./pages/SetupWizard.js";
import { ChatView } from "./pages/ChatView.js";
import { ProjectsView } from "./pages/ProjectsView.js";
import { VaultView } from "./pages/VaultView.js";
import { AgentsView } from "./pages/AgentsView.js";
import { SkillsView } from "./pages/SkillsView.js";
import { McpView } from "./pages/McpView.js";
import { CronView } from "./pages/CronView.js";
import { ChannelsView } from "./pages/ChannelsView.js";
import { ModelsView } from "./pages/ModelsView.js";
import { SettingsView } from "./pages/SettingsView.js";
import { OverlayView } from "./pages/OverlayView.js";
import { ToolForgePanel } from "./components/ToolForgePanel.js";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette.js";
import {
  isOverlayLocation,
  readCurrentRoute,
  syncBrowserUrl,
  type GladosRoute,
  type NavTab,
  type ProjectExplorerTab,
  type SettingsSection,
  type SkillsSection,
  type VaultViewMode,
} from "./router.js";

interface ProactiveToast {
  runId: string;
  jobName: string;
  status: "ok" | "error";
  summary: string;
  createdAt: string;
}

export function App() {
  const [initialRoute] = useState<GladosRoute>(() => readCurrentRoute());
  const [tab, setTab] = useState<NavTab>(initialRoute.tab);
  const [config, setConfig] = useState<GladosConfig | null>(null);
  const [providers, setProviders] = useState<PublicProviderStatus[]>([]);
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [projects, setProjects] = useState<ProjectDefinition[]>([]);
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [overlayAvailable, setOverlayAvailable] = useState(false);
  const [overlayRunning, setOverlayRunning] = useState(false);
  const [overlayBusy, setOverlayBusy] = useState(false);
  const [proactiveToasts, setProactiveToasts] = useState<ProactiveToast[]>([]);
  const [unreadCronCount, setUnreadCronCount] = useState(0);
  const [pendingForgeDrafts, setPendingForgeDrafts] = useState(0);
  const [forgeToolRequest, setForgeToolRequest] = useState<{
    toolName?: string;
    nonce: number;
  } | null>(() =>
    initialRoute.tab === "forge" && initialRoute.forgeToolName
      ? { toolName: initialRoute.forgeToolName, nonce: 1 }
      : null
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [chatSelectRequest, setChatSelectRequest] = useState<{ id: string; nonce: number } | null>(
    () =>
      initialRoute.tab === "chat" && initialRoute.sessionId
        ? { id: initialRoute.sessionId, nonce: 1 }
        : null
  );
  const [newChatNonce, setNewChatNonce] = useState(0);
  const [openProjectRequest, setOpenProjectRequest] = useState<{
    id: string | null;
    sessionId?: string;
    tab?: ProjectExplorerTab;
    nonce: number;
  } | null>(() =>
    initialRoute.tab === "projects" && initialRoute.projectId
      ? {
          id: initialRoute.projectId,
          sessionId: initialRoute.sessionId,
          tab: initialRoute.projectTab,
          nonce: 1,
        }
      : null
  );
  const [vaultNoteRequest, setVaultNoteRequest] = useState<{ path: string; nonce: number } | null>(
    () =>
      initialRoute.tab === "vault" && initialRoute.notePath
        ? { path: initialRoute.notePath, nonce: 1 }
        : null
  );
  const [vaultModeRequest, setVaultModeRequest] = useState<{
    mode: VaultViewMode;
    nonce: number;
  } | null>(() =>
    initialRoute.tab === "vault" && initialRoute.vaultMode
      ? { mode: initialRoute.vaultMode, nonce: 1 }
      : null
  );
  const [vaultConsolidateNonce, setVaultConsolidateNonce] = useState(0);
  const [agentSelectRequest, setAgentSelectRequest] = useState<{
    name: string;
    nonce: number;
  } | null>(() =>
    initialRoute.tab === "agents" && initialRoute.agentName
      ? { name: initialRoute.agentName, nonce: 1 }
      : null
  );
  const [settingsSectionRequest, setSettingsSectionRequest] = useState<{
    section: SettingsSection;
    nonce: number;
  } | null>(() =>
    initialRoute.tab === "settings" && initialRoute.settingsSection
      ? { section: initialRoute.settingsSection, nonce: 1 }
      : null
  );
  const [skillsSectionRequest, setSkillsSectionRequest] = useState<{
    section: SkillsSection;
    toolName?: string;
    nonce: number;
  } | null>(() =>
    initialRoute.tab === "skills" && initialRoute.skillsSection
      ? {
          section: initialRoute.skillsSection,
          toolName: initialRoute.forgeToolName,
          nonce: 1,
        }
      : null
  );

  const tabRef = useRef<NavTab>(tab);
  tabRef.current = tab;
  const applyingPopstateRef = useRef(false);
  const rememberedRouteRef = useRef<{
    chatSessionId?: string;
    projectId?: string | null;
    projectSessionId?: string;
    projectTab?: ProjectExplorerTab;
    vaultNote?: string;
    vaultMode?: VaultViewMode;
    agentName?: string;
    settingsSection?: SettingsSection;
    skillsSection?: SkillsSection;
    forgeToolName?: string;
  }>({
    chatSessionId: initialRoute.tab === "chat" ? initialRoute.sessionId : undefined,
    projectId: initialRoute.tab === "projects" ? (initialRoute.projectId ?? null) : null,
    projectSessionId: initialRoute.tab === "projects" ? initialRoute.sessionId : undefined,
    projectTab: initialRoute.tab === "projects" ? initialRoute.projectTab : undefined,
    vaultNote: initialRoute.tab === "vault" ? initialRoute.notePath : undefined,
    vaultMode: initialRoute.tab === "vault" ? initialRoute.vaultMode : undefined,
    agentName: initialRoute.tab === "agents" ? initialRoute.agentName : undefined,
    settingsSection: initialRoute.tab === "settings" ? initialRoute.settingsSection : undefined,
    skillsSection: initialRoute.tab === "skills" ? initialRoute.skillsSection : undefined,
    forgeToolName: initialRoute.tab === "forge" ? initialRoute.forgeToolName : undefined,
  });

  const buildRouteForTab = useCallback((nextTab: NavTab): GladosRoute => {
    const mem = rememberedRouteRef.current;
    switch (nextTab) {
      case "chat":
        return { tab: "chat", sessionId: mem.chatSessionId };
      case "projects":
        return {
          tab: "projects",
          projectId: mem.projectId ?? undefined,
          sessionId: mem.projectId ? mem.projectSessionId : undefined,
          projectTab: mem.projectId ? mem.projectTab : undefined,
        };
      case "vault":
        return { tab: "vault", notePath: mem.vaultNote, vaultMode: mem.vaultMode };
      case "agents":
        return { tab: "agents", agentName: mem.agentName };
      case "forge":
        return {
          tab: "forge",
          forgeToolName: mem.forgeToolName,
        };
      case "skills":
        return {
          tab: "skills",
          skillsSection: mem.skillsSection,
        };
      case "settings":
        return { tab: "settings", settingsSection: mem.settingsSection };
      default:
        return { tab: nextTab };
    }
  }, []);

  const navigateTab = useCallback(
    (nextTab: NavTab, mode: "push" | "replace" = "push") => {
      setTab(nextTab);
      if (nextTab === "cron") setUnreadCronCount(0);
      if (!applyingPopstateRef.current) {
        syncBrowserUrl(buildRouteForTab(nextTab), mode);
      }
    },
    [buildRouteForTab]
  );

  // Normalize initial browser URL & handle native Browser Back / Forward (`popstate`)
  useEffect(() => {
    if (isOverlayLocation()) return;
    syncBrowserUrl(initialRoute, "replace");

    const onPopState = () => {
      const next = readCurrentRoute();
      applyingPopstateRef.current = true;
      setTab(next.tab);
      if (next.tab === "cron") setUnreadCronCount(0);
      const nonce = Date.now();

      if (next.tab === "chat" && next.sessionId) {
        rememberedRouteRef.current.chatSessionId = next.sessionId;
        setChatSelectRequest({ id: next.sessionId, nonce });
      } else if (next.tab === "projects") {
        rememberedRouteRef.current.projectId = next.projectId ?? null;
        rememberedRouteRef.current.projectSessionId = next.sessionId;
        rememberedRouteRef.current.projectTab = next.projectTab;
        setOpenProjectRequest({
          id: next.projectId ?? null,
          sessionId: next.sessionId,
          tab: next.projectTab,
          nonce,
        });
      } else if (next.tab === "vault") {
        if (next.notePath) {
          rememberedRouteRef.current.vaultNote = next.notePath;
          setVaultNoteRequest({ path: next.notePath, nonce });
        }
        if (next.vaultMode) {
          rememberedRouteRef.current.vaultMode = next.vaultMode;
          setVaultModeRequest({ mode: next.vaultMode, nonce });
        }
      } else if (next.tab === "agents" && next.agentName) {
        rememberedRouteRef.current.agentName = next.agentName;
        setAgentSelectRequest({ name: next.agentName, nonce });
      } else if (next.tab === "forge") {
        rememberedRouteRef.current.forgeToolName = next.forgeToolName;
        setForgeToolRequest({ toolName: next.forgeToolName, nonce });
      } else if (next.tab === "skills") {
        const section: SkillsSection = next.skillsSection ?? "skills";
        rememberedRouteRef.current.skillsSection = section;
        rememberedRouteRef.current.forgeToolName = next.forgeToolName;
        setSkillsSectionRequest({ section, toolName: next.forgeToolName, nonce });
      } else if (next.tab === "settings") {
        const sec = next.settingsSection ?? "general";
        rememberedRouteRef.current.settingsSection = sec;
        setSettingsSectionRequest({ section: sec, nonce });
      }

      syncBrowserUrl(next, "replace");
      setTimeout(() => {
        applyingPopstateRef.current = false;
      }, 0);
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [initialRoute]);

  const overlayRunningRef = useRef(overlayRunning);
  overlayRunningRef.current = overlayRunning;
  const overlayAvailableRef = useRef(overlayAvailable);
  overlayAvailableRef.current = overlayAvailable;

  const wsRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef(new Set<(msg: ServerWsMessage) => void>());

  const openToolForge = useCallback((toolName?: string) => {
    const clean = toolName?.replace(/^forge_/, "");
    rememberedRouteRef.current.forgeToolName = clean;
    setTab("forge");
    setForgeToolRequest({ toolName: clean, nonce: Date.now() });
    syncBrowserUrl({ tab: "forge", forgeToolName: clean }, "push");
  }, []);

  const refreshForgeDraftCount = useCallback(async () => {
    try {
      const res = await api.listForgedTools();
      setPendingForgeDrafts(res.tools.filter((t) => t.status === "draft").length);
    } catch {
      // ignore transient errors
    }
  }, []);

  const refreshConfig = useCallback(async () => {
    const res = await api.getConfig();
    setConfig(res.config);
    setProviders(res.providers);
  }, []);

  const refreshAgents = useCallback(async () => {
    const res = await api.listAgents();
    setAgents(res.agents);
  }, []);

  const refreshProjects = useCallback(async () => {
    const res = await api.listProjects();
    setProjects(res.projects);
  }, []);

  const refreshOverlayStatus = useCallback(async () => {
    try {
      const status = await api.getOverlayStatus();
      setOverlayAvailable(status.available);
      setOverlayRunning(status.running);
    } catch {
      // ignore transient errors
    }
  }, []);

  const toggleOverlay = useCallback(async () => {
    if (overlayBusy) return;
    setOverlayBusy(true);
    try {
      const status = overlayRunning
        ? await api.stopOverlay()
        : await api.startOverlay(window.location.origin);
      setOverlayAvailable(status.available);
      setOverlayRunning(status.running);
    } catch {
      await refreshOverlayStatus();
    } finally {
      setOverlayBusy(false);
    }
  }, [overlayBusy, overlayRunning, refreshOverlayStatus]);

  const bootstrap = useCallback(async () => {
    try {
      setBootError(null);
      const [cfgRes, agentsRes, toolsRes, projectsRes, forgeRes] = await Promise.all([
        api.getConfig(),
        api.listAgents(),
        api.getTools(),
        api.listProjects().catch(() => ({ projects: [] as ProjectDefinition[] })),
        api.listForgedTools().catch(() => ({ tools: [], logs: [] })),
      ]);
      setConfig(cfgRes.config);
      setProviders(cfgRes.providers);
      setAgents(agentsRes.agents);
      setTools(toolsRes.tools);
      setProjects(projectsRes.projects);
      setPendingForgeDrafts(forgeRes.tools.filter((t) => t.status === "draft").length);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void bootstrap();
    void syncVoicePrefsWithDaemon();
  }, [bootstrap]);

  // Global Ctrl+K / Cmd+K shortcut for Command Palette & Unified Search
  useEffect(() => {
    const isOverlay =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("mode") === "overlay";
    if (isOverlay) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handlePaletteAction = useCallback(
    (action: PaletteAction) => {
      switch (action.kind) {
        case "navigate":
          navigateTab(action.tab, "push");
          break;
        case "open_vault_note":
          rememberedRouteRef.current.vaultNote = action.path;
          setTab("vault");
          setVaultNoteRequest({ path: action.path, nonce: Date.now() });
          syncBrowserUrl(
            { tab: "vault", notePath: action.path, vaultMode: rememberedRouteRef.current.vaultMode },
            "push"
          );
          break;
        case "open_vault_graph":
          rememberedRouteRef.current.vaultMode = "graph";
          setTab("vault");
          setVaultModeRequest({ mode: "graph", nonce: Date.now() });
          syncBrowserUrl(
            { tab: "vault", notePath: rememberedRouteRef.current.vaultNote, vaultMode: "graph" },
            "push"
          );
          break;
        case "open_pageindex_library":
          rememberedRouteRef.current.vaultMode = "library";
          setTab("vault");
          setVaultModeRequest({ mode: "library", nonce: Date.now() });
          syncBrowserUrl(
            { tab: "vault", notePath: rememberedRouteRef.current.vaultNote, vaultMode: "library" },
            "push"
          );
          break;
        case "open_chat_session":
          rememberedRouteRef.current.chatSessionId = action.sessionId;
          setTab("chat");
          setChatSelectRequest({ id: action.sessionId, nonce: Date.now() });
          syncBrowserUrl({ tab: "chat", sessionId: action.sessionId }, "push");
          break;
        case "new_chat":
          setTab("chat");
          setNewChatNonce((n) => n + 1);
          syncBrowserUrl({ tab: "chat" }, "push");
          break;
        case "consolidate_memory":
          navigateTab("vault", "push");
          setVaultConsolidateNonce((n) => n + 1);
          break;
        case "toggle_overlay":
          void toggleOverlay();
          break;
      }
    },
    [navigateTab, toggleOverlay]
  );

  // Keep Overlay HUD status synced when tab regains focus or periodically
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("mode") === "overlay"
    ) {
      return;
    }
    void refreshOverlayStatus();
    const onFocus = () => void refreshOverlayStatus();
    window.addEventListener("focus", onFocus);
    const interval = setInterval(() => void refreshOverlayStatus(), 6000);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(interval);
    };
  }, [refreshOverlayStatus]);

  // Persistent WebSocket with auto-reconnect
  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(getWsUrl());
      wsRef.current = ws;

      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
      ws.onerror = () => ws.close();
      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as ServerWsMessage;
          if (parsed.type === "voice.prefs_updated") {
            applyRemoteVoicePrefs(parsed.prefs);
          }
          if (
            parsed.type === "chat.tool_result" &&
            (parsed.toolName === "tool_forge_create" || parsed.toolName === "tool_forge_toggle")
          ) {
            void refreshForgeDraftCount();
          }
          for (const listener of listenersRef.current) {
            listener(parsed);
          }
        } catch {
          // ignore malformed event
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  const sendWs = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const subscribeWs = useCallback((handler: (msg: ServerWsMessage) => void) => {
    listenersRef.current.add(handler);
    return () => {
      listenersRef.current.delete(handler);
    };
  }, []);

  // Proactive cron notifications toast inside main Web UI
  useEffect(() => {
    const isOverlay =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("mode") === "overlay";
    if (isOverlay) return;

    return subscribeWs((msg) => {
      if (msg.type !== "cron.notification") return;
      setProactiveToasts((prev) => [
        {
          runId: msg.runId,
          jobName: msg.jobName,
          status: msg.status,
          summary: msg.summary,
          createdAt: msg.createdAt,
        },
        ...prev.slice(0, 2),
      ]);
      setUnreadCronCount((c) => c + 1);

      // Speak in browser when Overlay isn't handling it (avoids double-speaking)
      const overlayWillHandle = overlayRunningRef.current || (msg.openHud && overlayAvailableRef.current);
      if (msg.speakResult && !overlayWillHandle) {
        speakTextWithSavedPrefs(`${msg.jobName}. ${msg.summary}`);
      }
      if (msg.openHud) {
        void refreshOverlayStatus();
      }
    });
  }, [refreshOverlayStatus, subscribeWs]);

  if (bootError) {
    return (
      <div className="min-h-screen bg-[#0b0d11] flex items-center justify-center p-6">
        <div className="max-w-md w-full p-6 rounded-2xl bg-[#11151e] border border-red-700/60 space-y-3 text-center">
          <h1 className="text-base font-semibold text-red-300">
            No se pudo conectar con el daemon GLaDOS
          </h1>
          <p className="text-xs text-slate-400">{bootError}</p>
          <button
            type="button"
            onClick={() => void bootstrap()}
            className="px-4 py-2 rounded-lg bg-[#ff8c1a] text-[#0b0d11] text-xs font-semibold cursor-pointer"
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="min-h-screen bg-[#0b0d11] flex items-center justify-center text-sm text-slate-400">
        Inicializando núcleo GLaDOS…
      </div>
    );
  }

  const isOverlayMode = isOverlayLocation();

  if (isOverlayMode) {
    return (
      <OverlayView
        config={config}
        sendWs={sendWs}
        subscribeWs={subscribeWs}
        wsConnected={wsConnected}
      />
    );
  }

  if (!config.setupCompleted) {
    return (
      <SetupWizard
        config={config}
        providers={providers}
        onRefreshProviders={refreshConfig}
        onComplete={async () => {
          await bootstrap();
        }}
      />
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: typeof MessageSquare }> = [
    { id: "chat", label: "Consola", icon: MessageSquare },
    { id: "projects", label: "Proyectos", icon: FolderKanban },
    { id: "vault", label: "Vault", icon: BookOpen },
    { id: "agents", label: "Agentes", icon: Bot },
    { id: "skills", label: "Skills", icon: Sparkles },
    { id: "forge", label: "Forge", icon: Hammer },
    { id: "mcp", label: "MCP", icon: Plug },
    { id: "cron", label: "Rutinas", icon: CalendarClock },
    { id: "channels", label: "Canales", icon: Radio },
    { id: "models", label: "Modelos", icon: Cpu },
  ];

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#0b0d11] text-slate-100 flex">
      {/* Left Rail Navigation */}
      <nav className="w-18 shrink-0 border-r border-[#252e40] bg-[#090b10] flex flex-col items-center py-3 justify-between overflow-hidden">
        <div className="flex flex-col items-center gap-3 min-h-0 flex-1 overflow-y-auto px-1">
          <div
            className="w-10 h-10 shrink-0 rounded-full bg-[#151a25] border-2 border-[#ff8c1a] flex items-center justify-center glados-eye-pulse"
            title="GLaDOS — Aperture Agentic OS"
          >
            <div className="w-3.5 h-3.5 rounded-full bg-[#ff8c1a]" />
          </div>

          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="w-12 h-9 rounded-xl flex flex-col items-center justify-center gap-0.5 bg-[#131823] hover:bg-[#1a2232] border border-[#252e40] hover:border-[#00c8ff]/60 text-slate-300 hover:text-[#00c8ff] transition cursor-pointer mb-0.5"
              title="Búsqueda global y paleta de comandos (Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="text-[8px] font-mono text-slate-400">Ctrl+K</span>
            </button>

            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id, "push")}
                  className={`relative w-12 h-11 rounded-xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${
                    active
                      ? "bg-[#1a2232] text-[#ff8c1a] border border-[#ff8c1a]/50"
                      : "text-slate-400 hover:text-slate-200 hover:bg-[#131823] border border-transparent"
                  }`}
                  title={item.id === "forge" ? "Tool Forge (herramientas dinámicas)" : item.label}
                >
                  <Icon className="w-4 h-4" />
                  <span className="text-[9px] font-medium">{item.label}</span>
                  {item.id === "cron" && unreadCronCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-[#ff8c1a] text-[#0b0d11] text-[9px] font-bold flex items-center justify-center">
                      {unreadCronCount}
                    </span>
                  )}
                  {item.id === "forge" && pendingForgeDrafts > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-[#ff8c1a] text-[#0b0d11] text-[9px] font-bold flex items-center justify-center">
                      {pendingForgeDrafts}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col items-center gap-2 pt-2 shrink-0">
          <button
            type="button"
            onClick={() => navigateTab("settings", "push")}
            className={`w-12 h-12 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer border ${
              tab === "settings"
                ? "bg-[#1a2232] text-[#ff8c1a] border-[#ff8c1a]/50"
                : "text-slate-400 hover:text-slate-200 hover:bg-[#131823] border-transparent"
            }`}
            title="Ajustes del sistema"
          >
            <Settings className="w-4 h-4" />
            <span className="text-[9px] font-medium">Ajustes</span>
          </button>

          {overlayAvailable && (
            <button
              type="button"
              disabled={overlayBusy}
              onClick={() => void toggleOverlay()}
              className={`w-12 h-12 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50 border ${
                overlayRunning
                  ? "bg-emerald-950/60 text-emerald-300 border-emerald-500/60 hover:bg-red-950/50 hover:text-red-200 hover:border-red-500/60"
                  : "bg-[#131823] text-slate-300 border-[#252e40] hover:text-[#00c8ff] hover:border-[#00c8ff]/60"
              }`}
              title={
                overlayRunning
                  ? "Overlay HUD activo — clic para cerrarlo"
                  : "Abrir Overlay flotante (HUD de escritorio)"
              }
            >
              {overlayBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Layers className="w-4 h-4" />
              )}
              <span className="text-[9px] font-medium">
                {overlayRunning ? "HUD ON" : "HUD"}
              </span>
            </button>
          )}

          <div
            className="flex flex-col items-center gap-1 text-[9px]"
            title={wsConnected ? "WebSocket conectado" : "WebSocket desconectado"}
          >
            {wsConnected ? (
              <Wifi className="w-4 h-4 text-emerald-400" />
            ) : (
              <WifiOff className="w-4 h-4 text-red-400" />
            )}
            <span className={wsConnected ? "text-emerald-400" : "text-red-400"}>
              {wsConnected ? "LIVE" : "OFF"}
            </span>
          </div>
        </div>
      </nav>

      {/* Active Workspace Pane (keep ChatView mounted so streaming/session state persists across tabs) */}
      <main className="flex-1 min-w-0 h-full overflow-hidden">
        <div className={tab === "chat" ? "h-full" : "hidden"}>
          <ChatView
            config={config}
            providers={providers}
            agents={agents}
            projects={projects}
            isVisible={tab === "chat"}
            onRefreshConfig={refreshConfig}
            onOpenProjects={(projectId) => {
              setTab("projects");
              if (projectId) {
                rememberedRouteRef.current.projectId = projectId;
                setOpenProjectRequest({ id: projectId, nonce: Date.now() });
                syncBrowserUrl({ tab: "projects", projectId }, "push");
              } else {
                syncBrowserUrl(buildRouteForTab("projects"), "push");
              }
            }}
            onOpenToolForge={openToolForge}
            onActiveSessionChange={(sessionId, mode) => {
              rememberedRouteRef.current.chatSessionId = sessionId;
              if (tabRef.current === "chat" && !applyingPopstateRef.current) {
                syncBrowserUrl({ tab: "chat", sessionId }, mode);
              }
            }}
            sendWs={sendWs}
            subscribeWs={subscribeWs}
            wsConnected={wsConnected}
            externalSelectSession={chatSelectRequest}
            externalNewSessionNonce={newChatNonce}
          />
        </div>
        <div className={tab === "projects" ? "h-full" : "hidden"}>
          <ProjectsView
            config={config}
            providers={providers}
            agents={agents}
            projects={projects}
            onRefreshProjects={refreshProjects}
            onRefreshConfig={refreshConfig}
            onOpenToolForge={openToolForge}
            sendWs={sendWs}
            subscribeWs={subscribeWs}
            wsConnected={wsConnected}
            externalOpenProject={openProjectRequest}
            onProjectRouteChange={(info, mode) => {
              rememberedRouteRef.current.projectId = info.projectId;
              if (info.sessionId !== undefined) {
                rememberedRouteRef.current.projectSessionId = info.sessionId;
              }
              if (info.tab !== undefined) {
                rememberedRouteRef.current.projectTab = info.tab;
              }
              if (tabRef.current === "projects" && !applyingPopstateRef.current) {
                syncBrowserUrl(
                  {
                    tab: "projects",
                    projectId: info.projectId ?? undefined,
                    sessionId: info.projectId ? info.sessionId : undefined,
                    projectTab: info.projectId ? info.tab : undefined,
                  },
                  mode
                );
              }
            }}
          />
        </div>
        {tab === "vault" && (
          <VaultView
            externalNoteRequest={vaultNoteRequest}
            externalViewMode={vaultModeRequest}
            triggerConsolidateNonce={vaultConsolidateNonce}
            onRouteChange={(info, mode) => {
              if (info.notePath !== undefined) rememberedRouteRef.current.vaultNote = info.notePath;
              if (info.viewMode !== undefined) rememberedRouteRef.current.vaultMode = info.viewMode;
              if (tabRef.current === "vault" && !applyingPopstateRef.current) {
                syncBrowserUrl(
                  {
                    tab: "vault",
                    notePath: info.notePath ?? rememberedRouteRef.current.vaultNote,
                    vaultMode: info.viewMode ?? rememberedRouteRef.current.vaultMode,
                  },
                  mode
                );
              }
            }}
          />
        )}
        {tab === "agents" && (
          <AgentsView
            config={config}
            providers={providers}
            agents={agents}
            tools={tools}
            onRefreshAgents={refreshAgents}
            onOpenVaultSoul={() => navigateTab("vault", "push")}
            externalAgentRequest={agentSelectRequest}
            onSelectAgent={(agentName) => {
              rememberedRouteRef.current.agentName = agentName;
              if (tabRef.current === "agents" && !applyingPopstateRef.current) {
                syncBrowserUrl({ tab: "agents", agentName }, "push");
              }
            }}
          />
        )}
        {tab === "skills" && (
          <SkillsView
            externalSectionRequest={skillsSectionRequest}
            onSectionChange={(section, toolName) => {
              if (section === "forge") {
                openToolForge(toolName);
                return;
              }
              rememberedRouteRef.current.skillsSection = section;
              if (tabRef.current === "skills" && !applyingPopstateRef.current) {
                syncBrowserUrl({ tab: "skills", skillsSection: "skills" }, "push");
              }
            }}
          />
        )}
        {tab === "forge" && (
          <ToolForgePanel
            initialToolName={forgeToolRequest?.toolName ?? rememberedRouteRef.current.forgeToolName}
            onDraftCountChange={setPendingForgeDrafts}
            onSelectToolName={(toolName) => {
              rememberedRouteRef.current.forgeToolName = toolName;
              if (tabRef.current === "forge" && !applyingPopstateRef.current) {
                syncBrowserUrl({ tab: "forge", forgeToolName: toolName }, "push");
              }
            }}
          />
        )}
        {tab === "mcp" && <McpView />}
        {tab === "cron" && <CronView config={config} providers={providers} agents={agents} />}
        {tab === "channels" && (
          <ChannelsView config={config} providers={providers} agents={agents} />
        )}
        {tab === "models" && (
          <ModelsView
            config={config}
            providers={providers}
            onRefreshConfig={refreshConfig}
          />
        )}
        {tab === "settings" && (
          <SettingsView
            config={config}
            agentCount={agents.length}
            toolCount={tools.length}
            wsConnected={wsConnected}
            overlayAvailable={overlayAvailable}
            overlayRunning={overlayRunning}
            overlayBusy={overlayBusy}
            onToggleOverlay={toggleOverlay}
            onRefreshConfig={refreshConfig}
            externalSectionRequest={settingsSectionRequest}
            onSelectSection={(settingsSection) => {
              rememberedRouteRef.current.settingsSection = settingsSection;
              if (tabRef.current === "settings" && !applyingPopstateRef.current) {
                syncBrowserUrl({ tab: "settings", settingsSection }, "push");
              }
            }}
          />
        )}
      </main>

      {/* Global Command Palette & Unified Search (Ctrl+K) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onExecute={handlePaletteAction}
        overlayAvailable={overlayAvailable}
        overlayRunning={overlayRunning}
      />

      {/* Floating Proactive Cron Notifications */}
      {proactiveToasts.length > 0 && (
        <div className="fixed top-4 right-4 z-50 w-88 space-y-2 pointer-events-auto">
          {proactiveToasts.map((toast) => (
            <div
              key={toast.runId}
              className={`p-3.5 rounded-2xl border shadow-[0_12px_36px_rgba(0,0,0,0.65)] backdrop-blur-md space-y-1.5 ${
                toast.status === "error"
                  ? "bg-[#1c1014]/95 border-red-600/70"
                  : "bg-[#101520]/95 border-[#ff8c1a]/70"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white flex items-center gap-1.5 truncate">
                  <Bell className="w-3.5 h-3.5 text-[#ff8c1a] shrink-0" />
                  {toast.jobName}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setProactiveToasts((prev) => prev.filter((t) => t.runId !== toast.runId))
                  }
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-[11px] text-slate-300 line-clamp-3">{toast.summary}</p>
              <div className="flex items-center justify-between pt-0.5">
                <button
                  type="button"
                  onClick={() => speakTextWithSavedPrefs(`${toast.jobName}. ${toast.summary}`)}
                  className="text-[10px] text-slate-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
                  title="Leer aviso en voz alta"
                >
                  <Volume2 className="w-3 h-3" />
                  Leer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    navigateTab("cron", "push");
                    setProactiveToasts((prev) => prev.filter((t) => t.runId !== toast.runId));
                  }}
                  className="text-[10px] font-semibold text-[#00c8ff] hover:underline cursor-pointer"
                >
                  Ver historial en Rutinas →
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

