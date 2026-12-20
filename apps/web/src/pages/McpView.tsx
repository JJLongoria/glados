import { useCallback, useEffect, useState } from "react";
import {
  FileJson,
  FolderOpen,
  Loader2,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Unplug,
  Wrench,
} from "lucide-react";
import type { McpServerStatus, McpTransport } from "@glados/shared";
import { api } from "../api.js";

interface McpPreset {
  id: string;
  label: string;
  hint: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  requireApproval: boolean;
}

const MCP_PRESETS: McpPreset[] = [
  {
    id: "context7",
    label: "Context7 Docs",
    hint: "Documentación actualizada de librerías (sin API key)",
    name: "context7",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@upstash/context7-mcp"],
    requireApproval: false,
  },
  {
    id: "filesystem",
    label: "Filesystem MCP",
    hint: "Acceso MCP estructurado a una carpeta externa",
    name: "filesystem",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users"],
    requireApproval: true,
  },
  {
    id: "playwright",
    label: "Playwright Browser",
    hint: "Automatización de navegador web por MCP",
    name: "playwright",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    requireApproval: true,
  },
  {
    id: "http",
    label: "Servidor HTTP / SSE",
    hint: "Conectar a un endpoint MCP remoto o local",
    name: "remote-mcp",
    transport: "http",
    url: "https://example.com/mcp",
    requireApproval: true,
  },
];

function recordToLines(record: Record<string, string>, sep: "=" | ": "): string {
  return Object.entries(record)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join("\n");
}

function linesToRecord(text: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf(sep);
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export function McpView() {
  const [servers, setServers] = useState<McpServerStatus[]>([]);
  const [configFile, setConfigFile] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "create" | "import">("edit");

  // Form fields
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [enabled, setEnabled] = useState(true);
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [envText, setEnvText] = useState("");
  const [cwd, setCwd] = useState("");
  const [url, setUrl] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [requireApproval, setRequireApproval] = useState(true);

  // JSON import state
  const [importJson, setImportJson] = useState("");

  const [busy, setBusy] = useState(false);
  const [actionServer, setActionServer] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const populateForm = useCallback((srv: McpServerStatus) => {
    const c = srv.config;
    setName(c.name);
    setTransport(c.transport);
    setEnabled(c.enabled);
    setCommand(c.command ?? "");
    setArgsText(c.args.join("\n"));
    setEnvText(recordToLines(c.env, "="));
    setCwd(c.cwd ?? "");
    setUrl(c.url ?? "");
    setHeadersText(recordToLines(c.headers, ": "));
    setRequireApproval(c.requireApproval);
  }, []);

  const loadServers = useCallback(
    async (selectAfter?: string) => {
      try {
        const res = await api.listMcpServers();
        setServers(res.servers);
        setConfigFile(res.configFile);

        const targetName = selectAfter ?? selectedName ?? res.servers[0]?.config.name ?? null;
        const found = targetName
          ? res.servers.find((s) => s.config.name === targetName) ?? res.servers[0]
          : res.servers[0];

        if (found) {
          setSelectedName(found.config.name);
          if (selectAfter || !selectedName) {
            populateForm(found);
          }
        } else {
          setSelectedName(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [populateForm, selectedName]
  );

  useEffect(() => {
    void loadServers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedServer = servers.find((s) => s.config.name === selectedName) ?? null;

  const startCreate = (preset?: McpPreset) => {
    setMode("create");
    setError(null);
    setFeedback(null);
    if (preset) {
      setName(preset.name);
      setTransport(preset.transport);
      setEnabled(true);
      setCommand(preset.command ?? "");
      setArgsText((preset.args ?? []).join("\n"));
      setEnvText("");
      setCwd("");
      setUrl(preset.url ?? "");
      setHeadersText("");
      setRequireApproval(preset.requireApproval);
    } else {
      setName("my-mcp-server");
      setTransport("stdio");
      setEnabled(true);
      setCommand("npx");
      setArgsText("-y\n@modelcontextprotocol/server-memory");
      setEnvText("");
      setCwd("");
      setUrl("");
      setHeadersText("");
      setRequireApproval(true);
    }
  };

  const handleSave = async () => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const args = argsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const res = await api.saveMcpServer(name.trim(), {
        name: name.trim(),
        transport,
        enabled,
        command: transport === "stdio" ? command.trim() : undefined,
        args: transport === "stdio" ? args : [],
        env: transport === "stdio" ? linesToRecord(envText, "=") : {},
        cwd: transport === "stdio" && cwd.trim() ? cwd.trim() : undefined,
        url: transport !== "stdio" ? url.trim() : undefined,
        headers: transport !== "stdio" ? linesToRecord(headersText, ":") : {},
        requireApproval,
        autoConnect: enabled,
      });
      setMode("edit");
      await loadServers(res.server.config.name);
      populateForm(res.server);
      if (res.server.status === "connected") {
        setFeedback(
          `Servidor MCP "${res.server.config.name}" conectado (${res.server.toolCount} tools descubiertas).`
        );
      } else if (res.server.status === "error") {
        setError(`Guardado, pero falló la conexión: ${res.server.error ?? "error desconocido"}`);
      } else {
        setFeedback(`Servidor MCP "${res.server.config.name}" guardado.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.importMcpJson(importJson, true);
      const first = res.servers[0];
      setMode("edit");
      setImportJson("");
      await loadServers(first?.config.name);
      if (first) populateForm(first);
      const connectedCount = res.servers.filter((s) => s.status === "connected").length;
      setFeedback(
        `Importados ${res.servers.length} servidor(es) MCP (${connectedCount} conectado(s)).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConnectToggle = async (srv: McpServerStatus) => {
    setActionServer(srv.config.name);
    setError(null);
    setFeedback(null);
    try {
      const res =
        srv.status === "connected"
          ? await api.disconnectMcpServer(srv.config.name)
          : await api.connectMcpServer(srv.config.name);
      await loadServers(srv.config.name);
      if (res.server.status === "error") {
        setError(res.server.error ?? "No se pudo conectar al servidor MCP.");
      } else if (res.server.status === "connected") {
        setFeedback(
          `Conectado a "${res.server.config.name}" (${res.server.toolCount} tools disponibles para GLaDOS).`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionServer(null);
    }
  };

  const handleToggleEnabled = async (srv: McpServerStatus) => {
    setActionServer(srv.config.name);
    setError(null);
    try {
      await api.toggleMcpServer(srv.config.name, !srv.config.enabled);
      await loadServers(srv.config.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionServer(null);
    }
  };

  const handleDelete = async (targetName: string) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await api.deleteMcpServer(targetName);
      setSelectedName(null);
      await loadServers();
      setFeedback(`Servidor MCP "${targetName}" eliminado.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const totalConnectedTools = servers
    .filter((s) => s.status === "connected")
    .reduce((acc, s) => acc + s.toolCount, 0);

  return (
    <div className="flex h-full bg-[#0b0d11]">
      {/* Left Sidebar: Configured MCP Servers */}
      <aside className="w-76 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-4 border-b border-[#252e40] space-y-3">
          <div className="flex items-center justify-between gap-1.5">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Plug className="w-4 h-4 text-[#00c8ff]" />
              MCP Servers
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setMode("import");
                  setError(null);
                  setFeedback(null);
                }}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Importar JSON mcpServers"
              >
                <FileJson className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => startCreate()}
                className="px-2 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Nuevo
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>{servers.length} configurado(s)</span>
            <span className="text-cyan-300 font-mono">{totalConnectedTools} tools activas</span>
          </div>

          {configFile && (
            <div className="text-[10px] font-mono text-slate-500 truncate flex items-center gap-1">
              <FolderOpen className="w-3 h-3 shrink-0" />
              <span title={configFile}>{configFile}</span>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {servers.map((srv) => {
            const isSelected = mode === "edit" && selectedName === srv.config.name;
            const dotClass =
              srv.status === "connected"
                ? "bg-emerald-400"
                : srv.status === "connecting"
                  ? "bg-amber-400 animate-pulse"
                  : srv.status === "error"
                    ? "bg-red-400"
                    : "bg-slate-600";

            return (
              <div
                key={srv.config.name}
                onClick={() => {
                  setMode("edit");
                  setSelectedName(srv.config.name);
                  populateForm(srv);
                  setError(null);
                  setFeedback(null);
                }}
                className={`p-3 rounded-xl border transition cursor-pointer ${
                  isSelected
                    ? "bg-[#1a2232] border-[#00c8ff]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                } ${!srv.config.enabled ? "opacity-60" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                    <span className="font-mono text-xs font-semibold text-white truncate">
                      {srv.config.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-[#090b10] border border-[#252e40] text-slate-300 font-mono">
                      {srv.config.transport}
                    </span>
                    <button
                      type="button"
                      disabled={actionServer === srv.config.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleEnabled(srv);
                      }}
                      className={`w-7 h-4 rounded-full transition relative cursor-pointer ${
                        srv.config.enabled ? "bg-emerald-500" : "bg-slate-700"
                      }`}
                      title={srv.config.enabled ? "Desactivar servidor" : "Activar servidor"}
                    >
                      <span
                        className={`block w-3 h-3 rounded-full bg-white transition-transform ${
                          srv.config.enabled ? "translate-x-3.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="truncate font-mono text-[10px]">
                    {srv.config.transport === "stdio"
                      ? `${srv.config.command ?? ""} ${srv.config.args.join(" ")}`.trim()
                      : srv.config.url}
                  </span>
                  {srv.status === "connected" && (
                    <span className="text-emerald-300 font-mono text-[10px] shrink-0 ml-2">
                      {srv.toolCount} tools
                    </span>
                  )}
                </div>

                {srv.status === "error" && srv.error && (
                  <div className="mt-1 text-[10px] text-red-300 truncate" title={srv.error}>
                    {srv.error}
                  </div>
                )}
              </div>
            );
          })}

          {servers.length === 0 && (
            <div className="text-center text-xs text-slate-500 py-8 px-4 space-y-2">
              <p>Aún no has conectado ningún servidor MCP.</p>
              <p className="text-[11px]">
                Elige un preset rápido a la derecha o pega cualquier JSON <code>mcpServers</code>.
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Main Configuration & Tools Area */}
      <section className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs break-words">
              {error}
            </div>
          )}
          {feedback && (
            <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs">
              {feedback}
            </div>
          )}

          {/* Quick Presets Row */}
          <div className="p-4 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Plantillas rápidas MCP (1 clic para precargar)
              </h3>
              <button
                type="button"
                onClick={() => void loadServers()}
                className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Refrescar estado
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {MCP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => startCreate(preset)}
                  className="p-2.5 rounded-xl bg-[#090b10] border border-[#252e40] hover:border-[#00c8ff] text-left transition cursor-pointer"
                >
                  <div className="text-xs font-semibold text-white">{preset.label}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">
                    {preset.hint}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {mode === "import" ? (
            <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Importar JSON <code>mcpServers</code>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Pega directamente cualquier bloque de configuración de Claude Desktop, Cursor o
                  GitHub (<code>{"{ \"mcpServers\": { ... } }"}</code>).
                </p>
              </div>

              <textarea
                rows={12}
                value={importJson}
                onChange={(e) => setImportJson(e.target.value)}
                placeholder={`{\n  "mcpServers": {\n    "context7": {\n      "command": "npx",\n      "args": ["-y", "@upstash/context7-mcp"]\n    }\n  }\n}`}
                className="w-full px-3 py-2.5 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-100 focus:outline-none"
              />

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMode("edit")}
                  className="px-3.5 py-2 rounded-lg bg-[#171c28] border border-[#252e40] text-xs text-slate-300 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={busy || !importJson.trim()}
                  onClick={() => void handleImport()}
                  className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileJson className="w-3.5 h-3.5" />
                  )}
                  Importar y conectar
                </button>
              </div>
            </div>
          ) : mode === "create" || selectedServer ? (
            <>
              <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-base font-semibold text-white flex items-center gap-2">
                      {mode === "create" ? "Nuevo Servidor MCP" : selectedServer?.config.name}
                      {mode === "edit" && selectedServer && (
                        <span
                          className={`text-[10px] uppercase px-2 py-0.5 rounded-full font-semibold ${
                            selectedServer.status === "connected"
                              ? "bg-emerald-950/70 text-emerald-300 border border-emerald-600/50"
                              : selectedServer.status === "error"
                                ? "bg-red-950/70 text-red-300 border border-red-600/50"
                                : "bg-slate-800 text-slate-300 border border-slate-600"
                          }`}
                        >
                          {selectedServer.status}
                        </span>
                      )}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Las herramientas conectadas quedan expuestas automáticamente a GLaDOS como{" "}
                      <code>mcp__{name || "servidor"}__&lt;tool&gt;</code>.
                    </p>
                  </div>

                  {mode === "edit" && selectedServer && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={actionServer === selectedServer.config.name}
                        onClick={() => void handleConnectToggle(selectedServer)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                          selectedServer.status === "connected"
                            ? "bg-[#171c28] border-[#252e40] hover:border-amber-500 text-slate-200"
                            : "bg-cyan-950/60 border-[#00c8ff]/60 hover:bg-cyan-900/60 text-cyan-200"
                        }`}
                      >
                        {actionServer === selectedServer.config.name ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : selectedServer.status === "connected" ? (
                          <Unplug className="w-3.5 h-3.5" />
                        ) : (
                          <PlugZap className="w-3.5 h-3.5" />
                        )}
                        {selectedServer.status === "connected" ? "Desconectar" : "Conectar"}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDelete(selectedServer.config.name)}
                        className="p-1.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-700/60 text-red-200 cursor-pointer"
                        title="Eliminar servidor MCP"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Nombre (slug)
                    </label>
                    <input
                      type="text"
                      value={name}
                      disabled={mode === "edit"}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="context7"
                      className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white disabled:opacity-60 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Transporte
                    </label>
                    <select
                      value={transport}
                      onChange={(e) => setTransport(e.target.value as McpTransport)}
                      className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                    >
                      <option value="stdio">stdio (proceso local: npx / node / uvx)</option>
                      <option value="http">Streamable HTTP (con fallback SSE)</option>
                      <option value="sse">SSE (Server-Sent Events)</option>
                    </select>
                  </div>
                </div>

                {transport === "stdio" ? (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Comando
                        </label>
                        <input
                          type="text"
                          value={command}
                          onChange={(e) => setCommand(e.target.value)}
                          placeholder="npx"
                          className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Directorio de trabajo (opcional)
                        </label>
                        <input
                          type="text"
                          value={cwd}
                          onChange={(e) => setCwd(e.target.value)}
                          placeholder="C:\Users\..."
                          className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Argumentos (uno por línea)
                        </label>
                        <textarea
                          rows={4}
                          value={argsText}
                          onChange={(e) => setArgsText(e.target.value)}
                          placeholder={`-y\n@upstash/context7-mcp`}
                          className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-100 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Variables de entorno (<code>CLAVE=VALOR</code>)
                        </label>
                        <textarea
                          rows={4}
                          value={envText}
                          onChange={(e) => setEnvText(e.target.value)}
                          placeholder={`GITHUB_PERSONAL_ACCESS_TOKEN=ghp_...`}
                          className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-100 focus:outline-none"
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        URL del servidor MCP
                      </label>
                      <input
                        type="url"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder="https://mcp.example.com/mcp"
                        className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Cabeceras HTTP opcionales (<code>Header: Valor</code>, una por línea)
                      </label>
                      <textarea
                        rows={3}
                        value={headersText}
                        onChange={(e) => setHeadersText(e.target.value)}
                        placeholder={`Authorization: Bearer tu_token`}
                        className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-slate-100 focus:outline-none"
                      />
                    </div>
                  </>
                )}

                <div className="flex flex-wrap items-center gap-5 pt-1">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Conectar automáticamente al arrancar GLaDOS
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireApproval}
                      onChange={(e) => setRequireApproval(e.target.checked)}
                      className="accent-[#ff8c1a]"
                    />
                    <Shield className="w-3.5 h-3.5 text-[#ff8c1a]" />
                    Pedir aprobación HITL (salvo tools read-only)
                  </label>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !name.trim() ||
                      (transport === "stdio" ? !command.trim() : !url.trim())
                    }
                    onClick={() => void handleSave()}
                    className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    Guardar y conectar
                  </button>
                </div>
              </div>

              {/* Discovered MCP Tools */}
              {mode === "edit" && selectedServer && (
                <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-white flex items-center gap-2">
                      <Wrench className="w-4 h-4 text-[#ff8c1a]" />
                      Herramientas descubiertas ({selectedServer.toolCount})
                    </h4>
                    {selectedServer.connectedAt && (
                      <span className="text-[10px] font-mono text-slate-500">
                        Conectado: {new Date(selectedServer.connectedAt).toLocaleTimeString()}
                      </span>
                    )}
                  </div>

                  {selectedServer.tools.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {selectedServer.tools.map((tool) => (
                        <div
                          key={tool.fullName}
                          className="p-3 rounded-xl bg-[#090b10] border border-[#252e40] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[11px] font-semibold text-cyan-300 truncate">
                              {tool.fullName}
                            </span>
                            {tool.readOnlyHint && (
                              <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-700/50 text-emerald-300 shrink-0">
                                read-only
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 line-clamp-2">
                            {tool.description}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500 py-4 text-center">
                      {selectedServer.status === "connected"
                        ? "Este servidor MCP está conectado pero no expone herramientas."
                        : "Conecta el servidor para descubrir sus herramientas automáticamente."}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="text-center text-sm text-slate-500 py-10">
              Elige una plantilla arriba, pulsa <strong>Nuevo</strong> o importa un JSON{" "}
              <code>mcpServers</code> para conectar tu primer servidor MCP.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

