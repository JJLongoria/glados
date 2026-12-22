import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {
  ForgedToolCapabilitySchema,
  ForgedToolDefinitionSchema,
  ForgedToolStatusSchema,
  ForgedToolTestCaseSchema,
  type ForgedToolCapability,
  type ForgedToolDefinition,
  type ForgedToolExecutionLog,
  type ForgedToolStatus,
  type ForgedToolTestCase,
  type ForgedToolTestResult,
  type ForgedToolTestSummary,
} from "@glados/shared";
import type { VaultService } from "../memory/vault.js";

const MUTATING_CAPABILITIES = new Set<ForgedToolCapability>([
  "fs_write",
  "http_post",
  "vault_write",
]);

const SENSITIVE_FILE_REGEX = /(?:^|[\\/])(?:\.env(?:\..+)?|\.git(?:[\\/]|$)|secrets\.enc$|id_rsa)/i;

function slugifyToolName(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/^forge[_-]+/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 48);
  if (!clean || !/^[a-z0-9]/.test(clean)) {
    throw new Error(`Nombre de herramienta no válido: "${raw}". Usa minúsculas, números, _ o -.`);
  }
  return clean;
}

function toFullForgeName(slug: string): string {
  return `forge_${slug.replace(/-/g, "_")}`;
}

function resolveConfinedPath(workspaceRoot: string, relPath: string): string {
  const root = path.resolve(workspaceRoot);
  const target = path.resolve(root, relPath);
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Acceso denegado fuera del workspace: ${relPath}`);
  }
  if (SENSITIVE_FILE_REGEX.test(rel)) {
    throw new Error(`Acceso denegado a ruta sensible: ${relPath}`);
  }
  return target;
}

function assertSafeHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`URL inválida: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Protocolo HTTP no permitido: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  // Block cloud metadata endpoints (SSRF protection)
  if (host === "169.254.169.254" || host === "metadata.google.internal") {
    throw new Error(`Host bloqueado por política SSRF: ${host}`);
  }
  return parsed;
}

const STARTER_FORGED_TOOLS: Array<{
  name: string;
  description: string;
  parametersSchema: Record<string, unknown>;
  code: string;
  capabilities: ForgedToolCapability[];
  readOnly: boolean;
  requiresApproval: boolean;
  status: ForgedToolStatus;
  testCases: ForgedToolTestCase[];
}> = [
  {
    name: "slug_hash",
    description:
      "Convierte un texto en slug URL limpio y calcula su hash SHA-256 corto (ejemplo oficial de Tool Forge).",
    parametersSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Texto de entrada a normalizar" },
      },
      required: ["text"],
    },
    code: `const input = String(args.text || "").trim();
if (!input) throw new Error("El parámetro 'text' es obligatorio.");
const slug = input
  .toLowerCase()
  .normalize("NFD")
  .replace(/[\\u0300-\\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "");
const hash = ctx.crypto.sha256(input).slice(0, 12);
return { slug, hash, combined: slug + "-" + hash };`,
    capabilities: ["crypto"],
    readOnly: true,
    requiresApproval: false,
    status: "approved",
    testCases: [
      {
        name: "Genera slug y hash determinista",
        args: { text: "Cámara de Pruebas Aperture!" },
        expectContains: "camara-de-pruebas-aperture",
        expectJsonKey: "hash",
      },
      {
        name: "Rechaza texto vacío",
        args: { text: "" },
        expectError: true,
      },
    ],
  },
];

export interface ForgedToolSaveInput {
  name: string;
  description: string;
  parametersSchema?: Record<string, unknown>;
  code: string;
  capabilities?: ForgedToolCapability[];
  readOnly?: boolean;
  requiresApproval?: boolean;
  status?: ForgedToolStatus;
  scope?: "global" | "project";
  testCases?: Array<Omit<ForgedToolTestCase, "args"> & { args?: Record<string, unknown> }>;
  createdBy?: "agent" | "user";
}

export interface ForgedToolExecuteContext {
  workspaceRoot: string;
  vault?: VaultService;
  dryRunTest?: boolean;
  timeoutMs?: number;
}

/**
 * Native Tool Forge Service (Phase 25 — CortexOS + OpenClaw defineToolPlugin + Hermes write_approval).
 * Stores forged tool manifests in `~/.glados/tools/` and `<project>/.glados/tools/`, executes them
 * inside a capability-restricted null-prototype `node:vm` sandbox, supports automated test suites,
 * and requires human approval before hot-reloading agent-created tools into `ToolCatalog`.
 */
export class ToolForgeService {
  private readonly globalToolsDir: string;
  private readonly executionLogs: ForgedToolExecutionLog[] = [];

  constructor(homeDir: string, private readonly vault?: VaultService) {
    this.globalToolsDir = path.join(homeDir, "tools");
    this.seedStarterToolsOnce();
  }

  private seedStarterToolsOnce(): void {
    try {
      fs.mkdirSync(this.globalToolsDir, { recursive: true });
      const marker = path.join(this.globalToolsDir, ".seeded-v1");
      if (fs.existsSync(marker)) return;
      for (const tool of STARTER_FORGED_TOOLS) {
        const filePath = path.join(this.globalToolsDir, `${tool.name}.json`);
        if (!fs.existsSync(filePath)) {
          const payload = ForgedToolDefinitionSchema.parse({
            ...tool,
            fullName: toFullForgeName(tool.name),
            scope: "global",
            createdBy: "user",
          });
          const { filePath: _fp, updatedAt: _ua, ...toDisk } = payload;
          fs.writeFileSync(filePath, JSON.stringify(toDisk, null, 2) + "\n", "utf8");
        }
      }
      fs.writeFileSync(marker, new Date().toISOString(), "utf8");
    } catch {
      // non-fatal
    }
  }

  listTools(projectRoot?: string): ForgedToolDefinition[] {
    const map = new Map<string, ForgedToolDefinition>();

    const loadDir = (dir: string, scope: "global" | "project") => {
      if (!fs.existsSync(dir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
        const full = path.join(dir, entry.name);
        try {
          const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
          const stat = fs.statSync(full);
          const slug = slugifyToolName(
            typeof raw.name === "string" && raw.name.trim()
              ? raw.name
              : path.basename(entry.name, ".json")
          );
          const parsed = ForgedToolDefinitionSchema.parse({
            ...raw,
            name: slug,
            fullName: toFullForgeName(slug),
            scope,
            filePath: full,
            updatedAt: stat.mtime.toISOString(),
          });
          // Project-scoped forged tools override global on slug collision
          map.set(parsed.name, parsed);
        } catch {
          // skip malformed tool manifest
        }
      }
    };

    loadDir(this.globalToolsDir, "global");
    if (projectRoot) {
      loadDir(path.join(projectRoot, ".glados", "tools"), "project");
    }

    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  listApprovedTools(projectRoot?: string): ForgedToolDefinition[] {
    return this.listTools(projectRoot).filter((t) => t.status === "approved");
  }

  getTool(nameOrFullName: string, projectRoot?: string): ForgedToolDefinition | undefined {
    const clean = nameOrFullName.trim().toLowerCase();
    const list = this.listTools(projectRoot);
    return list.find(
      (t) =>
        t.name.toLowerCase() === clean ||
        t.fullName.toLowerCase() === clean ||
        t.name.replace(/-/g, "_") === clean.replace(/^forge_/, "")
    );
  }

  saveTool(
    input: ForgedToolSaveInput,
    projectRoot?: string,
    opts?: { enforceDraftForAgents?: boolean }
  ): ForgedToolDefinition {
    const slug = slugifyToolName(input.name);
    const scope = input.scope === "project" && projectRoot ? "project" : "global";
    const targetDir =
      scope === "project" && projectRoot
        ? path.join(projectRoot, ".glados", "tools")
        : this.globalToolsDir;
    fs.mkdirSync(targetDir, { recursive: true });

    const capabilities = (input.capabilities ?? []).map((c) =>
      ForgedToolCapabilitySchema.parse(c)
    );
    const hasMutatingCap = capabilities.some((c) => MUTATING_CAPABILITIES.has(c));
    const readOnly = hasMutatingCap ? false : (input.readOnly ?? true);
    const requiresApproval = hasMutatingCap ? true : (input.requiresApproval ?? false);
    const createdBy = input.createdBy ?? "user";

    // Hermes write_approval security rule: agent-forged/edited code ALWAYS lands in `draft` until human approves!
    const status: ForgedToolStatus =
      opts?.enforceDraftForAgents || createdBy === "agent"
        ? "draft"
        : ForgedToolStatusSchema.parse(input.status ?? "draft");

    const parametersSchema: Record<string, unknown> =
      input.parametersSchema && typeof input.parametersSchema === "object"
        ? {
            type: "object",
            properties: {},
            ...input.parametersSchema,
          }
        : { type: "object", properties: {} };

    const testCases = (input.testCases ?? []).map((tc) =>
      ForgedToolTestCaseSchema.parse(tc)
    );

    const filePath = path.join(targetDir, `${slug}.json`);
    let previousTestSummary: ForgedToolTestSummary | undefined;
    if (fs.existsSync(filePath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ForgedToolDefinition>;
        if (prev.code === input.code) {
          previousTestSummary = prev.lastTestSummary;
        }
      } catch {
        // ignore
      }
    }

    const def = ForgedToolDefinitionSchema.parse({
      name: slug,
      fullName: toFullForgeName(slug),
      description: input.description.trim(),
      parametersSchema,
      code: input.code,
      capabilities: [...new Set(capabilities)],
      readOnly,
      requiresApproval,
      status,
      scope,
      testCases,
      lastTestSummary: previousTestSummary,
      createdBy,
      filePath,
      updatedAt: new Date().toISOString(),
    });

    const { filePath: _fp, updatedAt: _ua, ...toDisk } = def;
    fs.writeFileSync(filePath, JSON.stringify(toDisk, null, 2) + "\n", "utf8");
    return def;
  }

  setStatus(
    name: string,
    status: ForgedToolStatus,
    scope?: "global" | "project",
    projectRoot?: string
  ): ForgedToolDefinition {
    const slug = slugifyToolName(name);
    const existing = this.resolveManifestPath(slug, scope, projectRoot);
    if (!existing) {
      throw new Error(`Herramienta forjada no encontrada: "${name}"`);
    }
    const raw = JSON.parse(fs.readFileSync(existing.filePath, "utf8")) as Record<string, unknown>;
    const updated = ForgedToolDefinitionSchema.parse({
      ...raw,
      name: slug,
      fullName: toFullForgeName(slug),
      scope: existing.scope,
      status: ForgedToolStatusSchema.parse(status),
      filePath: existing.filePath,
      updatedAt: new Date().toISOString(),
    });
    const { filePath: _fp, updatedAt: _ua, ...toDisk } = updated;
    fs.writeFileSync(existing.filePath, JSON.stringify(toDisk, null, 2) + "\n", "utf8");
    return updated;
  }

  deleteTool(name: string, scope?: "global" | "project", projectRoot?: string): boolean {
    const slug = slugifyToolName(name);
    const existing = this.resolveManifestPath(slug, scope, projectRoot);
    if (!existing || !fs.existsSync(existing.filePath)) return false;
    fs.unlinkSync(existing.filePath);
    return true;
  }

  getExecutionLogs(limit = 30): ForgedToolExecutionLog[] {
    return this.executionLogs.slice(0, Math.min(50, Math.max(1, limit)));
  }

  private resolveManifestPath(
    slug: string,
    scope?: "global" | "project",
    projectRoot?: string
  ): { filePath: string; scope: "global" | "project" } | null {
    if (scope === "project" && projectRoot) {
      const p = path.join(projectRoot, ".glados", "tools", `${slug}.json`);
      return fs.existsSync(p) ? { filePath: p, scope: "project" } : null;
    }
    if (scope === "global") {
      const g = path.join(this.globalToolsDir, `${slug}.json`);
      return fs.existsSync(g) ? { filePath: g, scope: "global" } : null;
    }
    if (projectRoot) {
      const p = path.join(projectRoot, ".glados", "tools", `${slug}.json`);
      if (fs.existsSync(p)) return { filePath: p, scope: "project" };
    }
    const g = path.join(this.globalToolsDir, `${slug}.json`);
    if (fs.existsSync(g)) return { filePath: g, scope: "global" };
    return null;
  }

  private recordLog(entry: Omit<ForgedToolExecutionLog, "id" | "createdAt">): void {
    this.executionLogs.unshift({
      id: crypto.randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(),
      ...entry,
    });
    if (this.executionLogs.length > 50) {
      this.executionLogs.length = 50;
    }
  }

  /**
   * Executes a forged tool inside a capability-restricted null-prototype `node:vm` sandbox.
   * Zero access to `process`, `require`, `process.env`, or ungranted filesystem/network APIs.
   */
  async executeTool(
    tool: ForgedToolDefinition,
    args: unknown,
    execCtx: ForgedToolExecuteContext
  ): Promise<{ output: string; logs: string[]; durationMs: number }> {
    const startedAt = Date.now();
    const logs: string[] = [];
    const capSet = new Set<ForgedToolCapability>(tool.capabilities);
    const activeVault = execCtx.vault ?? this.vault;

    const ctxApi: Record<string, unknown> = {
      workspaceRoot: execCtx.workspaceRoot,
      log: (...parts: unknown[]) => {
        if (logs.length < 50) {
          logs.push(
            parts
              .map((p) => (typeof p === "string" ? p : JSON.stringify(p)))
              .join(" ")
              .slice(0, 500)
          );
        }
      },
    };

    if (capSet.has("crypto")) {
      ctxApi.crypto = Object.freeze({
        sha256: (text: string) =>
          crypto.createHash("sha256").update(String(text)).digest("hex"),
        uuid: () => crypto.randomUUID(),
        base64Encode: (text: string) => Buffer.from(String(text), "utf8").toString("base64"),
        base64Decode: (b64: string) => Buffer.from(String(b64), "base64").toString("utf8"),
      });
    }

    if (capSet.has("fs_read") || capSet.has("fs_write")) {
      const fsHelpers: Record<string, unknown> = {};
      if (capSet.has("fs_read")) {
        fsHelpers.readText = (relPath: string) => {
          const abs = resolveConfinedPath(execCtx.workspaceRoot, String(relPath));
          const stat = fs.statSync(abs);
          if (stat.size > 1024 * 1024) {
            throw new Error("Archivo demasiado grande (>1 MB) para tool forjada.");
          }
          return fs.readFileSync(abs, "utf8");
        };
        fsHelpers.exists = (relPath: string) => {
          try {
            const abs = resolveConfinedPath(execCtx.workspaceRoot, String(relPath));
            return fs.existsSync(abs);
          } catch {
            return false;
          }
        };
        fsHelpers.listDir = (relPath = ".") => {
          const abs = resolveConfinedPath(execCtx.workspaceRoot, String(relPath || "."));
          return fs
            .readdirSync(abs, { withFileTypes: true })
            .slice(0, 200)
            .map((e) => ({ name: e.name, kind: e.isDirectory() ? "dir" : "file" }));
        };
      }
      if (capSet.has("fs_write")) {
        fsHelpers.writeText = (relPath: string, content: string) => {
          if (execCtx.dryRunTest) {
            throw new Error("fs.writeText está bloqueado durante dry-run test sin sandbox de escritura.");
          }
          const abs = resolveConfinedPath(execCtx.workspaceRoot, String(relPath));
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, String(content), "utf8");
          return { written: relPath, bytes: Buffer.byteLength(String(content), "utf8") };
        };
      }
      ctxApi.fs = Object.freeze(fsHelpers);
    }

    if (capSet.has("http_get") || capSet.has("http_post")) {
      const httpHelpers: Record<string, unknown> = {};
      if (capSet.has("http_get")) {
        httpHelpers.get = async (rawUrl: string, headers?: Record<string, string>) => {
          const url = assertSafeHttpUrl(String(rawUrl));
          const res = await fetch(url.toString(), {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(15_000),
          });
          const text = (await res.text()).slice(0, 1_000_000);
          return { status: res.status, ok: res.ok, body: text };
        };
      }
      if (capSet.has("http_post")) {
        httpHelpers.post = async (
          rawUrl: string,
          body: unknown,
          headers?: Record<string, string>
        ) => {
          const url = assertSafeHttpUrl(String(rawUrl));
          const isStr = typeof body === "string";
          const res = await fetch(url.toString(), {
            method: "POST",
            headers: {
              ...(isStr ? {} : { "Content-Type": "application/json" }),
              ...(headers ?? {}),
            },
            body: isStr ? body : JSON.stringify(body ?? {}),
            signal: AbortSignal.timeout(15_000),
          });
          const text = (await res.text()).slice(0, 1_000_000);
          return { status: res.status, ok: res.ok, body: text };
        };
      }
      ctxApi.http = Object.freeze(httpHelpers);
    }

    if ((capSet.has("vault_read") || capSet.has("vault_write")) && activeVault) {
      const vaultHelpers: Record<string, unknown> = {};
      if (capSet.has("vault_read")) {
        vaultHelpers.search = (query: string, limit = 8) =>
          activeVault.search(String(query), Math.min(20, Math.max(1, Number(limit) || 8)));
        vaultHelpers.read = (notePath: string) => activeVault.readNote(String(notePath));
      }
      if (capSet.has("vault_write")) {
        vaultHelpers.write = (notePath: string, content: string) => {
          if (execCtx.dryRunTest) {
            throw new Error("vault.write está bloqueado durante pruebas dry-run.");
          }
          return activeVault.writeNote(String(notePath), String(content));
        };
      }
      ctxApi.vault = Object.freeze(vaultHelpers);
    }

    const sandbox = Object.create(null) as Record<string, unknown>;
    sandbox.args = structuredClone(
      args && typeof args === "object" ? args : {}
    );
    sandbox.ctx = Object.freeze(ctxApi);
    sandbox.JSON = JSON;
    sandbox.Math = Math;
    sandbox.Date = Date;
    sandbox.Array = Array;
    sandbox.Object = Object;
    sandbox.String = String;
    sandbox.Number = Number;
    sandbox.Boolean = Boolean;
    sandbox.RegExp = RegExp;
    sandbox.Promise = Promise;
    sandbox.Set = Set;
    sandbox.Map = Map;
    sandbox.Error = Error;
    sandbox.URL = URL;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.encodeURIComponent = encodeURIComponent;
    sandbox.decodeURIComponent = decodeURIComponent;
    sandbox.Intl = Intl;

    const timeoutMs = execCtx.timeoutMs ?? 15_000;
    const argsPreview = JSON.stringify(args ?? {}).slice(0, 240);

    try {
      const vmCtx = vm.createContext(sandbox);
      const wrapped = `(async () => {\n${tool.code}\n})()`;
      const script = new vm.Script(wrapped, {
        filename: `glados-forge-${tool.name}.js`,
      });
      const resultPromise = script.runInContext(vmCtx, { timeout: 5_000 }) as Promise<unknown>;
      const rawResult = await Promise.race([
        resultPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout (${timeoutMs}ms) en herramienta forjada.`)), timeoutMs)
        ),
      ]);

      const output =
        typeof rawResult === "string"
          ? rawResult
          : rawResult === undefined
            ? "(sin valor de retorno)"
            : JSON.stringify(rawResult, null, 2);

      const durationMs = Date.now() - startedAt;
      if (!execCtx.dryRunTest) {
        this.recordLog({
          toolName: tool.fullName,
          argsPreview,
          ok: true,
          outputPreview: output.slice(0, 300),
          durationMs,
        });
      }
      return { output, logs, durationMs };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - startedAt;
      if (!execCtx.dryRunTest) {
        this.recordLog({
          toolName: tool.fullName,
          argsPreview,
          ok: false,
          outputPreview: msg.slice(0, 300),
          durationMs,
        });
      }
      throw new Error(msg);
    }
  }

  /**
   * Executes a forged tool's test suite (or a single ad-hoc customArgs test) inside the sandbox
   * and persists `lastTestSummary` on the tool manifest.
   */
  async testTool(
    name: string,
    opts: {
      workspaceRoot: string;
      projectRoot?: string;
      scope?: "global" | "project";
      customArgs?: Record<string, unknown>;
    }
  ): Promise<{ tool: ForgedToolDefinition; summary: ForgedToolTestSummary }> {
    const slug = slugifyToolName(name);
    const tool = this.getTool(slug, opts.projectRoot);
    if (!tool) {
      throw new Error(`Herramienta forjada no encontrada: "${name}"`);
    }

    const cases: ForgedToolTestCase[] = opts.customArgs
      ? [{ name: "Prueba manual", args: opts.customArgs }]
      : tool.testCases.length > 0
        ? tool.testCases
        : [{ name: "Ejecución básica (args vacíos)", args: {} }];

    const results: ForgedToolTestResult[] = [];
    for (const tc of cases) {
      const started = Date.now();
      try {
        const res = await this.executeTool(tool, tc.args, {
          workspaceRoot: opts.workspaceRoot,
          vault: this.vault,
          dryRunTest: true,
          timeoutMs: 8_000,
        });
        if (tc.expectError) {
          results.push({
            name: tc.name,
            passed: false,
            durationMs: res.durationMs,
            output: res.output.slice(0, 500),
            error: "Se esperaba un error pero la herramienta terminó con éxito.",
          });
          continue;
        }
        let passed = true;
        let failReason: string | undefined;
        if (tc.expectContains && !res.output.includes(tc.expectContains)) {
          passed = false;
          failReason = `La salida no contiene "${tc.expectContains}".`;
        }
        if (passed && tc.expectJsonKey) {
          try {
            const parsed = JSON.parse(res.output) as Record<string, unknown>;
            if (!(tc.expectJsonKey in parsed)) {
              passed = false;
              failReason = `El JSON de salida no incluye la clave "${tc.expectJsonKey}".`;
            }
          } catch {
            passed = false;
            failReason = `Se esperaba JSON con clave "${tc.expectJsonKey}", pero la salida no es JSON válido.`;
          }
        }
        results.push({
          name: tc.name,
          passed,
          durationMs: res.durationMs,
          output: res.output.slice(0, 600),
          error: failReason,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (tc.expectError) {
          results.push({
            name: tc.name,
            passed: true,
            durationMs: Date.now() - started,
            output: `Error esperado capturado: ${msg}`,
          });
        } else {
          results.push({
            name: tc.name,
            passed: false,
            durationMs: Date.now() - started,
            error: msg,
          });
        }
      }
    }

    const passedCount = results.filter((r) => r.passed).length;
    const summary: ForgedToolTestSummary = {
      ranAt: new Date().toISOString(),
      passed: passedCount,
      total: results.length,
      allPassed: passedCount === results.length,
      results,
    };

    // Persist test summary on disk only when running the full testCases suite
    if (!opts.customArgs && tool.filePath && fs.existsSync(tool.filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(tool.filePath, "utf8")) as Record<string, unknown>;
        raw.lastTestSummary = summary;
        fs.writeFileSync(tool.filePath, JSON.stringify(raw, null, 2) + "\n", "utf8");
      } catch {
        // non-fatal
      }
    }

    const refreshed = this.getTool(slug, opts.projectRoot) ?? {
      ...tool,
      lastTestSummary: summary,
    };
    return { tool: refreshed, summary };
  }
}

