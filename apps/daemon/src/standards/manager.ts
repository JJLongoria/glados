import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import type {
  AgentDefinition,
  HookConfigEntry,
  HookEventName,
  HookExecutionLog,
  McpServerConfig,
  McpTransport,
  ProjectInstructionLayer,
  ProjectMcpDiscoveredServer,
  ProjectModularRule,
  ProjectOutputStyle,
  ProjectPermissionRules,
  ProjectSlashCommand,
  ProjectStandardsSnapshot,
  SkillDefinition,
  SkillSummary,
  StandardOrigin,
} from "@glados/shared";
import { HookRunner, type HookRunAggregateResult, type HookRunInput } from "./hooks.js";
import {
  evaluatePermissionRules,
  globMatch,
  normalizeStandardToolName,
  type PermissionEvaluation,
} from "./permissions.js";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const MAX_IMPORT_DEPTH = 5;
const MAX_INSTRUCTION_CHARS = 18_000;
const MAX_SINGLE_FILE_CHARS = 16_000;

interface InternalInstructionLayer extends ProjectInstructionLayer {
  content: string;
}

interface InternalModularRule extends ProjectModularRule {
  content: string;
}

interface InternalSlashCommand extends ProjectSlashCommand {
  template: string;
}

interface InternalOutputStyle extends ProjectOutputStyle {
  instructions: string;
}

interface InternalMcpServer extends ProjectMcpDiscoveredServer {
  rawConfig: McpServerConfig;
}

export interface ResolvedProjectStandards {
  snapshot: ProjectStandardsSnapshot;
  instructionLayers: InternalInstructionLayer[];
  rules: InternalModularRule[];
  skills: SkillDefinition[];
  commands: InternalSlashCommand[];
  outputStyles: InternalOutputStyle[];
  agents: AgentDefinition[];
  mcpServers: InternalMcpServer[];
  permissions: ProjectPermissionRules;
  hooks: HookConfigEntry[];
}

interface TrustFileShape {
  trustedRoots: string[];
}

function normalizeRoot(dir: string): string {
  return path.resolve(dir).replace(/[\\/]+$/, "");
}

function parseFrontmatter(raw: string): { meta: Record<string, unknown>; body: string } {
  const m = raw.match(FRONTMATTER_REGEX);
  if (!m?.[1]) return { meta: {}, body: raw };
  try {
    const parsed = YAML.parse(m[1]) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { meta: parsed as Record<string, unknown>, body: raw.slice(m[0].length) };
    }
  } catch {
    // ignore malformed YAML frontmatter
  }
  return { meta: {}, body: raw.slice(m[0].length) };
}

function toStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Expands Claude Code `@path/to/file.md` imports outside fenced code blocks,
 * bounded strictly within `projectRoot`, deduplicated, and capped at MAX_IMPORT_DEPTH.
 */
export function expandAtImports(
  content: string,
  baseDir: string,
  projectRoot: string,
  depth = 0,
  visited = new Set<string>(),
  resolvedLog: string[] = []
): { content: string; importsResolved: string[] } {
  if (depth >= MAX_IMPORT_DEPTH) {
    return { content, importsResolved: resolvedLog };
  }

  const rootResolved = path.resolve(projectRoot);
  const lines = content.split(/\r?\n/);
  const outLines: string[] = [];
  let inCodeFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      outLines.push(line);
      continue;
    }

    if (inCodeFence) {
      outLines.push(line);
      continue;
    }

    // Match `@./docs/arch.md`, `@docs/rules.md`, etc. (avoiding emails like `user@domain.com` and `@agent` mentions without path/ext)
    const matches = [...line.matchAll(/(?:^|[\s(])@((?:\.\.?\/)?[A-Za-z0-9_./-]+\.(?:md|mdc|txt|json|ya?ml))/g)];
    if (matches.length === 0) {
      outLines.push(line);
      continue;
    }

    outLines.push(line);
    for (const m of matches) {
      const refPath = m[1]!;
      const candidate = path.resolve(baseDir, refPath);
      const relCheck = path.relative(rootResolved, candidate);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
      if (visited.has(candidate) || !fs.existsSync(candidate)) continue;
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile() || stat.size > 128 * 1024) continue;
        visited.add(candidate);
        const relPosix = relCheck.replace(/\\/g, "/");
        resolvedLog.push(relPosix);
        const rawImported = fs.readFileSync(candidate, "utf8").slice(0, MAX_SINGLE_FILE_CHARS);
        const nested = expandAtImports(
          rawImported,
          path.dirname(candidate),
          rootResolved,
          depth + 1,
          visited,
          resolvedLog
        );
        outLines.push(
          `\n<!-- @import ${relPosix} -->\n${nested.content.trim()}\n<!-- /@import ${relPosix} -->`
        );
      } catch {
        // skip unreadable import
      }
    }
  }

  return { content: outLines.join("\n"), importsResolved: resolvedLog };
}

function normalizeHookEventName(rawEvent: string): HookEventName | null {
  switch (rawEvent) {
    case "SessionStart":
      return "SessionStart";
    case "UserPromptSubmit":
    case "BeforeAgent":
      return "UserPromptSubmit";
    case "PreToolUse":
    case "BeforeTool":
      return "PreToolUse";
    case "PostToolUse":
    case "AfterTool":
      return "PostToolUse";
    case "PreCompact":
    case "PreCompress":
      return "PreCompact";
    case "Stop":
    case "AfterAgent":
      return "Stop";
    default:
      return null;
  }
}

function parseSimpleTomlCommand(raw: string): { description: string; template: string } {
  const descMatch = raw.match(/^\s*description\s*=\s*"([^"]*)"/m);
  const tripleMatch = raw.match(/^\s*prompt\s*=\s*"""([\s\S]*?)"""/m);
  const singleMatch = raw.match(/^\s*prompt\s*=\s*"([^"]*)"/m);
  const template = (tripleMatch?.[1] ?? singleMatch?.[1] ?? raw).trim();
  const description = descMatch?.[1]?.trim() || template.split(/\r?\n/)[0]?.slice(0, 120) || "Comando";
  return { description, template };
}

function expandEnvPlaceholders(value: string, projectRoot: string): string {
  return value
    .replace(/\$\{CLAUDE_PROJECT_DIR\}/g, projectRoot)
    .replace(/\$\{GLADOS_PROJECT_DIR\}/g, projectRoot)
    .replace(/\$\{env:([A-Za-z0-9_]+)\}/g, (_m, k: string) => process.env[k] ?? "");
}

/**
 * Unified Open Agentic Standards Interoperability Engine (Phase 16).
 *
 * Precedence rule:
 *   Native GLaDOS (`GLADOS.md`, `GLADOS.local.md`, `.glados/`) ALWAYS wins on collisions
 *   while seamlessly discovering and interoperating with:
 *   - Claude Code (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/{rules,skills,commands,agents,settings*.json}`, `.mcp.json`)
 *   - Open Agentic Standard (`AGENTS.md`, `AGENTS.override.md`, `.agents/{rules,skills,commands,agents}`)
 *   - Gemini CLI (`GEMINI.md`, `.gemini/{rules,skills,commands,agents,settings.json}`)
 *   - Cursor (`.cursor/rules/*.mdc`) & GitHub Copilot (`.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`)
 */
export class ProjectStandardsService {
  private readonly homeDir: string;
  private readonly userHomeDir: string;
  private readonly includeExternalUserHomes: boolean;
  private readonly trustFile: string;
  private readonly userSettingsFile: string;
  private readonly hookRunner = new HookRunner();
  private trustedRoots = new Set<string>();

  constructor(
    homeDir: string,
    options?: {
      userHomeDir?: string;
      includeExternalUserHomes?: boolean;
    }
  ) {
    this.homeDir = normalizeRoot(homeDir);
    this.userHomeDir = normalizeRoot(options?.userHomeDir ?? os.homedir());
    this.includeExternalUserHomes = options?.includeExternalUserHomes ?? true;
    this.trustFile = path.join(this.homeDir, "project-trust.json");
    this.userSettingsFile = path.join(this.homeDir, "settings.json");
    this.loadTrust();
  }

  private loadTrust(): void {
    try {
      if (!fs.existsSync(this.trustFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.trustFile, "utf8")) as TrustFileShape;
      if (Array.isArray(parsed.trustedRoots)) {
        this.trustedRoots = new Set(parsed.trustedRoots.map((r) => normalizeRoot(r).toLowerCase()));
      }
    } catch {
      this.trustedRoots = new Set();
    }
  }

  private saveTrust(): void {
    fs.mkdirSync(path.dirname(this.trustFile), { recursive: true });
    const data: TrustFileShape = { trustedRoots: [...this.trustedRoots] };
    fs.writeFileSync(this.trustFile, JSON.stringify(data, null, 2), "utf8");
  }

  isTrusted(projectRoot: string): boolean {
    return this.trustedRoots.has(normalizeRoot(projectRoot).toLowerCase());
  }

  setTrusted(projectRoot: string, trusted: boolean): boolean {
    const key = normalizeRoot(projectRoot).toLowerCase();
    if (trusted) {
      this.trustedRoots.add(key);
    } else {
      this.trustedRoots.delete(key);
    }
    this.saveTrust();
    return this.isTrusted(projectRoot);
  }

  getHookLogs(projectRoot: string): HookExecutionLog[] {
    return this.hookRunner.getLogs(normalizeRoot(projectRoot));
  }

  /**
   * Discovers and merges all open agentic standards for `projectRoot`.
   */
  resolve(projectRoot: string): ResolvedProjectStandards {
    const root = normalizeRoot(projectRoot);
    const exists = Boolean(root && fs.existsSync(root));
    const trusted = this.isTrusted(root);
    const detected = new Set<string>();

    const instructionLayers: InternalInstructionLayer[] = [];
    const rulesByName = new Map<string, InternalModularRule>();
    const skillsByName = new Map<string, SkillDefinition>();
    const commandsByName = new Map<string, InternalSlashCommand>();
    const outputStylesByName = new Map<string, InternalOutputStyle>();
    const agentsByName = new Map<string, AgentDefinition>();
    const mcpByName = new Map<string, InternalMcpServer>();

    const permissions: ProjectPermissionRules = {
      allow: [],
      ask: [],
      deny: [],
      sources: [],
    };
    const hooks: HookConfigEntry[] = [];

    const addMcpServerMap = (
      servers: Record<
        string,
        {
          command?: string;
          args?: string[];
          env?: Record<string, string>;
          url?: string;
          type?: string;
          transport?: string;
          headers?: Record<string, string>;
        }
      >,
      sourceFile: string,
      origin: StandardOrigin
    ) => {
      for (const [srvName, cfg] of Object.entries(servers)) {
        if (!cfg || typeof cfg !== "object") continue;
        const transport: McpTransport =
          cfg.url || cfg.type === "http" || cfg.transport === "http"
            ? cfg.type === "sse" || cfg.transport === "sse"
              ? "sse"
              : "http"
            : "stdio";
        const envExpanded: Record<string, string> = {};
        for (const [k, v] of Object.entries(cfg.env ?? {})) {
          envExpanded[k] = expandEnvPlaceholders(String(v), root);
        }
        const commandExpanded = cfg.command ? expandEnvPlaceholders(cfg.command, root) : undefined;
        const argsExpanded = Array.isArray(cfg.args)
          ? cfg.args.map((a) => expandEnvPlaceholders(String(a), root))
          : undefined;
        const urlExpanded = cfg.url ? expandEnvPlaceholders(cfg.url, root) : undefined;

        const rawConfig: McpServerConfig = {
          name: srvName,
          enabled: true,
          transport,
          command: commandExpanded,
          args: argsExpanded ?? [],
          env: envExpanded,
          cwd: root,
          url: urlExpanded,
          headers: cfg.headers ?? {},
          requireApproval: true,
        };

        mcpByName.set(srvName, {
          name: srvName,
          sourceFile,
          origin,
          transport,
          command: commandExpanded,
          args: argsExpanded,
          url: urlExpanded,
          envKeys: Object.keys(envExpanded),
          rawConfig,
        });
      }
    };

    const loadRulesFromDir = (
      absDir: string,
      baseForRel: string,
      displayPrefix: string,
      origin: StandardOrigin,
      scope: "global" | "project",
      exts: string[],
      badge: string
    ) => {
      if (!fs.existsSync(absDir)) return;
      const files = this.walkMatchingFiles(absDir, exts);
      if (files.length > 0) detected.add(badge);
      for (const absFile of files) {
        try {
          const raw = fs.readFileSync(absFile, "utf8").trim();
          if (!raw) continue;
          const { meta, body } = parseFrontmatter(raw);
          const relToDir = path.relative(absDir, absFile).replace(/\\/g, "/");
          const relDisplay = displayPrefix
            ? `${displayPrefix}/${relToDir}`
            : path.relative(baseForRel, absFile).replace(/\\/g, "/");
          const baseName = relToDir.replace(/\.(instructions\.md|mdc|md)$/i, "");
          const globs = [
            ...toStringArray(meta.paths),
            ...toStringArray(meta.globs),
            ...toStringArray(meta.applyTo),
          ];
          const alwaysApply =
            typeof meta.alwaysApply === "boolean" ? meta.alwaysApply : globs.length === 0;
          const description =
            typeof meta.description === "string" && meta.description.trim()
              ? meta.description.trim()
              : baseName;

          rulesByName.set(baseName.toLowerCase(), {
            id: `${scope}:${origin}:${baseName}`,
            name: baseName,
            relativePath: relDisplay,
            origin,
            scope,
            description,
            globs,
            alwaysApply,
            content: body.trim().slice(0, 8000),
          });
        } catch {
          // ignore malformed rule file
        }
      }
    };

    const loadSkillsFromDir = (
      absDir: string,
      source: "glados" | "workspace",
      badge: string
    ) => {
      if (!fs.existsSync(absDir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillDir = path.join(absDir, entry.name);
        const skillMd = path.join(skillDir, "SKILL.md");
        if (!fs.existsSync(skillMd)) continue;
        detected.add(badge);
        try {
          const raw = fs.readFileSync(skillMd, "utf8");
          const stat = fs.statSync(skillMd);
          const { meta, body } = parseFrontmatter(raw);
          const name = (
            typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : entry.name
          )
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-");
          const description =
            typeof meta.description === "string" && meta.description.trim()
              ? meta.description.trim()
              : body.trim().split(/\r?\n/)[0]?.slice(0, 180) || `Skill ${name}`;
          const tags = toStringArray(meta.tags);
          const companionFiles = fs
            .readdirSync(skillDir)
            .filter((f) => f !== "SKILL.md" && !f.startsWith("."));

          skillsByName.set(name, {
            name,
            description,
            enabled: true,
            tags,
            source,
            filePath: skillMd,
            dirPath: skillDir,
            companionFiles,
            updatedAt: stat.mtime.toISOString(),
            instructions: body.trim(),
            rawMarkdown: raw,
          });
        } catch {
          // ignore broken SKILL.md
        }
      }
    };

    const loadCommandsFromDir = (
      absDir: string,
      baseForRel: string,
      displayPrefix: string,
      origin: StandardOrigin,
      scope: "global" | "project",
      exts: string[],
      badge: string
    ) => {
      if (!fs.existsSync(absDir)) return;
      const files = this.walkMatchingFiles(absDir, exts);
      if (files.length > 0) detected.add(badge);
      for (const absFile of files) {
        try {
          const raw = fs.readFileSync(absFile, "utf8").trim();
          if (!raw) continue;
          const relToDir = path.relative(absDir, absFile).replace(/\\/g, "/");
          const relDisplay = displayPrefix
            ? `${displayPrefix}/${relToDir}`
            : path.relative(baseForRel, absFile).replace(/\\/g, "/");
          const isToml = absFile.toLowerCase().endsWith(".toml");
          const slug = relToDir
            .replace(/\.(md|toml)$/i, "")
            .split("/")
            .map((seg) => seg.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-"))
            .join(":");

          if (isToml) {
            const parsed = parseSimpleTomlCommand(raw);
            commandsByName.set(slug, {
              name: slug,
              description: parsed.description,
              argumentHint: null,
              relativePath: relDisplay,
              origin,
              scope,
              allowedTools: [],
              model: null,
              template: parsed.template,
            });
          } else {
            const { meta, body } = parseFrontmatter(raw);
            const description =
              typeof meta.description === "string" && meta.description.trim()
                ? meta.description.trim()
                : body.trim().split(/\r?\n/)[0]?.replace(/^#+\s*/, "").slice(0, 140) ||
                  `Comando /${slug}`;
            const argumentHint =
              typeof meta["argument-hint"] === "string"
                ? meta["argument-hint"].trim()
                : typeof meta.argumentHint === "string"
                  ? meta.argumentHint.trim()
                  : null;
            const allowedTools = toStringArray(meta["allowed-tools"] ?? meta.allowedTools).map(
              normalizeStandardToolName
            );
            const model = typeof meta.model === "string" ? meta.model.trim() : null;

            commandsByName.set(slug, {
              name: slug,
              description,
              argumentHint,
              relativePath: relDisplay,
              origin,
              scope,
              allowedTools,
              model,
              template: body.trim(),
            });
          }
        } catch {
          // ignore broken command file
        }
      }
    };

    const loadOutputStylesFromDir = (
      absDir: string,
      baseForRel: string,
      displayPrefix: string,
      origin: StandardOrigin,
      scope: "global" | "project",
      badge: string
    ) => {
      if (!fs.existsSync(absDir)) return;
      const files = this.walkMatchingFiles(absDir, [".md"]);
      if (files.length > 0) detected.add(badge);
      for (const absFile of files) {
        try {
          const raw = fs.readFileSync(absFile, "utf8").trim();
          if (!raw) continue;
          const { meta, body } = parseFrontmatter(raw);
          const relToDir = path.relative(absDir, absFile).replace(/\\/g, "/");
          const relDisplay = displayPrefix
            ? `${displayPrefix}/${relToDir}`
            : path.relative(baseForRel, absFile).replace(/\\/g, "/");
          const name = (
            typeof meta.name === "string" && meta.name.trim()
              ? meta.name.trim()
              : path.basename(absFile, ".md")
          )
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-");
          const description =
            typeof meta.description === "string" && meta.description.trim()
              ? meta.description.trim()
              : body.trim().split(/\r?\n/)[0]?.replace(/^#+\s*/, "").slice(0, 140) ||
                `Estilo ${name}`;

          outputStylesByName.set(name, {
            name,
            description,
            relativePath: relDisplay,
            origin,
            scope,
            instructions: body.trim().slice(0, 6000),
          });
        } catch {
          // ignore broken output style
        }
      }
    };

    const loadAgentsFromDir = (
      absDir: string,
      origin: StandardOrigin,
      badge: string
    ) => {
      if (!fs.existsSync(absDir)) return;
      const files = this.walkMatchingFiles(absDir, [".md"]);
      if (files.length > 0) detected.add(badge);
      for (const absFile of files) {
        try {
          const raw = fs.readFileSync(absFile, "utf8").trim();
          if (!raw) continue;
          const { meta, body } = parseFrontmatter(raw);
          const fallbackName = path
            .basename(absFile, ".md")
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-");
          const name = (
            typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : fallbackName
          )
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .slice(0, 40);
          if (!name || name === "glados") continue;
          const displayName =
            typeof meta.displayName === "string" && meta.displayName.trim()
              ? meta.displayName.trim()
              : name;
          const description =
            typeof meta.description === "string" && meta.description.trim()
              ? meta.description.trim()
              : `Subagente (${origin})`;
          const tools = toStringArray(meta.tools).map(normalizeStandardToolName);
          const model =
            typeof meta.model === "string" && meta.model.trim() && meta.model.trim() !== "inherit"
              ? meta.model.trim()
              : undefined;
          const temperature = typeof meta.temperature === "number" ? meta.temperature : undefined;

          agentsByName.set(name, {
            name,
            displayName,
            description,
            model,
            temperature,
            tools,
            instructions: body.trim() || `Eres el subagente @${name}. ${description}`,
            isSystem: false,
            kind: "custom",
            filePath: absFile,
          });
        } catch {
          // ignore broken agent file
        }
      }
    };

    // ========================================================================
    // A. USER GLOBAL SCOPE (~/.gemini, ~/.agents, ~/.claude, ~/.claude.json -> ~/.glados wins)
    // ========================================================================
    const extClaudeDir = path.join(this.userHomeDir, ".claude");
    const extAgentsDir = path.join(this.userHomeDir, ".agents");
    const extGeminiDir = path.join(this.userHomeDir, ".gemini");
    const extClaudeJson = path.join(this.userHomeDir, ".claude.json");

    if (this.includeExternalUserHomes) {
      // Global settings (user-scoped: permissions + global hooks)
      if (
        this.loadSettingsFile(
          path.join(extGeminiDir, "settings.json"),
          "~/.gemini/settings.json",
          "user",
          permissions,
          hooks
        )
      ) {
        detected.add("~/.gemini/");
      }
      if (
        this.loadSettingsFile(
          path.join(extClaudeDir, "settings.json"),
          "~/.claude/settings.json",
          "user",
          permissions,
          hooks
        )
      ) {
        detected.add("~/.claude/");
      }

      // Global instructions (~/.gemini/GEMINI.md -> ~/.agents/AGENTS.md -> ~/.claude/CLAUDE.md)
      const extGlobalInstr: Array<{ abs: string; label: string; origin: StandardOrigin; badge: string }> = [
        { abs: path.join(extGeminiDir, "GEMINI.md"), label: "~/.gemini/GEMINI.md", origin: "gemini", badge: "~/.gemini/" },
        { abs: path.join(extAgentsDir, "AGENTS.md"), label: "~/.agents/AGENTS.md", origin: "agents", badge: "~/.agents/" },
        { abs: path.join(extClaudeDir, "CLAUDE.md"), label: "~/.claude/CLAUDE.md", origin: "claude", badge: "~/.claude/" },
      ];
      for (const g of extGlobalInstr) {
        if (!fs.existsSync(g.abs)) continue;
        try {
          const raw = fs.readFileSync(g.abs, "utf8").trim();
          if (!raw) continue;
          detected.add(g.badge);
          const clipped = raw.slice(0, MAX_SINGLE_FILE_CHARS);
          instructionLayers.push({
            relativePath: g.label,
            origin: g.origin,
            scope: "global",
            isLocal: false,
            chars: clipped.length,
            importsResolved: [],
            content: clipped,
          });
        } catch {
          // ignore
        }
      }

      // Global rules, skills, commands, output-styles & subagents from ~/.gemini / ~/.agents / ~/.claude
      loadRulesFromDir(path.join(extGeminiDir, "rules"), extGeminiDir, "~/.gemini/rules", "gemini", "global", [".md"], "~/.gemini/");
      loadRulesFromDir(path.join(extAgentsDir, "rules"), extAgentsDir, "~/.agents/rules", "agents", "global", [".md"], "~/.agents/");
      loadRulesFromDir(path.join(extClaudeDir, "rules"), extClaudeDir, "~/.claude/rules", "claude", "global", [".md"], "~/.claude/");

      loadSkillsFromDir(path.join(extGeminiDir, "skills"), "glados", "~/.gemini/");
      loadSkillsFromDir(path.join(extAgentsDir, "skills"), "glados", "~/.agents/");
      loadSkillsFromDir(path.join(extClaudeDir, "skills"), "glados", "~/.claude/");

      loadCommandsFromDir(path.join(extGeminiDir, "commands"), extGeminiDir, "~/.gemini/commands", "gemini", "global", [".md", ".toml"], "~/.gemini/");
      loadCommandsFromDir(path.join(extAgentsDir, "commands"), extAgentsDir, "~/.agents/commands", "agents", "global", [".md"], "~/.agents/");
      loadCommandsFromDir(path.join(extClaudeDir, "commands"), extClaudeDir, "~/.claude/commands", "claude", "global", [".md"], "~/.claude/");

      loadOutputStylesFromDir(path.join(extClaudeDir, "output-styles"), extClaudeDir, "~/.claude/output-styles", "claude", "global", "~/.claude/");

      loadAgentsFromDir(path.join(extAgentsDir, "agents"), "agents", "~/.agents/");
      loadAgentsFromDir(path.join(extClaudeDir, "agents"), "claude", "~/.claude/");

      // Read-only discovery of MCP servers in ~/.claude.json (both global mcpServers & projects[root].mcpServers)
      if (fs.existsSync(extClaudeJson)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(extClaudeJson, "utf8")) as {
            mcpServers?: Record<string, Record<string, unknown>>;
            projects?: Record<string, { mcpServers?: Record<string, Record<string, unknown>> }>;
          };
          let foundClaudeJsonMcp = false;
          if (parsed.mcpServers && typeof parsed.mcpServers === "object" && Object.keys(parsed.mcpServers).length > 0) {
            addMcpServerMap(parsed.mcpServers as never, "~/.claude.json", "claude");
            foundClaudeJsonMcp = true;
          }
          if (parsed.projects && typeof parsed.projects === "object") {
            const targetKey = root.replace(/\\/g, "/").toLowerCase();
            for (const [projKey, projVal] of Object.entries(parsed.projects)) {
              const normKey = projKey.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
              if (normKey === targetKey && projVal?.mcpServers && Object.keys(projVal.mcpServers).length > 0) {
                addMcpServerMap(projVal.mcpServers as never, "~/.claude.json (proyecto)", "claude");
                foundClaudeJsonMcp = true;
              }
            }
          }
          if (foundClaudeJsonMcp) detected.add("~/.claude.json");
        } catch {
          // ignore malformed ~/.claude.json
        }
      }
    }

    // Native global ~/.glados/ scope ALWAYS overrides external ~/.claude / ~/.agents / ~/.gemini!
    if (this.loadSettingsFile(this.userSettingsFile, "~/.glados/settings.json", "user", permissions, hooks)) {
      detected.add("~/.glados/");
    }
    const globalGladosMd = path.join(this.homeDir, "GLADOS.md");
    if (fs.existsSync(globalGladosMd)) {
      try {
        const raw = fs.readFileSync(globalGladosMd, "utf8").trim();
        if (raw) {
          detected.add("~/.glados/GLADOS.md");
          const clipped = raw.slice(0, MAX_SINGLE_FILE_CHARS);
          instructionLayers.push({
            relativePath: "~/.glados/GLADOS.md",
            origin: "glados",
            scope: "global",
            isLocal: false,
            chars: clipped.length,
            importsResolved: [],
            content: clipped,
          });
        }
      } catch {
        // ignore
      }
    }
    loadRulesFromDir(path.join(this.homeDir, "rules"), this.homeDir, "~/.glados/rules", "glados", "global", [".md"], "~/.glados/");
    loadCommandsFromDir(path.join(this.homeDir, "commands"), this.homeDir, "~/.glados/commands", "glados", "global", [".md"], "~/.glados/");
    loadOutputStylesFromDir(path.join(this.homeDir, "output-styles"), this.homeDir, "~/.glados/output-styles", "glados", "global", "~/.glados/");

    // ========================================================================
    // B. PROJECT SCOPE (overrides global scope; .glados/ & GLADOS.md always win)
    // ========================================================================
    if (exists) {
      // 2. Hierarchical Instructions Cascade (supports both root AND dot-folder placements!)
      const instructionCandidates: Array<{
        rel: string;
        origin: StandardOrigin;
        isLocal: boolean;
        badge: string;
      }> = [
        { rel: ".github/copilot-instructions.md", origin: "github", isLocal: false, badge: ".github/" },
        { rel: ".gemini/GEMINI.md", origin: "gemini", isLocal: false, badge: ".gemini/" },
        { rel: "GEMINI.md", origin: "gemini", isLocal: false, badge: "GEMINI.md" },
        { rel: ".agents/AGENTS.md", origin: "agents", isLocal: false, badge: ".agents/" },
        { rel: "AGENTS.md", origin: "agents", isLocal: false, badge: "AGENTS.md" },
        { rel: ".claude/CLAUDE.md", origin: "claude", isLocal: false, badge: ".claude/" },
        { rel: "CLAUDE.md", origin: "claude", isLocal: false, badge: "CLAUDE.md" },
        { rel: ".glados/GLADOS.md", origin: "glados", isLocal: false, badge: ".glados/" },
        { rel: "GLADOS.md", origin: "glados", isLocal: false, badge: "GLADOS.md" },
        { rel: "AGENTS.override.md", origin: "agents", isLocal: true, badge: "AGENTS.override.md" },
        { rel: ".claude/CLAUDE.local.md", origin: "claude", isLocal: true, badge: ".claude/" },
        { rel: "CLAUDE.local.md", origin: "claude", isLocal: true, badge: "CLAUDE.local.md" },
        { rel: ".glados/GLADOS.local.md", origin: "glados", isLocal: true, badge: ".glados/" },
        { rel: "GLADOS.local.md", origin: "glados", isLocal: true, badge: "GLADOS.local.md" },
      ];

      for (const cand of instructionCandidates) {
        const abs = path.join(root, cand.rel);
        if (!fs.existsSync(abs)) continue;
        try {
          const raw = fs.readFileSync(abs, "utf8").trim();
          if (!raw) continue;
          detected.add(cand.badge);
          const visited = new Set<string>([path.resolve(abs)]);
          const expanded = expandAtImports(raw, path.dirname(abs), root, 0, visited);
          const clipped = expanded.content.slice(0, MAX_SINGLE_FILE_CHARS);
          instructionLayers.push({
            relativePath: cand.rel,
            origin: cand.origin,
            scope: "project",
            isLocal: cand.isLocal,
            chars: clipped.length,
            importsResolved: expanded.importsResolved,
            content: clipped,
          });
        } catch {
          // skip unreadable instruction file
        }
      }

      // 3. Modular Rules (lowest -> highest precedence; .glados/rules wins on collision)
      const ruleSources: Array<{ dir: string; origin: StandardOrigin; exts: string[]; badge: string }> = [
        { dir: ".github/instructions", origin: "github", exts: [".md"], badge: ".github/" },
        { dir: ".cursor/rules", origin: "cursor", exts: [".mdc", ".md"], badge: ".cursor/" },
        { dir: ".gemini/rules", origin: "gemini", exts: [".md"], badge: ".gemini/" },
        { dir: ".agents/rules", origin: "agents", exts: [".md"], badge: ".agents/" },
        { dir: ".claude/rules", origin: "claude", exts: [".md"], badge: ".claude/" },
        { dir: ".glados/rules", origin: "glados", exts: [".md"], badge: ".glados/" },
      ];
      for (const src of ruleSources) {
        loadRulesFromDir(path.join(root, src.dir), root, "", src.origin, "project", src.exts, src.badge);
      }

      // 4. Project-scoped Skills (.gemini -> .agents -> .claude -> .glados wins)
      loadSkillsFromDir(path.join(root, ".gemini", "skills"), "workspace", ".gemini/");
      loadSkillsFromDir(path.join(root, ".agents", "skills"), "workspace", ".agents/");
      loadSkillsFromDir(path.join(root, ".claude", "skills"), "workspace", ".claude/");
      loadSkillsFromDir(path.join(root, ".glados", "skills"), "workspace", ".glados/");

      // 5. Custom Slash Commands (.gemini -> .agents -> .claude -> .glados wins)
      loadCommandsFromDir(path.join(root, ".gemini", "commands"), root, "", "gemini", "project", [".md", ".toml"], ".gemini/");
      loadCommandsFromDir(path.join(root, ".agents", "commands"), root, "", "agents", "project", [".md"], ".agents/");
      loadCommandsFromDir(path.join(root, ".claude", "commands"), root, "", "claude", "project", [".md"], ".claude/");
      loadCommandsFromDir(path.join(root, ".glados", "commands"), root, "", "glados", "project", [".md"], ".glados/");

      // 5b. Project Output Styles (.claude/output-styles -> .glados/output-styles wins)
      loadOutputStylesFromDir(path.join(root, ".claude", "output-styles"), root, "", "claude", "project", ".claude/");
      loadOutputStylesFromDir(path.join(root, ".glados", "output-styles"), root, "", "glados", "project", ".glados/");

      // 6. Project-scoped Subagents (.gemini -> .agents -> .claude -> .glados wins)
      loadAgentsFromDir(path.join(root, ".gemini", "agents"), "gemini", ".gemini/");
      loadAgentsFromDir(path.join(root, ".agents", "agents"), "agents", ".agents/");
      loadAgentsFromDir(path.join(root, ".claude", "agents"), "claude", ".claude/");
      loadAgentsFromDir(path.join(root, ".glados", "agents"), "glados", ".glados/");

      // 7. Project .mcp.json / .claude/mcp.json / .glados/mcp.json (.glados wins on collision)
      const mcpSources: Array<{ rel: string; origin: StandardOrigin; badge: string }> = [
        { rel: ".mcp.json", origin: "claude", badge: ".mcp.json" },
        { rel: ".claude/mcp.json", origin: "claude", badge: ".claude/" },
        { rel: ".glados/mcp.json", origin: "glados", badge: ".glados/" },
      ];
      for (const src of mcpSources) {
        const abs = path.join(root, src.rel);
        if (!fs.existsSync(abs)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(abs, "utf8")) as {
            mcpServers?: Record<string, Record<string, unknown>>;
          };
          if (!parsed.mcpServers || typeof parsed.mcpServers !== "object") continue;
          detected.add(src.badge);
          addMcpServerMap(parsed.mcpServers as never, src.rel, src.origin);
        } catch {
          // ignore invalid .mcp.json
        }
      }

      // 8. Project Settings (permissions + hooks)
      const settingsSources: Array<{ rel: string; origin: StandardOrigin; badge: string }> = [
        { rel: ".gemini/settings.json", origin: "gemini", badge: ".gemini/" },
        { rel: ".claude/settings.json", origin: "claude", badge: ".claude/" },
        { rel: ".glados/settings.json", origin: "glados", badge: ".glados/" },
        { rel: ".claude/settings.local.json", origin: "claude", badge: ".claude/" },
        { rel: ".glados/settings.local.json", origin: "glados", badge: ".glados/" },
      ];
      for (const src of settingsSources) {
        const abs = path.join(root, src.rel);
        if (this.loadSettingsFile(abs, src.rel, src.origin, permissions, hooks)) {
          detected.add(src.badge);
        }
      }
    }

    const skills = [...skillsByName.values()].sort((a, b) => a.name.localeCompare(b.name));
    const skillSummaries: SkillSummary[] = skills.map(
      ({ instructions: _i, rawMarkdown: _r, ...summary }) => summary
    );
    const rules = [...rulesByName.values()];
    const commands = [...commandsByName.values()].sort((a, b) => a.name.localeCompare(b.name));
    const outputStyles = [...outputStylesByName.values()].sort((a, b) => a.name.localeCompare(b.name));
    const agents = [...agentsByName.values()].sort((a, b) => a.name.localeCompare(b.name));
    const mcpServers = [...mcpByName.values()];

    const snapshot: ProjectStandardsSnapshot = {
      projectRoot: root,
      trusted,
      detectedStandards: [...detected],
      instructions: instructionLayers.map(({ content: _c, ...meta }) => meta),
      rules: rules.map(({ content: _c, ...meta }) => meta),
      skills: skillSummaries,
      commands: commands.map(({ template: _t, ...meta }) => meta),
      outputStyles: outputStyles.map(({ instructions: _i, ...meta }) => meta),
      agents,
      mcpServers: mcpServers.map(({ rawConfig: _r, ...meta }) => meta),
      permissions,
      hooks,
      hookLogs: this.getHookLogs(root),
    };

    return {
      snapshot,
      instructionLayers,
      rules,
      skills,
      commands,
      outputStyles,
      agents,
      mcpServers,
      permissions,
      hooks,
    };
  }

  private walkMatchingFiles(dir: string, exts: string[]): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) {
          walk(full);
        } else if (e.isFile()) {
          const lower = e.name.toLowerCase();
          if (exts.some((ext) => lower.endsWith(ext))) {
            out.push(full);
          }
        }
      }
    };
    walk(dir);
    return out.sort();
  }

  private loadSettingsFile(
    absPath: string,
    displayPath: string,
    origin: StandardOrigin,
    permissions: ProjectPermissionRules,
    hooksOut: HookConfigEntry[]
  ): boolean {
    if (!fs.existsSync(absPath)) return false;
    try {
      const parsed = JSON.parse(fs.readFileSync(absPath, "utf8")) as {
        permissions?: {
          allow?: unknown;
          ask?: unknown;
          deny?: unknown;
        };
        hooks?: Record<string, unknown>;
      };

      let foundAny = false;
      if (parsed.permissions && typeof parsed.permissions === "object") {
        const allow = toStringArray(parsed.permissions.allow);
        const ask = toStringArray(parsed.permissions.ask);
        const deny = toStringArray(parsed.permissions.deny);
        if (allow.length > 0 || ask.length > 0 || deny.length > 0) {
          permissions.allow.push(...allow);
          permissions.ask.push(...ask);
          permissions.deny.push(...deny);
          permissions.sources.push(displayPath);
          foundAny = true;
        }
      }

      if (parsed.hooks && typeof parsed.hooks === "object") {
        for (const [rawEvent, groupList] of Object.entries(parsed.hooks)) {
          const event = normalizeHookEventName(rawEvent);
          if (!event || !Array.isArray(groupList)) continue;
          for (const entry of groupList) {
            if (!entry || typeof entry !== "object") continue;
            const rec = entry as {
              matcher?: string;
              command?: string;
              timeout?: number;
              hooks?: Array<{ type?: string; command?: string; timeout?: number }>;
            };
            const matcher = typeof rec.matcher === "string" ? rec.matcher : "*";
            // Standard nested Claude/Gemini format: `{ matcher, hooks: [{ type: "command", command }] }`
            if (Array.isArray(rec.hooks)) {
              for (const h of rec.hooks) {
                if (!h || typeof h.command !== "string" || !h.command.trim()) continue;
                if (h.type && h.type !== "command") continue;
                hooksOut.push({
                  event,
                  matcher,
                  command: h.command.trim(),
                  timeoutMs:
                    typeof h.timeout === "number" && h.timeout > 0
                      ? h.timeout < 1000
                        ? h.timeout * 1000
                        : h.timeout
                      : 15_000,
                  origin,
                  sourceFile: displayPath,
                });
                foundAny = true;
              }
            } else if (typeof rec.command === "string" && rec.command.trim()) {
              // Shorthand single hook object
              hooksOut.push({
                event,
                matcher,
                command: rec.command.trim(),
                timeoutMs:
                  typeof rec.timeout === "number" && rec.timeout > 0 ? rec.timeout : 15_000,
                origin,
                sourceFile: displayPath,
              });
              foundAny = true;
            }
          }
        }
      }

      return foundAny || fs.existsSync(absPath);
    } catch {
      return false;
    }
  }

  /**
   * Builds the merged instruction block for the system prompt (cascade + matching modular rules + active output style).
   */
  buildInstructionsPromptBlock(
    resolved: ResolvedProjectStandards,
    referencedPaths: string[] = [],
    activeOutputStyleName?: string | null
  ): string | null {
    const sections: string[] = [];

    if (resolved.instructionLayers.length > 0) {
      for (const layer of resolved.instructionLayers) {
        const badge = layer.origin === "glados" ? "GLaDOS Nativo (prioritario)" : layer.origin.toUpperCase();
        const scopeLabel = layer.scope === "global" ? " · global" : "";
        sections.push(
          `### ${layer.relativePath} [${badge}${scopeLabel}${layer.isLocal ? " · local" : ""}]\n${layer.content}`
        );
      }
    }

    if (activeOutputStyleName) {
      const style = resolved.outputStyles.find(
        (s) => s.name.toLowerCase() === activeOutputStyleName.toLowerCase()
      );
      if (style) {
        sections.push(
          `### Estilo de salida activo: ${style.name} (${style.relativePath})\n${style.instructions}`
        );
      }
    }

    const activeRules: InternalModularRule[] = [];
    const availableScopedRules: InternalModularRule[] = [];

    for (const rule of resolved.rules) {
      if (rule.alwaysApply) {
        activeRules.push(rule);
        continue;
      }
      const matched =
        rule.globs.length > 0 &&
        referencedPaths.some((p) => rule.globs.some((g) => globMatch(g, p)));
      if (matched) {
        activeRules.push(rule);
      } else {
        availableScopedRules.push(rule);
      }
    }

    if (activeRules.length > 0) {
      sections.push(
        `### Reglas modulares activas\n` +
          activeRules
            .map(
              (r) =>
                `#### ${r.relativePath} (${r.origin}${r.globs.length > 0 ? ` · paths: ${r.globs.join(", ")}` : ""})\n${r.content}`
            )
            .join("\n\n")
      );
    }

    if (availableScopedRules.length > 0) {
      sections.push(
        `### Reglas condicionales disponibles en el repositorio\n` +
          availableScopedRules
            .map(
              (r) =>
                `- \`${r.relativePath}\` (${r.globs.join(", ") || "bajo demanda"}): ${r.description}`
            )
            .join("\n")
      );
    }

    if (sections.length === 0) return null;
    const joined = sections.join("\n\n---\n\n");
    return joined.length > MAX_INSTRUCTION_CHARS
      ? `${joined.slice(0, MAX_INSTRUCTION_CHARS)}\n\n[... instrucciones truncadas por tamaño ...]`
      : joined;
  }

  /**
   * Expands a `/command [args]` slash invocation if it matches a project custom command.
   */
  expandSlashCommand(
    projectRoot: string,
    rawUserMessage: string
  ): {
    command: InternalSlashCommand;
    expandedPrompt: string;
  } | null {
    const match = rawUserMessage.trim().match(/^\/([a-z0-9][a-z0-9_:-]*)(?:\s+([\s\S]*))?$/i);
    if (!match?.[1]) return null;
    const requested = match[1].toLowerCase();
    const argsStr = (match[2] ?? "").trim();

    const resolved = this.resolve(projectRoot);
    const cmd =
      resolved.commands.find((c) => c.name === requested) ??
      resolved.commands.find((c) => c.name.endsWith(`:${requested}`));
    if (!cmd) return null;

    let expanded = cmd.template;
    const hasPlaceholder = /\$ARGUMENTS|\$[1-9]\b/.test(expanded);
    const positional = argsStr ? argsStr.split(/\s+/) : [];
    expanded = expanded.replace(/\$ARGUMENTS/g, argsStr);
    expanded = expanded.replace(/\$([1-9])\b/g, (_m, idxStr: string) => {
      const idx = Number(idxStr) - 1;
      return positional[idx] ?? "";
    });
    if (!hasPlaceholder && argsStr) {
      expanded = `${expanded}\n\nArgumentos del usuario: ${argsStr}`;
    }

    return { command: cmd, expandedPrompt: expanded.trim() };
  }

  evaluatePermission(
    projectRoot: string,
    toolName: string,
    args: unknown
  ): PermissionEvaluation {
    const resolved = this.resolve(projectRoot);
    return evaluatePermissionRules(resolved.permissions, toolName, args, projectRoot);
  }

  async runHooks(input: HookRunInput): Promise<HookRunAggregateResult> {
    const root = normalizeRoot(input.projectRoot);
    const resolved = this.resolve(root);
    return this.hookRunner.run(resolved.hooks, { ...input, projectRoot: root }, {
      allowProjectHooks: resolved.snapshot.trusted,
    });
  }

  /**
   * Saves granular `allow`/`ask`/`deny` rules into `.glados/settings.local.json` (default)
   * or `.glados/settings.json`, preserving any existing hooks or extra keys in that file.
   */
  savePermissions(
    projectRoot: string,
    rules: { allow: string[]; ask: string[]; deny: string[] },
    scope: "local" | "shared" = "local"
  ): { filePath: string; snapshot: ProjectStandardsSnapshot } {
    const root = normalizeRoot(projectRoot);
    const rel = scope === "shared" ? ".glados/settings.json" : ".glados/settings.local.json";
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });

    let existing: Record<string, unknown> = {};
    if (fs.existsSync(abs)) {
      try {
        existing = JSON.parse(fs.readFileSync(abs, "utf8")) as Record<string, unknown>;
      } catch {
        existing = {};
      }
    }

    const cleanList = (arr: string[]) =>
      [...new Set(arr.map((s) => s.trim()).filter(Boolean))];

    existing.permissions = {
      allow: cleanList(rules.allow),
      ask: cleanList(rules.ask),
      deny: cleanList(rules.deny),
    };

    fs.writeFileSync(abs, JSON.stringify(existing, null, 2) + "\n", "utf8");
    return { filePath: rel, snapshot: this.resolve(root).snapshot };
  }

  getDiscoveredMcpConfigs(projectRoot: string): McpServerConfig[] {
    return this.resolve(projectRoot).mcpServers.map((s) => s.rawConfig);
  }
}

