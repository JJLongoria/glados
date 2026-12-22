import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BookOpen,
  Bot,
  Brain,
  CalendarClock,
  Cpu,
  FileText,
  FolderKanban,
  FolderTree,
  Hammer,
  Layers,
  Loader2,
  MessageSquare,
  Network,
  Plug,
  Plus,
  Radio,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import type { GlobalSearchResponse, SystemTelemetry } from "@glados/shared";
import { api } from "../api.js";

export type PaletteAction =
  | { kind: "navigate"; tab: "chat" | "projects" | "vault" | "agents" | "skills" | "forge" | "mcp" | "cron" | "channels" | "models" | "settings" }
  | { kind: "open_vault_note"; path: string }
  | { kind: "open_vault_graph" }
  | { kind: "open_pageindex_library" }
  | { kind: "open_chat_session"; sessionId: string }
  | { kind: "new_chat" }
  | { kind: "consolidate_memory" }
  | { kind: "toggle_overlay" };

interface PaletteEntry {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  badge?: string;
  icon: typeof Search;
  accent?: string;
  action: PaletteAction;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onExecute: (action: PaletteAction) => void;
  overlayAvailable: boolean;
  overlayRunning: boolean;
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function CommandPalette({
  open,
  onClose,
  onExecute,
  overlayAvailable,
  overlayRunning,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [searchRes, setSearchRes] = useState<GlobalSearchResponse | null>(null);
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSearchRes(null);
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 20);
    void api
      .getSystemTelemetry()
      .then((res) => setTelemetry(res.telemetry))
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchRes(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      void api
        .globalSearch(trimmed, 6)
        .then((res) => {
          if (!cancelled) {
            setSearchRes(res);
            setSelectedIndex(0);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 110);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const quickActions = useMemo<PaletteEntry[]>(() => {
    const items: PaletteEntry[] = [
      {
        id: "act-new-chat",
        group: "Acciones rápidas",
        title: "Nueva conversación",
        subtitle: "Abre un hilo limpio en la Consola de GLaDOS",
        icon: Plus,
        accent: "text-[#ff8c1a]",
        action: { kind: "new_chat" },
      },
      {
        id: "act-consolidate",
        group: "Acciones rápidas",
        title: "Consolidar memoria ahora (Cerebro Vivo)",
        subtitle:
          telemetry && telemetry.pendingMemoryMessages > 0
            ? `${telemetry.pendingMemoryMessages} mensajes nuevos pendientes de destilar en el Vault`
            : "Analiza chats recientes y actualiza el Vault con [[wikilinks]]",
        badge:
          telemetry && telemetry.pendingMemoryMessages > 0
            ? `${telemetry.pendingMemoryMessages} nuevos`
            : undefined,
        icon: Brain,
        accent: "text-[#00c8ff]",
        action: { kind: "consolidate_memory" },
      },
      {
        id: "act-vault-graph",
        group: "Acciones rápidas",
        title: "Abrir Grafo Cerebral (Vault)",
        subtitle: "Visualiza conexiones neuronales y carpetas del Vault Obsidian",
        icon: Network,
        accent: "text-[#00c8ff]",
        action: { kind: "open_vault_graph" },
      },
      {
        id: "act-pageindex-library",
        group: "Acciones rápidas",
        title: "Abrir Biblioteca PageIndex (RAG por árbol)",
        subtitle: "Indexa documentos largos y consúltalos por razonamiento sin vectores",
        icon: FolderTree,
        accent: "text-[#ff8c1a]",
        action: { kind: "open_pageindex_library" },
      },
    ];

    if (overlayAvailable) {
      items.push({
        id: "act-overlay",
        group: "Acciones rápidas",
        title: overlayRunning ? "Cerrar Overlay HUD flotante" : "Abrir Overlay HUD flotante",
        subtitle: "Atajo global Alt+Space / Ctrl+Shift+G",
        badge: overlayRunning ? "ACTIVO" : "OFF",
        icon: Layers,
        accent: overlayRunning ? "text-emerald-400" : "text-slate-300",
        action: { kind: "toggle_overlay" },
      });
    }

    const navTargets: Array<{
      id: string;
      tab: "chat" | "projects" | "vault" | "agents" | "skills" | "forge" | "mcp" | "cron" | "channels" | "models" | "settings";
      title: string;
      subtitle: string;
      icon: typeof Search;
    }> = [
      { id: "nav-chat", tab: "chat", title: "Ir a Consola", subtitle: "Chat principal y voz", icon: MessageSquare },
      { id: "nav-projects", tab: "projects", title: "Ir a Proyectos", subtitle: "Multi-workspace, GLADOS.md y Git", icon: FolderKanban },
      { id: "nav-vault", tab: "vault", title: "Ir a Vault", subtitle: "Notas Markdown y carpetas", icon: BookOpen },
      { id: "nav-agents", tab: "agents", title: "Ir a Agentes", subtitle: "Personalidades y agentes del sistema", icon: Bot },
      { id: "nav-skills", tab: "skills", title: "Ir a Skills", subtitle: "SKILL.md y directorio skills.sh", icon: Sparkles },
      { id: "nav-forge", tab: "forge", title: "Ir a Tool Forge", subtitle: "Herramientas JS dinámicas en sandbox (forge_*)", icon: Hammer },
      { id: "nav-mcp", tab: "mcp", title: "Ir a MCP", subtitle: "Servidores y herramientas externas", icon: Plug },
      { id: "nav-cron", tab: "cron", title: "Ir a Rutinas", subtitle: "Cron programado y recordatorios", icon: CalendarClock },
      { id: "nav-channels", tab: "channels", title: "Ir a Canales", subtitle: "Telegram, WhatsApp, Discord y Teams", icon: Radio },
      { id: "nav-models", tab: "models", title: "Ir a Modelos", subtitle: "Proveedores, OAuth, CLIs y Ollama", icon: Cpu },
      { id: "nav-settings", tab: "settings", title: "Ir a Ajustes", subtitle: "Windows, autostart, voz y rutas", icon: Settings },
    ];

    for (const nav of navTargets) {
      items.push({
        id: nav.id,
        group: "Navegación",
        title: nav.title,
        subtitle: nav.subtitle,
        icon: nav.icon,
        action: { kind: "navigate", tab: nav.tab },
      });
    }
    return items;
  }, [overlayAvailable, overlayRunning, telemetry]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return quickActions;

    const list: PaletteEntry[] = [];

    if (searchRes) {
      for (const note of searchRes.vault) {
        list.push({
          id: `vault:${note.path}`,
          group: "Vault (Memoria)",
          title: note.title,
          subtitle: `${note.path} · ${note.snippet.replace(/\s+/g, " ").slice(0, 90)}`,
          badge: note.tags[0] ? `#${note.tags[0]}` : undefined,
          icon: FileText,
          accent: "text-[#ff8c1a]",
          action: { kind: "open_vault_note", path: note.path },
        });
      }

      for (const chat of searchRes.chats) {
        list.push({
          id: `chat:${chat.messageId}`,
          group: "Conversaciones (FTS5)",
          title: chat.sessionTitle,
          subtitle: chat.snippet,
          badge: chat.role === "user" ? "Tú" : "GLaDOS",
          icon: MessageSquare,
          accent: "text-[#00c8ff]",
          action: { kind: "open_chat_session", sessionId: chat.sessionId },
        });
      }

      for (const skill of searchRes.skills) {
        list.push({
          id: `skill:${skill.name}`,
          group: "Skills",
          title: `/${skill.name}`,
          subtitle: skill.description,
          badge: skill.enabled ? "activa" : "pausada",
          icon: Sparkles,
          accent: "text-amber-300",
          action: { kind: "navigate", tab: "skills" },
        });
      }

      for (const m of searchRes.mcp) {
        list.push({
          id: `mcp:${m.fullName}`,
          group: "MCP",
          title: m.fullName,
          subtitle: m.description,
          badge: m.status,
          icon: Plug,
          accent: m.status === "connected" ? "text-emerald-400" : "text-slate-400",
          action: { kind: "navigate", tab: "mcp" },
        });
      }

      for (const job of searchRes.cron) {
        list.push({
          id: `cron:${job.id}`,
          group: "Rutinas Cron",
          title: job.name,
          subtitle: job.prompt.slice(0, 90),
          badge: job.enabled ? "activa" : "pausada",
          icon: CalendarClock,
          accent: "text-cyan-300",
          action: { kind: "navigate", tab: "cron" },
        });
      }

      for (const ag of searchRes.agents) {
        list.push({
          id: `agent:${ag.name}`,
          group: "Agentes",
          title: `@${ag.name} · ${ag.displayName}`,
          subtitle: ag.description,
          badge: ag.model,
          icon: Bot,
          accent: "text-[#ff8c1a]",
          action: { kind: "navigate", tab: "agents" },
        });
      }
    }

    // Also include matching quick actions / navigation items
    for (const act of quickActions) {
      if (
        act.title.toLowerCase().includes(trimmed) ||
        act.subtitle.toLowerCase().includes(trimmed)
      ) {
        list.push(act);
      }
    }

    return list;
  }, [query, quickActions, searchRes]);

  useEffect(() => {
    if (selectedIndex >= entries.length) {
      setSelectedIndex(Math.max(0, entries.length - 1));
    }
  }, [entries.length, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (entries.length === 0 ? 0 : (i + 1) % entries.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) =>
          entries.length === 0 ? 0 : (i - 1 + entries.length) % entries.length
        );
      } else if (e.key === "Enter") {
        const chosen = entries[selectedIndex];
        if (chosen) {
          e.preventDefault();
          onExecute(chosen.action);
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [entries, onClose, onExecute, open, selectedIndex]);

  if (!open) return null;

  // Group entries preserving order
  const groups: Array<{ name: string; items: Array<{ entry: PaletteEntry; flatIdx: number }> }> = [];
  const groupIndex = new Map<string, number>();
  entries.forEach((entry, flatIdx) => {
    let idx = groupIndex.get(entry.group);
    if (idx === undefined) {
      idx = groups.length;
      groupIndex.set(entry.group, idx);
      groups.push({ name: entry.group, items: [] });
    }
    groups[idx]!.items.push({ entry, flatIdx });
  });

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-start justify-center pt-[10vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl bg-[#0e121a] border border-[#2b364d] shadow-[0_24px_80px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col max-h-[76vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="px-4 py-3.5 border-b border-[#252e40] flex items-center gap-3">
          {loading ? (
            <Loader2 className="w-4 h-4 text-[#00c8ff] animate-spin shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-[#ff8c1a] shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar en Chats, Vault, Skills, MCP, Rutinas o ejecutar acción…"
            className="flex-1 bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="p-1 text-slate-500 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#161c29] border border-[#2a3449] text-slate-400">
            ESC
          </kbd>
        </div>

        {/* Telemetry Strip when query is empty */}
        {!query.trim() && telemetry && (
          <div className="px-4 py-2.5 border-b border-[#1d2536] bg-[#0a0d14] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5 text-emerald-400 font-medium">
              <Activity className="w-3.5 h-3.5" />
              Daemon {formatUptime(telemetry.uptimeSec)}
            </span>
            <span>
              <strong className="text-slate-200">{telemetry.vaultNotes}</strong> notas ·{" "}
              <strong className="text-slate-200">{telemetry.sessionsCount}</strong> chats
            </span>
            <span>
              <strong className="text-slate-200">{telemetry.channelsConnected}</strong>/
              {telemetry.channelsTotal} canales
            </span>
            <span>
              <strong className="text-slate-200">{telemetry.mcpConnected}</strong> MCP (
              {telemetry.mcpTools} tools)
            </span>
            <span>
              <strong className="text-slate-200">{telemetry.cronActive}</strong> rutinas
            </span>
            <span className="ml-auto font-mono text-[10px] text-slate-500 truncate max-w-44">
              {telemetry.defaultModel}
            </span>
          </div>
        )}

        {/* Results */}
        <div className="flex-1 overflow-y-auto p-2 space-y-3">
          {groups.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {loading
                ? "Buscando en el cerebro y conversaciones…"
                : `Sin resultados para "${query}".`}
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.name} className="space-y-1">
                <div className="px-2.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {group.name}
                </div>
                {group.items.map(({ entry, flatIdx }) => {
                  const Icon = entry.icon;
                  const active = flatIdx === selectedIndex;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onMouseEnter={() => setSelectedIndex(flatIdx)}
                      onClick={() => {
                        onExecute(entry.action);
                        onClose();
                      }}
                      className={`w-full text-left px-3 py-2 rounded-xl flex items-center gap-3 transition cursor-pointer ${
                        active
                          ? "bg-[#1a2232] border border-[#ff8c1a]/60 text-white"
                          : "border border-transparent text-slate-300 hover:bg-[#141925]"
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${entry.accent ?? "text-slate-400"}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{entry.title}</div>
                        <div className="text-[11px] text-slate-400 truncate">{entry.subtitle}</div>
                      </div>
                      {entry.badge && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#11151e] border border-[#252e40] text-slate-300 shrink-0 max-w-36 truncate">
                          {entry.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer hints */}
        <div className="px-4 py-2 border-t border-[#1d2536] bg-[#0a0d14] flex items-center justify-between text-[10px] text-slate-500">
          <div className="flex items-center gap-3">
            <span>↑↓ Navegar</span>
            <span>↵ Abrir / Ejecutar</span>
            <span>ESC Cerrar</span>
          </div>
          <span className="font-mono">Ctrl + K</span>
        </div>
      </div>
    </div>
  );
}

