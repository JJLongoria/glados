import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  Globe,
  Hammer,
  Loader2,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import type { SkillDefinition, SkillsShListing, SkillSummary } from "@glados/shared";
import { api } from "../api.js";
import { ToolForgePanel } from "../components/ToolForgePanel.js";

const REGISTRY_PRESET_QUERIES = [
  "react",
  "typescript",
  "playwright",
  "pdf",
  "design",
  "obsidian",
  "docker",
  "git",
];

function formatInstalls(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface SkillsViewProps {
  externalSectionRequest?: {
    section: "skills" | "forge";
    toolName?: string;
    nonce: number;
  } | null;
  onSectionChange?: (section: "skills" | "forge", toolName?: string) => void;
}

export function SkillsView({
  externalSectionRequest,
  onSectionChange,
}: SkillsViewProps = {}) {
  const [viewSection, setViewSection] = useState<"skills" | "forge">(
    () => externalSectionRequest?.section ?? "skills"
  );
  const [forgeToolName, setForgeToolName] = useState<string | undefined>(
    () => externalSectionRequest?.toolName
  );
  const [forgeDraftCount, setForgeDraftCount] = useState(0);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [skillsDir, setSkillsDir] = useState("");
  const [filter, setFilter] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [activeSkill, setActiveSkill] = useState<SkillDefinition | null>(null);
  const [mode, setMode] = useState<"edit" | "create" | "import" | "registry">("edit");

  // skills.sh registry state
  const [registryQuery, setRegistryQuery] = useState("react");
  const [registryResults, setRegistryResults] = useState<SkillsShListing[]>([]);
  const [registrySearching, setRegistrySearching] = useState(false);
  const [directSpec, setDirectSpec] = useState("");
  const [installingSpec, setInstallingSpec] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [instructions, setInstructions] = useState("");

  // Import state
  const [importMarkdown, setImportMarkdown] = useState("");
  const [importFallbackName, setImportFallbackName] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedSlash, setCopiedSlash] = useState(false);

  const loadSkillsList = useCallback(async (selectAfter?: string) => {
    try {
      const res = await api.listSkills();
      setSkills(res.skills);
      setSkillsDir(res.skillsDir);
      const target = selectAfter ?? selectedName ?? res.skills[0]?.name ?? null;
      if (target && res.skills.some((s) => s.name === target)) {
        setSelectedName(target);
      } else if (res.skills[0]) {
        setSelectedName(res.skills[0].name);
      } else {
        setSelectedName(null);
        setActiveSkill(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [selectedName]);

  useEffect(() => {
    void loadSkillsList();
    void api
      .listForgedTools()
      .then((res) => setForgeDraftCount(res.tools.filter((t) => t.status === "draft").length))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!externalSectionRequest) return;
    setViewSection(externalSectionRequest.section);
    if (externalSectionRequest.toolName !== undefined) {
      setForgeToolName(externalSectionRequest.toolName);
    }
  }, [externalSectionRequest]);

  useEffect(() => {
    if (mode !== "edit" || !selectedName) return;
    let cancelled = false;
    void api
      .getSkill(selectedName)
      .then((res) => {
        if (cancelled) return;
        const s = res.skill;
        setActiveSkill(s);
        setName(s.name);
        setDescription(s.description);
        setTagsText(s.tags.join(", "));
        setEnabled(s.enabled);
        setInstructions(s.instructions);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [mode, selectedName]);

  const filteredSkills = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [skills, filter]);

  const startCreate = () => {
    setMode("create");
    setActiveSkill(null);
    setName("mi-nueva-skill");
    setDescription("Cuándo debe GLaDOS usar esta skill y qué consigue.");
    setTagsText("personal");
    setEnabled(true);
    setInstructions(
      "# Procedimiento\n\n1. Describe el primer paso exacto.\n2. Indica qué herramienta usar (`desktop_*`, `vault_*`, `fs_*`, etc.).\n3. Añade cómo verificar que el resultado fue correcto."
    );
    setFeedback(null);
    setError(null);
  };

  const startImport = () => {
    setMode("import");
    setImportMarkdown("");
    setImportFallbackName("");
    setFeedback(null);
    setError(null);
  };

  const runRegistrySearch = useCallback(async (q: string) => {
    setRegistrySearching(true);
    setError(null);
    try {
      const res = await api.searchSkillsRegistry(q, 18);
      setRegistryResults(res.results);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRegistrySearching(false);
    }
  }, []);

  const openRegistry = () => {
    setMode("registry");
    setFeedback(null);
    setError(null);
    if (registryResults.length === 0) {
      void runRegistrySearch(registryQuery);
    }
  };

  const handleRegistryInstall = async (spec: string) => {
    const trimmed = spec.trim();
    if (!trimmed || installingSpec) return;
    setInstallingSpec(trimmed);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.installSkillFromRegistry(trimmed);
      await loadSkillsList(res.skill.name);
      setActiveSkill(res.skill);
      setFeedback(
        `Skill "/${res.skill.name}" instalada desde skills.sh (${res.installedFiles.length} archivo${res.installedFiles.length === 1 ? "" : "s"}).`
      );
      setDirectSpec("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingSpec(null);
    }
  };

  const installedNames = useMemo(() => new Set(skills.map((s) => s.name)), [skills]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.saveSkill(name.trim(), {
        description: description.trim(),
        instructions,
        tags,
        enabled,
      });
      setMode("edit");
      setActiveSkill(res.skill);
      await loadSkillsList(res.skill.name);
      setFeedback(`Skill "/${res.skill.name}" guardada en ${res.skill.filePath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.importSkill(
        importMarkdown,
        importFallbackName.trim() || undefined
      );
      setMode("edit");
      setActiveSkill(res.skill);
      await loadSkillsList(res.skill.name);
      setFeedback(`Skill "/${res.skill.name}" importada correctamente.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setImportMarkdown(text);
    const stem = file.name.replace(/\.md$/i, "");
    if (stem.toLowerCase() !== "skill") {
      setImportFallbackName(stem);
    }
  };

  const handleToggle = async (skill: SkillSummary) => {
    if (skill.source !== "glados") return;
    setError(null);
    try {
      await api.toggleSkill(skill.name, !skill.enabled);
      await loadSkillsList(skill.name);
      if (activeSkill?.name === skill.name) {
        setEnabled(!skill.enabled);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async () => {
    if (!activeSkill || activeSkill.source !== "glados") return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteSkill(activeSkill.name);
      setActiveSkill(null);
      setSelectedName(null);
      await loadSkillsList();
      setFeedback(`Skill "${activeSkill.name}" eliminada.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const copySlashCommand = () => {
    if (!activeSkill) return;
    void navigator.clipboard?.writeText(`/${activeSkill.name} `);
    setCopiedSlash(true);
    setTimeout(() => setCopiedSlash(false), 1600);
  };

  return (
    <div className="flex flex-col h-full bg-[#0b0d11]">
      {/* Top Mode Bar: Skills (SKILL.md) vs Tool Forge (forge_*) */}
      <div className="px-4 py-2 border-b border-[#252e40] bg-[#0c1018] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setViewSection("skills");
              onSectionChange?.("skills");
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              viewSection === "skills"
                ? "bg-[#1b2434] border border-[#ff8c1a]/70 text-white"
                : "bg-transparent border border-transparent text-slate-400 hover:text-slate-200 hover:bg-[#131823]"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-[#ff8c1a]" />
            Skills (SKILL.md)
            <span className="text-[10px] font-mono text-slate-400">{skills.length}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewSection("forge");
              onSectionChange?.("forge", forgeToolName);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              viewSection === "forge"
                ? "bg-[#1b2434] border border-[#00c8ff]/70 text-white"
                : "bg-transparent border border-transparent text-slate-400 hover:text-slate-200 hover:bg-[#131823]"
            }`}
          >
            <Hammer className="w-3.5 h-3.5 text-[#00c8ff]" />
            Tool Forge (forge_*)
            {forgeDraftCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#ff8c1a] text-[#0b0d11]">
                {forgeDraftCount}
              </span>
            )}
          </button>
        </div>

        <span className="text-[11px] text-slate-500 hidden sm:inline">
          {viewSection === "forge"
            ? "Herramientas JS en sandbox aislado · Aprobación humana + Hot-Reload inmediato"
            : "Procedimientos reutilizables SKILL.md · Compatible con skills.sh"}
        </span>
      </div>

      {viewSection === "forge" ? (
        <div className="flex-1 min-h-0">
          <ToolForgePanel
            initialToolName={forgeToolName}
            onDraftCountChange={setForgeDraftCount}
            onSelectToolName={(toolName) => {
              setForgeToolName(toolName);
              onSectionChange?.("forge", toolName);
            }}
          />
        </div>
      ) : (
      <div className="flex flex-1 min-h-0 bg-[#0b0d11]">
      {/* Left Sidebar: Installed Skills */}
      <aside className="w-76 shrink-0 border-r border-[#252e40] bg-[#0e121a] flex flex-col">
        <div className="p-4 border-b border-[#252e40] space-y-3">
          <div className="flex items-center justify-between gap-1.5">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#ff8c1a]" />
              Skills
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={openRegistry}
                className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                  mode === "registry"
                    ? "bg-cyan-950/70 border-[#00c8ff] text-cyan-200"
                    : "bg-[#171c28] border-[#252e40] hover:border-[#00c8ff] text-cyan-300"
                }`}
                title="Explorar e instalar desde skills.sh"
              >
                <Globe className="w-3.5 h-3.5" />
                skills.sh
              </button>
              <button
                type="button"
                onClick={startImport}
                className="p-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-300 cursor-pointer"
                title="Importar archivo SKILL.md"
              >
                <Upload className="w-3.5 h-3.5" />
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
              placeholder="Filtrar skills o tags…"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white placeholder-slate-500 focus:outline-none"
            />
          </div>

          {skillsDir && (
            <div className="text-[10px] font-mono text-slate-500 truncate flex items-center gap-1">
              <FolderOpen className="w-3 h-3 shrink-0" />
              <span title={skillsDir}>{skillsDir}</span>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {filteredSkills.map((skill) => {
            const isSelected = mode === "edit" && selectedName === skill.name;
            return (
              <div
                key={`${skill.source}:${skill.name}`}
                onClick={() => {
                  setMode("edit");
                  setSelectedName(skill.name);
                  setFeedback(null);
                  setError(null);
                }}
                className={`p-3 rounded-xl border transition cursor-pointer ${
                  isSelected
                    ? "bg-[#1a2232] border-[#ff8c1a]/70"
                    : "bg-[#11151e] border-[#252e40]/70 hover:border-slate-600"
                } ${!skill.enabled ? "opacity-60" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-white truncate">
                    /{skill.name}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`text-[9px] uppercase px-1.5 py-0.5 rounded font-semibold ${
                        skill.source === "workspace"
                          ? "bg-cyan-950/70 text-cyan-300 border border-cyan-700/50"
                          : "bg-amber-950/60 text-amber-300 border border-amber-700/40"
                      }`}
                    >
                      {skill.source}
                    </span>
                    {skill.source === "glados" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggle(skill);
                        }}
                        className={`w-7 h-4 rounded-full transition relative cursor-pointer ${
                          skill.enabled ? "bg-emerald-500" : "bg-slate-700"
                        }`}
                        title={skill.enabled ? "Desactivar skill" : "Activar skill"}
                      >
                        <span
                          className={`block w-3 h-3 rounded-full bg-white transition-transform ${
                            skill.enabled ? "translate-x-3.5" : "translate-x-0.5"
                          }`}
                        />
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">{skill.description}</p>
                {skill.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {skill.tags.slice(0, 4).map((tag) => (
                      <span
                        key={tag}
                        className="text-[9px] px-1.5 py-0.5 rounded bg-[#0b0d11] text-slate-400 border border-[#252e40]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {filteredSkills.length === 0 && (
            <div className="text-center text-xs text-slate-500 py-8 px-4">
              No hay skills que coincidan. Crea una nueva o importa cualquier archivo{" "}
              <code>SKILL.md</code> compatible con <code>agentskills.io</code>.
            </div>
          )}
        </div>
      </aside>

      {/* Main Editor / Importer */}
      <section className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-red-950/50 border border-red-700/60 text-red-200 text-xs">
              {error}
            </div>
          )}
          {feedback && (
            <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs">
              {feedback}
            </div>
          )}

          {mode === "registry" ? (
            <div className="space-y-4">
              <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-base font-semibold text-white flex items-center gap-2">
                      <Globe className="w-4 h-4 text-[#00c8ff]" />
                      Directorio skills.sh
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Busca e instala skills comunitarias y oficiales directamente en{" "}
                      <code>~/.glados/skills/</code>. GLaDOS también puede buscarlas e instalarlas
                      por ti con la skill <code>/find-skills</code>.
                    </p>
                  </div>
                  <a
                    href="https://skills.sh/"
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1.5 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-xs text-cyan-300 flex items-center gap-1 shrink-0"
                  >
                    skills.sh
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                {/* Search bar */}
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runRegistrySearch(registryQuery);
                  }}
                >
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={registryQuery}
                      onChange={(e) => setRegistryQuery(e.target.value)}
                      placeholder="Buscar en skills.sh (ej. react, playwright, pdf, obsidian, docker)…"
                      className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white placeholder-slate-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={registrySearching}
                    className="px-4 py-2 rounded-lg bg-[#00c8ff] hover:bg-[#38d6ff] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    {registrySearching ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    Buscar
                  </button>
                </form>

                {/* Quick chips */}
                <div className="flex flex-wrap gap-1.5">
                  {REGISTRY_PRESET_QUERIES.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setRegistryQuery(preset);
                        void runRegistrySearch(preset);
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-full bg-[#171c28] hover:bg-[#1e2638] border border-[#252e40] hover:border-[#00c8ff]/60 text-slate-300 cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                {/* Direct install spec input */}
                <div className="pt-2 border-t border-[#1e2536]">
                  <label className="block text-[11px] text-slate-400 mb-1.5">
                    Instalación directa (pega <code>owner/repo@skill</code>, URL de{" "}
                    <code>skills.sh</code> o comando <code>npx skills add ...</code>)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={directSpec}
                      onChange={(e) => setDirectSpec(e.target.value)}
                      placeholder="vercel-labs/agent-skills@react-best-practices"
                      className="flex-1 px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white placeholder-slate-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={!directSpec.trim() || installingSpec !== null}
                      onClick={() => void handleRegistryInstall(directSpec)}
                      className="px-3.5 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                      {installingSpec === directSpec.trim() ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      Instalar
                    </button>
                  </div>
                </div>
              </div>

              {/* Results Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {registryResults.map((item) => {
                  const isInstalled = installedNames.has(item.skillId.toLowerCase());
                  const isInstalling = installingSpec === item.installSpec;
                  return (
                    <div
                      key={item.id}
                      className="p-4 rounded-xl bg-[#11151e] border border-[#252e40] hover:border-slate-600 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-white truncate">
                            {item.name}
                          </span>
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-950/50 border border-amber-700/40 text-amber-300 shrink-0">
                            {formatInstalls(item.installs)} installs
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {item.source}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1c2231]">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1"
                        >
                          Ver en skills.sh
                          <ExternalLink className="w-3 h-3" />
                        </a>

                        <button
                          type="button"
                          disabled={installingSpec !== null}
                          onClick={() => void handleRegistryInstall(item.installSpec)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                            isInstalled
                              ? "bg-emerald-950/60 border border-emerald-600/50 text-emerald-300 hover:bg-emerald-900/60"
                              : "bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11]"
                          }`}
                        >
                          {isInstalling ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Instalando…
                            </>
                          ) : isInstalled ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              Reinstalar
                            </>
                          ) : (
                            <>
                              <Download className="w-3.5 h-3.5" />
                              Instalar
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {!registrySearching && registryResults.length === 0 && (
                <div className="text-center text-xs text-slate-500 py-8">
                  No se encontraron resultados en skills.sh para "{registryQuery}".
                </div>
              )}
            </div>
          ) : mode === "import" ? (
            <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Importar SKILL.md (estándar agentskills.io)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Pega el contenido de cualquier <code>SKILL.md</code> o sube un archivo `.md`
                    para instalarlo en <code>~/.glados/skills/</code>.
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".md,text/markdown,text/plain"
                  className="hidden"
                  onChange={(e) => void handleFileUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-2 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Cargar archivo .md
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Nombre alternativo (solo si el YAML no trae <code>name:</code>)
                </label>
                <input
                  type="text"
                  value={importFallbackName}
                  onChange={(e) => setImportFallbackName(e.target.value)}
                  placeholder="ej. mi-skill-importada"
                  className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Contenido raw de SKILL.md
                </label>
                <textarea
                  rows={14}
                  value={importMarkdown}
                  onChange={(e) => setImportMarkdown(e.target.value)}
                  placeholder={`---\nname: ejemplo-skill\ndescription: Cuándo usar esta skill.\n---\n\n# Instrucciones\n...`}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-slate-100 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMode("edit")}
                  className="px-3.5 py-2 rounded-lg bg-[#171c28] border border-[#252e40] text-xs text-slate-300 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={saving || !importMarkdown.trim()}
                  onClick={() => void handleImport()}
                  className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Instalar Skill
                </button>
              </div>
            </div>
          ) : mode === "create" || activeSkill ? (
            <div className="p-5 rounded-2xl bg-[#11151e] border border-[#252e40] space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-white flex items-center gap-2">
                    {mode === "create" ? "Nueva Skill" : `/${activeSkill?.name}`}
                    {activeSkill && (
                      <button
                        type="button"
                        onClick={copySlashCommand}
                        className="px-2 py-0.5 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-[11px] font-mono text-cyan-300 flex items-center gap-1 cursor-pointer"
                        title="Copiar comando slash para usar en Consola u Overlay"
                      >
                        {copiedSlash ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            /{activeSkill.name}
                          </>
                        )}
                      </button>
                    )}
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">
                    {mode === "create"
                      ? "Se guardará como ~/.glados/skills/<nombre>/SKILL.md y GLaDOS podrá cargarla automáticamente o mediante /<nombre>."
                      : `Archivo: ${activeSkill?.filePath}`}
                  </p>
                </div>

                {activeSkill && activeSkill.source === "glados" && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                    className="px-3 py-1.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-700/60 text-red-200 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Eliminar
                  </button>
                )}
              </div>

              {activeSkill?.source === "workspace" && (
                <div className="p-2.5 rounded-lg bg-cyan-950/40 border border-cyan-700/50 text-cyan-200 text-xs">
                  Esta skill proviene del workspace activo (<code>{activeSkill.filePath}</code>).
                  Si la guardas aquí se creará una copia editable en <code>~/.glados/skills/</code>.
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Nombre (slug)
                  </label>
                  <input
                    type="text"
                    value={name}
                    disabled={mode === "edit" && activeSkill?.source === "glados"}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="whatsapp-desktop"
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white disabled:opacity-60 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Tags (separados por comas)
                  </label>
                  <input
                    type="text"
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                    placeholder="desktop, windows, productividad"
                    className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Descripción (GLaDOS usa esto para saber cuándo activar la skill)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs text-white focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  id="skill-enabled"
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="accent-[#ff8c1a]"
                />
                <label htmlFor="skill-enabled" className="text-xs text-slate-300">
                  Activa en el índice automático de GLaDOS (las desactivadas siguen pudiendo
                  invocarse manualmente con <code>/{name || "nombre"}</code>)
                </label>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Instrucciones (Markdown de SKILL.md)
                </label>
                <textarea
                  rows={14}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-slate-100 leading-relaxed focus:outline-none"
                />
              </div>

              {activeSkill && activeSkill.companionFiles.length > 0 && (
                <div className="p-3 rounded-xl bg-[#090b10] border border-[#252e40] space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                    <FileCode2 className="w-3.5 h-3.5 text-[#00c8ff]" />
                    Archivos adjuntos en la carpeta de la skill
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeSkill.companionFiles.map((file) => (
                      <span
                        key={file}
                        className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#151a25] text-cyan-200 border border-[#252e40]"
                      >
                        {file}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <div className="text-[11px] text-slate-400">
                  Tip: también puedes pedirle a GLaDOS en el chat{" "}
                  <span className="text-slate-200 italic">
                    "guarda este procedimiento como una skill"
                  </span>
                  .
                </div>
                <button
                  type="button"
                  disabled={saving || !name.trim() || !description.trim() || !instructions.trim()}
                  onClick={() => void handleSave()}
                  className="px-4 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Guardar SKILL.md
                </button>
              </div>
            </div>
          ) : (
            <div className="text-center text-sm text-slate-500 py-16">
              Selecciona una skill en la izquierda o crea una nueva.
            </div>
          )}
        </div>
      </section>
      </div>
      )}
    </div>
  );
}

