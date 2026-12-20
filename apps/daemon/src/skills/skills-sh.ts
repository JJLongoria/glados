import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SkillDefinition, SkillsShListing } from "@glados/shared";
import { parseSkillMarkdown, slugifySkillName } from "./loader.js";

const SKILLS_SH_SEARCH_URL = "https://skills.sh/api/search";
const MAX_COMPANION_FILES = 40;
const MAX_SINGLE_FILE_BYTES = 512 * 1024;

export interface ParsedSkillSpec {
  kind: "github" | "well-known";
  source: string;
  owner?: string;
  repo?: string;
  skillId?: string;
  url: string;
}

/**
 * Parses any skills.sh / GitHub skill reference:
 * - "vercel-labs/skills@find-skills"
 * - "https://skills.sh/vercel-labs/skills/find-skills"
 * - "vercel-labs/skills/find-skills"
 * - "https://github.com/vercel-labs/skills"
 * - "vercel-labs/skills"
 * - "example.com@my-skill"
 */
export function parseSkillsShSpec(rawInput: string): ParsedSkillSpec {
  let cleaned = rawInput.trim();
  if (!cleaned) {
    throw new Error("Skill spec cannot be empty.");
  }

  // Strip "npx skills add " if user pasted the full CLI command
  cleaned = cleaned
    .replace(/^npx\s+skills\s+add\s+/i, "")
    .replace(/\s+-[a-z]\b/gi, "")
    .replace(/\s+--[a-z-]+\s+\S+/gi, "")
    .trim();

  // Strip skills.sh URL prefix
  const skillsShUrlMatch = cleaned.match(/^https?:\/\/(?:www\.)?skills\.sh\/(.+?)\/?$/i);
  if (skillsShUrlMatch?.[1]) {
    cleaned = skillsShUrlMatch[1];
  }

  // Strip GitHub URL prefix
  const githubUrlMatch = cleaned.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)(?:\/(?:tree|blob)\/[^/]+\/(.+))?\/?$/i);
  if (githubUrlMatch?.[1] && githubUrlMatch[2]) {
    const owner = githubUrlMatch[1];
    const repo = githubUrlMatch[2].replace(/\.git$/i, "");
    const subpath = githubUrlMatch[3]?.replace(/\/SKILL\.md$/i, "");
    const skillId = subpath ? subpath.split("/").filter(Boolean).pop() : undefined;
    return {
      kind: "github",
      source: `${owner}/${repo}`,
      owner,
      repo,
      skillId,
      url: skillId
        ? `https://skills.sh/${owner}/${repo}/${skillId}`
        : `https://github.com/${owner}/${repo}`,
    };
  }

  // Handle "source@skillId" format
  let sourcePart = cleaned;
  let explicitSkillId: string | undefined;
  const atIdx = cleaned.lastIndexOf("@");
  if (atIdx > 0) {
    sourcePart = cleaned.slice(0, atIdx).trim();
    explicitSkillId = cleaned.slice(atIdx + 1).trim() || undefined;
  }

  const segments = sourcePart.split("/").filter(Boolean);

  // Domain-based well-known skill source (e.g. "vercel-react-kit.surge.sh/find-skills")
  if (segments.length >= 1 && segments[0]!.includes(".") && !segments[0]!.startsWith(".")) {
    const host = segments[0]!;
    const skillId = explicitSkillId ?? segments[1];
    if (!skillId) {
      throw new Error(`Missing skill name for host "${host}". Use "${host}@<skill-name>".`);
    }
    return {
      kind: "well-known",
      source: host,
      skillId,
      url: `https://skills.sh/${host}/${skillId}`,
    };
  }

  // Standard GitHub owner/repo[/skillId]
  if (segments.length >= 2) {
    const owner = segments[0]!;
    const repo = segments[1]!.replace(/\.git$/i, "");
    const skillId = explicitSkillId ?? segments[2];
    return {
      kind: "github",
      source: `${owner}/${repo}`,
      owner,
      repo,
      skillId,
      url: skillId
        ? `https://skills.sh/${owner}/${repo}/${skillId}`
        : `https://github.com/${owner}/${repo}`,
    };
  }

  throw new Error(
    `Invalid skill reference "${rawInput}". Expected "owner/repo@skill-name" or a https://skills.sh/... URL.`
  );
}

export async function searchSkillsSh(
  query: string,
  limit = 15
): Promise<SkillsShListing[]> {
  const effectiveQuery = query.trim() || "skill";
  const clampedLimit = Math.max(1, Math.min(30, Math.round(limit)));
  const url = `${SKILLS_SH_SEARCH_URL}?q=${encodeURIComponent(effectiveQuery)}&limit=${clampedLimit}`;

  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "GLaDOS-Agentic-OS/0.1",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`skills.sh search failed (${res.status} ${res.statusText})`);
  }

  const data = (await res.json()) as {
    skills?: Array<{
      id?: string;
      source?: string;
      skillId?: string;
      name?: string;
      installs?: number;
    }>;
  };

  const rows = Array.isArray(data.skills) ? data.skills : [];
  const results: SkillsShListing[] = [];

  for (const row of rows) {
    const source = String(row.source ?? "").trim();
    const skillId = String(row.skillId ?? row.name ?? "").trim();
    if (!source || !skillId) continue;

    results.push({
      id: String(row.id ?? `${source}/${skillId}`),
      source,
      skillId,
      name: String(row.name ?? skillId),
      installs: typeof row.installs === "number" ? row.installs : 0,
      installSpec: `${source}@${skillId}`,
      url: `https://skills.sh/${source}/${skillId}`,
    });
  }

  return results;
}

interface GitHubTreeItem {
  path: string;
  type: "blob" | "tree";
  size?: number;
}

async function fetchGitHubTree(
  owner: string,
  repo: string
): Promise<{ branch: string; tree: GitHubTreeItem[] } | null> {
  const branches = ["HEAD", "main", "master"];
  for (const branch of branches) {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "GLaDOS-Agentic-OS/0.1",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 403) {
      // Rate limited — caller will fall back to git clone
      return null;
    }
    if (res.ok) {
      const json = (await res.json()) as { tree?: GitHubTreeItem[] };
      if (Array.isArray(json.tree)) {
        // Resolve concrete default branch name if HEAD was used
        let resolvedBranch = branch;
        if (branch === "HEAD") {
          const repoRes = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
            {
              headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "GLaDOS-Agentic-OS/0.1",
              },
              signal: AbortSignal.timeout(8000),
            }
          ).catch(() => null);
          if (repoRes?.ok) {
            const repoInfo = (await repoRes.json()) as { default_branch?: string };
            if (repoInfo.default_branch) resolvedBranch = repoInfo.default_branch;
          } else {
            resolvedBranch = "main";
          }
        }
        return { branch: resolvedBranch, tree: json.tree };
      }
    }
  }
  return null;
}

function pickBestSkillDir(skillMdPaths: string[], desiredSkillId?: string): string | null {
  if (skillMdPaths.length === 0) return null;

  const dirs = skillMdPaths.map((p) => {
    const normalized = p.replace(/\\/g, "/");
    const idx = normalized.lastIndexOf("/");
    return idx === -1 ? "" : normalized.slice(0, idx);
  });

  if (!desiredSkillId) {
    return dirs[0] ?? "";
  }

  const target = desiredSkillId.toLowerCase();

  // Exact folder basename match (e.g. "skills/find-skills" or ".agents/skills/find-skills")
  const exact = dirs.find((d) => d.split("/").pop()?.toLowerCase() === target);
  if (exact !== undefined) return exact;

  // Normalized slug match
  const targetSlug = slugifySkillName(target);
  const slugMatch = dirs.find((d) => {
    const base = d.split("/").pop();
    if (!base) return false;
    try {
      return slugifySkillName(base) === targetSlug;
    } catch {
      return false;
    }
  });
  if (slugMatch !== undefined) return slugMatch;

  // Substring fallback if only one or partial match
  const partial = dirs.find((d) => d.toLowerCase().includes(target));
  if (partial !== undefined) return partial;

  if (dirs.length === 1) return dirs[0]!;
  return null;
}

function runGitShallowClone(repoUrl: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["clone", "--depth", "1", repoUrl, destDir], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`git clone failed (${code}): ${stderr.trim()}`));
    });
  });
}

function findSkillFilesRecursive(rootDir: string): string[] {
  const results: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase() === "skill.md") {
        results.push(path.relative(rootDir, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(rootDir);
  return results;
}

function copyDirectoryBounded(srcDir: string, destDir: string): string[] {
  const copied: string[] = [];
  const walk = (currentSrc: string, relBase: string) => {
    if (copied.length >= MAX_COMPANION_FILES + 1) return;
    const entries = fs.readdirSync(currentSrc, { withFileTypes: true });
    for (const entry of entries) {
      if (copied.length >= MAX_COMPANION_FILES + 1) break;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const srcFull = path.join(currentSrc, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(srcFull, rel);
      } else if (entry.isFile()) {
        const stat = fs.statSync(srcFull);
        if (stat.size > MAX_SINGLE_FILE_BYTES) continue;
        const dstFull = path.join(destDir, rel);
        fs.mkdirSync(path.dirname(dstFull), { recursive: true });
        fs.copyFileSync(srcFull, dstFull);
        copied.push(rel);
      }
    }
  };
  walk(srcDir, "");
  return copied;
}

export interface InstallSkillResult {
  skill: SkillDefinition;
  installedFiles: string[];
  sourceUrl: string;
}

export async function installSkillFromSkillsSh(
  spec: string,
  targetSkillsDir: string
): Promise<InstallSkillResult> {
  const parsed = parseSkillsShSpec(spec);
  fs.mkdirSync(targetSkillsDir, { recursive: true });

  // 1. Well-known host source (e.g. https://<host>/.well-known/skills/<skillId>/SKILL.md)
  if (parsed.kind === "well-known") {
    const skillMdUrl = `https://${parsed.source}/.well-known/skills/${encodeURIComponent(parsed.skillId!)}/SKILL.md`;
    const res = await fetch(skillMdUrl, {
      headers: { "User-Agent": "GLaDOS-Agentic-OS/0.1" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`Could not fetch SKILL.md from ${skillMdUrl} (${res.status})`);
    }
    const rawMarkdown = await res.text();
    const preview = parseSkillMarkdown(rawMarkdown, parsed.skillId!, {
      source: "glados",
      filePath: "",
      dirPath: "",
      updatedAt: new Date().toISOString(),
    });
    const destDir = path.join(targetSkillsDir, preview.name);
    fs.mkdirSync(destDir, { recursive: true });
    const skillFile = path.join(destDir, "SKILL.md");
    fs.writeFileSync(skillFile, rawMarkdown, "utf8");
    fs.writeFileSync(
      path.join(destDir, ".glados-source.json"),
      JSON.stringify(
        {
          registry: "skills.sh",
          source: parsed.source,
          skillId: parsed.skillId,
          url: parsed.url,
          installedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf8"
    );
    const stat = fs.statSync(skillFile);
    return {
      skill: parseSkillMarkdown(rawMarkdown, preview.name, {
        source: "glados",
        filePath: skillFile,
        dirPath: destDir,
        updatedAt: stat.mtime.toISOString(),
      }),
      installedFiles: ["SKILL.md"],
      sourceUrl: parsed.url,
    };
  }

  // 2. GitHub repository source (primary: Trees API + raw.githubusercontent.com, fallback: git clone)
  const owner = parsed.owner!;
  const repo = parsed.repo!;

  const treeData = await fetchGitHubTree(owner, repo);
  if (treeData) {
    const skillMdPaths = treeData.tree
      .filter((item) => item.type === "blob" && /(^|\/)skill\.md$/i.test(item.path))
      .map((item) => item.path);

    let chosenDir = pickBestSkillDir(skillMdPaths, parsed.skillId);

    // If desiredSkillId didn't match folder name, inspect YAML name: inside candidate SKILL.md files (up to 12)
    if (chosenDir === null && parsed.skillId && skillMdPaths.length > 0) {
      const targetSlug = slugifySkillName(parsed.skillId);
      for (const mdPath of skillMdPaths.slice(0, 12)) {
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${treeData.branch}/${mdPath}`;
        const r = await fetch(rawUrl, { signal: AbortSignal.timeout(8000) }).catch(() => null);
        if (!r?.ok) continue;
        const txt = await r.text();
        try {
          const parsedMeta = parseSkillMarkdown(txt, "tmp", {
            source: "glados",
            filePath: "",
            dirPath: "",
            updatedAt: new Date().toISOString(),
          });
          if (parsedMeta.name === targetSlug) {
            const idx = mdPath.lastIndexOf("/");
            chosenDir = idx === -1 ? "" : mdPath.slice(0, idx);
            break;
          }
        } catch {
          // ignore
        }
      }
    }

    if (chosenDir === null) {
      const available = skillMdPaths
        .map((p) => p.replace(/\/SKILL\.md$/i, ""))
        .slice(0, 10)
        .join(", ");
      throw new Error(
        `Skill "${parsed.skillId ?? "(default)"}" not found in ${owner}/${repo}. Found: ${available || "no SKILL.md files"}`
      );
    }

    const prefix = chosenDir ? `${chosenDir}/` : "";
    const folderBlobs = treeData.tree.filter((item) => {
      if (item.type !== "blob") return false;
      if (prefix && !item.path.startsWith(prefix)) return false;
      if (!prefix && item.path.includes("/")) {
        // Root-level skill: avoid downloading entire monorepo, only grab root SKILL.md + scripts/references/assets
        return /^(SKILL\.md|(?:scripts|references|assets|templates)\/)/i.test(item.path);
      }
      if ((item.size ?? 0) > MAX_SINGLE_FILE_BYTES) return false;
      return true;
    });

    const skillMdBlob = folderBlobs.find((b) => /(^|\/)skill\.md$/i.test(b.path));
    if (!skillMdBlob) {
      throw new Error(`SKILL.md missing in ${owner}/${repo}/${chosenDir}`);
    }

    const rawSkillUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${treeData.branch}/${skillMdBlob.path}`;
    const skillRes = await fetch(rawSkillUrl, {
      headers: { "User-Agent": "GLaDOS-Agentic-OS/0.1" },
      signal: AbortSignal.timeout(15000),
    });
    if (!skillRes.ok) {
      throw new Error(`Failed downloading ${rawSkillUrl} (${skillRes.status})`);
    }
    const rawMarkdown = await skillRes.text();
    const fallbackName = parsed.skillId ?? chosenDir.split("/").pop() ?? repo;
    const preview = parseSkillMarkdown(rawMarkdown, fallbackName, {
      source: "glados",
      filePath: "",
      dirPath: "",
      updatedAt: new Date().toISOString(),
    });

    const destDir = path.join(targetSkillsDir, preview.name);
    fs.mkdirSync(destDir, { recursive: true });
    const installedFiles: string[] = [];

    for (const blob of folderBlobs.slice(0, MAX_COMPANION_FILES + 1)) {
      const rel = prefix ? blob.path.slice(prefix.length) : blob.path;
      const safeRel = rel.replace(/^\/+/, "");
      if (!safeRel || safeRel.includes("..")) continue;
      const dstFull = path.join(destDir, safeRel);
      fs.mkdirSync(path.dirname(dstFull), { recursive: true });

      if (blob.path === skillMdBlob.path) {
        fs.writeFileSync(path.join(destDir, "SKILL.md"), rawMarkdown, "utf8");
        installedFiles.push("SKILL.md");
      } else {
        const fileUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${treeData.branch}/${blob.path}`;
        const fRes = await fetch(fileUrl, {
          headers: { "User-Agent": "GLaDOS-Agentic-OS/0.1" },
          signal: AbortSignal.timeout(15000),
        }).catch(() => null);
        if (fRes?.ok) {
          const buf = Buffer.from(await fRes.arrayBuffer());
          fs.writeFileSync(dstFull, buf);
          installedFiles.push(safeRel);
        }
      }
    }

    fs.writeFileSync(
      path.join(destDir, ".glados-source.json"),
      JSON.stringify(
        {
          registry: "skills.sh",
          source: `${owner}/${repo}`,
          skillId: parsed.skillId ?? preview.name,
          branch: treeData.branch,
          repoPath: chosenDir || ".",
          url: parsed.url,
          installedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf8"
    );

    const skillFile = path.join(destDir, "SKILL.md");
    const stat = fs.statSync(skillFile);
    return {
      skill: parseSkillMarkdown(rawMarkdown, preview.name, {
        source: "glados",
        filePath: skillFile,
        dirPath: destDir,
        updatedAt: stat.mtime.toISOString(),
      }),
      installedFiles,
      sourceUrl: parsed.url,
    };
  }

  // Fallback: shallow git clone into temp directory (works even when GitHub API is rate-limited)
  const tmpCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), "glados-skill-"));
  try {
    await runGitShallowClone(`https://github.com/${owner}/${repo}.git`, tmpCloneDir);
    const skillMdPaths = findSkillFilesRecursive(tmpCloneDir);
    const chosenDir = pickBestSkillDir(skillMdPaths, parsed.skillId);
    if (chosenDir === null) {
      throw new Error(`Skill "${parsed.skillId ?? "(default)"}" not found in ${owner}/${repo}.`);
    }
    const srcFolder = chosenDir ? path.join(tmpCloneDir, chosenDir) : tmpCloneDir;
    const rawMarkdown = fs.readFileSync(path.join(srcFolder, "SKILL.md"), "utf8");
    const fallbackName = parsed.skillId ?? chosenDir.split("/").pop() ?? repo;
    const preview = parseSkillMarkdown(rawMarkdown, fallbackName, {
      source: "glados",
      filePath: "",
      dirPath: "",
      updatedAt: new Date().toISOString(),
    });
    const destDir = path.join(targetSkillsDir, preview.name);
    fs.mkdirSync(destDir, { recursive: true });
    const installedFiles = copyDirectoryBounded(srcFolder, destDir);
    fs.writeFileSync(
      path.join(destDir, ".glados-source.json"),
      JSON.stringify(
        {
          registry: "skills.sh",
          source: `${owner}/${repo}`,
          skillId: parsed.skillId ?? preview.name,
          repoPath: chosenDir || ".",
          url: parsed.url,
          installedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf8"
    );
    const skillFile = path.join(destDir, "SKILL.md");
    const stat = fs.statSync(skillFile);
    return {
      skill: parseSkillMarkdown(rawMarkdown, preview.name, {
        source: "glados",
        filePath: skillFile,
        dirPath: destDir,
        updatedAt: stat.mtime.toISOString(),
      }),
      installedFiles,
      sourceUrl: parsed.url,
    };
  } finally {
    fs.rmSync(tmpCloneDir, { recursive: true, force: true });
  }
}

