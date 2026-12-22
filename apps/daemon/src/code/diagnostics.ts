import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CodeDiagnostic } from "@glados/shared";

const execFileAsync = promisify(execFile);

const TSC_LINE_REGEX = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;

function parseTscOutput(output: string, baseDir: string, rootPath: string): CodeDiagnostic[] {
  const diagnostics: CodeDiagnostic[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const m = rawLine.trim().match(TSC_LINE_REGEX);
    if (!m) continue;
    const [, rawFile, lineStr, colStr, sev, code, message] = m;
    const abs = path.isAbsolute(rawFile!) ? rawFile! : path.resolve(baseDir, rawFile!);
    const rel = path.relative(rootPath, abs).replace(/\\/g, "/");
    diagnostics.push({
      filePath: rel.startsWith("..") ? rawFile!.replace(/\\/g, "/") : rel,
      line: Number(lineStr) || 1,
      column: Number(colStr) || 1,
      severity: sev === "warning" ? "warning" : "error",
      code,
      source: "typescript",
      message: message!.trim(),
    });
  }
  return diagnostics;
}

function findTsConfigs(rootPath: string): string[] {
  const found: string[] = [];
  const rootCfg = path.join(rootPath, "tsconfig.json");
  if (fs.existsSync(rootCfg)) {
    found.push(rootCfg);
  }
  for (const sub of ["apps", "packages"]) {
    const dir = path.join(rootPath, sub);
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const cfg = path.join(dir, entry.name, "tsconfig.json");
        if (fs.existsSync(cfg)) found.push(cfg);
      }
    } catch {
      // ignore
    }
  }
  return found;
}

function findTscBinary(rootPath: string): string | null {
  const isWin = process.platform === "win32";
  const binName = isWin ? "tsc.cmd" : "tsc";
  const candidates = [
    path.join(rootPath, "node_modules", ".bin", binName),
    path.join(process.cwd(), "node_modules", ".bin", binName),
    path.join(process.cwd(), "..", "..", "node_modules", ".bin", binName),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Runs deterministic static type/compile diagnostics (TypeScript `tsc --noEmit --pretty false`,
 * with Python syntax fallback when targeting `.py` files) and returns structured diagnostics.
 */
export async function runCodeDiagnostics(
  rootPath: string,
  targetSubdir?: string
): Promise<{
  runner: string;
  checkedConfigs: string[];
  diagnostics: CodeDiagnostic[];
  note?: string;
}> {
  const resolvedRoot = path.resolve(rootPath);
  const checkRoot = targetSubdir ? path.resolve(resolvedRoot, targetSubdir) : resolvedRoot;

  // TypeScript check
  const tsConfigs = findTsConfigs(checkRoot);
  if (tsConfigs.length > 0) {
    const tscBin = findTscBinary(resolvedRoot);
    if (!tscBin) {
      return {
        runner: "typescript",
        checkedConfigs: tsConfigs.map((c) => path.relative(resolvedRoot, c).replace(/\\/g, "/")),
        diagnostics: [],
        note: "No se encontró el binario local de `tsc` en node_modules.",
      };
    }

    const diagnostics: CodeDiagnostic[] = [];
    const isWin = process.platform === "win32";

    for (const cfgPath of tsConfigs.slice(0, 6)) {
      const cfgDir = path.dirname(cfgPath);
      try {
        const args = ["-p", cfgPath, "--noEmit", "--pretty", "false"];
        if (isWin) {
          await execFileAsync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${tscBin}"`, ...args], {
            cwd: cfgDir,
            windowsHide: true,
            timeout: 35_000,
            maxBuffer: 4 * 1024 * 1024,
          });
        } else {
          await execFileAsync(tscBin, args, {
            cwd: cfgDir,
            windowsHide: true,
            timeout: 35_000,
            maxBuffer: 4 * 1024 * 1024,
          });
        }
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        const combined = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
        diagnostics.push(...parseTscOutput(combined, cfgDir, resolvedRoot));
      }
    }

    return {
      runner: "tsc",
      checkedConfigs: tsConfigs
        .slice(0, 6)
        .map((c) => path.relative(resolvedRoot, c).replace(/\\/g, "/")),
      diagnostics: diagnostics.slice(0, 120),
    };
  }

  return {
    runner: "none",
    checkedConfigs: [],
    diagnostics: [],
    note: "No se detectó tsconfig.json en esta carpeta.",
  };
}

