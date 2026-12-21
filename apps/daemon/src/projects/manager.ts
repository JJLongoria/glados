import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  ProjectDefinitionSchema,
  type ProjectDefinition,
  type ProjectFilePreview,
  type ProjectGitSummary,
  type ProjectStackInfo,
  type ProjectTreeEntry,
  type ProjectType,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";

const execFileAsync = promisify(execFile);

interface PersistedProjectsFile {
  projects: ProjectDefinition[];
}

const INSTRUCTION_CANDIDATES = [
  "GLADOS.md",
  "GLADOS.local.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "GEMINI.md",
];
const IGNORED_TREE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  "coverage",
]);
const MAX_PREVIEW_BYTES = 200 * 1024;

export interface ParsedGitRepoUrl {
  normalizedUrl: string;
  repoName: string;
  hostLabel: string;
}

/**
 * Validates and normalizes a Git repository URL from GitHub, GitLab, Bitbucket,
 * Azure DevOps, generic HTTPS/SSH remotes, or `owner/repo` GitHub shorthand.
 */
export function parseGitRepoUrl(rawInput: string): ParsedGitRepoUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Indica una URL de repositorio Git (GitHub, GitLab, Bitbucket, SSH o owner/repo).");
  }
  if (trimmed.startsWith("-") || /[\r\n\0]/.test(trimmed)) {
    throw new Error("URL de repositorio Git no válida.");
  }

  let normalizedUrl = trimmed;
  let hostLabel = "Git";

  // Shorthand `owner/repo` -> GitHub HTTPS
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    normalizedUrl = `https://github.com/${trimmed.replace(/\.git$/i, "")}.git`;
    hostLabel = "GitHub";
  } else if (/^(https?:\/\/|ssh:\/\/|file:\/\/)/i.test(trimmed)) {
    normalizedUrl = trimmed;
    const lower = trimmed.toLowerCase();
    if (lower.includes("github.com")) hostLabel = "GitHub";
    else if (lower.includes("gitlab")) hostLabel = "GitLab";
    else if (lower.includes("bitbucket")) hostLabel = "Bitbucket";
    else if (lower.includes("dev.azure.com")) hostLabel = "Azure DevOps";
  } else if (/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:[A-Za-z0-9._\/-]+$/.test(trimmed)) {
    // SCP-style SSH URL: git@github.com:owner/repo.git
    normalizedUrl = trimmed;
    const lower = trimmed.toLowerCase();
    if (lower.includes("github.com")) hostLabel = "GitHub";
    else if (lower.includes("gitlab")) hostLabel = "GitLab";
    else if (lower.includes("bitbucket")) hostLabel = "Bitbucket";
  } else {
    throw new Error(
      "Formato de repositorio no reconocido. Usa https://..., git@host:org/repo.git o usuario/repo."
    );
  }

  const cleanedPath = normalizedUrl
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const lastSegment = cleanedPath.split(/[/:]/).filter(Boolean).pop() ?? "repo";
  const repoName = lastSegment.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "repo";

  return { normalizedUrl, repoName, hostLabel };
}

/**
 * Fast, zero-subprocess inspection of a project folder's language stack, frameworks,
 * package manager, active Git branch, and local instruction file (`GLADOS.md`/`CLAUDE.md`).
 */
export function detectProjectStack(rootPath: string): ProjectStackInfo {
  const languages = new Set<string>();
  const frameworks = new Set<string>();
  let packageManager: string | null = null;
  let isGitRepo = false;
  let gitBranch: string | null = null;
  let instructionsFile: string | null = null;

  if (!rootPath || !fs.existsSync(rootPath)) {
    return {
      languages: [],
      frameworks: [],
      packageManager: null,
      isGitRepo: false,
      gitBranch: null,
      instructionsFile: null,
    };
  }

  const has = (rel: string) => fs.existsSync(path.join(rootPath, rel));

  // Local instructions file (GLADOS.md -> CLAUDE.md -> AGENTS.md)
  for (const name of INSTRUCTION_CANDIDATES) {
    if (has(name)) {
      instructionsFile = name;
      break;
    }
  }

  // Git branch via .git/HEAD (no subprocess latency)
  const gitHeadPath = path.join(rootPath, ".git", "HEAD");
  if (fs.existsSync(gitHeadPath)) {
    isGitRepo = true;
    try {
      const head = fs.readFileSync(gitHeadPath, "utf8").trim();
      const refMatch = head.match(/^ref:\s+refs\/heads\/(.+)$/);
      gitBranch = refMatch?.[1] ?? head.slice(0, 8);
    } catch {
      gitBranch = null;
    }
  }

  // Node / TypeScript / JS
  if (has("package.json")) {
    languages.add(has("tsconfig.json") ? "TypeScript" : "JavaScript");
    if (has("pnpm-lock.yaml")) packageManager = "pnpm";
    else if (has("yarn.lock")) packageManager = "yarn";
    else if (has("bun.lockb") || has("bun.lock")) packageManager = "bun";
    else if (has("package-lock.json")) packageManager = "npm";
    else packageManager = "npm";

    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(rootPath, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (allDeps.typescript) languages.add("TypeScript");
      if (allDeps.react) frameworks.add("React");
      if (allDeps.next) frameworks.add("Next.js");
      if (allDeps.vite) frameworks.add("Vite");
      if (allDeps.hono) frameworks.add("Hono");
      if (allDeps.express) frameworks.add("Express");
      if (allDeps.electron) frameworks.add("Electron");
      if (allDeps.tailwindcss) frameworks.add("Tailwind");
      if (allDeps.vue) frameworks.add("Vue");
      if (allDeps.svelte) frameworks.add("Svelte");
    } catch {
      // ignore malformed package.json
    }
  }

  // Python
  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) {
    languages.add("Python");
    if (has("uv.lock")) packageManager = packageManager ?? "uv";
    else if (has("poetry.lock")) packageManager = packageManager ?? "poetry";
    else packageManager = packageManager ?? "pip";
  }

  // Rust / Go / Java / .NET
  if (has("Cargo.toml")) {
    languages.add("Rust");
    packageManager = packageManager ?? "cargo";
  }
  if (has("go.mod")) {
    languages.add("Go");
    packageManager = packageManager ?? "go";
  }
  if (has("pom.xml") || has("build.gradle") || has("build.gradle.kts")) {
    languages.add("Java/Kotlin");
  }

  return {
    languages: [...languages],
    frameworks: [...frameworks],
    packageManager,
    isGitRepo,
    gitBranch,
    instructionsFile,
  };
}

/**
 * Manages multiple named workspaces/projects persisted in `~/.glados/projects.json`.
 * Automatically seeds the configured default workspace if no projects exist yet.
 */
export class ProjectManager {
  private projects = new Map<string, ProjectDefinition>();

  constructor(
    private readonly projectsFile: string,
    private readonly configStore: ConfigStore
  ) {
    this.loadFromDisk();
    this.seedDefaultWorkspaceIfEmpty();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.projectsFile)) return;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.projectsFile, "utf8")
      ) as Partial<PersistedProjectsFile>;
      if (Array.isArray(parsed.projects)) {
        for (const item of parsed.projects) {
          const res = ProjectDefinitionSchema.safeParse(item);
          if (res.success) {
            this.projects.set(res.data.id, res.data);
          }
        }
      }
    } catch {
      // ignore corrupted file
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.projectsFile), { recursive: true });
    const payload: PersistedProjectsFile = {
      projects: [...this.projects.values()].map((p) => {
        // Store without transient live stack cache (re-detected cleanly on read)
        const { stack: _s, ...rest } = p;
        return rest;
      }),
    };
    fs.writeFileSync(this.projectsFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
  }

  private seedDefaultWorkspaceIfEmpty(): void {
    if (this.projects.size > 0) return;
    const ws = this.configStore.get().workspacePath?.trim();
    if (!ws || !fs.existsSync(ws)) return;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const name = path.basename(ws) || "Workspace Principal";
    this.projects.set(id, {
      id,
      name,
      rootPath: path.resolve(ws),
      description: "Workspace inicial configurado en GLaDOS.",
      type: "software",
      defaultModel: null,
      defaultAgent: null,
      createdAt: now,
      updatedAt: now,
    });
    this.persist();
  }

  private withLiveStack(project: ProjectDefinition): ProjectDefinition {
    return {
      ...project,
      stack: detectProjectStack(project.rootPath),
    };
  }

  list(): ProjectDefinition[] {
    return [...this.projects.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => this.withLiveStack(p));
  }

  get(id: string): ProjectDefinition | undefined {
    const found = this.projects.get(id);
    return found ? this.withLiveStack(found) : undefined;
  }

  getDefaultProjectsRoot(): string {
    const cfg = this.configStore.get();
    if (cfg.projectsRootPath?.trim()) {
      return path.resolve(cfg.projectsRootPath.trim());
    }
    const ws = path.resolve(cfg.workspacePath || process.cwd());
    const parent = path.dirname(ws);
    return parent && parent !== ws ? parent : ws;
  }

  private sanitizeFolderName(raw: string): string {
    const cleaned = raw
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/^\.+/, "")
      .replace(/\.+$/, "")
      .trim();
    if (!cleaned || cleaned === "." || cleaned === "..") {
      throw new Error("Nombre de carpeta de proyecto no válido.");
    }
    return cleaned;
  }

  create(input: {
    name: string;
    rootPath?: string;
    description?: string;
    type?: ProjectType;
    defaultModel?: string | null;
    defaultAgent?: string | null;
  }): ProjectDefinition {
    const rawRoot = input.rootPath?.trim() ?? "";
    let cleanRoot: string;

    if (rawRoot) {
      cleanRoot = path.resolve(rawRoot);
      if (fs.existsSync(cleanRoot)) {
        if (!fs.statSync(cleanRoot).isDirectory()) {
          throw new Error(`La ruta indicada no es una carpeta: ${cleanRoot}`);
        }
      } else {
        fs.mkdirSync(cleanRoot, { recursive: true });
      }
    } else {
      const folderName = this.sanitizeFolderName(input.name);
      const baseRoot = this.getDefaultProjectsRoot();
      fs.mkdirSync(baseRoot, { recursive: true });
      cleanRoot = path.resolve(baseRoot, folderName);
      const relCheck = path.relative(baseRoot, cleanRoot);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
        throw new Error("La carpeta del proyecto debe quedar dentro del Workspace de proyectos.");
      }
      fs.mkdirSync(cleanRoot, { recursive: true });
    }

    const now = new Date().toISOString();
    const project = ProjectDefinitionSchema.parse({
      id: crypto.randomUUID(),
      name: input.name.trim() || path.basename(cleanRoot),
      rootPath: cleanRoot,
      description: input.description?.trim() ?? "",
      type: input.type ?? "software",
      defaultModel: input.defaultModel?.trim() || null,
      defaultAgent: input.defaultAgent?.trim() || null,
      createdAt: now,
      updatedAt: now,
    });
    this.projects.set(project.id, project);
    this.persist();
    return this.withLiveStack(project);
  }

  update(
    id: string,
    patch: Partial<{
      name: string;
      rootPath: string;
      description: string;
      type: ProjectType;
      defaultModel: string | null;
      defaultAgent: string | null;
    }>
  ): ProjectDefinition {
    const existing = this.projects.get(id);
    if (!existing) throw new Error(`Proyecto no encontrado: ${id}`);

    const nextRoot = patch.rootPath !== undefined ? path.resolve(patch.rootPath.trim()) : existing.rootPath;
    if (!fs.existsSync(nextRoot) || !fs.statSync(nextRoot).isDirectory()) {
      throw new Error(`La carpeta del proyecto no existe: ${nextRoot}`);
    }

    const updated = ProjectDefinitionSchema.parse({
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      rootPath: nextRoot,
      description:
        patch.description !== undefined ? patch.description.trim() : existing.description,
      type: patch.type ?? existing.type,
      defaultModel:
        patch.defaultModel !== undefined
          ? patch.defaultModel?.trim() || null
          : existing.defaultModel,
      defaultAgent:
        patch.defaultAgent !== undefined
          ? patch.defaultAgent?.trim() || null
          : existing.defaultAgent,
      updatedAt: new Date().toISOString(),
    });
    this.projects.set(id, updated);
    this.persist();
    return this.withLiveStack(updated);
  }

  delete(id: string): boolean {
    const existed = this.projects.delete(id);
    if (existed) this.persist();
    return existed;
  }

  /**
   * Clones a remote Git repository (GitHub, GitLab, Bitbucket, SSH/HTTPS, etc.) into a target
   * folder and registers it immediately as a GLaDOS Project with live stack/Git detection.
   */
  async cloneFromGit(input: {
    repoUrl: string;
    parentDir?: string;
    folderName?: string;
    branch?: string;
    name?: string;
    description?: string;
    type?: ProjectType;
    defaultModel?: string | null;
    defaultAgent?: string | null;
  }): Promise<ProjectDefinition> {
    const parsed = parseGitRepoUrl(input.repoUrl);
    const parentResolved = input.parentDir?.trim()
      ? path.resolve(input.parentDir.trim())
      : this.getDefaultProjectsRoot();
    fs.mkdirSync(parentResolved, { recursive: true });

    const rawFolder = this.sanitizeFolderName(
      input.folderName?.trim() || input.name?.trim() || parsed.repoName
    );

    const targetDir = path.resolve(parentResolved, rawFolder);
    const relCheck = path.relative(parentResolved, targetDir);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      throw new Error("La carpeta destino debe quedar dentro de la carpeta padre.");
    }

    if (fs.existsSync(targetDir)) {
      const existingEntries = fs.readdirSync(targetDir);
      if (existingEntries.length > 0) {
        throw new Error(
          `La carpeta destino ya existe y no está vacía: ${targetDir}. Elige otro nombre o ábrela como carpeta local.`
        );
      }
    }

    const gitArgs = ["clone"];
    if (input.branch?.trim()) {
      const branch = input.branch.trim();
      if (branch.startsWith("-")) {
        throw new Error("Nombre de rama no válido.");
      }
      gitArgs.push("--branch", branch);
    }
    gitArgs.push("--", parsed.normalizedUrl, targetDir);

    try {
      await execFileAsync("git", gitArgs, {
        cwd: parentResolved,
        windowsHide: true,
        timeout: 180_000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
        },
      });
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      const detail = e.stderr?.trim() || e.message || "Error al clonar el repositorio.";
      throw new Error(
        `No se pudo clonar (${parsed.hostLabel}): ${detail}`
      );
    }

    return this.create({
      name: input.name?.trim() || parsed.repoName,
      rootPath: targetDir,
      description: input.description?.trim() || `Clonado desde ${parsed.hostLabel} (${parsed.normalizedUrl})`,
      type: input.type ?? "software",
      defaultModel: input.defaultModel ?? null,
      defaultAgent: input.defaultAgent ?? null,
    });
  }

  /**
   * Reads the project's local `GLADOS.md`, `CLAUDE.md`, or `AGENTS.md` instruction file if present.
   */
  readLocalInstructions(project: ProjectDefinition): { fileName: string; content: string } | null {
    for (const fileName of INSTRUCTION_CANDIDATES) {
      const full = path.join(project.rootPath, fileName);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        try {
          const content = fs.readFileSync(full, "utf8").trim().slice(0, 14_000);
          if (content) return { fileName, content };
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  private resolveSafeProjectPath(project: ProjectDefinition, relPath = ""): string {
    const cleanRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const resolvedRoot = path.resolve(project.rootPath);
    const resolvedTarget = path.resolve(resolvedRoot, cleanRel);
    const relative = path.relative(resolvedRoot, resolvedTarget);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Ruta fuera de la carpeta raíz del proyecto.");
    }
    return resolvedTarget;
  }

  listDirectory(id: string, relPath = "", showHidden = false): { path: string; entries: ProjectTreeEntry[] } {
    const project = this.get(id);
    if (!project) throw new Error(`Proyecto no encontrado: ${id}`);
    const targetDir = this.resolveSafeProjectPath(project, relPath);
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      throw new Error(`Carpeta no encontrada: ${relPath || "/"}`);
    }

    const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
    const entries: ProjectTreeEntry[] = [];
    for (const entry of dirents) {
      if (!showHidden && entry.isDirectory() && IGNORED_TREE_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(targetDir, entry.name);
      const entryRel = path.relative(project.rootPath, fullPath).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        entries.push({
          name: entry.name,
          path: entryRel,
          kind: "dir",
        });
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(fullPath).size;
        } catch {
          size = 0;
        }
        entries.push({
          name: entry.name,
          path: entryRel,
          kind: "file",
          size,
          extension: path.extname(entry.name).toLowerCase().replace(/^\./, ""),
        });
      }
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    return {
      path: path.relative(project.rootPath, targetDir).replace(/\\/g, "/"),
      entries,
    };
  }

  readFilePreview(id: string, relPath: string): ProjectFilePreview {
    const project = this.get(id);
    if (!project) throw new Error(`Proyecto no encontrado: ${id}`);
    const fullPath = this.resolveSafeProjectPath(project, relPath);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      throw new Error(`Archivo no encontrado: ${relPath}`);
    }
    const stat = fs.statSync(fullPath);
    const bytesToRead = Math.min(stat.size, MAX_PREVIEW_BYTES);
    const buf = Buffer.alloc(bytesToRead);
    const fd = fs.openSync(fullPath, "r");
    try {
      fs.readSync(fd, buf, 0, bytesToRead, 0);
    } finally {
      fs.closeSync(fd);
    }

    const checkLen = Math.min(bytesToRead, 4096);
    let isBinary = false;
    for (let i = 0; i < checkLen; i++) {
      if (buf[i] === 0) {
        isBinary = true;
        break;
      }
    }

    return {
      path: path.relative(project.rootPath, fullPath).replace(/\\/g, "/"),
      name: path.basename(fullPath),
      size: stat.size,
      truncated: stat.size > MAX_PREVIEW_BYTES,
      isBinary,
      content: isBinary ? "" : buf.toString("utf8"),
    };
  }

  getInstructionsFile(id: string): { fileName: string; exists: boolean; content: string } {
    const project = this.get(id);
    if (!project) throw new Error(`Proyecto no encontrado: ${id}`);
    for (const fileName of INSTRUCTION_CANDIDATES) {
      const full = path.join(project.rootPath, fileName);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return {
          fileName,
          exists: true,
          content: fs.readFileSync(full, "utf8"),
        };
      }
    }
    return {
      fileName: "GLADOS.md",
      exists: false,
      content: "",
    };
  }

  saveInstructionsFile(
    id: string,
    content: string,
    preferredFileName?: string
  ): { fileName: string; exists: boolean; content: string } {
    const project = this.get(id);
    if (!project) throw new Error(`Proyecto no encontrado: ${id}`);
    const current = this.getInstructionsFile(id);
    const fileName =
      preferredFileName && INSTRUCTION_CANDIDATES.includes(preferredFileName)
        ? preferredFileName
        : current.exists
          ? current.fileName
          : "GLADOS.md";
    const full = path.join(project.rootPath, fileName);
    fs.writeFileSync(full, content, "utf8");
    return { fileName, exists: true, content };
  }

  async getGitSummary(id: string): Promise<ProjectGitSummary> {
    const project = this.get(id);
    if (!project) throw new Error(`Proyecto no encontrado: ${id}`);
    const stack = detectProjectStack(project.rootPath);
    if (!stack.isGitRepo) {
      return { isGitRepo: false, branch: null, changes: [], commits: [] };
    }

    const runGit = async (args: string[]): Promise<string> => {
      try {
        const { stdout } = await execFileAsync("git", args, {
          cwd: project.rootPath,
          windowsHide: true,
          timeout: 10_000,
          maxBuffer: 2 * 1024 * 1024,
        });
        return stdout;
      } catch {
        return "";
      }
    };

    const [statusOut, logOut] = await Promise.all([
      runGit(["status", "--porcelain=v1", "-uall"]),
      runGit(["log", "-n", "12", "--pretty=format:%h%x1f%s%x1f%cr%x1f%an"]),
    ]);

    const changes = statusOut
      .split(/\r?\n/)
      .filter((l) => l.length >= 4)
      .slice(0, 150)
      .map((line) => ({
        status: line.slice(0, 2).trim() || "M",
        path: line.slice(3).trim(),
      }));

    const commits = logOut
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash = "", subject = "", relativeDate = "", author = ""] = line.split("\x1f");
        return { hash, subject, relativeDate, author };
      });

    return {
      isGitRepo: true,
      branch: stack.gitBranch,
      changes,
      commits,
    };
  }

  /**
   * Opens a modern native Windows folder picker dialog (IFileOpenDialog / FOS_PICKFOLDERS,
   * with fallback to FolderBrowserDialog) and reads the result from a UTF-8 temp file so
   * accented/Unicode paths on Spanish Windows never get corrupted by OEM stdout codepages.
   */
  async pickFolderNative(initialDir?: string): Promise<{ path: string | null; error?: string }> {
    if (process.platform !== "win32") {
      return { path: null, error: "El selector nativo solo está disponible en Windows." };
    }

    const startDirCandidate = initialDir?.trim() || this.configStore.get().workspacePath?.trim() || "";
    const startDir =
      startDirCandidate && fs.existsSync(startDirCandidate) ? path.resolve(startDirCandidate) : "";

    const stamp = `${process.pid}-${Date.now()}`;
    const psFile = path.join(os.tmpdir(), `glados-pick-folder-${stamp}.ps1`);
    const outFile = path.join(os.tmpdir(), `glados-pick-folder-${stamp}.txt`);

    const script = [
      "param([string]$OutFile, [string]$InitialDir)",
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      "[System.Windows.Forms.Application]::EnableVisualStyles()",
      "",
      "$csharp = @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "",
      "public static class GladosModernFolderPicker {",
      '    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]',
      "    private class FileOpenDialog {}",
      "",
      '    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
      "    private interface IFileOpenDialog {",
      "        [PreserveSig] int Show(IntPtr parent);",
      "        void SetFileTypes();",
      "        void SetFileTypeIndex(uint iFileType);",
      "        void GetFileTypeIndex(out uint piFileType);",
      "        void Advise();",
      "        void Unadvise();",
      "        void SetOptions(uint fos);",
      "        void GetOptions(out uint pfos);",
      "        void SetDefaultFolder(IShellItem psi);",
      "        void SetFolder(IShellItem psi);",
      "        void GetFolder(out IShellItem ppsi);",
      "        void GetCurrentSelection(out IShellItem ppsi);",
      "        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);",
      "        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);",
      "        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);",
      "        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);",
      "        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);",
      "        void GetResult(out IShellItem ppsi);",
      "        void AddPlace(IShellItem psi, int alignment);",
      "        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);",
      "        void Close(int hr);",
      "        void SetClientGuid();",
      "        void ClearClientData();",
      "        void SetFilter(IntPtr pFilter);",
      "        void GetResults(out IntPtr ppenum);",
      "        void GetSelectedItems(out IntPtr ppsai);",
      "    }",
      "",
      '    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
      "    private interface IShellItem {",
      "        void BindToHandler();",
      "        void GetParent();",
      "        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);",
      "        void GetAttributes();",
      "        void Compare();",
      "    }",
      "",
      '    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]',
      "    private static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);",
      "",
      "    public static string Pick(string title, string initialDir, IntPtr owner) {",
      "        var dialog = (IFileOpenDialog)new FileOpenDialog();",
      "        uint options;",
      "        dialog.GetOptions(out options);",
      "        // FOS_PICKFOLDERS (0x20) | FOS_FORCEFILESYSTEM (0x40) | FOS_PATHMUSTEXIST (0x800)",
      "        dialog.SetOptions(options | 0x20 | 0x40 | 0x800);",
      "        if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);",
      "        if (!string.IsNullOrEmpty(initialDir) && System.IO.Directory.Exists(initialDir)) {",
      "            try {",
      '                Guid shellItemGuid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");',
      "                IShellItem folder;",
      "                SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref shellItemGuid, out folder);",
      "                dialog.SetFolder(folder);",
      "            } catch {}",
      "        }",
      "        int hr = dialog.Show(owner);",
      "        if (hr != 0) return null;",
      "        IShellItem item;",
      "        dialog.GetResult(out item);",
      "        string resultPath;",
      "        item.GetDisplayName(0x80058000, out resultPath);",
      "        return resultPath;",
      "    }",
      "}",
      "'@",
      "",
      "$selected = $null",
      "$owner = New-Object System.Windows.Forms.Form",
      "$owner.StartPosition = 'Manual'",
      "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
      "$owner.Size = New-Object System.Drawing.Size(1, 1)",
      "$owner.ShowInTaskbar = $false",
      "$owner.TopMost = $true",
      "$owner.Show()",
      "$owner.Activate()",
      "",
      "try {",
      "    Add-Type -TypeDefinition $csharp -Language CSharp",
      "    $selected = [GladosModernFolderPicker]::Pick('Selecciona la carpeta raiz del proyecto para GLaDOS', $InitialDir, $owner.Handle)",
      "} catch {",
      "    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog",
      "    $dlg.Description = 'Selecciona la carpeta raiz del proyecto para GLaDOS'",
      "    $dlg.ShowNewFolderButton = $true",
      "    if ($InitialDir -and (Test-Path -LiteralPath $InitialDir)) { $dlg.SelectedPath = $InitialDir }",
      "    $res = $dlg.ShowDialog($owner)",
      "    if ($res -eq [System.Windows.Forms.DialogResult]::OK) { $selected = $dlg.SelectedPath }",
      "    $dlg.Dispose()",
      "} finally {",
      "    $owner.Close()",
      "    $owner.Dispose()",
      "}",
      "",
      "if (-not [string]::IsNullOrWhiteSpace($selected)) {",
      "    [System.IO.File]::WriteAllText($OutFile, $selected.Trim(), [System.Text.UTF8Encoding]::new($false))",
      "}",
    ].join("\r\n");

    fs.writeFileSync(psFile, "\uFEFF" + script + "\r\n", "utf8");
    try {
      await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-STA",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          psFile,
          "-OutFile",
          outFile,
          "-InitialDir",
          startDir,
        ],
        { windowsHide: true, timeout: 180_000 }
      );
      if (!fs.existsSync(outFile)) {
        return { path: null };
      }
      const selected = fs.readFileSync(outFile, "utf8").trim();
      if (!selected) return { path: null };
      const resolved = path.resolve(selected);
      if (!fs.existsSync(resolved)) {
        return { path: null, error: `La carpeta seleccionada no es accesible: ${selected}` };
      }
      return { path: resolved };
    } catch (err) {
      return {
        path: null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      for (const f of [psFile, outFile]) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
  }
}

