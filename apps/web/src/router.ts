export type NavTab =
  | "chat"
  | "projects"
  | "vault"
  | "agents"
  | "skills"
  | "forge"
  | "mcp"
  | "cron"
  | "channels"
  | "models"
  | "settings";

export type ProjectExplorerTab =
  | "threads"
  | "files"
  | "instructions"
  | "git"
  | "graph"
  | "workflows"
  | "automations"
  | "standards";

export type VaultViewMode = "editor" | "graph" | "split" | "library" | "memory";
export type SettingsSection = "general" | "windows" | "voice" | "system";
export type SkillsSection = "skills" | "forge";

export interface GladosRoute {
  tab: NavTab;
  sessionId?: string;
  projectId?: string;
  projectTab?: ProjectExplorerTab;
  notePath?: string;
  vaultMode?: VaultViewMode;
  agentName?: string;
  settingsSection?: SettingsSection;
  skillsSection?: SkillsSection;
  forgeToolName?: string;
}

const VALID_PROJECT_TABS = new Set<ProjectExplorerTab>([
  "threads",
  "files",
  "instructions",
  "git",
  "graph",
  "workflows",
  "automations",
  "standards",
]);

const VALID_VAULT_MODES = new Set<VaultViewMode>(["editor", "graph", "split", "library", "memory"]);
const VALID_SETTINGS_SECTIONS = new Set<SettingsSection>([
  "general",
  "windows",
  "voice",
  "system",
]);

const TAB_TITLES: Record<NavTab, string> = {
  chat: "Consola",
  projects: "Proyectos",
  vault: "Vault",
  agents: "Agentes",
  skills: "Skills",
  forge: "Tool Forge",
  mcp: "MCP",
  cron: "Rutinas",
  channels: "Canales",
  models: "Modelos",
  settings: "Ajustes",
};

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function isOverlayLocation(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("mode") === "overlay" || window.location.pathname === "/overlay";
}

export function parseGladosRoute(pathname: string, search = ""): GladosRoute {
  const segments = pathname
    .split("/")
    .filter((s) => s.length > 0)
    .map(safeDecode);
  const query = new URLSearchParams(search);
  const head = (segments[0] ?? "").toLowerCase();

  if (!head || head === "chat") {
    return {
      tab: "chat",
      sessionId: segments[1] || undefined,
    };
  }

  if (head === "projects") {
    const projectId = segments[1] || undefined;
    const sessionId =
      segments[2]?.toLowerCase() === "chat" && segments[3] ? segments[3] : undefined;
    const rawTab = query.get("tab") as ProjectExplorerTab | null;
    const projectTab =
      rawTab && VALID_PROJECT_TABS.has(rawTab) ? rawTab : undefined;
    return {
      tab: "projects",
      projectId,
      sessionId,
      projectTab,
    };
  }

  if (head === "library") {
    return {
      tab: "vault",
      vaultMode: "library",
    };
  }

  if (head === "vault") {
    const notePath = query.get("note") || undefined;
    const rawMode = query.get("view") as VaultViewMode | null;
    const vaultMode = rawMode && VALID_VAULT_MODES.has(rawMode) ? rawMode : undefined;
    return {
      tab: "vault",
      notePath,
      vaultMode,
    };
  }

  if (head === "agents") {
    return {
      tab: "agents",
      agentName: segments[1] || undefined,
    };
  }

  if (head === "settings") {
    const rawSection = (segments[1] ?? "").toLowerCase() as SettingsSection;
    return {
      tab: "settings",
      settingsSection: VALID_SETTINGS_SECTIONS.has(rawSection) ? rawSection : undefined,
    };
  }

  if (head === "forge") {
    return {
      tab: "forge",
      forgeToolName: segments[1] || undefined,
    };
  }

  if (head === "skills") {
    if (segments[1]?.toLowerCase() === "forge") {
      return {
        tab: "forge",
        forgeToolName: segments[2] || undefined,
      };
    }
    return { tab: "skills", skillsSection: "skills" };
  }

  if (
    head === "mcp" ||
    head === "cron" ||
    head === "channels" ||
    head === "models"
  ) {
    return { tab: head };
  }

  return { tab: "chat" };
}

export function readCurrentRoute(): GladosRoute {
  if (typeof window === "undefined") return { tab: "chat" };
  return parseGladosRoute(window.location.pathname, window.location.search);
}

export function buildGladosUrl(route: GladosRoute): string {
  switch (route.tab) {
    case "chat":
      return route.sessionId
        ? `/chat/${encodeURIComponent(route.sessionId)}`
        : "/chat";

    case "projects": {
      let base = "/projects";
      if (route.projectId) {
        base = `/projects/${encodeURIComponent(route.projectId)}`;
        if (route.sessionId) {
          base += `/chat/${encodeURIComponent(route.sessionId)}`;
        }
      }
      const qs = new URLSearchParams();
      if (route.projectId && route.projectTab && route.projectTab !== "files") {
        qs.set("tab", route.projectTab);
      }
      const q = qs.toString();
      return q ? `${base}?${q}` : base;
    }

    case "vault": {
      const qs = new URLSearchParams();
      if (route.notePath) qs.set("note", route.notePath);
      if (route.vaultMode && route.vaultMode !== "editor") qs.set("view", route.vaultMode);
      const q = qs.toString();
      return q ? `/vault?${q}` : "/vault";
    }

    case "agents":
      return route.agentName
        ? `/agents/${encodeURIComponent(route.agentName)}`
        : "/agents";

    case "forge":
      return route.forgeToolName
        ? `/forge/${encodeURIComponent(route.forgeToolName)}`
        : "/forge";

    case "skills":
      return "/skills";

    case "settings":
      return route.settingsSection && route.settingsSection !== "general"
        ? `/settings/${encodeURIComponent(route.settingsSection)}`
        : "/settings";

    default:
      return `/${route.tab}`;
  }
}

export function syncBrowserUrl(
  route: GladosRoute,
  mode: "push" | "replace" = "push"
): void {
  if (typeof window === "undefined" || isOverlayLocation()) return;
  const targetUrl = buildGladosUrl(route);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  document.title = `GLaDOS · ${TAB_TITLES[route.tab]}`;
  if (currentUrl === targetUrl) return;
  if (mode === "push") {
    window.history.pushState(route, "", targetUrl);
  } else {
    window.history.replaceState(route, "", targetUrl);
  }
}

