import path from "node:path";
import type { ProjectPermissionRules } from "@glados/shared";

/**
 * Bidirectional mapping between GLaDOS native tool names and Claude Code / Gemini CLI
 * standard tool identifiers so rules like `Bash(npm test *)`, `Edit(src/**)`, `Read(.env)`
 * work identically across `.glados/settings*.json`, `.claude/settings*.json`, and `.gemini/settings.json`.
 */
const STANDARD_TO_GLADOS_TOOL: Record<string, string> = {
  bash: "shell_exec",
  shell: "shell_exec",
  run_shell_command: "shell_exec",
  shell_exec: "shell_exec",
  read: "fs_read",
  read_file: "fs_read",
  fs_read: "fs_read",
  edit: "fs_edit",
  replace: "fs_edit",
  multiedit: "fs_edit",
  fs_edit: "fs_edit",
  write: "fs_write",
  write_file: "fs_write",
  fs_write: "fs_write",
  glob: "fs_glob",
  fs_glob: "fs_glob",
  grep: "fs_grep",
  search_file_content: "fs_grep",
  fs_grep: "fs_grep",
  webfetch: "web_fetch",
  web_fetch: "web_fetch",
  websearch: "web_search",
  web_search: "web_search",
  agent: "delegate_to_agent",
  task: "spawn_subagent",
};

const GLADOS_TO_CLAUDE_TOOL: Record<string, string> = {
  shell_exec: "Bash",
  fs_read: "Read",
  fs_edit: "Edit",
  fs_multi_edit: "Edit",
  fs_apply_patch: "Edit",
  code_edit_symbol: "Edit",
  fs_move: "Edit",
  fs_delete: "Edit",
  fs_write: "Write",
  fs_glob: "Glob",
  fs_grep: "Grep",
  web_fetch: "WebFetch",
  web_search: "WebSearch",
  delegate_to_agent: "Agent",
  spawn_subagent: "Task",
};

export function normalizeStandardToolName(rawName: string): string {
  const clean = rawName.trim();
  if (!clean) return clean;
  if (clean.startsWith("mcp__")) return clean;
  return STANDARD_TO_GLADOS_TOOL[clean.toLowerCase()] ?? clean;
}

export function toClaudeToolAlias(gladosToolName: string): string {
  return GLADOS_TO_CLAUDE_TOOL[gladosToolName] ?? gladosToolName;
}

export function globMatch(pattern: string, value: string): boolean {
  const normPattern = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const normValue = value.replace(/\\/g, "/").replace(/^\.\//, "");
  const tokenized = normPattern
    .replace(/\*\*\//g, "\u0001")
    .replace(/\*\*/g, "\u0002")
    .replace(/\*/g, "\u0003")
    .replace(/\?/g, "\u0004");
  const escaped = tokenized
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\u0001/g, "(?:.*/)?")
    .replace(/\u0002/g, ".*")
    .replace(/\u0003/g, "[^/]*")
    .replace(/\u0004/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i").test(normValue);
}

/**
 * Splits compound shell commands (`&&`, `||`, `;`, `|`, newlines) outside quotes
 * so a broad allow rule like `Bash(git status *)` can NEVER approve `git status && rm -rf /`.
 */
export function splitShellSubcommands(rawCommand: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < rawCommand.length; i++) {
    const ch = rawCommand[i]!;
    const next = rawCommand[i + 1];

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }

    if (!inSingle && !inDouble) {
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        if (current.trim()) segments.push(current.trim());
        current = "";
        i += 1;
        continue;
      }
      if (ch === ";" || ch === "|" || ch === "\n") {
        if (current.trim()) segments.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function matchBashPattern(pattern: string, singleCommand: string): boolean {
  const cmd = singleCommand.trim();
  const rawPat = pattern.trim();
  if (!rawPat || rawPat === "*") return true;

  // Legacy Claude colon prefix syntax: `Bash(npm test:*)` -> matches `npm test` or `npm test ...`
  if (rawPat.endsWith(":*")) {
    const prefix = rawPat.slice(0, -2).trim();
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }

  // Modern Claude space-wildcard word boundary: `Bash(ls *)` matches `ls` or `ls -la`, NOT `lsof`
  if (rawPat.endsWith(" *")) {
    const prefix = rawPat.slice(0, -2).trim();
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }

  // General wildcard pattern (e.g. `git push --force *`, `npm run *`, `ls*`)
  const escaped = rawPat
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i").test(cmd);
}

function parsePermissionRule(rule: string): { toolPattern: string; argPattern: string | null } | null {
  const trimmed = rule.trim();
  if (!trimmed) return null;
  const openIdx = trimmed.indexOf("(");
  if (openIdx === -1) {
    return { toolPattern: trimmed, argPattern: null };
  }
  if (!trimmed.endsWith(")")) return null;
  const toolPattern = trimmed.slice(0, openIdx).trim();
  const argPattern = trimmed.slice(openIdx + 1, -1).trim();
  return { toolPattern, argPattern };
}

function toolMatchesPattern(gladosToolName: string, toolPattern: string): boolean {
  const cleanPat = toolPattern.trim();
  if (cleanPat === "*") return true;
  if (cleanPat.includes("*")) {
    const rx = new RegExp(
      `^${cleanPat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
      "i"
    );
    return rx.test(gladosToolName) || rx.test(toClaudeToolAlias(gladosToolName));
  }
  const normalizedPat = normalizeStandardToolName(cleanPat);
  return (
    normalizedPat.toLowerCase() === gladosToolName.toLowerCase() ||
    cleanPat.toLowerCase() === gladosToolName.toLowerCase()
  );
}

function normalizeRelativeArgPath(rawPath: string, workspaceRoot: string): string {
  const abs = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(workspaceRoot, rawPath);
  const rel = path.relative(path.resolve(workspaceRoot), abs).replace(/\\/g, "/");
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel;
  }
  return abs.replace(/\\/g, "/");
}

function ruleMatchesCall(
  rule: string,
  gladosToolName: string,
  args: Record<string, unknown>,
  workspaceRoot: string,
  isDenyOrAsk: boolean
): boolean {
  const parsed = parsePermissionRule(rule);
  if (!parsed) return false;
  if (!toolMatchesPattern(gladosToolName, parsed.toolPattern)) return false;

  // Bare tool rule (e.g. `Bash`, `Edit`, `mcp__github__*`) matches any args
  if (parsed.argPattern === null || parsed.argPattern === "*") {
    return true;
  }

  // Shell / Bash rules
  if (gladosToolName === "shell_exec") {
    const command = typeof args.command === "string" ? args.command : "";
    const subcommands = splitShellSubcommands(command);
    if (subcommands.length === 0) return false;
    // Security: for `deny`/`ask`, ANY dangerous subcommand triggers the rule;
    // for `allow`, EVERY subcommand in a compound pipeline must match!
    if (isDenyOrAsk) {
      return (
        matchBashPattern(parsed.argPattern, command) ||
        subcommands.some((sub) => matchBashPattern(parsed.argPattern!, sub))
      );
    }
    return subcommands.every((sub) => matchBashPattern(parsed.argPattern!, sub));
  }

  // Filesystem path rules (`Read(.env)`, `Edit(src/**)`, `Write(docs/*.md)`)
  if (
    gladosToolName === "fs_read" ||
    gladosToolName === "fs_edit" ||
    gladosToolName === "fs_write" ||
    gladosToolName === "fs_glob" ||
    gladosToolName === "fs_grep"
  ) {
    const rawPath =
      typeof args.path === "string"
        ? args.path
        : typeof args.baseDir === "string"
          ? args.baseDir
          : typeof args.pattern === "string"
            ? args.pattern
            : "";
    if (!rawPath) return false;
    const rel = normalizeRelativeArgPath(rawPath, workspaceRoot);
    const base = path.posix.basename(rel);
    return (
      globMatch(parsed.argPattern, rel) ||
      globMatch(parsed.argPattern, `./${rel}`) ||
      (!parsed.argPattern.includes("/") && globMatch(parsed.argPattern, base))
    );
  }

  // WebFetch domain rules: `WebFetch(domain:example.com)`
  if (gladosToolName === "web_fetch") {
    const urlStr = typeof args.url === "string" ? args.url : "";
    if (!urlStr) return false;
    if (parsed.argPattern.toLowerCase().startsWith("domain:")) {
      const targetDomain = parsed.argPattern.slice("domain:".length).trim().toLowerCase();
      try {
        const host = new URL(urlStr).hostname.toLowerCase();
        return host === targetDomain || host.endsWith(`.${targetDomain}`);
      } catch {
        return false;
      }
    }
    return globMatch(parsed.argPattern, urlStr);
  }

  return globMatch(parsed.argPattern, JSON.stringify(args));
}

export interface PermissionEvaluation {
  decision: "deny" | "ask" | "allow" | "default";
  matchedRule?: string;
}

/**
 * Evaluates granular Claude Code / GLaDOS permission rules in exact standard precedence:
 *   1. `deny` (highest — blocks even read-only tools & auto mode)
 *   2. `ask`  (forces HITL confirmation even in auto mode)
 *   3. `allow` (auto-approves even in ask mode)
 *   4. `default` (falls back to GLaDOS's session permissionMode)
 */
export function evaluatePermissionRules(
  rules: ProjectPermissionRules,
  gladosToolName: string,
  rawArgs: unknown,
  workspaceRoot: string
): PermissionEvaluation {
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  for (const rule of rules.deny) {
    if (ruleMatchesCall(rule, gladosToolName, args, workspaceRoot, true)) {
      return { decision: "deny", matchedRule: rule };
    }
  }

  for (const rule of rules.ask) {
    if (ruleMatchesCall(rule, gladosToolName, args, workspaceRoot, true)) {
      return { decision: "ask", matchedRule: rule };
    }
  }

  for (const rule of rules.allow) {
    if (ruleMatchesCall(rule, gladosToolName, args, workspaceRoot, false)) {
      return { decision: "allow", matchedRule: rule };
    }
  }

  return { decision: "default" };
}

