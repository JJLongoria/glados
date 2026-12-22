import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Braces,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  FileJson,
  FlaskConical,
  FormInput,
  Hammer,
  History,
  Loader2,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import type {
  ForgedToolCapability,
  ForgedToolDefinition,
  ForgedToolExecutionLog,
  ForgedToolStatus,
  ForgedToolTestCase,
  ForgedToolTestSummary,
} from "@glados/shared";
import { api } from "../api.js";
import { CodeFileEditor } from "./CodeFileEditor.js";

const CAPABILITY_META: Array<{
  id: ForgedToolCapability;
  label: string;
  desc: string;
  mutating: boolean;
}> = [
  { id: "crypto", label: "crypto", desc: "sha256 y randomUUID", mutating: false },
  { id: "fs_read", label: "fs_read", desc: "Leer/listar archivos del workspace", mutating: false },
  { id: "fs_write", label: "fs_write", desc: "Escribir archivos (requiere HITL)", mutating: true },
  { id: "http_get", label: "http_get", desc: "Peticiones HTTP GET seguras", mutating: false },
  { id: "http_post", label: "http_post", desc: "Peticiones HTTP POST (requiere HITL)", mutating: true },
  { id: "vault_read", label: "vault_read", desc: "Buscar y leer notas del Vault", mutating: false },
  { id: "vault_write", label: "vault_write", desc: "Escribir notas en el Vault (HITL)", mutating: true },
];

const DEFAULT_STARTER_CODE = `// Recibe (args, ctx) dentro del sandbox aislado de Tool Forge.
// Capacidades disponibles según los permisos activados arriba:
//   ctx.crypto?.sha256(str), ctx.crypto?.randomUUID()
//   ctx.fs?.readText(relPath), ctx.fs?.listDir(relPath), ctx.fs?.writeText(relPath, content)
//   await ctx.http?.get(url), await ctx.http?.post(url, body)
//   ctx.vault?.search(query), ctx.vault?.read(notePath), ctx.vault?.write(notePath, content)
//   ctx.log("mensaje de depuración")

const text = String(args.text ?? "").trim();
if (!text) throw new Error("El parámetro 'text' es obligatorio.");
return {
  length: text.length,
  uppercase: text.toUpperCase(),
};
`;

const DEFAULT_SCHEMA_TEXT = JSON.stringify(
  {
    type: "object",
    properties: {
      text: { type: "string", description: "Texto de entrada a procesar" },
    },
    required: ["text"],
  },
  null,
  2
);

interface SchemaFieldMeta {
  key: string;
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  required: boolean;
  enumValues?: unknown[];
  defaultValue?: unknown;
}

function extractSchemaFields(schemaText: string): SchemaFieldMeta[] {
  try {
    const parsed = JSON.parse(schemaText) as {
      properties?: Record<string, Record<string, unknown>>;
      required?: unknown;
    };
    if (!parsed || typeof parsed !== "object" || !parsed.properties || typeof parsed.properties !== "object") {
      return [];
    }
    const reqSet = new Set(
      Array.isArray(parsed.required) ? parsed.required.filter((r): r is string => typeof r === "string") : []
    );
    return Object.entries(parsed.properties).map(([key, prop]) => {
      const rawType = typeof prop?.type === "string" ? prop.type : "string";
      const type: SchemaFieldMeta["type"] =
        rawType === "number" ||
        rawType === "integer" ||
        rawType === "boolean" ||
        rawType === "array" ||
        rawType === "object"
          ? rawType
          : "string";
      return {
        key,
        type,
        description: typeof prop?.description === "string" ? prop.description : undefined,
        required: reqSet.has(key),
        enumValues: Array.isArray(prop?.enum) ? prop.enum : undefined,
        defaultValue: prop?.default,
      };
    });
  } catch {
    return [];
  }
}

function buildInitialArgsFromSchema(
  fields: SchemaFieldMeta[],
  seed?: Record<string, unknown>
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...(seed ?? {}) };
  for (const f of fields) {
    if (obj[f.key] !== undefined) continue;
    if (f.defaultValue !== undefined) {
      obj[f.key] = f.defaultValue;
    } else if (f.enumValues && f.enumValues.length > 0) {
      obj[f.key] = f.enumValues[0];
    } else if (f.type === "boolean") {
      obj[f.key] = false;
    } else if (f.type === "number" || f.type === "integer") {
      obj[f.key] = 0;
    } else if (f.type === "array") {
      obj[f.key] = [];
    } else if (f.type === "object") {
      obj[f.key] = {};
    } else {
      obj[f.key] = "";
    }
  }
  return obj;
}

function prettyOutput(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

interface ToolForgePanelProps {
  initialToolName?: string | null;
  onDraftCountChange?: (draftCount: number) => void;
  onSelectToolName?: (toolName?: string) => void;
}

export function ToolForgePanel({
  initialToolName,
  onDraftCountChange,
  onSelectToolName,
}: ToolForgePanelProps) {
  const [tools, setTools] = useState<ForgedToolDefinition[]>([]);
  const [logs, setLogs] = useState<ForgedToolExecutionLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(initialToolName ?? null);
  const [creating, setCreating] = useState(false);
  const [editorTab, setEditorTab] = useState<"code" | "schema" | "tests" | "logs">("code");

  // Form fields
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [code, setCode] = useState(DEFAULT_STARTER_CODE);
  const [schemaText, setSchemaText] = useState(DEFAULT_SCHEMA_TEXT);
  const [capabilities, setCapabilities] = useState<ForgedToolCapability[]>([]);
  const [readOnly, setReadOnly] = useState(true);
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [status, setStatus] = useState<ForgedToolStatus>("draft");
  const [scope, setScope] = useState<"global" | "project">("global");
  const [testCases, setTestCases] = useState<ForgedToolTestCase[]>([]);
  const [lastTestSummary, setLastTestSummary] = useState<ForgedToolTestSummary | null>(null);

  // Ad-hoc test runner (supports both auto-generated Schema Form and Raw JSON)
  const [customArgsText, setCustomArgsText] = useState('{\n  "text": "Aperture Science"\n}');
  const [adHocInputMode, setAdHocInputMode] = useState<"form" | "json">("form");
  const [adHocSummary, setAdHocSummary] = useState<ForgedToolTestSummary | null>(null);
  const [adHocRunning, setAdHocRunning] = useState(false);
  const [copiedAdHoc, setCopiedAdHoc] = useState(false);

  // Action states
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const schemaFields = useMemo(() => extractSchemaFields(schemaText), [schemaText]);

  const parsedCustomArgs = useMemo<{ value: Record<string, unknown>; valid: boolean }>(() => {
    try {
      const parsed = JSON.parse(customArgsText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { value: parsed as Record<string, unknown>, valid: true };
      }
      return { value: {}, valid: false };
    } catch {
      return { value: {}, valid: false };
    }
  }, [customArgsText]);

  const updateFormArg = useCallback(
    (key: string, nextVal: unknown) => {
      const base = parsedCustomArgs.valid ? { ...parsedCustomArgs.value } : {};
      base[key] = nextVal;
      setCustomArgsText(JSON.stringify(base, null, 2));
    },
    [parsedCustomArgs]
  );

  const hydrateForm = useCallback((tool: ForgedToolDefinition) => {
    setCreating(false);
    setName(tool.name);
    setDescription(tool.description);
    setCode(tool.code);
    const nextSchemaText = JSON.stringify(
      tool.parametersSchema ?? { type: "object", properties: {} },
      null,
      2
    );
    setSchemaText(nextSchemaText);
    setCapabilities(tool.capabilities ?? []);
    setReadOnly(tool.readOnly);
    setRequiresApproval(tool.requiresApproval);
    setStatus(tool.status);
    setScope(tool.scope);
    setTestCases(tool.testCases ?? []);
    setLastTestSummary(tool.lastTestSummary ?? null);
    setAdHocSummary(null);
    const fields = extractSchemaFields(nextSchemaText);
    const initialArgs = buildInitialArgsFromSchema(fields, tool.testCases?.[0]?.args);
    setCustomArgsText(JSON.stringify(initialArgs, null, 2));
    setAdHocInputMode(fields.length > 0 ? "form" : "json");
  }, []);

  const loadTools = useCallback(
    async (selectAfter?: string | null, opts?: { skipHydrate?: boolean }) => {
      setLoading(true);
      try {
        const res = await api.listForgedTools();
        setTools(res.tools);
        setLogs(res.logs);
        const draftCount = res.tools.filter((t) => t.status === "draft").length;
        onDraftCountChange?.(draftCount);

        if (opts?.skipHydrate) {
          return;
        }

        const targetRaw = selectAfter ?? selectedName ?? initialToolName ?? null;
        const normalizedTarget = targetRaw?.replace(/^forge_/, "");
        const matched = normalizedTarget
          ? res.tools.find(
              (t) =>
                t.name === normalizedTarget ||
                t.fullName === targetRaw
            )
          : undefined;
        const nextTool =
          matched ??
          res.tools.find((t) => t.status === "draft") ??
          res.tools[0] ??
          null;
        if (nextTool) {
          setSelectedName(nextTool.name);
          hydrateForm(nextTool);
        } else {
          setSelectedName(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [hydrateForm, initialToolName, onDraftCountChange, selectedName]
  );

  useEffect(() => {
    void loadTools(initialToolName ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialToolName]);

  const activeTool = useMemo(
    () => (creating ? null : tools.find((t) => t.name === selectedName) ?? null),
    [creating, selectedName, tools]
  );

  const filteredTools = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q
      ? tools.filter(
          (t) =>
            t.name.toLowerCase().includes(q) ||
            t.fullName.toLowerCase().includes(q) ||
            t.description.toLowerCase().includes(q)
        )
      : tools;
    // Drafts first (pending human review), then approved, then disabled
    const order: Record<ForgedToolStatus, number> = { draft: 0, approved: 1, disabled: 2 };
    return [...list].sort((a, b) => {
      const diff = order[a.status] - order[b.status];
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
  }, [filter, tools]);

  const hasMutatingCap = useMemo(
    () =>
      capabilities.some(
        (c) => c === "fs_write" || c === "http_post" || c === "vault_write"
      ),
    [capabilities]
  );

  const toggleCapability = (cap: ForgedToolCapability) => {
    setCapabilities((prev) => {
      const next = prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap];
      const mut = next.some((c) => c === "fs_write" || c === "http_post" || c === "vault_write");
      if (mut) {
        setReadOnly(false);
        setRequiresApproval(true);
      }
      return next;
    });
  };

  const startCreate = () => {
    setCreating(true);
    setSelectedName(null);
    setName("mi_herramienta");
    setDescription("Transforma o calcula datos reutilizables dentro del sandbox.");
    setCode(DEFAULT_STARTER_CODE);
    setSchemaText(DEFAULT_SCHEMA_TEXT);
    setCapabilities([]);
    setReadOnly(true);
    setRequiresApproval(false);
    setStatus("draft");
    setScope("global");
    setTestCases([
      {
        name: "Prueba básica",
        args: { text: "hola" },
        expectContains: "HOLA",
      },
    ]);
    setLastTestSummary(null);
    setAdHocSummary(null);
    setEditorTab("code");
    setFeedback(null);
    setError(null);
  };

  const handleSave = async (overrideStatus?: ForgedToolStatus) => {
    setError(null);
    setFeedback(null);
    let parsedSchema: Record<string, unknown>;
    try {
      parsedSchema = JSON.parse(schemaText) as Record<string, unknown>;
      if (!parsedSchema || typeof parsedSchema !== "object" || Array.isArray(parsedSchema)) {
        throw new Error("El esquema debe ser un objeto JSON válido.");
      }
    } catch (err) {
      setError(`JSON Schema inválido: ${err instanceof Error ? err.message : String(err)}`);
      setEditorTab("schema");
      return;
    }

    setSaving(true);
    try {
      const res = await api.saveForgedTool({
        name: name.trim(),
        description: description.trim(),
        parametersSchema: parsedSchema,
        code,
        capabilities,
        readOnly: hasMutatingCap ? false : readOnly,
        requiresApproval: hasMutatingCap ? true : requiresApproval,
        status: overrideStatus ?? status,
        scope,
        testCases,
      });
      setCreating(false);
      setSelectedName(res.tool.name);
      hydrateForm(res.tool);
      onSelectToolName?.(res.tool.name);
      await loadTools(res.tool.name);
      setFeedback(
        `Herramienta ${res.tool.fullName} guardada (${res.tool.status === "approved" ? "aprobada y activa en caliente" : res.tool.status}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSetStatus = async (nextStatus: ForgedToolStatus) => {
    if (!activeTool) {
      await handleSave(nextStatus);
      return;
    }
    setToggling(true);
    setError(null);
    setFeedback(null);
    try {
      // Save any pending edits together with status change
      let parsedSchema: Record<string, unknown> = activeTool.parametersSchema;
      try {
        parsedSchema = JSON.parse(schemaText) as Record<string, unknown>;
      } catch {
        // fallback to existing schema
      }
      await api.saveForgedTool({
        name: activeTool.name,
        description: description.trim() || activeTool.description,
        parametersSchema: parsedSchema,
        code,
        capabilities,
        readOnly: hasMutatingCap ? false : readOnly,
        requiresApproval: hasMutatingCap ? true : requiresApproval,
        status: nextStatus,
        scope: activeTool.scope,
        testCases,
      });
      await loadTools(activeTool.name);
      setFeedback(
        nextStatus === "approved"
          ? `✅ ${activeTool.fullName} aprobada y disponible en caliente para GLaDOS.`
          : nextStatus === "disabled"
            ? `⏸️ ${activeTool.fullName} desactivada.`
            : `📝 ${activeTool.fullName} movida a borrador.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setToggling(false);
    }
  };

  const handleRunTests = async (adHoc = false) => {
    setError(null);
    setFeedback(null);
    let customArgs: Record<string, unknown> | undefined;
    if (adHoc) {
      try {
        customArgs = JSON.parse(customArgsText) as Record<string, unknown>;
      } catch (err) {
        setError(`Argumentos JSON inválidos: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }

    if (adHoc) {
      setAdHocRunning(true);
    } else {
      setTesting(true);
    }
    try {
      // Ensure latest code & testCases are saved before testing
      let parsedSchema: Record<string, unknown>;
      try {
        parsedSchema = JSON.parse(schemaText) as Record<string, unknown>;
      } catch (err) {
        throw new Error(`JSON Schema inválido: ${err instanceof Error ? err.message : String(err)}`);
      }
      const saved = await api.saveForgedTool({
        name: name.trim(),
        description: description.trim() || "Herramienta forjada",
        parametersSchema: parsedSchema,
        code,
        capabilities,
        readOnly: hasMutatingCap ? false : readOnly,
        requiresApproval: hasMutatingCap ? true : requiresApproval,
        status,
        scope,
        testCases,
      });
      setCreating(false);
      setSelectedName(saved.tool.name);

      const res = await api.testForgedTool(saved.tool.name, {
        scope: saved.tool.scope,
        customArgs,
      });
      if (adHoc) {
        setAdHocSummary(res.summary);
      } else {
        setLastTestSummary(res.summary);
      }
      setEditorTab("tests");
      // Refresh sidebar list & execution logs WITHOUT resetting adHocSummary or form inputs!
      await loadTools(saved.tool.name, { skipHydrate: true });
      setFeedback(
        adHoc
          ? res.summary.allPassed
            ? `Prueba manual completada en ${res.summary.results[0]?.durationMs ?? 0}ms.`
            : `Prueba manual falló: ${res.summary.results[0]?.error ?? "error en sandbox"}`
          : res.summary.allPassed
            ? `Todos los tests pasaron (${res.summary.passed}/${res.summary.total}) en sandbox aislado.`
            : `Tests completados con fallos (${res.summary.passed}/${res.summary.total}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
      setAdHocRunning(false);
    }
  };

  const handleDelete = async () => {
    if (!activeTool) return;
    if (!window.confirm(`¿Eliminar permanentemente la herramienta forjada ${activeTool.fullName}?`)) {
      return;
    }
    setError(null);
    try {
      await api.deleteForgedTool(activeTool.name, { scope: activeTool.scope });
      setFeedback(`Herramienta ${activeTool.fullName} eliminada.`);
      setSelectedName(null);
      await loadTools(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const addTestCase = () => {
    setTestCases((prev) => [
      ...prev,
      {
        name: `Test ${prev.length + 1}`,
        args: {},
        expectContains: "",
      },
    ]);
  };

  const updateTestCase = (idx: number, patch: Partial<ForgedToolTestCase>) => {
    setTestCases((prev) => prev.map((tc, i) => (i === idx ? { ...tc, ...patch } : tc)));
  };

  const removeTestCase = (idx: number) => {
    setTestCases((prev) => prev.filter((_, i) => i !== idx));
  };

  const draftCount = tools.filter((t) => t.status === "draft").length;

  return (
    <div className="flex h-full min-h-0 bg-[#0b0d11]">
      {/* Left Sidebar */}
      <aside className="w-80 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-3.5 border-b border-[#252e40] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Hammer className="w-4 h-4 text-[#ff8c1a]" />
              <span className="text-sm font-semibold text-white">Tool Forge</span>
              {draftCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#ff8c1a]/20 border border-[#ff8c1a]/60 text-[#ff9c38]">
                  {draftCount} pendiente{draftCount > 1 ? "s" : ""}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadTools(selectedName)}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Recargar herramientas forjadas"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                onClick={startCreate}
                className="px-2 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Nueva
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filtrar herramientas forge_*…"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white placeholder-slate-500 focus:outline-none"
            />
          </div>

          <p className="text-[10px] text-slate-400 leading-relaxed">
            Las herramientas creadas por GLaDOS siempre aterrizan en <strong className="text-amber-300">Borrador</strong>. Revísalas, ejecuta sus tests en sandbox y apruébalas para activarlas en caliente.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {filteredTools.length === 0 && !loading && (
            <div className="p-4 text-center text-xs text-slate-500">
              No hay herramientas forjadas. Crea una o pide a GLaDOS que forje una herramienta reutilizable.
            </div>
          )}

          {filteredTools.map((tool) => {
            const isSelected = !creating && selectedName === tool.name;
            const statusStyle =
              tool.status === "approved"
                ? "bg-emerald-950/60 border-emerald-600/50 text-emerald-300"
                : tool.status === "draft"
                  ? "bg-amber-950/60 border-[#ff8c1a]/60 text-amber-300"
                  : "bg-slate-800/80 border-slate-600 text-slate-400";
            const statusLabel =
              tool.status === "approved"
                ? "Activa"
                : tool.status === "draft"
                  ? "Borrador"
                  : "Inactiva";
            return (
              <button
                key={`${tool.scope}:${tool.name}`}
                type="button"
                onClick={() => {
                  setSelectedName(tool.name);
                  hydrateForm(tool);
                  onSelectToolName?.(tool.name);
                  setFeedback(null);
                  setError(null);
                }}
                className={`w-full text-left p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
                  isSelected
                    ? "bg-[#1a2232] border-[#ff8c1a]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                } ${tool.status === "disabled" ? "opacity-65" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-cyan-200 truncate">
                    {tool.fullName}
                  </span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full border shrink-0 font-semibold ${statusStyle}`}>
                    {statusLabel}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 line-clamp-2">{tool.description}</p>
                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 font-mono">
                  <span>
                    {tool.scope} · {tool.capabilities.length} cap{tool.capabilities.length === 1 ? "" : "s"}
                  </span>
                  {tool.lastTestSummary && (
                    <span
                      className={
                        tool.lastTestSummary.allPassed ? "text-emerald-400" : "text-amber-400"
                      }
                    >
                      {tool.lastTestSummary.passed}/{tool.lastTestSummary.total} tests
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Editor Workspace */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {!activeTool && !creating ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-500 p-8 gap-3">
            <Hammer className="w-10 h-10 text-slate-700" />
            <p className="text-sm text-slate-400">
              Selecciona una herramienta forjada o crea una nueva.
            </p>
            <button
              type="button"
              onClick={startCreate}
              className="px-4 py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold cursor-pointer"
            >
              + Nueva herramienta forjada
            </button>
          </div>
        ) : (
          <>
            {/* Top Action Bar */}
            <header className="px-5 py-3.5 border-b border-[#252e40] bg-[#0e121a] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-[#161d2b] border border-[#252e40] flex items-center justify-center shrink-0">
                  <Hammer className="w-4 h-4 text-[#ff8c1a]" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm font-bold text-white truncate">
                      forge_{name.trim().replace(/^forge_/, "") || "nueva"}
                    </span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${
                        status === "approved"
                          ? "bg-emerald-950/70 border-emerald-500/60 text-emerald-300"
                          : status === "draft"
                            ? "bg-amber-950/70 border-[#ff8c1a]/70 text-amber-300"
                            : "bg-slate-800 border-slate-600 text-slate-400"
                      }`}
                    >
                      {status === "approved"
                        ? "APROBADA · HOT-RELOAD ACTIVO"
                        : status === "draft"
                          ? "BORRADOR · PENDIENTE DE REVISIÓN"
                          : "DESACTIVADA"}
                    </span>
                    {activeTool?.createdBy === "agent" && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-950/60 border border-cyan-600/40 text-cyan-300">
                        Forjada por Agente
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 truncate">
                    {activeTool?.filePath || "~/.glados/tools/"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={testing || saving}
                  onClick={() => void handleRunTests(false)}
                  className="px-3 py-1.5 rounded-lg bg-[#152033] hover:bg-[#1c2b44] border border-cyan-600/50 text-cyan-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
                  Probar en Sandbox
                </button>

                {status !== "approved" ? (
                  <button
                    type="button"
                    disabled={toggling || saving}
                    onClick={() => void handleSetStatus("approved")}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-[#07110b] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {toggling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    Aprobar y Activar
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={toggling || saving}
                    onClick={() => void handleSetStatus("disabled")}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    Desactivar
                  </button>
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Guardar
                </button>

                {activeTool && (
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    className="p-1.5 rounded-lg bg-[#1c1317] hover:bg-red-950/70 border border-red-800/60 text-red-300 cursor-pointer"
                    title="Eliminar herramienta"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </header>

            {/* Feedback / Error Banner */}
            {(feedback || error) && (
              <div
                className={`px-5 py-2 text-xs border-b flex items-center gap-2 ${
                  error
                    ? "bg-red-950/60 border-red-700/60 text-red-200"
                    : "bg-emerald-950/50 border-emerald-700/50 text-emerald-200"
                }`}
              >
                {error ? <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> : <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                <span>{error || feedback}</span>
              </div>
            )}

            {/* Metadata + Capabilities Strip */}
            <div className="px-5 py-3.5 border-b border-[#252e40] bg-[#0c1018] space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    Nombre slug (prefijo forge_)
                  </label>
                  <input
                    type="text"
                    value={name}
                    disabled={!creating}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="ej. csv_pivot"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white disabled:opacity-60 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    Descripción (lo que lee el modelo para decidir cuándo invocarla)
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Qué hace esta herramienta y qué devuelve…"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 mr-1">
                    Capacidades sandbox:
                  </span>
                  {CAPABILITY_META.map((cap) => {
                    const active = capabilities.includes(cap.id);
                    return (
                      <button
                        key={cap.id}
                        type="button"
                        onClick={() => toggleCapability(cap.id)}
                        title={cap.desc}
                        className={`px-2 py-1 rounded-lg border text-[11px] font-mono transition cursor-pointer ${
                          active
                            ? cap.mutating
                              ? "bg-amber-950/70 border-[#ff8c1a] text-amber-200"
                              : "bg-cyan-950/70 border-[#00c8ff] text-cyan-200"
                            : "bg-[#11151e] border-[#252e40] text-slate-400 hover:border-slate-500"
                        }`}
                      >
                        {cap.label}
                        {cap.mutating ? " *" : ""}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-3 text-[11px]">
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasMutatingCap ? false : readOnly}
                      disabled={hasMutatingCap}
                      onChange={(e) => setReadOnly(e.target.checked)}
                      className="accent-[#00c8ff]"
                    />
                    Solo lectura
                  </label>
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasMutatingCap ? true : requiresApproval}
                      disabled={hasMutatingCap}
                      onChange={(e) => setRequiresApproval(e.target.checked)}
                      className="accent-[#ff8c1a]"
                    />
                    Pedir HITL al ejecutar
                  </label>
                  {hasMutatingCap && (
                    <span className="text-[10px] text-amber-300 flex items-center gap-1">
                      <ShieldAlert className="w-3 h-3" />
                      Escritura ⇒ HITL obligatorio
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="px-5 pt-2 border-b border-[#252e40] bg-[#0d1119] flex items-center gap-1">
              {(
                [
                  { id: "code", label: "Código JS (sandbox)", icon: Code2 },
                  { id: "schema", label: "JSON Schema (args)", icon: FileJson },
                  {
                    id: "tests",
                    label: `Tests (${testCases.length})`,
                    icon: FlaskConical,
                  },
                  { id: "logs", label: `Logs (${logs.length})`, icon: History },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = editorTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setEditorTab(t.id)}
                    className={`px-3 py-2 text-xs font-medium border-b-2 flex items-center gap-1.5 transition cursor-pointer ${
                      active
                        ? "border-[#ff8c1a] text-white"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* Tab Content */}
            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
              {editorTab === "code" && (
                <div className="flex-1 min-h-0 flex flex-col">
                  <div className="px-4 py-1.5 bg-[#090c12] border-b border-[#1c2333] text-[10px] font-mono text-slate-400 flex items-center justify-between">
                    <span>async function execute(args, ctx) &#123; … &#125;</span>
                    <span>Sin process / require / env · Timeout estricto 10s</span>
                  </div>
                  <div className="flex-1 min-h-0">
                    <CodeFileEditor
                      filePath={`${name || "tool"}.js`}
                      value={code}
                      onChange={setCode}
                      onSave={() => void handleSave()}
                    />
                  </div>
                </div>
              )}

              {editorTab === "schema" && (
                <div className="flex-1 min-h-0">
                  <CodeFileEditor
                    filePath="parameters.schema.json"
                    value={schemaText}
                    onChange={setSchemaText}
                    onSave={() => void handleSave()}
                  />
                </div>
              )}

              {editorTab === "tests" && (
                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                  {/* Automated Test Cases */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                        Casos de prueba automáticos (dry-run en sandbox)
                      </h3>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={addTestCase}
                          className="px-2.5 py-1 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-xs text-cyan-200 flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Añadir test
                        </button>
                        <button
                          type="button"
                          disabled={testing}
                          onClick={() => void handleRunTests(false)}
                          className="px-3 py-1 rounded-lg bg-[#00c8ff] hover:bg-cyan-300 text-[#0b0d11] text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Play className="w-3 h-3" />
                          Ejecutar suite
                        </button>
                      </div>
                    </div>

                    {testCases.length === 0 ? (
                      <div className="p-4 rounded-xl border border-dashed border-[#252e40] text-xs text-slate-500 text-center">
                        No hay casos de prueba definidos. Pulsa &ldquo;Añadir test&rdquo; para validar entradas y salidas esperadas.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {testCases.map((tc, idx) => (
                          <div
                            key={idx}
                            className="p-3 rounded-xl border border-[#252e40] bg-[#0f141e] space-y-2"
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={tc.name}
                                onChange={(e) => updateTestCase(idx, { name: e.target.value })}
                                placeholder="Nombre del test"
                                className="flex-1 px-2.5 py-1 rounded-lg bg-[#090b10] border border-[#252e40] text-xs text-white focus:outline-none focus:border-[#00c8ff]"
                              />
                              <input
                                type="text"
                                value={tc.expectContains ?? ""}
                                onChange={(e) =>
                                  updateTestCase(idx, {
                                    expectContains: e.target.value || undefined,
                                  })
                                }
                                placeholder="Salida debe contener…"
                                className="w-52 px-2.5 py-1 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-slate-200 focus:outline-none focus:border-[#00c8ff]"
                              />
                              <label className="flex items-center gap-1 text-[11px] text-slate-400 cursor-pointer shrink-0">
                                <input
                                  type="checkbox"
                                  checked={Boolean(tc.expectError)}
                                  onChange={(e) =>
                                    updateTestCase(idx, { expectError: e.target.checked })
                                  }
                                />
                                Espera error
                              </label>
                              <button
                                type="button"
                                onClick={() => removeTestCase(idx)}
                                className="p-1 text-slate-500 hover:text-red-400 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <textarea
                              rows={2}
                              value={JSON.stringify(tc.args ?? {}, null, 2)}
                              onChange={(e) => {
                                try {
                                  const parsed = JSON.parse(e.target.value) as Record<string, unknown>;
                                  updateTestCase(idx, { args: parsed });
                                } catch {
                                  // allow typing until valid JSON
                                }
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] text-[11px] font-mono text-cyan-100 focus:outline-none focus:border-[#00c8ff]"
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Last Suite Results */}
                    {lastTestSummary && (
                      <div className="p-3.5 rounded-xl border border-[#252e40] bg-[#0c111b] space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-white">
                            Última suite: {lastTestSummary.passed}/{lastTestSummary.total} OK
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            {new Date(lastTestSummary.ranAt).toLocaleString()}
                          </span>
                        </div>
                        {lastTestSummary.results.map((r, i) => (
                          <div
                            key={i}
                            className={`p-2.5 rounded-lg border text-xs space-y-1 ${
                              r.passed
                                ? "bg-emerald-950/30 border-emerald-700/40"
                                : "bg-red-950/30 border-red-700/50"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-white flex items-center gap-1.5">
                                {r.passed ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                                ) : (
                                  <XCircle className="w-3.5 h-3.5 text-red-400" />
                                )}
                                {r.name}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400">
                                {r.durationMs}ms
                              </span>
                            </div>
                            {r.error && <p className="text-[11px] text-red-300 font-mono">{r.error}</p>}
                            {r.output && (
                              <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-all bg-[#080a0f] p-2 rounded">
                                {r.output}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Ad-hoc Sandbox Runner (Schema Form + Raw JSON toggle) */}
                  <div className="p-4 rounded-xl border border-[#252e40] bg-[#0f141e] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <h4 className="text-xs font-semibold text-cyan-200">
                          Prueba rápida manual
                        </h4>
                        <div className="inline-flex rounded-lg border border-[#252e40] bg-[#090b10] p-0.5 text-[11px]">
                          <button
                            type="button"
                            disabled={schemaFields.length === 0}
                            onClick={() => setAdHocInputMode("form")}
                            className={`px-2 py-0.5 rounded-md flex items-center gap-1 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              adHocInputMode === "form" && schemaFields.length > 0
                                ? "bg-[#1a2436] text-cyan-200 font-semibold"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                            title={
                              schemaFields.length === 0
                                ? "Define propiedades en JSON Schema para habilitar el formulario"
                                : "Rellenar argumentos con campos de formulario"
                            }
                          >
                            <FormInput className="w-3 h-3" />
                            Formulario
                          </button>
                          <button
                            type="button"
                            onClick={() => setAdHocInputMode("json")}
                            className={`px-2 py-0.5 rounded-md flex items-center gap-1 transition cursor-pointer ${
                              adHocInputMode === "json" || schemaFields.length === 0
                                ? "bg-[#1a2436] text-[#ff9c38] font-semibold"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            <Braces className="w-3 h-3" />
                            JSON raw
                          </button>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={testing || adHocRunning}
                        onClick={() => void handleRunTests(true)}
                        className="px-3 py-1.5 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {adHocRunning ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3 h-3" />
                        )}
                        {adHocRunning ? "Ejecutando…" : "Ejecutar con estos args"}
                      </button>
                    </div>

                    {adHocInputMode === "form" && schemaFields.length > 0 ? (
                      <div className="space-y-3">
                        {!parsedCustomArgs.valid && (
                          <div className="text-[11px] text-amber-300 bg-amber-950/40 border border-amber-700/50 rounded-lg px-3 py-1.5">
                            El JSON actual no es válido; edita cualquier campo para regenerarlo o corrígelo en la pestaña JSON raw.
                          </div>
                        )}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {schemaFields.map((field) => {
                            const currentVal = parsedCustomArgs.value[field.key];
                            const isMultiline =
                              field.type === "string" &&
                              ((typeof currentVal === "string" && currentVal.includes("\n")) ||
                                /\b(csv|markdown|json|código|code|html|content|contenido|body|multilínea|multiline)\b/i.test(
                                  `${field.key} ${field.description ?? ""}`
                                ));
                            return (
                              <div
                                key={field.key}
                                className={
                                  isMultiline || field.type === "array" || field.type === "object"
                                    ? "md:col-span-2 space-y-1"
                                    : "space-y-1"
                                }
                              >
                                <label className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="font-mono font-semibold text-slate-200">
                                    {field.key}
                                    {field.required && <span className="text-[#ff8c1a] ml-0.5">*</span>}
                                  </span>
                                  <span className="text-[10px] font-mono text-slate-500">
                                    {field.enumValues ? "enum" : field.type}
                                  </span>
                                </label>
                                {field.description && (
                                  <p className="text-[10px] text-slate-400">{field.description}</p>
                                )}

                                {field.enumValues && field.enumValues.length > 0 ? (
                                  <select
                                    value={String(currentVal ?? field.enumValues[0] ?? "")}
                                    onChange={(e) => {
                                      const matched = field.enumValues!.find(
                                        (v) => String(v) === e.target.value
                                      );
                                      updateFormArg(field.key, matched ?? e.target.value);
                                    }}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                                  >
                                    {field.enumValues.map((opt, idx) => (
                                      <option key={idx} value={String(opt)}>
                                        {String(opt)}
                                      </option>
                                    ))}
                                  </select>
                                ) : field.type === "boolean" ? (
                                  <button
                                    type="button"
                                    onClick={() => updateFormArg(field.key, !Boolean(currentVal))}
                                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition ${
                                      Boolean(currentVal)
                                        ? "bg-emerald-950/60 border-emerald-500/60 text-emerald-200"
                                        : "bg-[#090b10] border-[#252e40] text-slate-400"
                                    }`}
                                  >
                                    {Boolean(currentVal) ? "Sí (true)" : "No (false)"}
                                  </button>
                                ) : field.type === "number" || field.type === "integer" ? (
                                  <input
                                    type="number"
                                    step={field.type === "integer" ? 1 : "any"}
                                    value={typeof currentVal === "number" ? currentVal : ""}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      if (raw === "") {
                                        updateFormArg(field.key, undefined);
                                      } else {
                                        const n = Number(raw);
                                        if (Number.isFinite(n)) updateFormArg(field.key, n);
                                      }
                                    }}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                                  />
                                ) : field.type === "array" || field.type === "object" ? (
                                  <textarea
                                    rows={3}
                                    value={
                                      typeof currentVal === "string"
                                        ? currentVal
                                        : JSON.stringify(
                                            currentVal ?? (field.type === "array" ? [] : {}),
                                            null,
                                            2
                                          )
                                    }
                                    onChange={(e) => {
                                      try {
                                        updateFormArg(field.key, JSON.parse(e.target.value));
                                      } catch {
                                        // keep typing via raw JSON if intermediate syntax is invalid
                                      }
                                    }}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-cyan-100 focus:outline-none"
                                  />
                                ) : isMultiline ? (
                                  <textarea
                                    rows={3}
                                    value={typeof currentVal === "string" ? currentVal : String(currentVal ?? "")}
                                    onChange={(e) => updateFormArg(field.key, e.target.value)}
                                    placeholder={field.description ?? `Valor para ${field.key}…`}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
                                  />
                                ) : (
                                  <input
                                    type="text"
                                    value={typeof currentVal === "string" ? currentVal : String(currentVal ?? "")}
                                    onChange={(e) => updateFormArg(field.key, e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" && !testing && !adHocRunning) {
                                        e.preventDefault();
                                        void handleRunTests(true);
                                      }
                                    }}
                                    placeholder={field.description ?? `Valor para ${field.key}…`}
                                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
                                  />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <textarea
                        rows={4}
                        value={customArgsText}
                        onChange={(e) => setCustomArgsText(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-white focus:outline-none focus:border-[#ff8c1a]"
                      />
                    )}

                    {adHocSummary?.results[0] && (
                      <div
                        className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                          adHocSummary.results[0].passed
                            ? "bg-emerald-950/35 border-emerald-600/50 text-emerald-100"
                            : "bg-red-950/35 border-red-600/50 text-red-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-semibold flex items-center gap-1.5">
                            {adHocSummary.results[0].passed ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-red-400" />
                            )}
                            {adHocSummary.results[0].passed ? "Resultado OK" : "Error en sandbox"} ·{" "}
                            {adHocSummary.results[0].durationMs}ms ·{" "}
                            {new Date(adHocSummary.ranAt).toLocaleTimeString()}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const out =
                                adHocSummary.results[0]?.error ||
                                prettyOutput(adHocSummary.results[0]?.output ?? "");
                              void navigator.clipboard?.writeText(out);
                              setCopiedAdHoc(true);
                              setTimeout(() => setCopiedAdHoc(false), 1500);
                            }}
                            className="px-2 py-0.5 rounded-md bg-[#0b0d11]/80 border border-slate-700 hover:border-cyan-500 text-[10px] text-slate-200 flex items-center gap-1 cursor-pointer"
                          >
                            {copiedAdHoc ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                Copiado
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Copiar
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="text-[11px] font-mono whitespace-pre-wrap break-all bg-[#080b10] border border-[#1d2638] p-2.5 rounded-lg text-slate-100 max-h-64 overflow-y-auto">
                          {adHocSummary.results[0].error ||
                            prettyOutput(adHocSummary.results[0].output ?? "")}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {editorTab === "logs" && (
                <div className="flex-1 overflow-y-auto p-5 space-y-2">
                  {logs.length === 0 ? (
                    <div className="text-xs text-slate-500 text-center py-8">
                      Todavía no hay ejecuciones registradas en esta sesión del daemon.
                    </div>
                  ) : (
                    logs.map((log) => (
                      <div
                        key={log.id}
                        className="p-3 rounded-xl border border-[#252e40] bg-[#0f141e] text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-cyan-200">
                            {log.toolName}
                          </span>
                          <div className="flex items-center gap-2 text-[10px] font-mono">
                            <span className={log.ok ? "text-emerald-400" : "text-red-400"}>
                              {log.ok ? "OK" : "ERROR"}
                            </span>
                            <span className="text-slate-400">{log.durationMs}ms</span>
                            <span className="text-slate-500">
                              {new Date(log.createdAt).toLocaleTimeString()}
                            </span>
                          </div>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          args: {log.argsPreview}
                        </div>
                        <div className="text-[11px] font-mono text-slate-200 whitespace-pre-wrap break-all">
                          {log.outputPreview}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

