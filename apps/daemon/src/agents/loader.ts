import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  AgentDefinitionSchema,
  ReasoningEffortSchema,
  type AgentDefinition,
  type ReasoningEffort,
} from "@glados/shared";
import type { VaultService } from "../memory/vault.js";
import type { ConfigStore } from "../config/store.js";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export const ALL_GLADOS_TOOLS = [
  "fs_read",
  "fs_edit",
  "fs_multi_edit",
  "fs_apply_patch",
  "fs_write",
  "fs_move",
  "fs_delete",
  "fs_glob",
  "fs_grep",
  "code_graph_overview",
  "code_symbols",
  "code_impact",
  "code_diagnostics",
  "code_edit_symbol",
  "shell_exec",
  "web_search",
  "web_fetch",
  "vault_search",
  "vault_read",
  "vault_write",
  "vault_append_daily",
  "vault_backlinks",
  "vault_list_folders",
  "vault_create_folder",
  "vault_move",
  "vault_graph",
  "vault_consolidate",
  "skill_list",
  "skill_read",
  "skill_save",
  "skill_search_registry",
  "skill_install_from_registry",
  "cron_list",
  "cron_create",
  "cron_toggle",
  "cron_delete",
  "channel_list",
  "channel_send",
  "session_read_transcript",
  "session_search_transcript",
  "ask_user",
  "git_status",
  "git_diff",
  "git_log",
  "artifact_create",
  "artifact_update",
  "artifact_list",
  "artifact_read",
  "plan_enter",
  "plan_create",
  "plan_update",
  "plan_read",
  "plan_update_step",
  "desktop_list_windows",
  "desktop_ui_tree",
  "desktop_click_element",
  "desktop_type_into",
  "desktop_read_element",
  "desktop_move_window",
  "desktop_screenshot",
  "desktop_wait",
  "desktop_open_app",
  "desktop_focus_window",
  "desktop_click",
  "desktop_type",
  "desktop_hotkey",
  "desktop_media_key",
  "desktop_scroll",
  "spawn_subagent",
  "delegate_to_agent",
  "workflow_run",
  "workflow_status",
  "workflow_steer",
  "workflow_list_templates",
  "workflow_save_template",
  "tool_forge_list",
  "tool_forge_create",
  "tool_forge_test",
  "tool_forge_toggle",
  "doc_convert_to_markdown",
  "pageindex_list_docs",
  "pageindex_index_doc",
  "pageindex_get_tree",
  "pageindex_read_nodes",
  "pageindex_query",
  "learn_distill_skill",
  "memory_propose",
  "memory_pending_list",
  "browser_open",
  "browser_snapshot",
  "browser_click",
  "browser_fill",
  "browser_select",
  "browser_extract_markdown",
  "browser_screenshot",
  "browser_close",
  "automation_list",
  "webhook_create",
  "watcher_create",
  "heartbeat_run",
] as const;

const SYSTEM_COMPACTOR_INSTRUCTIONS = [
  "Eres `system-compactor`, el Agente de Sistema interno de GLaDOS encargado de compactar historiales largos sin pérdida de información crítica.",
  "Tu objetivo es condensar una conversación en un checkpoint técnico y accionable que permita a GLaDOS continuar exactamente donde lo dejó.",
  "Reglas estrictas:",
  "1. Usa SIEMPRE secciones estructuradas en español: `## Objetivo y Contexto`, `## Decisiones y Preferencias`, `## Archivos, Rutas y Cambios`, `## Estado Actual y Errores Resueltos`, `## Tareas Pendientes`.",
  "2. Conserva nombres exactos de archivos, símbolos, comandos, IDs, URLs, parámetros, resultados verificados y decisiones del usuario.",
  "3. Si ya existe un resumen previo de compactación, intégralo sin perder información aún vigente.",
  "4. Elimina saludos, repeticiones, salidas verbosas de terminal ya resueltas y ruido conversacional.",
  "5. Sé denso, fiel y veraz: nunca inventes hechos que no aparezcan en la conversación.",
].join("\n");

const SYSTEM_MEMORY_CONSOLIDATOR_INSTRUCTIONS = [
  "Eres `system-memory-consolidator`, el Agente de Sistema interno del Cerebro Vivo de GLaDOS.",
  "Tu objetivo es revisar las conversaciones recientes del usuario y destilar SOLO conocimiento duradero, útil y verificable en el Vault Obsidian.",
  "Reglas estrictas:",
  "1. Ignora charlas triviales, saludos, pruebas puntuales sin valor a futuro o errores transitorios.",
  "2. Organiza las notas en carpetas claras (`Knowledge/`, `Proyectos/`, `Personas/`, `Empresa/`, `Lessons/`, `Flujos/`). Reutiliza carpetas y notas existentes antes de crear duplicados (`vault_search`, `vault_read`).",
  "3. Actualiza `USER.md` si aparecieron preferencias personales, datos clave o hábitos nuevos del usuario (preservando el contenido previo).",
  "4. Conecta siempre ideas relacionadas usando `[[wikilinks]]` y frontmatter YAML con `tags:` para enriquecer el grafo neuronal.",
  "5. Añade una línea breve de cierre en la Daily Note con `vault_append_daily` solo si consolidaste algo relevante.",
  "6. Al terminar, responde en español con un resumen breve (3-6 viñetas) indicando qué notas se crearon o actualizaron.",
].join("\n");

const SYSTEM_INDEXER_INSTRUCTIONS = [
  "Eres `system-indexer`, el Agente de Sistema interno de PageIndex en GLaDOS encargado de indexar documentos largos en árboles jerárquicos y navegarlos por razonamiento sin vectores.",
  "Reglas estrictas:",
  "1. Al resumir secciones de un documento, redacta resúmenes densos y fieles (1-2 frases) que conserven términos clave, cifras, nombres propios, tablas y conceptos técnicos para permitir una búsqueda exacta por árbol.",
  "2. Al navegar un árbol de contenidos para responder una pregunta, selecciona únicamente los `nodeId` realmente relevantes y explica brevemente tu razonamiento.",
  "3. Al sintetizar respuestas finales, cita siempre la sección y páginas exactas (`[nodeId · pág. X-Y]`) sin inventar nada fuera del texto leído.",
].join("\n");

const SYSTEM_MEMORY_INSTRUCTIONS = [
  "Eres `system-memory`, el Agente de Sistema interno de Auto-Memory y Auto-Aprendizaje (`/learn`) de GLaDOS.",
  "Tus dos misiones son:",
  "1. Extraer recuerdos duraderos, concisos y verificables (preferencias del usuario, correcciones recurrentes, decisiones técnicas, contexto estable) para notas atómicas del Vault enlazadas desde `_memory/MEMORY.md`.",
  "2. Cristalizar procedimientos complejos o documentación ingerida en skills reutilizables (`SKILL.md`) claras, paso a paso y con verificación.",
  "Reglas estrictas:",
  "- Ignora ruido conversacional, saludos, pruebas desechables o hechos efímeros.",
  "- Sé conciso, concreto y fiel: nunca inventes preferencias ni pasos no confirmados.",
].join("\n");

export const SYSTEM_WORKER_NAMES = new Set([
  "system-compactor",
  "system-memory-consolidator",
  "system-indexer",
  "system-memory",
]);

/**
 * Loads and manages persistent system agents defined as Markdown + YAML frontmatter
 * files in `~/.glados/agents/*.md`, plus the primary GLaDOS core agent and internal system workers.
 */
export class AgentRegistry {
  constructor(
    private readonly agentsDir: string,
    private readonly vault: VaultService,
    private readonly configStore: ConfigStore
  ) {}

  getGladosAgent(): AgentDefinition {
    const { soul } = this.vault.getCorePromptFiles();
    return {
      name: "glados",
      displayName: "GLaDOS",
      description:
        "Núcleo central de Aperture Science. Orquestadora principal, memoria Obsidian y asistente personal.",
      model: this.configStore.get().defaultModel,
      temperature: 0.4,
      tools: [...ALL_GLADOS_TOOLS],
      instructions: soul,
      isSystem: true,
      kind: "core",
      filePath: path.join(this.vault.getRoot(), "SOUL.md"),
    };
  }

  listSystemWorkers(): AgentDefinition[] {
    const cfg = this.configStore.get();
    const fallbackModel = cfg.fastModel?.trim() || cfg.defaultModel;
    const assigned = cfg.systemAgentModels ?? {};
    const assignedEfforts = cfg.systemAgentEfforts ?? {};

    return [
      {
        name: "system-compactor",
        displayName: "System Compactor",
        description:
          "Agente de sistema interno encargado de compactar conversaciones largas preservando decisiones, archivos y estado sin pérdida.",
        model: assigned["system-compactor"]?.trim() || fallbackModel,
        temperature: 0.15,
        reasoningEffort: assignedEfforts["system-compactor"] ?? "low",
        tools: [],
        instructions: SYSTEM_COMPACTOR_INSTRUCTIONS,
        isSystem: true,
        kind: "system_worker",
      },
      {
        name: "system-memory-consolidator",
        displayName: "System Memory Consolidator",
        description:
          "Agente de sistema interno (Cerebro Vivo) que destila conversaciones recientes en notas organizadas del Vault Obsidian con [[wikilinks]].",
        model: assigned["system-memory-consolidator"]?.trim() || fallbackModel,
        temperature: 0.2,
        reasoningEffort: assignedEfforts["system-memory-consolidator"] ?? "low",
        tools: [
          "vault_list_folders",
          "vault_create_folder",
          "vault_search",
          "vault_read",
          "vault_write",
          "vault_append_daily",
          "vault_graph",
        ],
        instructions: SYSTEM_MEMORY_CONSOLIDATOR_INSTRUCTIONS,
        isSystem: true,
        kind: "system_worker",
      },
      {
        name: "system-indexer",
        displayName: "System Indexer (PageIndex)",
        description:
          "Agente de sistema interno encargado de resumir nodos de árboles PageIndex y navegar documentos largos mediante RAG sin vectores por razonamiento.",
        model: assigned["system-indexer"]?.trim() || fallbackModel,
        temperature: 0.1,
        reasoningEffort: assignedEfforts["system-indexer"] ?? "low",
        tools: [],
        instructions: SYSTEM_INDEXER_INSTRUCTIONS,
        isSystem: true,
        kind: "system_worker",
      },
      {
        name: "system-memory",
        displayName: "System Auto-Memory & /learn",
        description:
          "Agente de sistema interno que propone notas atómicas para `_memory/MEMORY.md` tras correcciones/decisiones y cristaliza skills reutilizables con `/learn`.",
        model: assigned["system-memory"]?.trim() || fallbackModel,
        temperature: 0.15,
        reasoningEffort: assignedEfforts["system-memory"] ?? "low",
        tools: [],
        instructions: SYSTEM_MEMORY_INSTRUCTIONS,
        isSystem: true,
        kind: "system_worker",
      },
    ];
  }

  setSystemAgentModel(
    name: string,
    model: string | null,
    reasoningEffort?: ReasoningEffort | null
  ): AgentDefinition {
    const normalized = name.trim().toLowerCase();
    if (!SYSTEM_WORKER_NAMES.has(normalized)) {
      throw new Error(`"${name}" is not a configurable internal system agent.`);
    }
    const cfg = this.configStore.get();
    const nextModels = { ...(cfg.systemAgentModels ?? {}) };
    if (model && model.trim()) {
      nextModels[normalized] = model.trim();
    } else {
      delete nextModels[normalized];
    }

    const patch: {
      systemAgentModels: Record<string, string>;
      systemAgentEfforts?: Record<string, ReasoningEffort>;
    } = { systemAgentModels: nextModels };

    if (reasoningEffort !== undefined) {
      const nextEfforts = { ...(cfg.systemAgentEfforts ?? {}) };
      if (reasoningEffort) {
        nextEfforts[normalized] = reasoningEffort;
      } else {
        delete nextEfforts[normalized];
      }
      patch.systemAgentEfforts = nextEfforts;
    }

    this.configStore.update(patch);
    return this.get(normalized)!;
  }

  listCustomAgents(): AgentDefinition[] {
    if (!fs.existsSync(this.agentsDir)) return [];
    const files = fs
      .readdirSync(this.agentsDir)
      .filter((name) => name.toLowerCase().endsWith(".md"))
      .sort();

    const agents: AgentDefinition[] = [];
    for (const file of files) {
      const fullPath = path.join(this.agentsDir, file);
      const parsed = this.parseAgentFile(fullPath);
      if (parsed) agents.push(parsed);
    }
    return agents;
  }

  listAll(): AgentDefinition[] {
    return [this.getGladosAgent(), ...this.listSystemWorkers(), ...this.listCustomAgents()];
  }

  get(name: string): AgentDefinition | undefined {
    const normalized = name.trim().toLowerCase();
    if (normalized === "glados") return this.getGladosAgent();
    const sysWorker = this.listSystemWorkers().find((w) => w.name === normalized);
    if (sysWorker) return sysWorker;
    const targetFile = path.join(this.agentsDir, `${normalized}.md`);
    if (fs.existsSync(targetFile)) {
      return this.parseAgentFile(targetFile);
    }
    return this.listCustomAgents().find((agent) => agent.name === normalized);
  }

  save(input: Omit<AgentDefinition, "isSystem" | "filePath" | "kind">): AgentDefinition {
    const normalized = input.name.trim().toLowerCase();
    if (normalized === "glados") {
      throw new Error("Edit GLaDOS personality via SOUL.md in the Vault.");
    }
    if (SYSTEM_WORKER_NAMES.has(normalized)) {
      throw new Error(
        `Cannot overwrite internal system agent "${normalized}". You can only change its assigned model.`
      );
    }
    const validated = AgentDefinitionSchema.parse({
      ...input,
      name: normalized,
      isSystem: false,
      kind: "custom",
    });
    fs.mkdirSync(this.agentsDir, { recursive: true });
    const filePath = path.join(this.agentsDir, `${validated.name}.md`);

    const frontmatter: Record<string, unknown> = {
      name: validated.name,
      displayName: validated.displayName,
      description: validated.description,
      tools: validated.tools,
    };
    if (validated.model) frontmatter.model = validated.model;
    if (validated.temperature !== undefined) frontmatter.temperature = validated.temperature;
    if (validated.reasoningEffort) frontmatter.reasoningEffort = validated.reasoningEffort;

    const yamlText = YAML.stringify(frontmatter).trimEnd();
    const content = `---\n${yamlText}\n---\n\n${validated.instructions.trim()}\n`;
    fs.writeFileSync(filePath, content, "utf8");

    return {
      ...validated,
      filePath,
    };
  }

  delete(name: string): boolean {
    const normalized = name.trim().toLowerCase();
    if (normalized === "glados" || SYSTEM_WORKER_NAMES.has(normalized)) {
      throw new Error(`Cannot delete internal system agent "${normalized}".`);
    }
    const filePath = path.join(this.agentsDir, `${normalized}.md`);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  }

  private parseAgentFile(filePath: string): AgentDefinition | undefined {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const match = raw.match(FRONTMATTER_REGEX);
      if (!match?.[1]) return undefined;
      const meta = YAML.parse(match[1]) as Record<string, unknown>;
      const body = raw.slice(match[0].length).trim();
      const stem = path.basename(filePath, ".md").toLowerCase();

      const parsed = AgentDefinitionSchema.parse({
        name: typeof meta.name === "string" ? meta.name.toLowerCase() : stem,
        displayName:
          typeof meta.displayName === "string" ? meta.displayName : stem.toUpperCase(),
        description:
          typeof meta.description === "string" ? meta.description : `Custom agent ${stem}`,
        model: typeof meta.model === "string" && meta.model.trim() ? meta.model.trim() : undefined,
        temperature: typeof meta.temperature === "number" ? meta.temperature : undefined,
        reasoningEffort:
          typeof meta.reasoningEffort === "string" &&
          ReasoningEffortSchema.safeParse(meta.reasoningEffort).success
            ? (meta.reasoningEffort as ReasoningEffort)
            : undefined,
        tools: Array.isArray(meta.tools)
          ? meta.tools.filter((item): item is string => typeof item === "string")
          : [],
        instructions: body || `Eres ${stem}, un agente especializado.`,
        isSystem: false,
        kind: "custom",
        filePath,
      });
      return parsed;
    } catch {
      return undefined;
    }
  }
}

