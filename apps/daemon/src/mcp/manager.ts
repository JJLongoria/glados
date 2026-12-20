import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import {
  McpServerConfigSchema,
  type McpServerConfig,
  type McpServerStatus,
  type McpToolInfo,
} from "@glados/shared";

interface ManagedConnection {
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;
  tools: McpToolInfo[];
  connectedAt: string;
}

interface ServerRuntimeState {
  status: "disconnected" | "connecting" | "connected" | "error";
  error: string | null;
  connection: ManagedConnection | null;
  connectingPromise: Promise<McpServerStatus> | null;
}

export function slugifyMcpName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!slug || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
    throw new Error(`Invalid MCP server name "${raw}". Use lowercase letters, numbers, hyphens, or underscores.`);
  }
  return slug;
}

export function sanitizeMcpToolSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
}

function normalizeWindowsCommand(command: string): string {
  if (process.platform !== "win32") return command;
  const trimmed = command.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "npx" || lower === "npm" || lower === "pnpm" || lower === "yarn") {
    return `${trimmed}.cmd`;
  }
  return trimmed;
}

function sanitizeInputSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "object", properties: {} };
  }
  const obj = { ...(raw as Record<string, unknown>) };
  if (!obj.type) obj.type = "object";
  if (obj.type === "object" && (!obj.properties || typeof obj.properties !== "object")) {
    obj.properties = {};
  }
  return obj;
}

function buildSafeProcessEnv(extra: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (typeof val === "string") {
      merged[key] = val;
    }
  }
  for (const [key, val] of Object.entries(extra)) {
    merged[key] = val;
  }
  return merged;
}

export function parseMcpServersJsonImport(rawJson: string): McpServerConfig[] {
  const parsed = JSON.parse(rawJson) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Expected a JSON object.");
  }

  const root = parsed as Record<string, unknown>;
  const mapSource =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : !Array.isArray(root.servers)
        ? root
        : null;

  const configs: McpServerConfig[] = [];

  if (Array.isArray(root.servers)) {
    for (const item of root.servers) {
      configs.push(McpServerConfigSchema.parse(item));
    }
    return configs;
  }

  if (!mapSource) {
    throw new Error('Expected {"mcpServers": { ... }} or {"servers": [...]}.');
  }

  for (const [rawName, rawEntry] of Object.entries(mapSource)) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const entry = rawEntry as Record<string, unknown>;
    const name = slugifyMcpName(rawName);
    const hasUrl = typeof entry.url === "string" && entry.url.trim().length > 0;
    const rawType = typeof entry.type === "string" ? entry.type.toLowerCase() : typeof entry.transport === "string" ? entry.transport.toLowerCase() : "";
    const transport: "stdio" | "http" | "sse" =
      rawType === "sse"
        ? "sse"
        : rawType === "http" || rawType === "streamable-http" || rawType === "streamablehttp" || hasUrl
          ? "http"
          : "stdio";

    const cfg = McpServerConfigSchema.parse({
      name,
      transport,
      enabled: typeof entry.disabled === "boolean" ? !entry.disabled : typeof entry.enabled === "boolean" ? entry.enabled : true,
      command: typeof entry.command === "string" ? entry.command : undefined,
      args: Array.isArray(entry.args) ? entry.args.map((a) => String(a)) : [],
      env:
        entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)
          ? Object.fromEntries(Object.entries(entry.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
          : {},
      cwd: typeof entry.cwd === "string" ? entry.cwd : undefined,
      url: hasUrl ? String(entry.url).trim() : undefined,
      headers:
        entry.headers && typeof entry.headers === "object" && !Array.isArray(entry.headers)
          ? Object.fromEntries(Object.entries(entry.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
          : {},
      requireApproval: typeof entry.requireApproval === "boolean" ? entry.requireApproval : true,
    });
    configs.push(cfg);
  }

  if (configs.length === 0) {
    throw new Error("No valid MCP server entries found in JSON.");
  }
  return configs;
}

/**
 * Manages Model Context Protocol (MCP) client connections (stdio, Streamable HTTP, SSE),
 * persists configuration in `~/.glados/mcp.json`, and exposes discovered tools dynamically.
 */
export class McpManager {
  private readonly configs = new Map<string, McpServerConfig>();
  private readonly runtime = new Map<string, ServerRuntimeState>();

  constructor(private readonly mcpConfigFile: string) {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.mcpConfigFile)) return;
    try {
      const raw = fs.readFileSync(this.mcpConfigFile, "utf8");
      const parsed = JSON.parse(raw) as { servers?: unknown[] };
      const list = Array.isArray(parsed.servers) ? parsed.servers : [];
      for (const item of list) {
        const res = McpServerConfigSchema.safeParse(item);
        if (res.success) {
          this.configs.set(res.data.name, res.data);
          this.ensureRuntime(res.data.name);
        }
      }
    } catch {
      // ignore corrupted file on startup
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.mcpConfigFile), { recursive: true });
    const payload = {
      servers: [...this.configs.values()].sort((a, b) => a.name.localeCompare(b.name)),
    };
    fs.writeFileSync(this.mcpConfigFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
  }

  private ensureRuntime(name: string): ServerRuntimeState {
    let state = this.runtime.get(name);
    if (!state) {
      state = {
        status: "disconnected",
        error: null,
        connection: null,
        connectingPromise: null,
      };
      this.runtime.set(name, state);
    }
    return state;
  }

  getServerStatus(name: string): McpServerStatus | undefined {
    const config = this.configs.get(name);
    if (!config) return undefined;
    const state = this.ensureRuntime(name);
    return {
      config,
      status: state.status,
      error: state.error,
      toolCount: state.connection?.tools.length ?? 0,
      tools: state.connection?.tools ?? [],
      connectedAt: state.connection?.connectedAt ?? null,
    };
  }

  listStatuses(): McpServerStatus[] {
    return [...this.configs.keys()]
      .sort()
      .map((name) => this.getServerStatus(name)!)
      .filter(Boolean);
  }

  listConnectedTools(): Array<McpToolInfo & { requireApproval: boolean }> {
    const result: Array<McpToolInfo & { requireApproval: boolean }> = [];
    for (const [name, cfg] of this.configs.entries()) {
      if (!cfg.enabled) continue;
      const state = this.runtime.get(name);
      if (state?.status !== "connected" || !state.connection) continue;
      for (const tool of state.connection.tools) {
        result.push({
          ...tool,
          requireApproval: cfg.requireApproval && !tool.readOnlyHint,
        });
      }
    }
    return result;
  }

  findTool(fullName: string): (McpToolInfo & { requireApproval: boolean }) | undefined {
    return this.listConnectedTools().find((t) => t.fullName === fullName);
  }

  async upsertServer(rawInput: McpServerConfig, autoConnect = true): Promise<McpServerStatus> {
    const validated = McpServerConfigSchema.parse({
      ...rawInput,
      name: slugifyMcpName(rawInput.name),
    });

    if (validated.transport === "stdio" && !validated.command?.trim()) {
      throw new Error('MCP stdio server requires a "command" (e.g. "npx" or "node").');
    }
    if ((validated.transport === "http" || validated.transport === "sse") && !validated.url?.trim()) {
      throw new Error('MCP HTTP/SSE server requires a valid "url".');
    }

    await this.disconnect(validated.name);
    this.configs.set(validated.name, validated);
    this.ensureRuntime(validated.name);
    this.persist();

    if (validated.enabled && autoConnect) {
      return this.connect(validated.name);
    }
    return this.getServerStatus(validated.name)!;
  }

  async importJson(rawJson: string, autoConnect = true): Promise<McpServerStatus[]> {
    const imported = parseMcpServersJsonImport(rawJson);
    const statuses: McpServerStatus[] = [];
    for (const cfg of imported) {
      statuses.push(await this.upsertServer(cfg, autoConnect));
    }
    return statuses;
  }

  async setEnabled(name: string, enabled: boolean): Promise<McpServerStatus> {
    const existing = this.configs.get(name);
    if (!existing) throw new Error(`MCP server "${name}" not found.`);
    const updated = { ...existing, enabled };
    this.configs.set(name, updated);
    this.persist();
    if (enabled) {
      return this.connect(name);
    }
    await this.disconnect(name);
    return this.getServerStatus(name)!;
  }

  async removeServer(name: string): Promise<boolean> {
    if (!this.configs.has(name)) return false;
    await this.disconnect(name);
    this.configs.delete(name);
    this.runtime.delete(name);
    this.persist();
    return true;
  }

  async connect(name: string): Promise<McpServerStatus> {
    const config = this.configs.get(name);
    if (!config) {
      throw new Error(`MCP server "${name}" not found.`);
    }

    const state = this.ensureRuntime(name);
    if (state.connectingPromise) {
      return state.connectingPromise;
    }

    await this.disconnect(name);

    state.status = "connecting";
    state.error = null;

    state.connectingPromise = (async () => {
      let stderrTail = "";
      let transport:
        | StdioClientTransport
        | StreamableHTTPClientTransport
        | SSEClientTransport
        | null = null;
      let client: Client | null = null;

      try {
        client = new Client(
          { name: "glados-agentic-os", version: "0.1.0" },
          { capabilities: {} }
        );

        if (config.transport === "stdio") {
          const cmd = normalizeWindowsCommand(config.command!);
          const stdioTransport = new StdioClientTransport({
            command: cmd,
            args: config.args,
            env: buildSafeProcessEnv(config.env),
            cwd: config.cwd?.trim() || undefined,
            stderr: "pipe",
          });
          stdioTransport.stderr?.on("data", (chunk: Buffer) => {
            stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1000);
          });
          transport = stdioTransport;
          await client.connect(transport);
        } else if (config.transport === "sse") {
          const url = new URL(config.url!);
          transport = new SSEClientTransport(url, {
            requestInit: Object.keys(config.headers).length > 0 ? { headers: config.headers } : undefined,
          });
          await client.connect(transport);
        } else {
          // Streamable HTTP with graceful fallback to legacy SSE
          const url = new URL(config.url!);
          const requestInit =
            Object.keys(config.headers).length > 0 ? { headers: config.headers } : undefined;
          try {
            transport = new StreamableHTTPClientTransport(url, { requestInit });
            await client.connect(transport);
          } catch (httpErr) {
            try {
              await transport?.close();
            } catch {
              // ignore
            }
            client = new Client(
              { name: "glados-agentic-os", version: "0.1.0" },
              { capabilities: {} }
            );
            try {
              transport = new SSEClientTransport(url, { requestInit });
              await client.connect(transport);
            } catch {
              throw httpErr;
            }
          }
        }

        const listed = await client.listTools();
        const usedNames = new Set<string>();
        const tools: McpToolInfo[] = (listed.tools ?? []).map((t) => {
          let seg = sanitizeMcpToolSegment(t.name);
          let fullName = `mcp__${config.name}__${seg}`;
          let suffix = 2;
          while (usedNames.has(fullName)) {
            fullName = `mcp__${config.name}__${seg}_${suffix++}`;
          }
          usedNames.add(fullName);

          const annotations = (t as { annotations?: { readOnlyHint?: boolean } }).annotations;
          return {
            fullName,
            serverName: config.name,
            originalName: t.name,
            description: t.description?.trim() || `MCP tool ${t.name} from ${config.name}`,
            inputSchema: sanitizeInputSchema(t.inputSchema),
            readOnlyHint: annotations?.readOnlyHint === true ? true : undefined,
          };
        });

        transport.onclose = () => {
          if (state.connection?.transport === transport) {
            state.connection = null;
            if (state.status === "connected") {
              state.status = "disconnected";
            }
          }
        };

        state.connection = {
          client,
          transport,
          tools,
          connectedAt: new Date().toISOString(),
        };
        state.status = "connected";
        state.error = null;
      } catch (err) {
        try {
          await client?.close();
        } catch {
          // ignore
        }
        try {
          await transport?.close();
        } catch {
          // ignore
        }
        const msg = err instanceof Error ? err.message : String(err);
        state.connection = null;
        state.status = "error";
        state.error = stderrTail.trim() ? `${msg} (${stderrTail.trim().slice(-300)})` : msg;
      } finally {
        state.connectingPromise = null;
      }

      return this.getServerStatus(name)!;
    })();

    return state.connectingPromise;
  }

  async disconnect(name: string): Promise<void> {
    const state = this.runtime.get(name);
    if (!state) return;
    const conn = state.connection;
    state.connection = null;
    state.status = "disconnected";
    state.error = null;
    if (conn) {
      try {
        await conn.client.close();
      } catch {
        // ignore
      }
      try {
        await conn.transport.close();
      } catch {
        // ignore
      }
    }
  }

  connectAllEnabledBackground(): void {
    for (const cfg of this.configs.values()) {
      if (cfg.enabled) {
        void this.connect(cfg.name).catch(() => {});
      }
    }
  }

  async closeAll(): Promise<void> {
    const names = [...this.configs.keys()];
    await Promise.all(names.map((n) => this.disconnect(n)));
  }

  async callTool(fullName: string, args: Record<string, unknown>): Promise<{ output: string; isError: boolean }> {
    const toolInfo = this.findTool(fullName);
    if (!toolInfo) {
      return {
        output: `MCP tool "${fullName}" is not currently connected or available.`,
        isError: true,
      };
    }

    const state = this.runtime.get(toolInfo.serverName);
    if (!state?.connection) {
      return {
        output: `MCP server "${toolInfo.serverName}" is disconnected.`,
        isError: true,
      };
    }

    try {
      const response = await state.connection.client.callTool({
        name: toolInfo.originalName,
        arguments: args,
      });

      const contentBlocks = Array.isArray(response.content) ? response.content : [];
      const parts: string[] = [];

      for (const block of contentBlocks) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") {
          parts.push(b.text);
        } else if (b.type === "resource" && b.resource && typeof b.resource === "object") {
          const resObj = b.resource as Record<string, unknown>;
          if (typeof resObj.text === "string") {
            parts.push(resObj.text);
          } else {
            parts.push(JSON.stringify(resObj, null, 2));
          }
        } else if (b.type === "image") {
          parts.push(`[Image content: ${String(b.mimeType ?? "image")}]`);
        } else {
          parts.push(JSON.stringify(b));
        }
      }

      if (parts.length === 0 && "structuredContent" in response && response.structuredContent) {
        parts.push(JSON.stringify(response.structuredContent, null, 2));
      }

      const output = parts.join("\n").trim() || "(MCP tool returned empty output)";
      return {
        output,
        isError: Boolean(response.isError),
      };
    } catch (err) {
      return {
        output: `MCP call error (${fullName}): ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }
  }
}

