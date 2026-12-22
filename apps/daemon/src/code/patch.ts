import fs from "node:fs";
import path from "node:path";

export interface ParsedUnifiedHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

export interface ParsedFilePatch {
  oldPath: string;
  newPath: string;
  isNewFile: boolean;
  isDeleteFile: boolean;
  hunks: ParsedUnifiedHunk[];
}

export interface AppliedFilePatchResult {
  relativePath: string;
  absolutePath: string;
  action: "created" | "modified" | "deleted";
  existedBefore: boolean;
  beforeContent: string | null;
  afterContent: string | null;
}

function cleanDiffPath(raw: string): string {
  const trimmed = raw.trim().split("\t")[0]!.trim().replace(/^"|"$/g, "");
  if (trimmed === "/dev/null") return "/dev/null";
  return trimmed.replace(/^[ab]\//, "");
}

/**
 * Parses a standard multi-file unified diff (`--- a/...`, `+++ b/...`, `@@ ... @@`).
 */
export function parseUnifiedPatch(patchText: string): ParsedFilePatch[] {
  const rawLines = patchText.replace(/\r\n/g, "\n").split("\n");
  const files: ParsedFilePatch[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i]!;
    if (!line.startsWith("--- ")) {
      i++;
      continue;
    }
    const next = rawLines[i + 1];
    if (!next || !next.startsWith("+++ ")) {
      i++;
      continue;
    }

    const oldPath = cleanDiffPath(line.slice(4));
    const newPath = cleanDiffPath(next.slice(4));
    const hunks: ParsedUnifiedHunk[] = [];
    i += 2;

    while (i < rawLines.length && !rawLines[i]!.startsWith("--- ") && !rawLines[i]!.startsWith("diff --git ")) {
      const hunkLine = rawLines[i]!;
      const m = hunkLine.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (!m) {
        i++;
        continue;
      }
      const oldStart = Number(m[1]);
      const oldCount = m[2] !== undefined ? Number(m[2]) : 1;
      const newStart = Number(m[3]);
      const newCount = m[4] !== undefined ? Number(m[4]) : 1;
      i++;

      const hunkLines: string[] = [];
      while (i < rawLines.length) {
        const hl = rawLines[i]!;
        if (
          hl.startsWith("@@ ") ||
          hl.startsWith("--- ") ||
          hl.startsWith("diff --git ")
        ) {
          break;
        }
        if (hl.startsWith("\\ No newline at end of file")) {
          i++;
          continue;
        }
        if (hl.startsWith(" ") || hl.startsWith("+") || hl.startsWith("-")) {
          hunkLines.push(hl);
        } else if (
          hl === "" &&
          i < rawLines.length - 1 &&
          !rawLines[i + 1]!.startsWith("--- ") &&
          !rawLines[i + 1]!.startsWith("diff --git ") &&
          !rawLines[i + 1]!.startsWith("@@ ")
        ) {
          // Tolerate blank context line inside hunk (but never blank separator before next file/hunk)
          hunkLines.push(" ");
        }
        i++;
      }

      hunks.push({ oldStart, oldCount, newStart, newCount, lines: hunkLines });
    }

    files.push({
      oldPath,
      newPath,
      isNewFile: oldPath === "/dev/null",
      isDeleteFile: newPath === "/dev/null",
      hunks,
    });
  }

  return files;
}

function applyHunksToContent(fileLabel: string, original: string, hunks: ParsedUnifiedHunk[]): string {
  const hasTrailingNewline = original.endsWith("\n");
  const normalized = original.replace(/\r\n/g, "\n");
  const lines = normalized === "" ? [] : normalized.split("\n");
  if (hasTrailingNewline && lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  let offset = 0;
  for (const hunk of hunks) {
    const expectedOld: string[] = [];
    const replacement: string[] = [];
    for (const hl of hunk.lines) {
      const prefix = hl[0];
      const text = hl.slice(1);
      if (prefix === " ") {
        expectedOld.push(text);
        replacement.push(text);
      } else if (prefix === "-") {
        expectedOld.push(text);
      } else if (prefix === "+") {
        replacement.push(text);
      }
    }

    const approxIdx = Math.max(0, hunk.oldStart - 1 + offset);

    const matchesAt = (idx: number): boolean => {
      if (idx < 0 || idx + expectedOld.length > lines.length) return false;
      for (let k = 0; k < expectedOld.length; k++) {
        if (lines[idx + k] !== expectedOld[k]) return false;
      }
      return true;
    };

    let matchIdx = -1;
    if (matchesAt(approxIdx)) {
      matchIdx = approxIdx;
    } else {
      // Search within +/- 30 lines around expected offset for minor line drift
      for (let delta = 1; delta <= 30; delta++) {
        if (matchesAt(approxIdx - delta)) {
          matchIdx = approxIdx - delta;
          break;
        }
        if (matchesAt(approxIdx + delta)) {
          matchIdx = approxIdx + delta;
          break;
        }
      }
    }

    if (matchIdx === -1) {
      throw new Error(
        `Patch conflict in "${fileLabel}" at hunk @@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@: context lines did not match disk content.`
      );
    }

    lines.splice(matchIdx, expectedOld.length, ...replacement);
    offset += replacement.length - expectedOld.length;
  }

  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Validates and applies a multi-file unified diff patch atomically inside `workspaceRoot`.
 * If any hunk fails validation, ZERO files are written.
 */
export function applyUnifiedPatchAtomic(
  workspaceRoot: string,
  patchText: string
): AppliedFilePatchResult[] {
  const parsedFiles = parseUnifiedPatch(patchText);
  if (parsedFiles.length === 0) {
    throw new Error(
      "Patch did not contain any valid unified diff headers (`--- a/file` and `+++ b/file`)."
    );
  }

  const resolvedRoot = path.resolve(workspaceRoot);
  const planned: AppliedFilePatchResult[] = [];

  // Phase 1: Validate every file & hunk completely in memory
  for (const fp of parsedFiles) {
    const rel = fp.isDeleteFile ? fp.oldPath : fp.newPath;
    if (!rel || rel === "/dev/null") {
      throw new Error("Invalid file path in patch.");
    }
    const abs = path.resolve(resolvedRoot, rel);
    const relCheck = path.relative(resolvedRoot, abs);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck) || relCheck.split(/[\\/]/)[0] === ".git") {
      throw new Error(`Patch path "${rel}" escapes workspace root or targets .git.`);
    }

    const exists = fs.existsSync(abs);
    if (fp.isNewFile) {
      const createdContent = applyHunksToContent(rel, "", fp.hunks);
      planned.push({
        relativePath: relCheck.replace(/\\/g, "/"),
        absolutePath: abs,
        action: "created",
        existedBefore: exists,
        beforeContent: exists ? fs.readFileSync(abs, "utf8") : null,
        afterContent: createdContent,
      });
    } else if (fp.isDeleteFile) {
      if (!exists) {
        throw new Error(`Cannot delete "${rel}": file does not exist.`);
      }
      const before = fs.readFileSync(abs, "utf8");
      if (fp.hunks.length > 0) {
        applyHunksToContent(rel, before, fp.hunks);
      }
      planned.push({
        relativePath: relCheck.replace(/\\/g, "/"),
        absolutePath: abs,
        action: "deleted",
        existedBefore: true,
        beforeContent: before,
        afterContent: null,
      });
    } else {
      if (!exists) {
        throw new Error(`Cannot patch "${rel}": file does not exist.`);
      }
      const before = fs.readFileSync(abs, "utf8");
      const after = applyHunksToContent(rel, before, fp.hunks);
      planned.push({
        relativePath: relCheck.replace(/\\/g, "/"),
        absolutePath: abs,
        action: "modified",
        existedBefore: true,
        beforeContent: before,
        afterContent: after,
      });
    }
  }

  // Phase 2: Commit all validated changes to disk
  for (const item of planned) {
    if (item.action === "deleted") {
      fs.rmSync(item.absolutePath, { force: true });
    } else {
      fs.mkdirSync(path.dirname(item.absolutePath), { recursive: true });
      fs.writeFileSync(item.absolutePath, item.afterContent ?? "", "utf8");
    }
  }

  return planned;
}

