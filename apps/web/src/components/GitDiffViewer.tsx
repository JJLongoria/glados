import { useMemo } from "react";
import { FileCode2, GitCompareArrows, Minus, Plus } from "lucide-react";
import type { ProjectGitDiff } from "@glados/shared";

interface GitDiffViewerProps {
  diff: ProjectGitDiff;
  stagingBusy?: boolean;
  onToggleStage?: () => void;
  onOpenFile?: () => void;
}

interface ParsedDiffRow {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

function parseUnifiedDiff(raw: string): ParsedDiffRow[] {
  const rows: ParsedDiffRow[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("new file") ||
      line.startsWith("deleted file") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      rows.push({ kind: "meta", oldLine: null, newLine: null, text: line });
      continue;
    }

    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
    if (hunkMatch) {
      oldNum = Number(hunkMatch[1]);
      newNum = Number(hunkMatch[2]);
      rows.push({ kind: "hunk", oldLine: null, newLine: null, text: line });
      continue;
    }

    if (line.startsWith("+")) {
      rows.push({ kind: "add", oldLine: null, newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", oldLine: oldNum++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "ctx", oldLine: oldNum++, newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith("\\ No newline")) {
      rows.push({ kind: "meta", oldLine: null, newLine: null, text: line });
    }
  }
  return rows;
}

/**
 * VSCode-inspired color-coded unified Git Diff viewer with old/new line gutters,
 * hunk headers, additions/deletions counters, and 1-click Stage/Unstage + Open in Editor.
 */
export function GitDiffViewer({
  diff,
  stagingBusy = false,
  onToggleStage,
  onOpenFile,
}: GitDiffViewerProps) {
  const rows = useMemo(() => parseUnifiedDiff(diff.diff), [diff.diff]);

  return (
    <div className="h-full flex flex-col bg-[#0a0d13] min-h-0">
      <div className="px-3.5 py-2 border-b border-[#1e2638] bg-[#0f141f] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <GitCompareArrows className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded font-mono shrink-0 border ${
              diff.staged
                ? "bg-emerald-950/60 border-emerald-700/60 text-emerald-300"
                : diff.isUntracked
                  ? "bg-cyan-950/60 border-cyan-700/60 text-cyan-200"
                  : "bg-amber-950/60 border-amber-700/60 text-amber-200"
            }`}
          >
            {diff.staged ? "Staged" : diff.isUntracked ? "Nuevo" : "Working Tree"}
          </span>
          <span className="font-mono text-[11px] text-emerald-400">+{diff.additions}</span>
          <span className="font-mono text-[11px] text-red-400">-{diff.deletions}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onToggleStage && (
            <button
              type="button"
              disabled={stagingBusy}
              onClick={onToggleStage}
              className="px-2 py-1 rounded-md bg-[#162032] hover:bg-[#1f2e48] border border-[#2c3c5a] text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              {diff.staged ? <Minus className="w-3 h-3 text-amber-300" /> : <Plus className="w-3 h-3 text-emerald-400" />}
              {diff.staged ? "Unstage" : "Stage"}
            </button>
          )}
          {onOpenFile && (
            <button
              type="button"
              onClick={onOpenFile}
              className="px-2 py-1 rounded-md bg-[#162032] hover:bg-[#1f2e48] border border-cyan-700/50 text-[11px] text-cyan-200 flex items-center gap-1 cursor-pointer"
            >
              <FileCode2 className="w-3 h-3" />
              Abrir editor
            </button>
          )}
        </div>
      </div>

      {diff.isBinary ? (
        <div className="p-6 text-xs text-slate-400 text-center">
          Archivo binario: no se puede mostrar diff de texto.
        </div>
      ) : rows.length === 0 ? (
        <div className="p-6 text-xs text-slate-500 text-center">
          No hay diferencias de contenido en esta vista ({diff.staged ? "Staged" : "Changes"}).
        </div>
      ) : (
        <div className="flex-1 overflow-auto font-mono text-[11.5px] leading-5">
          <table className="w-full border-collapse">
            <tbody>
              {rows.map((row, idx) => {
                if (row.kind === "meta") {
                  return (
                    <tr key={idx} className="bg-[#0d111a] text-slate-500">
                      <td colSpan={4} className="px-3 py-0.5 text-[10px] select-none">
                        {row.text}
                      </td>
                    </tr>
                  );
                }
                if (row.kind === "hunk") {
                  return (
                    <tr key={idx} className="bg-cyan-950/35 text-cyan-300 border-y border-cyan-900/40">
                      <td colSpan={4} className="px-3 py-1 text-[11px]">
                        {row.text}
                      </td>
                    </tr>
                  );
                }
                const rowBg =
                  row.kind === "add"
                    ? "bg-emerald-950/35 text-emerald-100"
                    : row.kind === "del"
                      ? "bg-red-950/35 text-red-200"
                      : "text-slate-300";
                const sign = row.kind === "add" ? "+" : row.kind === "del" ? "-" : " ";
                const signColor =
                  row.kind === "add"
                    ? "text-emerald-400"
                    : row.kind === "del"
                      ? "text-red-400"
                      : "text-slate-600";

                return (
                  <tr key={idx} className={rowBg}>
                    <td className="w-10 px-2 text-right text-[10px] text-slate-600 select-none border-r border-[#1a2232]">
                      {row.oldLine ?? ""}
                    </td>
                    <td className="w-10 px-2 text-right text-[10px] text-slate-600 select-none border-r border-[#1a2232]">
                      {row.newLine ?? ""}
                    </td>
                    <td className={`w-5 px-1.5 text-center select-none font-bold ${signColor}`}>
                      {sign}
                    </td>
                    <td className="pr-4 whitespace-pre">{row.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

