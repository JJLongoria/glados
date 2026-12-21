import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FolderPlus,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import type { Artifact, ArtifactType, ArtifactVersion, ProjectDefinition } from "@glados/shared";
import { api } from "../api.js";
import { RichMarkdown } from "./RichMarkdown.js";
import { MermaidDiagram, ZoomPanStage } from "./ZoomPanStage.js";

interface ArtifactCanvasProps {
  sessionId: string | null;
  artifacts: Artifact[];
  selectedArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onClose: () => void;
  onCreated?: (artifact: Artifact) => void;
  onUpdated?: (artifact: Artifact) => void;
  onDeleted: (id: string) => void;
  activeProject?: ProjectDefinition | null;
  widthPx?: number;
  isResizing?: boolean;
}

const TYPE_META: Record<ArtifactType, { label: string; ext: string; mime: string }> = {
  html: { label: "HTML Interactivo", ext: "html", mime: "text/html;charset=utf-8" },
  mermaid: { label: "Diagrama Mermaid", ext: "mmd", mime: "text/plain;charset=utf-8" },
  svg: { label: "Gráfico SVG", ext: "svg", mime: "image/svg+xml;charset=utf-8" },
  markdown: { label: "Documento Markdown", ext: "md", mime: "text/markdown;charset=utf-8" },
  code: { label: "Código", ext: "txt", mime: "text/plain;charset=utf-8" },
  csv: { label: "Tabla CSV", ext: "csv", mime: "text/csv;charset=utf-8" },
  json: { label: "Datos JSON", ext: "json", mime: "application/json;charset=utf-8" },
};

function inferExtension(artifact: Artifact): string {
  if (artifact.type === "code" && artifact.language) {
    const lang = artifact.language.toLowerCase();
    const map: Record<string, string> = {
      typescript: "ts",
      ts: "ts",
      tsx: "tsx",
      javascript: "js",
      js: "js",
      jsx: "jsx",
      python: "py",
      py: "py",
      rust: "rs",
      go: "go",
      css: "css",
      scss: "scss",
      sql: "sql",
      yaml: "yaml",
      yml: "yml",
      bash: "sh",
      shell: "sh",
      powershell: "ps1",
      html: "html",
      json: "json",
    };
    if (map[lang]) return map[lang];
  }
  return TYPE_META[artifact.type].ext;
}

function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "artifact"
  );
}

function wrapHtmlForIframe(rawHtml: string): string {
  const trimmed = rawHtml.trim();
  if (/<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      background: #0d1118;
      color: #e2e8f0;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`;
}

function parseCsvRows(raw: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell);
        cell = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        i++;
      } else if (ch === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

export function ArtifactCanvas({
  sessionId,
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  onClose,
  onCreated,
  onUpdated,
  onDeleted,
  activeProject,
  widthPx,
  isResizing,
}: ArtifactCanvasProps) {
  const activeArtifact = useMemo(
    () => artifacts.find((a) => a.id === selectedArtifactId) ?? artifacts[0] ?? null,
    [artifacts, selectedArtifactId]
  );

  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const [selectedVersionNum, setSelectedVersionNum] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "code" | "edit">("preview");
  const [creatingNew, setCreatingNew] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState<ArtifactType>("markdown");
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [iframeNonce, setIframeNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [savingVault, setSavingVault] = useState(false);
  const [saveProjectOpen, setSaveProjectOpen] = useState(false);
  const [saveProjectPath, setSaveProjectPath] = useState("");
  const [savingProject, setSavingProject] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Load version history whenever active artifact or its latest version changes
  useEffect(() => {
    if (!activeArtifact) return;
    setSelectedVersionNum(activeArtifact.version);
    setDraftTitle(activeArtifact.title);
    setDraftContent(activeArtifact.content);
    setDraftSummary("");
    setViewMode((prev) =>
      prev === "edit" ? "edit" : activeArtifact.type === "code" ? "code" : "preview"
    );
    setStatusError(null);
    void api
      .getArtifactWithVersions(activeArtifact.id)
      .then((res) => setVersions(res.versions))
      .catch(() => setVersions([]));
  }, [activeArtifact?.id, activeArtifact?.version]);

  const handleCreateManualArtifact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || creatingBusy) return;
    setCreatingBusy(true);
    setStatusError(null);
    try {
      const title = newTitle.trim() || `Nuevo ${TYPE_META[newType].label}`;
      const starterMap: Record<ArtifactType, string> = {
        markdown: `# ${title}\n\n> [!NOTE]\n> Borrador colaborativo creado en Live Canvas. Pídele a GLaDOS que lo amplíe o edítalo tú directamente.\n`,
        mermaid: `flowchart TD\n  A[Inicio] --> B[Proceso]\n  B --> C[Resultado]\n`,
        html: `<div style="padding:20px;font-family:system-ui;color:#e2e8f0">\n  <h2>${title}</h2>\n  <p>Prototipo interactivo en Live Canvas.</p>\n</div>\n`,
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" width="320" height="180">\n  <rect width="320" height="180" rx="16" fill="#141a26" stroke="#00c8ff" stroke-width="2"/>\n  <text x="160" y="96" text-anchor="middle" fill="#ff8c1a" font-size="18" font-family="monospace">${title}</text>\n</svg>\n`,
        code: `// ${title}\n`,
        csv: `Nombre,Valor,Estado\nElemento A,100,Activo\n`,
        json: `{\n  "title": "${title.replace(/"/g, '\\"')}",\n  "items": []\n}\n`,
      };
      const res = await api.createArtifact(sessionId, {
        title,
        type: newType,
        content: starterMap[newType],
      });
      setCreatingNew(false);
      setNewTitle("");
      onCreated?.(res.artifact);
      onSelectArtifact(res.artifact.id);
      setViewMode("edit");
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBusy(false);
    }
  };

  if (!activeArtifact || creatingNew) {
    return (
      <aside
        style={!expanded && widthPx ? { width: `${widthPx}px` } : undefined}
        className={`${
          expanded
            ? "w-[66%]"
            : widthPx
              ? "shrink-0"
              : "w-[46%] min-w-[380px] max-w-[680px] shrink-0"
        } bg-[#0b0e15] flex flex-col min-h-0 ${isResizing ? "select-none" : ""}`}
      >
        <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#101520] flex items-center justify-between">
          <span className="text-xs font-semibold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#ff8c1a]" />
            Live Canvas {activeProject ? `· ${activeProject.name}` : ""}
          </span>
          <div className="flex items-center gap-1">
            {activeArtifact && (
              <button
                type="button"
                onClick={() => setCreatingNew(false)}
                className="px-2 py-1 rounded-lg bg-[#171c28] text-[11px] text-slate-300 hover:text-white cursor-pointer"
              >
                Volver
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-[#171c28] hover:bg-[#20293b] text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center p-6">
          <form
            onSubmit={(e) => void handleCreateManualArtifact(e)}
            className="w-full max-w-sm p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4"
          >
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Plus className="w-4 h-4 text-[#ff8c1a]" />
                {activeArtifact ? "Nuevo artifact colaborativo" : "Canvas listo para co-editar"}
              </h3>
              <p className="text-xs text-slate-400">
                Pídele a GLaDOS que cree un diagrama, documento o prototipo, o empieza uno tú mismo aquí.
              </p>
            </div>

            {statusError && (
              <div className="p-2 rounded-lg bg-red-950/50 border border-red-700/60 text-xs text-red-200">
                {statusError}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Título</label>
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Ej. Especificación API, Esquema de flujo…"
                className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Tipo</label>
              <select
                value={newType}
                onChange={(e) => setNewType(e.target.value as ArtifactType)}
                className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
              >
                <option value="markdown">Markdown (con Mermaid y alertas GitHub)</option>
                <option value="mermaid">Diagrama Mermaid (zoom/pan)</option>
                <option value="html">HTML / JS interactivo</option>
                <option value="code">Código fuente</option>
                <option value="svg">Gráfico SVG</option>
                <option value="csv">Tabla CSV</option>
                <option value="json">Datos JSON</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={!sessionId || creatingBusy}
              className="w-full py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              {creatingBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Crear y editar
            </button>
          </form>
        </div>
      </aside>
    );
  }

  const displayedVersion: ArtifactVersion =
    versions.find((v) => v.version === selectedVersionNum) ?? {
      version: activeArtifact.version,
      title: activeArtifact.title,
      content: activeArtifact.content,
      language: activeArtifact.language,
      summary: null,
      author: activeArtifact.lastEditedBy ?? "assistant",
      createdAt: activeArtifact.updatedAt,
    };

  const isViewingOlderVersion = displayedVersion.version !== activeArtifact.version;
  const hasUnsavedChanges =
    viewMode === "edit" &&
    (draftContent !== activeArtifact.content || draftTitle.trim() !== activeArtifact.title);

  const displayedContent = displayedVersion.content;
  const displayedTitle = displayedVersion.title;
  const meta = TYPE_META[activeArtifact.type];

  const enterEditMode = () => {
    setDraftTitle(displayedVersion.title);
    setDraftContent(displayedVersion.content);
    setDraftSummary("");
    setStatusError(null);
    setViewMode("edit");
  };

  const handleSaveManualEdit = async () => {
    if (savingEdit) return;
    setSavingEdit(true);
    setStatusError(null);
    setStatusNotice(null);
    try {
      const res = await api.updateArtifact(activeArtifact.id, {
        title: draftTitle.trim() || activeArtifact.title,
        content: draftContent,
        summary: draftSummary.trim() || "Editado manualmente por el usuario",
      });
      setVersions(res.versions);
      setSelectedVersionNum(res.artifact.version);
      setDraftSummary("");
      onUpdated?.(res.artifact);
      setViewMode(res.artifact.type === "code" ? "code" : "preview");
      setStatusNotice(
        `Guardado como v${res.artifact.version} (Tú) — GLaDOS revisará tus cambios antes de volver a editarlo.`
      );
      setTimeout(() => setStatusNotice(null), 4000);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRestoreSelectedVersion = async () => {
    if (savingEdit || !isViewingOlderVersion) return;
    setSavingEdit(true);
    setStatusError(null);
    try {
      const res = await api.updateArtifact(activeArtifact.id, {
        title: displayedVersion.title,
        content: displayedVersion.content,
        summary: `Restaurada v${displayedVersion.version}`,
      });
      setVersions(res.versions);
      setSelectedVersionNum(res.artifact.version);
      onUpdated?.(res.artifact);
      setStatusNotice(`Restaurada v${displayedVersion.version} como v${res.artifact.version}.`);
      setTimeout(() => setStatusNotice(null), 3500);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCopy = () => {
    void navigator.clipboard?.writeText(displayedContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const ext = inferExtension(activeArtifact);
    const filename = `${slugifyTitle(displayedTitle)}-v${displayedVersion.version}.${ext}`;
    const blob = new Blob([displayedContent], { type: meta.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSaveToVault = async () => {
    setSavingVault(true);
    setStatusError(null);
    setStatusNotice(null);
    try {
      const res = await api.saveArtifactToVault(activeArtifact.id);
      setStatusNotice(`Guardado en el Vault: ${res.note.path}`);
      setTimeout(() => setStatusNotice(null), 3500);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingVault(false);
    }
  };

  const openSaveToProject = () => {
    const ext = inferExtension(activeArtifact);
    setSaveProjectPath(`artifacts/${slugifyTitle(displayedTitle)}.${ext}`);
    setSaveProjectOpen(true);
    setStatusError(null);
  };

  const handleSaveToProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveProjectPath.trim()) return;
    setSavingProject(true);
    setStatusError(null);
    try {
      const res = await api.saveArtifactToProject(activeArtifact.id, {
        projectId: activeProject?.id ?? activeArtifact.projectId ?? null,
        relativePath: saveProjectPath.trim(),
      });
      setSaveProjectOpen(false);
      setStatusNotice(`Guardado en disco: ${res.relativePath}`);
      setTimeout(() => setStatusNotice(null), 3500);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProject(false);
    }
  };

  const handleDelete = async () => {
    try {
      await api.deleteArtifact(activeArtifact.id);
      onDeleted(activeArtifact.id);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  };

  const renderPreview = () => {
    switch (activeArtifact.type) {
      case "html":
        return (
          <iframe
            key={`${activeArtifact.id}-${displayedVersion.version}-${iframeNonce}`}
            title={displayedTitle}
            sandbox="allow-scripts allow-forms allow-modals"
            srcDoc={wrapHtmlForIframe(displayedContent)}
            className={`w-full h-full border-0 bg-[#0d1118] ${isResizing ? "pointer-events-none" : ""}`}
          />
        );

      case "mermaid":
        return <MermaidDiagram code={displayedContent} />;

      case "svg":
        return <ZoomPanStage svgHtml={displayedContent} />;

      case "markdown":
        return (
          <div className="h-full overflow-y-auto p-6 text-sm text-slate-200">
            <RichMarkdown>{displayedContent}</RichMarkdown>
          </div>
        );

      case "csv": {
        const rows = parseCsvRows(displayedContent);
        if (rows.length === 0) {
          return (
            <div className="p-6 text-xs text-slate-500">CSV vacío o sin filas válidas.</div>
          );
        }
        const headers = rows[0]!;
        const bodyRows = rows.slice(1);
        return (
          <div className="h-full flex flex-col">
            <div className="px-4 py-2 border-b border-[#1c2436] bg-[#0d1119] text-[11px] text-slate-400 flex items-center gap-2">
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              {bodyRows.length} filas · {headers.length} columnas
            </div>
            <div className="flex-1 overflow-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#131926] border-b border-[#252e40]">
                  <tr>
                    {headers.map((h, i) => (
                      <th
                        key={i}
                        className="px-3 py-2 font-semibold text-cyan-200 whitespace-nowrap border-r border-[#1e273a] last:border-r-0"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2232]">
                  {bodyRows.map((r, ri) => (
                    <tr key={ri} className="hover:bg-[#131824]">
                      {headers.map((_, ci) => (
                        <td
                          key={ci}
                          className="px-3 py-1.5 text-slate-300 border-r border-[#192030] last:border-r-0 whitespace-nowrap"
                        >
                          {r[ci] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      }

      case "json": {
        let parsed: unknown = null;
        let pretty = displayedContent;
        let parseErr: string | null = null;
        try {
          parsed = JSON.parse(displayedContent);
          pretty = JSON.stringify(parsed, null, 2);
        } catch (e) {
          parseErr = e instanceof Error ? e.message : String(e);
        }

        // If JSON is an array of uniform objects, offer quick table preview
        const isObjectArray =
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every((item) => item && typeof item === "object" && !Array.isArray(item));

        if (isObjectArray) {
          const objs = parsed as Array<Record<string, unknown>>;
          const cols = Array.from(new Set(objs.flatMap((o) => Object.keys(o)))).slice(0, 12);
          return (
            <div className="h-full overflow-auto p-4 space-y-4">
              <div className="overflow-x-auto rounded-xl border border-[#252e40]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#131926] border-b border-[#252e40]">
                    <tr>
                      {cols.map((col) => (
                        <th key={col} className="px-3 py-2 font-semibold text-cyan-200 font-mono">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2232]">
                    {objs.slice(0, 100).map((row, idx) => (
                      <tr key={idx} className="hover:bg-[#141a26]">
                        {cols.map((col) => {
                          const v = row[col];
                          const text =
                            v === null || v === undefined
                              ? "—"
                              : typeof v === "object"
                                ? JSON.stringify(v)
                                : String(v);
                          return (
                            <td key={col} className="px-3 py-1.5 text-slate-300 font-mono text-[11px]">
                              {text}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <pre className="p-3 rounded-xl bg-[#090b10] border border-[#1f283a] text-[11px] font-mono text-slate-300 overflow-auto">
                {pretty}
              </pre>
            </div>
          );
        }

        return (
          <div className="h-full overflow-auto p-4 space-y-2">
            {parseErr && (
              <div className="p-2.5 rounded-lg bg-amber-950/50 border border-amber-700/60 text-[11px] text-amber-200">
                JSON no válido: {parseErr}
              </div>
            )}
            <pre className="text-xs font-mono text-cyan-100 whitespace-pre leading-relaxed">
              {pretty}
            </pre>
          </div>
        );
      }

      case "code":
      default:
        return renderCodeView();
    }
  };

  const renderCodeView = () => {
    const lines = displayedContent.split(/\r?\n/);
    return (
      <div className="h-full overflow-auto bg-[#090c12] p-3 font-mono text-xs leading-relaxed">
        <table className="w-full border-collapse">
          <tbody>
            {lines.map((line, idx) => (
              <tr key={idx} className="hover:bg-[#111622]">
                <td className="select-none pr-3 text-right text-slate-600 align-top w-10">
                  {idx + 1}
                </td>
                <td className="text-slate-200 whitespace-pre">{line || " "}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <aside
      style={!expanded && widthPx ? { width: `${widthPx}px` } : undefined}
      className={`${
        expanded
          ? "w-[66%]"
          : widthPx
            ? "shrink-0"
            : "w-[46%] min-w-[400px] max-w-[680px] shrink-0"
      } bg-[#0b0e15] flex flex-col min-h-0 ${isResizing ? "select-none" : ""}`}
    >
      {/* Top Canvas Header */}
      <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#101520] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[#ff8c1a] shrink-0" />
            {artifacts.length > 1 ? (
              <select
                value={activeArtifact.id}
                onChange={(e) => onSelectArtifact(e.target.value)}
                className="bg-[#171e2d] border border-[#2a354b] rounded-lg px-2 py-1 text-xs font-semibold text-white focus:outline-none focus:border-[#00c8ff] max-w-60 truncate"
              >
                {artifacts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} (v{a.version})
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs font-semibold text-white truncate">{displayedTitle}</span>
            )}

            <span className="px-1.5 py-0.5 rounded bg-[#182132] border border-cyan-800/60 text-[10px] font-mono text-cyan-200 shrink-0">
              {activeArtifact.language || meta.label}
            </span>
            {activeArtifact.lastEditedBy === "user" && (
              <span
                className="px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-700/60 text-[10px] text-emerald-200 flex items-center gap-1 shrink-0"
                title="Última versión editada manualmente por ti — GLaDOS deberá leerla antes de modificarla"
              >
                <User className="w-2.5 h-2.5" />
                Tú
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* Version selector */}
            <div className="flex items-center gap-1 bg-[#151c29] border border-[#252e40] rounded-lg px-1.5 py-0.5 text-[10px]">
              <History className="w-3 h-3 text-slate-400" />
              <select
                value={selectedVersionNum ?? activeArtifact.version}
                onChange={(e) => {
                  const nextV = Number(e.target.value);
                  setSelectedVersionNum(nextV);
                  if (viewMode === "edit") {
                    setViewMode(activeArtifact.type === "code" ? "code" : "preview");
                  }
                }}
                className="bg-transparent text-amber-200 font-mono focus:outline-none cursor-pointer"
                title="Historial de versiones del Artifact (Tú y GLaDOS)"
              >
                {(versions.length > 0
                  ? versions
                  : [
                      {
                        version: activeArtifact.version,
                        author: activeArtifact.lastEditedBy ?? "assistant",
                        summary: "Actual",
                      },
                    ]
                ).map((v) => (
                  <option key={v.version} value={v.version} className="bg-[#101520]">
                    v{v.version} · {v.author === "user" ? "Tú" : "GLaDOS"}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setCreatingNew(true)}
              className="p-1.5 rounded-lg bg-[#171c28] hover:bg-[#20293b] text-slate-300 hover:text-[#ff8c1a] cursor-pointer"
              title="Crear nuevo artifact manual"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              className="p-1.5 rounded-lg bg-[#171c28] hover:bg-[#20293b] text-slate-400 hover:text-white cursor-pointer"
              title={expanded ? "Tamaño normal" : "Ampliar Canvas"}
            >
              {expanded ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-[#171c28] hover:bg-[#20293b] text-slate-400 hover:text-white cursor-pointer"
              title="Cerrar Live Canvas"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Action Toolbar */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-[#0a0d14] p-0.5 rounded-lg border border-[#1f283a] text-[11px]">
            {activeArtifact.type !== "code" && (
              <button
                type="button"
                onClick={() => setViewMode("preview")}
                className={`px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer transition ${
                  viewMode === "preview"
                    ? "bg-[#1a2436] text-[#00c8ff] font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Eye className="w-3 h-3" />
                Vista previa
              </button>
            )}
            <button
              type="button"
              onClick={() => setViewMode("code")}
              className={`px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer transition ${
                viewMode === "code"
                  ? "bg-[#1a2436] text-[#ff8c1a] font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Code2 className="w-3 h-3" />
              Código
            </button>
            <button
              type="button"
              onClick={enterEditMode}
              className={`px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer transition ${
                viewMode === "edit"
                  ? "bg-emerald-950/70 text-emerald-200 font-medium border border-emerald-700/60"
                  : "text-slate-400 hover:text-emerald-200"
              }`}
              title="Editar este artifact directamente (guarda una nueva versión protegida)"
            >
              <Pencil className="w-3 h-3" />
              Editar
            </button>
            {activeArtifact.type === "html" && viewMode === "preview" && (
              <button
                type="button"
                onClick={() => setIframeNonce((n) => n + 1)}
                className="px-1.5 py-1 rounded-md text-slate-400 hover:text-white cursor-pointer"
                title="Recargar vista HTML"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 text-[11px]">
            <button
              type="button"
              onClick={handleCopy}
              className="px-2 py-1 rounded-lg bg-[#161c29] hover:bg-[#1f283b] border border-[#252e40] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
              title="Copiar contenido"
            >
              {copied ? (
                <Check className="w-3 h-3 text-emerald-400" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              {copied ? "Copiado" : "Copiar"}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="px-2 py-1 rounded-lg bg-[#161c29] hover:bg-[#1f283b] border border-[#252e40] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
              title="Descargar archivo"
            >
              <Download className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={savingVault}
              onClick={() => void handleSaveToVault()}
              className="px-2 py-1 rounded-lg bg-[#161c29] hover:bg-amber-950/50 border border-[#252e40] hover:border-[#ff8c1a]/60 text-amber-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
              title="Guardar como nota en el Vault Obsidian (Artifacts/)"
            >
              {savingVault ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <BookOpen className="w-3 h-3" />
              )}
              Vault
            </button>
            <button
              type="button"
              onClick={openSaveToProject}
              className="px-2 py-1 rounded-lg bg-[#161c29] hover:bg-cyan-950/50 border border-[#252e40] hover:border-[#00c8ff]/60 text-cyan-200 flex items-center gap-1 cursor-pointer"
              title={`Guardar archivo en ${activeProject ? activeProject.name : "el workspace"}`}
            >
              <FolderPlus className="w-3 h-3" />
              Proyecto
            </button>
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="p-1.5 rounded-lg bg-[#161c29] hover:bg-red-950/60 border border-[#252e40] hover:border-red-600/60 text-slate-400 hover:text-red-300 cursor-pointer"
              title="Eliminar artifact"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Save-to-Project Inline Bar */}
        {saveProjectOpen && (
          <form
            onSubmit={(e) => void handleSaveToProject(e)}
            className="flex items-center gap-1.5 pt-1"
          >
            <FileCode2 className="w-3.5 h-3.5 text-[#00c8ff] shrink-0" />
            <input
              type="text"
              value={saveProjectPath}
              onChange={(e) => setSaveProjectPath(e.target.value)}
              placeholder="ruta/relativa/archivo.html"
              className="flex-1 min-w-0 px-2.5 py-1 rounded-lg bg-[#090b10] border border-[#2c3850] text-[11px] font-mono text-white focus:outline-none focus:border-[#00c8ff]"
            />
            <button
              type="submit"
              disabled={savingProject}
              className="px-2.5 py-1 rounded-lg bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              {savingProject ? "…" : "Guardar"}
            </button>
            <button
              type="button"
              onClick={() => setSaveProjectOpen(false)}
              className="p-1 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        {isViewingOlderVersion && viewMode !== "edit" && (
          <div className="px-2.5 py-1.5 rounded-lg bg-amber-950/40 border border-amber-700/50 text-[11px] text-amber-200 flex items-center justify-between gap-2">
            <span className="truncate">
              Viendo v{displayedVersion.version} ({displayedVersion.author === "user" ? "Tú" : "GLaDOS"})
              {displayedVersion.summary ? ` · ${displayedVersion.summary}` : ""}
            </span>
            <button
              type="button"
              disabled={savingEdit}
              onClick={() => void handleRestoreSelectedVersion()}
              className="px-2 py-0.5 rounded bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] font-semibold flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" />
              Restaurar
            </button>
          </div>
        )}

        {statusNotice && (
          <div className="px-2.5 py-1.5 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-[11px] text-emerald-200 flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5 shrink-0" />
            {statusNotice}
          </div>
        )}
        {statusError && (
          <div className="px-2.5 py-1.5 rounded-lg bg-red-950/50 border border-red-700/60 text-[11px] text-red-200">
            {statusError}
          </div>
        )}
      </div>

      {/* Main Live Stage */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {viewMode === "edit" ? (
          <div className="h-full flex flex-col bg-[#090c12]">
            <div className="px-3.5 py-2.5 border-b border-[#1c2436] bg-[#0e131e] flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Título del artifact"
                className="flex-1 min-w-44 px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-semibold text-white focus:outline-none"
              />
              <input
                type="text"
                value={draftSummary}
                onChange={(e) => setDraftSummary(e.target.value)}
                placeholder="Nota de cambio opcional…"
                className="w-48 px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-[11px] text-slate-200 focus:outline-none"
              />
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => void handleSaveManualEdit()}
                className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-[#07110c] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                title="Guardar cambios como nueva versión (Ctrl+S)"
              >
                {savingEdit ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                Guardar v{activeArtifact.version + 1}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraftTitle(activeArtifact.title);
                  setDraftContent(activeArtifact.content);
                  setViewMode(activeArtifact.type === "code" ? "code" : "preview");
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#171c28] hover:bg-[#222b3e] text-xs text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
            </div>

            <textarea
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void handleSaveManualEdit();
                }
              }}
              spellCheck={false}
              className="flex-1 w-full p-4 bg-[#090c12] text-xs font-mono text-slate-100 leading-relaxed resize-none focus:outline-none"
            />

            <div className="px-3.5 py-1.5 border-t border-[#1c2436] bg-[#0d111a] flex items-center justify-between text-[10px] text-slate-400">
              <span>
                {hasUnsavedChanges ? (
                  <span className="text-amber-300 font-medium">Cambios sin guardar · Ctrl+S para guardar</span>
                ) : (
                  "Sin cambios pendientes · Ctrl+S para guardar como nueva versión"
                )}
              </span>
              <span className="font-mono">
                {draftContent.split(/\r?\n/).length} líneas · {draftContent.length} caracteres
              </span>
            </div>
          </div>
        ) : viewMode === "code" ? (
          renderCodeView()
        ) : (
          renderPreview()
        )}
      </div>
    </aside>
  );
}

