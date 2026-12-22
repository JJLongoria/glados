import crypto from "node:crypto";
import fs from "node:fs";
import { jsonSchema, streamText, tool, type CoreMessage, type ToolSet } from "ai";
import type {
  AgentDefinition,
  Artifact,
  ChatAttachment,
  ChatMessage,
  ChatMessageBlock,
  DesktopMode,
  ForgedToolDefinition,
  McpServerStatus,
  PermissionMode,
  ProjectDefinition,
  ReasoningEffort,
  ServerWsMessage,
  SessionPlan,
  SkillDefinition,
  SkillSummary,
  SubagentActivity,
  ToolCallRecord,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "../memory/vault.js";
import {
  buildReasoningProviderOptions,
  resolveSupportedEffort,
  type ModelResolver,
} from "../models/resolver.js";
import type { ModelCatalogService } from "../models/catalog.js";
import type { AgentRegistry } from "../agents/loader.js";
import type { SkillsRegistry } from "../skills/loader.js";
import type { McpManager } from "../mcp/manager.js";
import type {
  PendingImageAttachment,
  ReadFileRecord,
  ToolCatalog,
  ToolExecutionContext,
} from "../tools/catalog.js";
import type { ToolResultStore } from "./tool-result-store.js";
import { isContextOverflowError, type SessionCompactor } from "./compactor.js";
import type { ProjectManager } from "../projects/manager.js";
import type { CheckpointManager } from "./checkpoints.js";
import type { PrivacyShield } from "./privacy-shield.js";
import type { ProjectStandardsService } from "../standards/manager.js";
import type { AutoMemoryService } from "../memory/auto-memory.js";
import type { WorkflowExecutionContext } from "../workflows/engine.js";

const MAX_MAIN_TURNS = 14;
const MAX_CHILD_TURNS = 8;
const MICROCOMPACT_TRIGGER_MESSAGES = 18;

export interface RunChatParams {
  sessionId: string;
  userContent: string;
  attachments?: ChatAttachment[];
  modelOverride?: string;
  agentOverride?: string;
  permissionMode?: PermissionMode;
  desktopMode?: DesktopMode;
  planMode?: boolean;
  workflowsEnabled?: boolean;
  supportsInteractiveQuestions?: boolean;
  reasoningEffort?: ReasoningEffort;
  emit: (event: ServerWsMessage) => void;
  signal?: AbortSignal;
}

/**
 * Micro-compacts older tool outputs in long ReAct loops without paying for an extra LLM call.
 * Preserves any pruned large output on disk via ToolResultStore so the agent can still read it later.
 */
export function microcompactMessages(
  messages: CoreMessage[],
  offload?: (toolCallId: string, toolName: string, content: string) => string
): CoreMessage[] {
  if (messages.length <= MICROCOMPACT_TRIGGER_MESSAGES) {
    return messages;
  }

  const preserveTailCount = 8;
  const cutoff = messages.length - preserveTailCount;

  return messages.map((msg, idx) => {
    if (idx >= cutoff || msg.role !== "tool" || !Array.isArray(msg.content)) {
      return msg;
    }
    return {
      ...msg,
      content: msg.content.map((part) => {
        if (part.type === "tool-result" && typeof part.result === "string" && part.result.length > 500) {
          // If already offloaded, keep only the concise header/path line
          if (part.result.startsWith("[Tool output too large (")) {
            const firstTwoLines = part.result.split("\n").slice(0, 2).join("\n");
            return {
              ...part,
              result: `${firstTwoLines}\n[Preview cleared from older turn to save context — full file remains on disk]`,
            };
          }
          const kb = (Buffer.byteLength(part.result, "utf8") / 1024).toFixed(1);
          const savedPath = offload?.(part.toolCallId, part.toolName, part.result);
          return {
            ...part,
            result: savedPath
              ? `[Cleared older ${part.toolName} output (${kb} KB) to save context — full output preserved at ${savedPath}]`
              : `[Cleared older ${part.toolName} output (${kb} KB) to preserve context]`,
          };
        }
        return part;
      }),
    };
  });
}

function buildSystemPrompt(params: {
  agent: AgentDefinition;
  userProfile: string;
  customAgents: AgentDefinition[];
  enabledSkills: SkillSummary[];
  connectedMcpServers: McpServerStatus[];
  approvedForgedTools?: ForgedToolDefinition[];
  preloadedSkill?: SkillDefinition;
  activeProject?: ProjectDefinition;
  projectInstructions?: { fileName: string; content: string } | null;
  standardsInstructionsBlock?: string | null;
  autoMemoryBlock?: string | null;
  sessionArtifacts?: Artifact[];
  activePlan?: SessionPlan | null;
  planMode?: boolean;
  workflowsEnabled?: boolean;
  workspaceRoot: string;
  vaultRoot: string;
  permissionMode: PermissionMode;
  desktopMode: DesktopMode;
  isChild: boolean;
}): string {
  const staticParts: string[] = [params.agent.instructions.trim()];

  if (!params.isChild && params.customAgents.length > 0) {
    const agentLines = params.customAgents.map(
      (a) => `- \`${a.name}\` (${a.displayName}): ${a.description}${a.model ? ` [model: ${a.model}]` : ""}`
    );
    staticParts.push(
      [
        "## Agentes del Sistema Disponibles (delegación con `delegate_to_agent`)",
        ...agentLines,
        "También puedes crear subagentes efímeros con `spawn_subagent` para exploraciones paralelas o aisladas.",
      ].join("\n")
    );
  }

  if (!params.isChild && params.enabledSkills.length > 0) {
    const skillLines = params.enabledSkills.map(
      (s) =>
        `- \`${s.name}\` (${s.source}): ${s.description}${s.tags.length > 0 ? ` [${s.tags.join(", ")}]` : ""}`
    );
    staticParts.push(
      [
        "## Skills Dinámicas Instaladas (estándar SKILL.md — carga bajo demanda)",
        ...skillLines,
        "Cuando una tarea encaje con una de estas skills, llama primero a `skill_read({ name })` para leer su procedimiento exacto antes de actuar. Puedes crear o actualizar skills con `skill_save`.",
      ].join("\n")
    );
  }

  if (!params.isChild && params.connectedMcpServers.length > 0) {
    const mcpLines = params.connectedMcpServers.map(
      (srv) => `- \`${srv.config.name}\` (${srv.config.transport}, ${srv.toolCount} tools: ${srv.tools.slice(0, 6).map((t) => `\`${t.fullName}\``).join(", ")}${srv.toolCount > 6 ? ", …" : ""})`
    );
    staticParts.push(
      [
        "## Servidores MCP Conectados (Model Context Protocol)",
        ...mcpLines,
        "Puedes invocar directamente sus herramientas `mcp__<servidor>__<herramienta>` igual que cualquier herramienta nativa.",
      ].join("\n")
    );
  }

  if (!params.isChild && params.approvedForgedTools && params.approvedForgedTools.length > 0) {
    const forgeLines = params.approvedForgedTools.map(
      (ft) =>
        `- \`${ft.fullName}\` (${ft.scope}${ft.capabilities.length ? `, caps: ${ft.capabilities.join(", ")}` : ""}): ${ft.description}`
    );
    staticParts.push(
      [
        "## Herramientas Forjadas Activas (Tool Forge — `forge_*`)",
        ...forgeLines,
        "Puedes invocarlas directamente. Si necesitas crear una nueva herramienta JS reutilizable para tareas repetitivas, usa `tool_forge_create` (quedará en estado `draft`), valida con `tool_forge_test`, y avisa al usuario para que la apruebe en el panel Tool Forge.",
      ].join("\n")
    );
  } else if (!params.isChild) {
    staticParts.push(
      "## Tool Forge (Creación Dinámica de Herramientas)\nPuedes forjar herramientas JS reutilizables en sandbox con `tool_forge_create` (quedan en `draft` hasta aprobación humana en Tool Forge), validarlas con `tool_forge_test` y listarlas con `tool_forge_list`."
    );
  }

  if (params.preloadedSkill) {
    staticParts.push(
      [
        `## SKILL ACTIVADA EXPLÍCITAMENTE POR EL USUARIO: \`/${params.preloadedSkill.name}\``,
        `Ruta: ${params.preloadedSkill.filePath}`,
        "Sigue exactamente estas instrucciones:",
        "",
        params.preloadedSkill.instructions,
      ].join("\n")
    );
  }

  const dynamicParts: string[] = [
    "--- CONTEXTO DE SESIÓN ACTUAL ---",
    `Fecha y hora local: ${new Date().toISOString()}`,
    `Workspace activo: ${params.workspaceRoot}`,
    `Vault Obsidian: ${params.vaultRoot}`,
    `Modo de permisos: ${params.permissionMode}`,
    `Control de escritorio (Skydive/Windows): ${params.desktopMode}`,
    "Memoria neuronal (Vault Obsidian): organiza el conocimiento duradero en carpetas y subcarpetas temáticas (`vault_list_folders`, `vault_create_folder`, `vault_move`, `vault_write`) en lugar de acumular todo en la raíz, enlaza siempre conceptos relacionados con `[[wikilinks]]` para formar caminos neuronales y usa `vault_graph` para recorrer ideas conectadas.",
    "Auto-Memory y /learn: cuando el usuario te corrija una regla recurrente o exprese una preferencia/decisión duradera, propón guardarla en `_memory/MEMORY.md` usando `memory_propose` (pasa por la bandeja de aprobación salvo auto-aprobación). Cuando completes un procedimiento complejo reutilizable o te pidan `/learn`, usa `learn_distill_skill` para cristalizarlo en una `SKILL.md`.",
    "OmniDoc (Conversión Universal a Markdown): usa `doc_convert_to_markdown` para leer o ingerir cualquier documento local (PDF, DOCX, XLSX/CSV, PPTX, EPUB, audio/vídeo, imágenes) o URL (artículos web, YouTube con transcripción y capítulos, GitHub, Reddit, X/Twitter, Bluesky, Hacker News, Wikipedia) en Markdown estructurado y, si procede, guardarlo directamente en el Vault (`saveToVault: true`).",
    "PageIndex (RAG sin Vectores por Árbol de Razonamiento): para documentos largos y complejos (PDFs extensos, contratos, manuales, libros EPUB, transcripciones largas), indícelos con `pageindex_index_doc`, inspecciona su árbol jerárquico con `pageindex_get_tree`, lee secciones exactas intactas con `pageindex_read_nodes` o haz consultas razonadas citadas con `pageindex_query` (`[nodeId · pág. X-Y]`).",
    "Navegador Web CDP nativo (`browser_*`): para leer SPAs renderizadas por JS o interactuar con webs sin ocupar el ratón físico, abre una sesión aislada con `browser_open`, inspecciona elementos con `browser_snapshot` (referencias `@e1`, `@e2`, …), extrae Markdown limpio con `browser_extract_markdown` o interactúa bajo HITL (`browser_click`, `browser_fill`, `browser_select`) y cierra siempre al terminar con `browser_close`.",
    "Artifacts / Live Canvas: cuando el usuario te pida prototipos interactivos HTML/CSS/JS, calculadoras, dashboards, diagramas Mermaid, gráficos SVG, informes largos en Markdown, tablas CSV/JSON o módulos de código completos, créalos con `artifact_create` y refínalos con `artifact_update` (consulta la skill `live-canvas` para mejores prácticas). El usuario puede editar artifacts manualmente en el Live Canvas: llama SIEMPRE a `artifact_read` antes de `artifact_update` para revisar y respetar sus cambios.",
    "Modo Plan Interactivo: cuando el usuario pida planificar una arquitectura, refactorización o tarea compleja antes de modificar nada (p. ej. 'vamos a planificar X'), llama primero a `plan_enter` para activar el Modo Plan (solo lectura), investiga con herramientas de lectura y presenta un plan estructurado con checklist usando `plan_create`. Cuando el plan ya haya sido aprobado y estés ejecutándolo, actualiza cada paso en vivo con `plan_update_step` (`in_progress` al empezar y `done`/`failed` al terminar).",
    "Interfaz de voz: la consola web de GLaDOS incluye micrófono (STT) y síntesis de voz (TTS) integrada; cuando el usuario activa 'Voz: ON', tus respuestas se leen en voz alta automáticamente, así que no digas que careces de salida de voz.",
  ];

  if (params.autoMemoryBlock && !params.isChild) {
    dynamicParts.push("", params.autoMemoryBlock);
  }

  if (params.activeProject) {
    const stack = params.activeProject.stack;
    const stackSummary = stack
      ? [
          stack.languages.length > 0 ? `Lenguajes: ${stack.languages.join(", ")}` : null,
          stack.frameworks.length > 0 ? `Frameworks: ${stack.frameworks.join(", ")}` : null,
          stack.packageManager ? `Gestor: ${stack.packageManager}` : null,
          stack.gitBranch ? `Rama Git: ${stack.gitBranch}` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
    dynamicParts.push(
      "",
      `## Proyecto Activo: ${params.activeProject.name} (${params.activeProject.type})`,
      `Raíz del proyecto: ${params.activeProject.rootPath}`,
      ...(params.activeProject.description ? [`Descripción: ${params.activeProject.description}`] : []),
      ...(stackSummary ? [`Stack detectado: ${stackSummary}`] : [])
    );
    if (params.standardsInstructionsBlock) {
      dynamicParts.push(
        "",
        "### Instrucciones y reglas del proyecto (cascada de estándares — GLADOS.md tiene prioridad nativa)",
        params.standardsInstructionsBlock
      );
    } else if (params.projectInstructions) {
      dynamicParts.push(
        "",
        `### Instrucciones locales del proyecto (${params.projectInstructions.fileName})`,
        params.projectInstructions.content
      );
    }
  } else if (params.standardsInstructionsBlock) {
    dynamicParts.push(
      "",
      "### Instrucciones y reglas del workspace (cascada de estándares)",
      params.standardsInstructionsBlock
    );
  }

  if (params.workflowsEnabled && !params.isChild) {
    dynamicParts.push(
      "",
      "## MODO WORKFLOWS / ULTRACODE PRO ACTIVO (Orquestación Paralela de Subagentes)",
      "- Tienes disponibles `workflow_run`, `workflow_status`, `workflow_steer`, `workflow_list_templates` y `workflow_save_template` para orquestar flotas de subagentes aislados en paralelo (hasta 16 concurrentes) con presupuesto FinOps y pausas durables.",
      "- Úsalo cuando una tarea se beneficie de dividir el trabajo en múltiples frentes paralelos (auditorías multi-ángulo, refactorización/análisis sobre muchos archivos, investigación multi-fuente, pipelines por fases).",
      "- Primitivas disponibles dentro de `script` en `workflow_run`:",
      "  - `await phase(nombre, async () => { ... })` (o `stage(...)`) — fase durable con caché automático (si el workflow se pausa y reanuda, las fases completadas no se re-ejecutan).",
      "  - `await parallel(items, async (item, i) => { ... }, { concurrency: 4, onError: 'continue' })` — fan-out paralelo hasta 16 workers; con `onError: 'continue'` un fallo aislado no tumba el lote.",
      "  - `await pipeline([step1, step2, ...], initialInput)` — encadena pasos secuenciales pasando la salida de cada uno al siguiente.",
      "  - `await agent({ role, goal, agentName?, model?, tools?, instructions?, schema?, worktree?, retries?, maxSteps? })` (o `spawnAgent(...)`):",
      "    - `schema`: JSON Schema para exigir salida JSON estructurada validada con reintento automático (devuelve el objeto/array parseado).",
      "    - `worktree: true`: ejecuta al worker en un `git worktree` aislado para editar código en paralelo sin pisarse, capturando su `git diff` limpio.",
      "  - `await approve({ id?, title, summary?, preview?, risk? })` — Approval Gate durable (estilo Lobster): pausa antes de acciones críticas y permite al usuario aprobar y reanudar sin re-ejecutar fases previas.",
      "  - `await callTool(toolName, args)` y `aggregate(resultados, { header })`.",
      "- Para workflows largos que no deban bloquear el chat, pasa `background: true` en `workflow_run` y usa `workflow_status` / `workflow_steer` para supervisarlos o redirigirlos en vivo.",
      "- Devuelve al usuario una síntesis clara del resultado agregado (o del punto de aprobación si quedó pausado)."
    );
  }

  if (params.planMode) {
    dynamicParts.push(
      "",
      "## MODO PLAN ACTIVO (SOLO LECTURA — ESTRICTO)",
      "- Las herramientas mutantes (escritura/edición de archivos, shell, escritura en Vault, acciones de escritorio, envío a canales o MCPs mutantes) están BLOQUEADAS hasta que el usuario apruebe el plan.",
      "- Investiga a fondo con todas las fuentes de solo lectura disponibles según la tarea: código/Git (`fs_read`, `fs_glob`, `fs_grep`, `git_status`, `git_diff`, `git_log`), internet (`web_search`, `web_fetch`), servidores MCP de consulta conectados (p. ej. Context7 para documentación actualizada), Vault (`vault_search`, `vault_read`, `vault_graph`) y subagentes de investigación (`spawn_subagent` / `@researcher`).",
      "- Consulta la skill `plan-mode` (`skill_read({ name: 'plan-mode' })`) cuando necesites la guía completa de investigación, auto-crítica y estructura de planes.",
      "- Crea o actualiza un plan claro, detallado y accionable con checklist usando `plan_create` o `plan_update` (admite diagramas Mermaid y callouts en Markdown).",
      "- Si el usuario te envía comentarios de revisión inline, incorpóralos con `plan_update(..., resolveComments: true)` y NO intentes ejecutar cambios hasta que apruebe el plan.",
      "- Cuando existan decisiones abiertas o requisitos ambiguos antes de diseñar el plan, usa `ask_user` para presentar un formulario interactivo (opciones, checks, campos de texto o wizard multi-página) y alinear preferencias rápidamente."
    );
  }

  if (!params.isChild) {
    dynamicParts.push(
      "",
      "## Preguntas y Formularios Interactivos (`ask_user`)",
      "- Cuando necesites aclarar requisitos, elegir entre alternativas técnicas o recoger varios datos estructurados del usuario (configuraciones, entrevistas de diseño, opciones múltiples), usa la tool `ask_user` en lugar de soltar un muro de preguntas de texto plano.",
      "- Soporta `single_select`, `multi_select`, `text`, `textarea`, `select`, `boolean`, `number` y formularios multi-página (`pages[]`); el usuario siempre tendrá opción de respuesta libre y contexto adicional."
    );
  }

  if (params.activePlan && !params.isChild) {
    const openComments = params.activePlan.comments.filter((c) => !c.resolved);
    dynamicParts.push(
      "",
      `## Plan Activo de la Sesión: "${params.activePlan.title}" (${params.activePlan.id} · v${params.activePlan.version} · estado: ${params.activePlan.status})`,
      ...params.activePlan.steps.map(
        (s, i) => `${i + 1}. [${s.status}] (id: \`${s.id}\`) ${s.title}${s.note ? ` — ${s.note}` : ""}`
      ),
      ...(params.activePlan.lastEditedBy === "user"
        ? [
            "IMPORTANTE: el usuario editó el plan manualmente; llama a `plan_read` antes de `plan_update` para no pisar sus cambios.",
          ]
        : []),
      ...(openComments.length > 0
        ? [
            `Hay ${openComments.length} comentario(s) inline del usuario pendientes de revisión en el plan (usa \`plan_read\` si necesitas verlos completos).`,
          ]
        : []),
      ...(!params.planMode &&
      (params.activePlan.status === "approved" || params.activePlan.status === "executing")
        ? [
            "El plan está APROBADO para ejecución: ve marcando el progreso real de cada paso usando `plan_update_step` (`in_progress` al iniciar cada paso y `done` al completarlo).",
          ]
        : [])
    );
  }

  if (params.sessionArtifacts && params.sessionArtifacts.length > 0) {
    const userEdited = params.sessionArtifacts.filter((a) => a.lastEditedBy === "user");
    dynamicParts.push(
      "",
      "## Artifacts activos en Live Canvas de esta sesión",
      ...params.sessionArtifacts
        .slice(0, 8)
        .map(
          (a) =>
            `- ${a.id} | v${a.version} (${a.lastEditedBy === "user" ? "EDITADO POR USUARIO — lee con artifact_read antes de modificar" : "GLaDOS"}) | [${a.type}] ${a.title}`
        ),
      ...(userEdited.length > 0
        ? [
            "IMPORTANTE: hay artifacts editados manualmente por el usuario. Debes leerlos con `artifact_read` y preservar sus cambios al actualizarlos.",
          ]
        : [])
    );
  }

  if (params.desktopMode !== "off") {
    dynamicParts.push(
      [
        "## Reglas de Control de Escritorio y Visión (IMPORTANTE — completa TODOS los pasos y verifica visualmente):",
        "- **TIENES VISIÓN REAL:** al llamar a `desktop_screenshot(windowTitle, annotate: true)`, la imagen PNG (con cajas numeradas Set-of-Marks y coordenadas reales) se adjunta automáticamente en tu siguiente turno para que puedas VER la pantalla y confirmar si un clic o un texto entró de verdad.",
        "- NO te detengas tras solo abrir o enfocar una ventana si el usuario pidió acciones posteriores.",
        "- Usa las tools semánticas en vivo (`desktop_click_element`, `desktop_type_into`, `desktop_move_window`) y comprueba el campo `hasKeyboardFocus` y `otherMatches`.",
        "- En WhatsApp Desktop: si el chat ya está abierto, NO vuelvas a clicar el nombre del contacto en la cabecera superior (eso abre Info del contacto); haz `desktop_screenshot(windowTitle: 'WhatsApp', annotate: true)` para ver qué hay en pantalla, o usa `desktop_click_element(windowTitle: 'WhatsApp', query: '<contacto>', controlType: 'dataitem')` para la lista de chats. Luego escribe con `desktop_type_into(windowTitle: 'WhatsApp', query: 'Escribir un mensaje', text: '...', clear: true, pressEnter: false)` y, si `verifySource` es `visual_recommended`, confirma visualmente con `desktop_screenshot(windowTitle: 'WhatsApp', annotate: false)`.",
        "- En reproductores de vídeo web (Chrome/YouTube): tras enfocar/traer la ventana (`desktop_move_window` si está en otro monitor), usa `desktop_click_element(query: 'play')`, clic en centro o `desktop_media_key('play_pause')`.",
      ].join("\n")
    );
  }

  if (!params.isChild && params.userProfile.trim()) {
    dynamicParts.push("", "## Perfil del Usuario (USER.md)", params.userProfile.trim());
  }

  return `${staticParts.join("\n\n")}\n\n${dynamicParts.join("\n")}`;
}

export class ReactEngine {
  private readonly sessionReadFiles = new Map<string, Map<string, ReadFileRecord>>();
  private readonly sessionReadArtifacts = new Map<string, Map<string, number>>();
  private readonly sessionReadPlans = new Map<string, Map<string, number>>();
  private sessionCompactor?: SessionCompactor;
  private modelCatalog?: ModelCatalogService;
  private projectManager?: ProjectManager;
  private checkpointManager?: CheckpointManager;
  private privacyShield?: PrivacyShield;
  private standardsService?: ProjectStandardsService;
  private autoMemory?: AutoMemoryService;

  constructor(
    private readonly configStore: ConfigStore,
    private readonly database: GladosDatabase,
    private readonly vault: VaultService,
    private readonly modelResolver: ModelResolver,
    private readonly agentRegistry: AgentRegistry,
    private readonly toolCatalog: ToolCatalog,
    private readonly toolResultStore: ToolResultStore,
    private readonly skillsRegistry?: SkillsRegistry,
    private readonly mcpManager?: McpManager
  ) {}

  setSessionCompactor(compactor: SessionCompactor): void {
    this.sessionCompactor = compactor;
  }

  setModelCatalog(catalog: ModelCatalogService): void {
    this.modelCatalog = catalog;
  }

  setProjectManager(manager: ProjectManager): void {
    this.projectManager = manager;
  }

  setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
  }

  setPrivacyShield(shield: PrivacyShield): void {
    this.privacyShield = shield;
  }

  setStandardsService(standards: ProjectStandardsService): void {
    this.standardsService = standards;
  }

  setAutoMemory(service: AutoMemoryService): void {
    this.autoMemory = service;
  }

  private getSessionReadMap(sessionId: string): Map<string, ReadFileRecord> {
    let map = this.sessionReadFiles.get(sessionId);
    if (!map) {
      map = new Map<string, ReadFileRecord>();
      this.sessionReadFiles.set(sessionId, map);
    }
    return map;
  }

  private getSessionReadArtifactsMap(sessionId: string): Map<string, number> {
    let map = this.sessionReadArtifacts.get(sessionId);
    if (!map) {
      map = new Map<string, number>();
      this.sessionReadArtifacts.set(sessionId, map);
    }
    return map;
  }

  private getSessionReadPlansMap(sessionId: string): Map<string, number> {
    let map = this.sessionReadPlans.get(sessionId);
    if (!map) {
      map = new Map<string, number>();
      this.sessionReadPlans.set(sessionId, map);
    }
    return map;
  }

  private resolveTargetAgent(
    userContent: string,
    agentOverride?: string,
    projectAgents: AgentDefinition[] = []
  ): { agent: AgentDefinition; cleanedMessage: string } {
    const findAgent = (name: string): AgentDefinition | undefined => {
      const lower = name.toLowerCase();
      return (
        projectAgents.find((a) => a.name.toLowerCase() === lower) ??
        this.agentRegistry.get(name)
      );
    };

    if (agentOverride) {
      const explicit = findAgent(agentOverride);
      if (explicit) {
        return { agent: explicit, cleanedMessage: userContent };
      }
    }

    const mentionMatch = userContent.match(/^@([a-z0-9_-]+)\s+([\s\S]+)$/i);
    if (mentionMatch?.[1] && mentionMatch[2]) {
      const candidate = findAgent(mentionMatch[1]);
      if (candidate) {
        return { agent: candidate, cleanedMessage: mentionMatch[2].trim() };
      }
    }

    return {
      agent: this.agentRegistry.getGladosAgent(),
      cleanedMessage: userContent,
    };
  }

  async runChatTurn(params: RunChatParams): Promise<ChatMessage> {
    const config = this.configStore.get();
    const session = this.database.getSession(params.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${params.sessionId}`);
    }

    const attachments = params.attachments ?? [];
    let effectiveUserText =
      params.userContent.trim() ||
      (attachments.length > 0 ? "Analiza los archivos adjuntos." : "");

    // Handle explicit `/compact [optional focus]` slash command (Claude Code / OpenClaw style)
    const compactCmdMatch = effectiveUserText.match(/^\/compact(?:\s+([\s\S]*))?$/i);
    if (compactCmdMatch && this.sessionCompactor) {
      const focus = compactCmdMatch[1]?.trim() || undefined;
      const runId = crypto.randomUUID();
      const effectiveModelId =
        params.modelOverride?.trim() || session.modelOverride?.trim() || config.defaultModel;

      params.emit({
        type: "chat.started",
        sessionId: params.sessionId,
        runId,
        agentName: "system-compactor",
        model: effectiveModelId,
      });

      const { compaction, contextStatus } = await this.sessionCompactor.compactSession({
        sessionId: params.sessionId,
        modelId: effectiveModelId,
        focus,
        trigger: "manual",
        force: true,
        signal: params.signal,
      });

      params.emit({
        type: "chat.compacted",
        sessionId: params.sessionId,
        compactionId: compaction.id,
        tokensBefore: compaction.tokensBefore,
        tokensAfter: compaction.tokensAfter,
        compactedCount: compaction.compactedCount,
        trigger: compaction.trigger,
        transcriptPath: compaction.transcriptPath,
      });

      const replyContent = [
        `✅ **Historial compactado por \`system-compactor\`** (${compaction.compactedCount} mensajes resumidos · ~${compaction.tokensBefore.toLocaleString()} → ~${compaction.tokensAfter.toLocaleString()} tokens · ${contextStatus.percentUsed}% de ${(contextStatus.contextWindow / 1000).toFixed(0)}k).`,
        `📁 Transcripción original íntegra archivada en \`${compaction.transcriptPath}\`.`,
        "",
        compaction.summary,
      ].join("\n");

      const assistantMessage = this.database.appendMessage({
        sessionId: params.sessionId,
        role: "assistant",
        content: replyContent,
        agentName: "system-compactor",
        model: compaction.modelUsed,
      });

      params.emit({
        type: "chat.done",
        sessionId: params.sessionId,
        runId,
        message: assistantMessage,
      });

      return assistantMessage;
    }

    // Phase 28: Handle `/learn [topic, URL, or "de esta conversación"]` slash command
    const learnCmdMatch = effectiveUserText.match(/^\/learn(?:\s+([\s\S]*))?$/i);
    if (learnCmdMatch && this.autoMemory) {
      const rawArg = learnCmdMatch[1]?.trim() || "";
      const runId = crypto.randomUUID();
      const effectiveModelId =
        params.modelOverride?.trim() || session.modelOverride?.trim() || config.defaultModel;

      this.database.appendMessage({
        sessionId: params.sessionId,
        role: "user",
        content: effectiveUserText,
      });

      params.emit({
        type: "chat.started",
        sessionId: params.sessionId,
        runId,
        agentName: "system-memory",
        model: effectiveModelId,
      });

      const urlMatch = rawArg.match(/https?:\/\/\S+/i);
      const source = urlMatch?.[0];
      const topic = rawArg.replace(/https?:\/\/\S+/gi, "").trim() || undefined;
      const activeProj = session.projectId ? this.projectManager?.get(session.projectId) : undefined;

      const distilled = await this.autoMemory.distillSkill({
        sessionId: params.sessionId,
        topic,
        source,
        workspaceRoot: activeProj?.rootPath ?? config.workspacePath,
        signal: params.signal,
      });

      const statusBadge = distilled.autoApproved
        ? `✅ **Skill \`/${distilled.proposal.targetPath}\` guardada y activada automáticamente** en Skills.`
        : `📥 **Skill \`/${distilled.proposal.targetPath}\` enviada a la bandeja de revisión** (**Vault → Auto-Memory**) esperando tu aprobación (\`write_approval\`).`;

      const replyContent = [
        statusBadge,
        "",
        `- **Descripción:** ${distilled.proposal.summary}`,
        `- **Etiquetas:** ${distilled.proposal.tags.map((t) => `\`${t}\``).join(", ")}`,
        ...(distilled.proposal.sourceRef ? [`- **Fuente:** \`${distilled.proposal.sourceRef}\``] : []),
        "",
        "### Vista previa de la Skill cristalizada",
        "",
        distilled.proposal.content.slice(0, 2400),
      ].join("\n");

      const assistantMessage = this.database.appendMessage({
        sessionId: params.sessionId,
        role: "assistant",
        content: replyContent,
        agentName: "system-memory",
        model: effectiveModelId,
      });

      params.emit({
        type: "chat.done",
        sessionId: params.sessionId,
        runId,
        message: assistantMessage,
      });

      return assistantMessage;
    }

    // Phase 28: Handle `/memory` or `/memory pending` slash command
    const memoryCmdMatch = effectiveUserText.match(/^\/memory(?:\s+(pending|status))?$/i);
    if (memoryCmdMatch && this.autoMemory) {
      const runId = crypto.randomUUID();
      const effectiveModelId =
        params.modelOverride?.trim() || session.modelOverride?.trim() || config.defaultModel;
      this.database.appendMessage({
        sessionId: params.sessionId,
        role: "user",
        content: effectiveUserText,
      });
      const st = this.autoMemory.getStatus();
      const pending = this.autoMemory.listProposals({ status: "pending", limit: 20 });
      const lines = [
        `### 🧠 Auto-Memory del Vault (\`${st.memoryIndexPath}\`)`,
        `- **Estado:** ${st.enabled ? "Activa" : "Desactivada"} · **Auto-aprobación:** ${st.autoApprove ? "Activada" : "Revisión manual (`write_approval`)"}`,
        `- **Recuerdos en \`MEMORY.md\`:** ${st.memoryIndexEntries} · **Pendientes:** ${st.pendingCount} · **Aprobados:** ${st.approvedCount}`,
        "",
      ];
      if (pending.length === 0) {
        lines.push("No hay propuestas pendientes de revisión en la bandeja.");
      } else {
        lines.push("## Propuestas pendientes de revisión (Vault → Auto-Memory)");
        for (const p of pending) {
          lines.push(
            `- **[${p.kind === "skill" ? "SKILL" : p.category.toUpperCase()}] ${p.title}** (\`${p.targetPath}\`): ${p.summary}`
          );
        }
      }
      const assistantMessage = this.database.appendMessage({
        sessionId: params.sessionId,
        role: "assistant",
        content: lines.join("\n"),
        agentName: "system-memory",
        model: effectiveModelId,
      });
      params.emit({
        type: "chat.done",
        sessionId: params.sessionId,
        runId,
        message: assistantMessage,
      });
      return assistantMessage;
    }

    // Phase 21: Handle /workflow [goal] slash command right away
    let effectiveWorkflowsEnabled =
      params.workflowsEnabled ?? Boolean(session.workflowsEnabled);
    const wfSlashMatch = effectiveUserText.match(/^\/workflow(?:s)?(?:\s+([\s\S]*))?$/i);
    if (wfSlashMatch) {
      effectiveWorkflowsEnabled = true;
      this.database.updateSession(params.sessionId, { workflowsEnabled: true });
      params.emit({
        type: "chat.workflows_mode",
        sessionId: params.sessionId,
        enabled: true,
      });
      const wfGoal = wfSlashMatch[1]?.trim();
      if (!wfGoal) {
        this.database.appendMessage({
          sessionId: params.sessionId,
          role: "user",
          content: "/workflow",
        });
        const assistantMessage = this.database.appendMessage({
          sessionId: params.sessionId,
          role: "assistant",
          content:
            "⚡ **Modo Workflows / UltraCode activado.** Ahora puedo compilar y ejecutar orquestaciones paralelas de subagentes con `workflow_run` (o lanzar tus plantillas en `.glados/workflows/`). Dime qué quieres abordar en paralelo.",
          agentName: "glados",
          model: session.modelOverride?.trim() || config.defaultModel,
        });
        params.emit({
          type: "chat.done",
          sessionId: params.sessionId,
          runId: crypto.randomUUID(),
          message: assistantMessage,
        });
        return assistantMessage;
      }
      effectiveUserText = wfGoal;
    } else if (
      params.workflowsEnabled !== undefined &&
      params.workflowsEnabled !== Boolean(session.workflowsEnabled)
    ) {
      this.database.updateSession(params.sessionId, {
        workflowsEnabled: params.workflowsEnabled,
      });
    }

    // Phase 18: Handle /plan [topic] slash command right away
    let effectivePlanMode = params.planMode ?? Boolean(session.planMode);
    const planSlashMatch = effectiveUserText.match(/^\/plan(?:\s+([\s\S]*))?$/i);
    if (planSlashMatch) {
      effectivePlanMode = true;
      this.database.updateSession(params.sessionId, { planMode: true });
      params.emit({
        type: "chat.plan_mode",
        sessionId: params.sessionId,
        enabled: true,
        reason: "Activado con /plan",
      });
      const topic = planSlashMatch[1]?.trim();
      if (!topic) {
        this.database.appendMessage({
          sessionId: params.sessionId,
          role: "user",
          content: "/plan",
        });
        const assistantMessage = this.database.appendMessage({
          sessionId: params.sessionId,
          role: "assistant",
          content:
            "📋 **Modo Plan activado (solo lectura).** Cuéntame qué quieres diseñar o construir y prepararé un plan estructurado con checklist para que puedas revisarlo, añadir comentarios inline y aprobarlo antes de modificar nada.",
          agentName: "glados",
          model: session.modelOverride?.trim() || config.defaultModel,
        });
        params.emit({
          type: "chat.done",
          sessionId: params.sessionId,
          runId: crypto.randomUUID(),
          message: assistantMessage,
        });
        return assistantMessage;
      }
      effectiveUserText = topic;
    } else if (params.planMode !== undefined && params.planMode !== Boolean(session.planMode)) {
      this.database.updateSession(params.sessionId, { planMode: params.planMode });
    }

    const activeProject =
      session.projectId && this.projectManager
        ? this.projectManager.get(session.projectId)
        : undefined;
    const activeWorkspaceRoot = activeProject?.rootPath ?? config.workspacePath;
    const resolvedStandards = this.standardsService?.resolve(activeWorkspaceRoot);

    const { agent, cleanedMessage: agentCleaned } = this.resolveTargetAgent(
      effectiveUserText,
      params.agentOverride ?? (session.agentName !== "glados" ? session.agentName : undefined),
      resolvedStandards?.agents ?? []
    );

    // Phase 16: Support project custom slash commands (/cmd args with $ARGUMENTS) AND project/global /skill-name
    let cleanedMessage = agentCleaned;
    let preloadedSkill: SkillDefinition | undefined;
    let commandModelOverride: string | undefined;

    const expandedCmd = this.standardsService?.expandSlashCommand(
      activeWorkspaceRoot,
      agentCleaned
    );
    if (expandedCmd) {
      cleanedMessage = expandedCmd.expandedPrompt;
      if (expandedCmd.command.model) {
        commandModelOverride = expandedCmd.command.model;
      }
    } else {
      const slashMatch = agentCleaned.match(/^\/([a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i);
      if (slashMatch?.[1]) {
        const matchedProjectSkill = resolvedStandards?.skills.find(
          (s) => s.name.toLowerCase() === slashMatch[1]!.toLowerCase()
        );
        const matchedSkill = matchedProjectSkill ?? this.skillsRegistry?.get(slashMatch[1]);
        if (matchedSkill) {
          preloadedSkill = matchedSkill;
          const remainder = slashMatch[2]?.trim();
          cleanedMessage = remainder || `Ejecuta la skill "${matchedSkill.name}".`;
        }
      }
    }

    // Phase 16: UserPromptSubmit Hook (can block prompt or inject extra context)
    if (this.standardsService) {
      const promptHook = await this.standardsService.runHooks({
        projectRoot: activeWorkspaceRoot,
        sessionId: params.sessionId,
        event: "UserPromptSubmit",
        prompt: cleanedMessage,
        signal: params.signal,
      });
      if (promptHook.blocked) {
        throw new Error(
          `Bloqueado por hook UserPromptSubmit: ${promptHook.blockReason ?? "solicitud rechazada"}`
        );
      }
      if (promptHook.additionalContext.length > 0) {
        cleanedMessage = `${cleanedMessage}\n\n[Contexto inyectado por Hook UserPromptSubmit]\n${promptHook.additionalContext.join("\n")}`;
      }
    }

    const attachmentBadges =
      attachments.length > 0
        ? `${attachments.map((a) => `[Adjunto: ${a.name}]`).join(" ")}\n`
        : "";
    const persistedContent = `${attachmentBadges}${params.userContent.trim()}`.trim() || "[Adjuntos]";

    // Persist user message first
    const userMessage = this.database.appendMessage({
      sessionId: params.sessionId,
      role: "user",
      content: persistedContent,
    });
    // Moving forward with a new turn invalidates any pending Rewind Undo snapshot for this session
    this.checkpointManager?.clearSessionUndo(params.sessionId);

    // Auto-title brand new sessions from the first user prompt & trigger SessionStart hook
    const history = this.database.getMessages(params.sessionId);
    if (history.length === 1) {
      if (session.title === "Nueva prueba") {
        const autoTitle = persistedContent.replace(/\s+/g, " ").trim().slice(0, 56);
        if (autoTitle) {
          this.database.updateSession(params.sessionId, { title: autoTitle });
        }
      }
      if (this.standardsService) {
        const startHook = await this.standardsService.runHooks({
          projectRoot: activeWorkspaceRoot,
          sessionId: params.sessionId,
          event: "SessionStart",
          prompt: cleanedMessage,
          signal: params.signal,
        });
        if (startHook.additionalContext.length > 0) {
          cleanedMessage = `${cleanedMessage}\n\n[Hook SessionStart]\n${startHook.additionalContext.join("\n")}`;
        }
      }
    }

    const effectiveModelId =
      params.modelOverride?.trim() ||
      commandModelOverride?.trim() ||
      session.modelOverride?.trim() ||
      activeProject?.defaultModel?.trim() ||
      agent.model?.trim() ||
      config.defaultModel;

    const permissionMode = params.permissionMode ?? config.permissionMode;
    const desktopMode: DesktopMode = params.desktopMode ?? "off";
    const requestedEffort =
      params.reasoningEffort ?? session.reasoningEffort ?? agent.reasoningEffort ?? undefined;
    const runId = crypto.randomUUID();

    params.emit({
      type: "chat.started",
      sessionId: params.sessionId,
      runId,
      agentName: agent.name,
      model: effectiveModelId,
    });

    // Build multimodal content for the latest user turn if attachments are present
    const docSections: string[] = [];
    const imageParts: Array<{ type: "image"; image: Buffer; mimeType: string }> = [];
    for (const att of attachments) {
      if (att.kind === "image" && att.dataBase64) {
        imageParts.push({
          type: "image",
          image: Buffer.from(att.dataBase64, "base64"),
          mimeType: att.mimeType,
        });
      } else if ((att.kind === "pdf" || att.kind === "text") && att.textContent) {
        docSections.push(
          `--- Archivo adjunto (${att.kind.toUpperCase()}): ${att.name} ---\n${att.textContent}`
        );
      }
    }
    const finalUserText =
      docSections.length > 0
        ? `${cleanedMessage}\n\n${docSections.join("\n\n")}`
        : cleanedMessage;

    // Auto-compact proactively if active context crossed the configured % of the active model's window
    if (this.sessionCompactor && config.autoCompactEnabled) {
      const ctxStatus = await this.sessionCompactor.getContextStatus(
        params.sessionId,
        effectiveModelId
      );
      if (
        ctxStatus.percentUsed >= config.autoCompactThresholdPercent &&
        ctxStatus.activeMessages >= config.keepRecentMessages + 4
      ) {
        try {
          const { compaction } = await this.sessionCompactor.compactSession({
            sessionId: params.sessionId,
            modelId: effectiveModelId,
            trigger: "auto",
            signal: params.signal,
          });
          params.emit({
            type: "chat.compacted",
            sessionId: params.sessionId,
            compactionId: compaction.id,
            tokensBefore: compaction.tokensBefore,
            tokensAfter: compaction.tokensAfter,
            compactedCount: compaction.compactedCount,
            trigger: compaction.trigger,
            transcriptPath: compaction.transcriptPath,
          });
        } catch {
          // Non-fatal: proceed with current history if auto-compaction fails
        }
      }
    }

    const buildCoreMessages = (): CoreMessage[] => {
      if (this.sessionCompactor) {
        const slice = this.sessionCompactor.getActiveHistorySlice(params.sessionId);
        const built: CoreMessage[] = [];
        if (slice.latestCompaction) {
          built.push({
            role: "system",
            content: this.sessionCompactor.formatCompactionContextMessage(slice.latestCompaction),
          });
        }
        const activeTail = slice.activeMessages.slice(-36);
        for (let idx = 0; idx < activeTail.length; idx++) {
          const m = activeTail[idx]!;
          if (idx === activeTail.length - 1 && m.role === "user") {
            if (imageParts.length > 0) {
              built.push({
                role: "user",
                content: [{ type: "text", text: finalUserText }, ...imageParts],
              });
            } else {
              built.push({ role: "user", content: finalUserText });
            }
          } else {
            built.push({ role: m.role, content: m.content });
          }
        }
        return built;
      }

      return history.slice(-24).map((m, idx, arr) => {
        if (idx === arr.length - 1 && m.role === "user") {
          if (imageParts.length > 0) {
            return {
              role: "user",
              content: [{ type: "text", text: finalUserText }, ...imageParts],
            };
          }
          return { role: "user", content: finalUserText };
        }
        return { role: m.role, content: m.content };
      });
    };

    const toolCallsLog: ToolCallRecord[] = [];
    const subagentsLog: SubagentActivity[] = [];
    const blocksLog: ChatMessageBlock[] = [];

    let result: {
      text: string;
      reasoning: string;
      usage: { inputTokens: number; outputTokens: number };
    };
    try {
      result = await this.executeLoop({
        sessionId: params.sessionId,
        runId,
        agent,
        preloadedSkill,
        activeProject,
        workspaceRoot: activeWorkspaceRoot,
        turnAnchorMessageId: userMessage.id,
        modelId: effectiveModelId,
        messages: buildCoreMessages(),
        permissionMode,
        desktopMode,
        planMode: effectivePlanMode,
        workflowsEnabled: effectiveWorkflowsEnabled,
        supportsInteractiveQuestions: params.supportsInteractiveQuestions !== false,
        reasoningEffort: requestedEffort,
        emit: params.emit,
        signal: params.signal,
        depth: 0,
        maxTurns: MAX_MAIN_TURNS,
        toolCallsLog,
        subagentsLog,
        blocksLog,
      });
    } catch (err) {
      // Overflow auto-recovery: if the upstream model rejected due to context window overflow, compact & retry once
      if (this.sessionCompactor && isContextOverflowError(err)) {
        const { compaction } = await this.sessionCompactor.compactSession({
          sessionId: params.sessionId,
          modelId: effectiveModelId,
          trigger: "overflow",
          force: true,
          signal: params.signal,
        });
        params.emit({
          type: "chat.compacted",
          sessionId: params.sessionId,
          compactionId: compaction.id,
          tokensBefore: compaction.tokensBefore,
          tokensAfter: compaction.tokensAfter,
          compactedCount: compaction.compactedCount,
          trigger: compaction.trigger,
          transcriptPath: compaction.transcriptPath,
        });

        result = await this.executeLoop({
          sessionId: params.sessionId,
          runId,
          agent,
          preloadedSkill,
          activeProject,
          workspaceRoot: activeWorkspaceRoot,
          turnAnchorMessageId: userMessage.id,
          modelId: effectiveModelId,
          messages: buildCoreMessages(),
          permissionMode,
          desktopMode,
          planMode: effectivePlanMode,
          workflowsEnabled: effectiveWorkflowsEnabled,
          supportsInteractiveQuestions: params.supportsInteractiveQuestions !== false,
          reasoningEffort: requestedEffort,
          emit: params.emit,
          signal: params.signal,
          depth: 0,
          maxTurns: MAX_MAIN_TURNS,
          toolCallsLog,
          subagentsLog,
          blocksLog,
        });
      } else {
        throw err;
      }
    }

    const assistantMessage = this.database.appendMessage({
      sessionId: params.sessionId,
      role: "assistant",
      content: result.text || "(Sin respuesta textual)",
      reasoning: result.reasoning || undefined,
      agentName: agent.name,
      model: effectiveModelId,
      toolCalls: toolCallsLog.length > 0 ? toolCallsLog : undefined,
      subagents: subagentsLog.length > 0 ? subagentsLog : undefined,
      blocks: blocksLog.length > 0 ? blocksLog : undefined,
    });

    // Record FinOps usage telemetry (tokens + estimated cloud API cost)
    try {
      const slashIdx = effectiveModelId.indexOf("/");
      const providerId = slashIdx > 0 ? effectiveModelId.slice(0, slashIdx) : "unknown";
      const isSubscriptionOrLocal = [
        "ollama",
        "lmstudio",
        "claude-cli",
        "gemini-cli",
        "openai-codex",
        "github-copilot",
      ].includes(providerId);
      const spec = this.modelCatalog?.getSpec(effectiveModelId);
      const inputTokens = result.usage.inputTokens || 0;
      const outputTokens = result.usage.outputTokens || 0;
      const estimatedCostUsd = isSubscriptionOrLocal
        ? 0
        : ((inputTokens * (spec?.costInputPerMillion ?? 0)) +
            (outputTokens * (spec?.costOutputPerMillion ?? 0))) /
          1_000_000;
      if (inputTokens > 0 || outputTokens > 0) {
        this.database.recordUsageEvent({
          sessionId: params.sessionId,
          projectId: activeProject?.id ?? session.projectId ?? null,
          agentName: agent.name,
          providerId,
          modelId: effectiveModelId,
          inputTokens,
          outputTokens,
          estimatedCostUsd,
          isSubscriptionOrLocal,
        });
      }
    } catch {
      // Non-fatal telemetry failure
    }

    // Phase 16: Stop lifecycle Hook (best-effort notification after assistant reply)
    if (this.standardsService) {
      await this.standardsService
        .runHooks({
          projectRoot: activeWorkspaceRoot,
          sessionId: params.sessionId,
          event: "Stop",
          toolOutput: assistantMessage.content,
          signal: params.signal,
        })
        .catch(() => {});
    }

    params.emit({
      type: "chat.done",
      sessionId: params.sessionId,
      runId,
      message: assistantMessage,
      usage: result.usage,
    });

    // Phase 28: Non-blocking continuous Auto-Memory extraction (0 tokens unless a durable signal is present)
    if (this.autoMemory && cleanedMessage) {
      void this.autoMemory
        .extractMemoriesFromSession({
          sessionId: params.sessionId,
          latestUserMessage: cleanedMessage,
          latestAssistantMessage: assistantMessage.content,
        })
        .catch(() => {});
    }

    return assistantMessage;
  }

  /**
   * Builds a standalone `WorkflowExecutionContext` for resuming paused workflows via REST
   * or running scheduled Workflow templates from CronScheduler outside an active chat turn.
   */
  createWorkflowExecutionContext(params: {
    sessionId: string;
    projectId?: string | null;
    workspaceRoot?: string;
    modelOverride?: string | null;
    permissionMode?: PermissionMode;
    planMode?: boolean;
    emit: (event: ServerWsMessage) => void;
    signal?: AbortSignal;
  }): WorkflowExecutionContext {
    const config = this.configStore.get();
    const activeProject = params.projectId
      ? this.projectManager?.get(params.projectId)
      : undefined;
    const workspaceRoot =
      params.workspaceRoot ?? activeProject?.rootPath ?? config.workspacePath;
    const defaultModel =
      params.modelOverride?.trim() ||
      activeProject?.defaultModel?.trim() ||
      config.defaultModel;
    const permissionMode: PermissionMode = params.permissionMode ?? config.permissionMode;
    const runId = crypto.randomUUID();
    const readFiles = new Map();

    const makeExecCtx = (): ToolExecutionContext => ({
      sessionId: params.sessionId,
      runId,
      workspaceRoot,
      permissionMode,
      desktopMode: "off",
      planMode: Boolean(params.planMode),
      workflowsEnabled: true,
      projectId: params.projectId ?? null,
      defaultModel,
      readFiles,
      emit: params.emit,
      signal: params.signal,
      depth: 0,
      runChildAgent: async (childParams) => {
        const res = await this.runIsolatedTask({
          name: childParams.agentName,
          instructions:
            childParams.instructions ??
            "You are a focused Aperture Science subagent. Accomplish the task concisely.",
          userPrompt: childParams.goal,
          tools: childParams.tools ?? [],
          modelOverride: childParams.modelOverride ?? defaultModel,
          temperature: childParams.temperature,
          signal: params.signal,
        });
        return res.text;
      },
    });

    return {
      sessionId: params.sessionId,
      projectId: params.projectId ?? null,
      workspaceRoot,
      defaultModel,
      emit: params.emit,
      signal: params.signal,
      runChildWorker: async (workerParams) => {
        const named =
          workerParams.agentName && workerParams.agentName !== "subagent"
            ? this.agentRegistry.get(workerParams.agentName)
            : undefined;
        const workerModel =
          workerParams.model?.trim() ||
          named?.model?.trim() ||
          config.fastModel?.trim() ||
          defaultModel;
        const workerTools = workerParams.tools ?? named?.tools ?? [];
        const workerToolCalls: ToolCallRecord[] = [];
        const workerSubagents: SubagentActivity[] = [];
        const workerAgent: AgentDefinition = {
          name: named?.name ?? workerParams.agentName ?? "subagent",
          displayName: workerParams.role,
          description: workerParams.goal,
          model: workerModel,
          temperature: workerParams.temperature ?? named?.temperature ?? 0.2,
          reasoningEffort: named?.reasoningEffort,
          tools: workerTools,
          instructions:
            workerParams.instructions ??
            named?.instructions ??
            `Eres un subagente especialista con rol "${workerParams.role}". Completa el objetivo asignado con precisión y devuelve un informe claro y verificado.`,
          isSystem: false,
          kind: "custom",
        };
        const workerRes = await this.executeLoop({
          sessionId: params.sessionId,
          runId,
          agent: workerAgent,
          activeProject,
          workspaceRoot: workerParams.workspaceRoot ?? workspaceRoot,
          modelId: workerModel,
          messages: [{ role: "user", content: workerParams.goal }],
          permissionMode,
          desktopMode: "off",
          planMode: Boolean(params.planMode),
          workflowsEnabled: false,
          reasoningEffort: workerAgent.reasoningEffort,
          emit: params.emit,
          signal: workerParams.signal,
          depth: 1,
          maxTurns: workerParams.maxSteps ?? MAX_CHILD_TURNS,
          subagentId: `wf-${workerParams.role.slice(0, 12)}`,
          toolCallsLog: workerToolCalls,
          subagentsLog: workerSubagents,
        });
        return {
          text: workerRes.text || "(Worker completado sin texto)",
          model: workerModel,
          inputTokens: workerRes.usage.inputTokens,
          outputTokens: workerRes.usage.outputTokens,
          toolCallsCount: workerToolCalls.length,
        };
      },
      callTool: async (toolName, toolArgs) => {
        if (toolName === "workflow_run") {
          return { output: "Recursive workflow_run is not permitted.", isError: true };
        }
        const execCtx = makeExecCtx();
        const def = this.toolCatalog.get(toolName);
        if (!def) {
          if (toolName.startsWith("mcp__")) {
            return this.toolCatalog.invokeMcpToolWithGuards(toolName, toolArgs, execCtx);
          }
          if (toolName.startsWith("forge_")) {
            return this.toolCatalog.invokeForgedToolWithGuards(toolName, toolArgs, execCtx);
          }
          return { output: `Unknown tool: ${toolName}`, isError: true };
        }
        return this.toolCatalog.invokeWithGuards(def, toolArgs, execCtx);
      },
    };
  }

  /**
   * Executes an isolated background ReAct task (e.g. Memory Consolidation) without creating
   * user-facing chat sessions or streaming to browser clients.
   */
  async runIsolatedTask(params: {
    name: string;
    instructions: string;
    userPrompt: string;
    tools: string[];
    modelOverride?: string;
    temperature?: number;
    maxTurns?: number;
    signal?: AbortSignal;
  }): Promise<{ text: string; toolCalls: ToolCallRecord[] }> {
    const config = this.configStore.get();
    const modelId =
      params.modelOverride?.trim() || config.fastModel?.trim() || config.defaultModel;
    const toolCallsLog: ToolCallRecord[] = [];
    const subagentsLog: SubagentActivity[] = [];
    const syntheticAgent: AgentDefinition = {
      name: params.name,
      displayName: params.name,
      description: "Isolated internal task",
      model: modelId,
      temperature: params.temperature ?? 0.2,
      tools: params.tools,
      instructions: params.instructions,
      isSystem: true,
      kind: "system_worker",
    };

    const result = await this.executeLoop({
      sessionId: `isolated-${crypto.randomUUID()}`,
      runId: crypto.randomUUID(),
      agent: syntheticAgent,
      modelId,
      messages: [{ role: "user", content: params.userPrompt }],
      permissionMode: "deny",
      desktopMode: "off",
      emit: () => {},
      signal: params.signal,
      depth: 1,
      maxTurns: params.maxTurns ?? 10,
      toolCallsLog,
      subagentsLog,
    });

    return {
      text: result.text.trim(),
      toolCalls: toolCallsLog,
    };
  }

  private async executeLoop(params: {
    sessionId: string;
    runId: string;
    agent: AgentDefinition;
    preloadedSkill?: SkillDefinition;
    activeProject?: ProjectDefinition;
    workspaceRoot?: string;
    turnAnchorMessageId?: string;
    modelId: string;
    messages: CoreMessage[];
    permissionMode: PermissionMode;
    desktopMode: DesktopMode;
    planMode?: boolean;
    workflowsEnabled?: boolean;
    supportsInteractiveQuestions?: boolean;
    reasoningEffort?: ReasoningEffort;
    emit: (event: ServerWsMessage) => void;
    signal?: AbortSignal;
    depth: number;
    maxTurns: number;
    subagentId?: string;
    toolCallsLog: ToolCallRecord[];
    subagentsLog: SubagentActivity[];
    blocksLog?: ChatMessageBlock[];
  }): Promise<{ text: string; reasoning: string; usage: { inputTokens: number; outputTokens: number } }> {
    const config = this.configStore.get();
    const effectiveWorkspaceRoot = params.workspaceRoot ?? config.workspacePath;
    const projectInstructions =
      params.activeProject && this.projectManager
        ? this.projectManager.readLocalInstructions(params.activeProject)
        : null;
    const resolved = this.modelResolver.resolve(params.modelId);
    const { user: userProfile } = this.vault.getCorePromptFiles();
    const isChild = params.depth > 0;

    const connectedMcpServers =
      !isChild && this.mcpManager
        ? this.mcpManager.listStatuses().filter((s) => s.status === "connected" && s.toolCount > 0)
        : [];

    const approvedForgedTools =
      !isChild || params.agent.name === "glados"
        ? this.toolCatalog.listApprovedForgedTools(effectiveWorkspaceRoot)
        : [];

    const sessionArtifacts = !isChild ? this.database.listArtifacts(params.sessionId) : [];
    const activePlan = !isChild ? (this.database.getLatestSessionPlan(params.sessionId) ?? null) : null;
    let currentPlanMode = Boolean(params.planMode);

    // Phase 16: Resolve full open agentic standards (cascade + modular rules + project skills/agents)
    const resolvedStandards = this.standardsService?.resolve(effectiveWorkspaceRoot);
    const readFiles = this.getSessionReadMap(params.sessionId);
    const referencedPaths: string[] = [...readFiles.keys()];
    for (const msg of params.messages.slice(-6)) {
      if (typeof msg.content === "string") {
        for (const m of msg.content.matchAll(/(?:^|[\s(`'"@])([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})\b/g)) {
          if (m[1]) referencedPaths.push(m[1]);
        }
      }
    }
    const standardsInstructionsBlock =
      resolvedStandards && this.standardsService
        ? this.standardsService.buildInstructionsPromptBlock(
            resolvedStandards,
            referencedPaths,
            config.activeOutputStyle
          )
        : null;

    // Merge global + project-scoped custom agents & skills (project overrides on name collision)
    const mergedCustomAgents = isChild
      ? []
      : [
          ...new Map(
            [
              ...this.agentRegistry.listCustomAgents(),
              ...(resolvedStandards?.agents ?? []),
            ].map((a) => [a.name, a])
          ).values(),
        ];

    const mergedSkills = isChild
      ? []
      : [
          ...new Map(
            [
              ...(this.skillsRegistry ? this.skillsRegistry.listEnabledSummaries() : []),
              ...(resolvedStandards?.snapshot.skills ?? []),
            ].map((s) => [s.name, s])
          ).values(),
        ];

    const autoMemoryBlock = !isChild ? this.autoMemory?.getMemoryIndexPromptBlock() ?? null : null;

    const systemPrompt = buildSystemPrompt({
      agent: params.agent,
      userProfile,
      customAgents: mergedCustomAgents,
      enabledSkills: mergedSkills,
      connectedMcpServers,
      approvedForgedTools,
      preloadedSkill: isChild ? undefined : params.preloadedSkill,
      activeProject: params.activeProject,
      projectInstructions,
      standardsInstructionsBlock,
      autoMemoryBlock,
      sessionArtifacts,
      activePlan,
      planMode: currentPlanMode,
      workflowsEnabled: Boolean(params.workflowsEnabled),
      workspaceRoot: effectiveWorkspaceRoot,
      vaultRoot: this.vault.getRoot(),
      permissionMode: params.permissionMode,
      desktopMode: params.desktopMode,
      isChild,
    });

    const allowedTools = this.toolCatalog
      .getAllowed(params.agent.tools)
      .filter((def) => {
        if (def.descriptor.category === "workflows") {
          return !isChild && Boolean(params.workflowsEnabled);
        }
        if (def.descriptor.category !== "desktop") return true;
        if (params.desktopMode === "off") return false;
        if (params.desktopMode === "observe") return def.descriptor.readOnly;
        return true;
      });
    const aiTools: ToolSet = {};
    for (const def of allowedTools) {
      aiTools[def.descriptor.name] = tool({
        description: def.descriptor.description,
        parameters: def.parameters,
      });
    }

    // Attach dynamic tools from all connected MCP servers
    if (this.mcpManager && (!isChild || params.agent.name === "glados")) {
      for (const mcpTool of this.mcpManager.listConnectedTools()) {
        aiTools[mcpTool.fullName] = tool({
          description: `[MCP:${mcpTool.serverName}] ${mcpTool.description}`,
          parameters: jsonSchema(mcpTool.inputSchema),
        });
      }
    }

    // Phase 25: Hot-reload all approved forged tools into the active ReAct toolset
    for (const forgedTool of approvedForgedTools) {
      aiTools[forgedTool.fullName] = tool({
        description: `[Forge:${forgedTool.scope}] ${forgedTool.description}`,
        parameters: jsonSchema(forgedTool.parametersSchema),
      });
    }

    const messages: CoreMessage[] = [...params.messages];
    const readArtifactVersions = this.getSessionReadArtifactsMap(params.sessionId);
    const readPlanVersions = this.getSessionReadPlansMap(params.sessionId);
    let finalText = "";
    let finalReasoning = "";
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    const runChildAgent: ToolExecutionContext["runChildAgent"] = async (childParams) => {
      const subagentId = crypto.randomUUID().slice(0, 8);
      const isNamedAgent = childParams.agentName !== "subagent";
      const childModelId =
        childParams.modelOverride?.trim() ||
        (isNamedAgent ? params.modelId : config.fastModel?.trim() || params.modelId) ||
        config.defaultModel;

      const activity: SubagentActivity = {
        subagentId,
        agentName: childParams.agentName,
        goal: childParams.goal,
        model: childModelId,
        status: "running",
      };
      params.subagentsLog.push(activity);
      params.blocksLog?.push({ kind: "subagent", subagentId });

      params.emit({
        type: "chat.subagent_start",
        sessionId: params.sessionId,
        runId: params.runId,
        subagentId,
        agentName: childParams.agentName,
        goal: childParams.goal,
        model: childModelId,
      });

      try {
        const childAgentDef: AgentDefinition = {
          name: childParams.agentName,
          displayName: childParams.agentName,
          description: childParams.goal,
          model: childModelId,
          temperature: childParams.temperature ?? 0.2,
          tools: childParams.tools ?? [],
          instructions:
            childParams.instructions ??
            "You are a focused Aperture Science subagent. Accomplish the task and return a concise summary.",
          isSystem: false,
          kind: "custom",
        };

        const childResult = await this.executeLoop({
          sessionId: params.sessionId,
          runId: params.runId,
          agent: childAgentDef,
          activeProject: params.activeProject,
          workspaceRoot: effectiveWorkspaceRoot,
          turnAnchorMessageId: params.turnAnchorMessageId,
          modelId: childModelId,
          messages: [{ role: "user", content: childParams.goal }],
          permissionMode: params.permissionMode,
          desktopMode: params.desktopMode,
          planMode: currentPlanMode,
          emit: params.emit,
          signal: params.signal,
          depth: params.depth + 1,
          maxTurns: MAX_CHILD_TURNS,
          subagentId,
          toolCallsLog: params.toolCallsLog,
          subagentsLog: params.subagentsLog,
        });

        totalInputTokens += childResult.usage.inputTokens;
        totalOutputTokens += childResult.usage.outputTokens;

        activity.status = "completed";
        activity.summary = childResult.text.slice(0, 600);
        params.emit({
          type: "chat.subagent_end",
          sessionId: params.sessionId,
          runId: params.runId,
          subagentId,
          summary: activity.summary,
          isError: false,
        });

        return childResult.text || "(Subagent completed with empty output)";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        activity.status = "error";
        activity.isError = true;
        activity.summary = message;
        params.emit({
          type: "chat.subagent_end",
          sessionId: params.sessionId,
          runId: params.runId,
          subagentId,
          summary: message,
          isError: true,
        });
        throw error;
      }
    };

    for (let turn = 0; turn < params.maxTurns; turn++) {
      if (params.signal?.aborted) {
        throw new Error("Execution aborted by user.");
      }

      if (!isChild) {
        params.emit({
          type: "chat.status",
          sessionId: params.sessionId,
          runId: params.runId,
          phase: "thinking",
          label: turn === 0 ? "Pensando respuesta…" : "Analizando resultados de herramientas…",
        });
      }

      const compacted = microcompactMessages(messages, (toolCallId, toolName, content) => {
        const saved = this.toolResultStore.saveToDisk(
          params.sessionId,
          `pruned-${toolCallId}`,
          content,
          toolName
        );
        return saved.filePath;
      });
      const providerId = params.modelId.includes("/")
        ? params.modelId.slice(0, params.modelId.indexOf("/"))
        : "unknown";
      const shielded = this.privacyShield
        ? this.privacyShield.sanitizeForCloudTurn({
            providerId,
            modelId: params.modelId,
            systemPrompt,
            messages: compacted,
          })
        : { systemPrompt, messages: compacted, totalRedactions: 0, categories: {} };
      const modelSpec = this.modelCatalog?.getSpec(params.modelId);
      const effectiveEffort = resolveSupportedEffort(
        params.reasoningEffort,
        modelSpec?.reasoningLevels ?? []
      );
      const { providerOptions, omitTemperature } = buildReasoningProviderOptions(
        resolved.providerId,
        resolved.modelName,
        effectiveEffort
      );
      const stream = streamText({
        model: resolved.languageModel,
        system: shielded.systemPrompt,
        messages: shielded.messages,
        tools: Object.keys(aiTools).length > 0 ? aiTools : undefined,
        ...(omitTemperature ? {} : { temperature: params.agent.temperature ?? 0.3 }),
        ...(providerOptions
          ? { providerOptions: providerOptions as Parameters<typeof streamText>[0]["providerOptions"] }
          : {}),
        abortSignal: params.signal,
      });

      let stepText = "";
      let stepReasoning = "";
      let generatingToolName = "";
      let generatingToolBytes = 0;
      let lastGenStatusAt = 0;

      for await (const part of stream.fullStream) {
        if (part.type === "reasoning") {
          stepReasoning += part.textDelta;
          if (!isChild) {
            params.emit({
              type: "chat.reasoning",
              sessionId: params.sessionId,
              runId: params.runId,
              text: part.textDelta,
              subagentId: params.subagentId,
            });
          }
        } else if (part.type === "text-delta") {
          stepText += part.textDelta;
          if (!isChild) {
            params.emit({
              type: "chat.delta",
              sessionId: params.sessionId,
              runId: params.runId,
              text: part.textDelta,
              subagentId: params.subagentId,
            });
          }
        } else if (part.type === "tool-call-delta") {
          generatingToolName = part.toolName || generatingToolName || "herramienta";
          generatingToolBytes += Buffer.byteLength(part.argsTextDelta ?? "", "utf8");
          const now = Date.now();
          if (!isChild && now - lastGenStatusAt >= 200) {
            lastGenStatusAt = now;
            const kb = (generatingToolBytes / 1024).toFixed(1);
            const friendly =
              generatingToolName === "artifact_create" || generatingToolName === "artifact_update"
                ? `Generando Live Canvas (${kb} KB)…`
                : `Preparando ${generatingToolName} (${kb} KB)…`;
            params.emit({
              type: "chat.status",
              sessionId: params.sessionId,
              runId: params.runId,
              phase: "generating_tool",
              label: friendly,
              toolName: generatingToolName,
              bytes: generatingToolBytes,
            });
          }
        } else if (part.type === "error") {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }

      const [toolCalls, usage] = await Promise.all([stream.toolCalls, stream.usage]);
      totalInputTokens += Number.isFinite(usage.promptTokens) ? usage.promptTokens : 0;
      totalOutputTokens += Number.isFinite(usage.completionTokens) ? usage.completionTokens : 0;

      if (stepReasoning.trim()) {
        finalReasoning = finalReasoning
          ? `${finalReasoning}\n\n${stepReasoning.trim()}`
          : stepReasoning.trim();
        if (!isChild && params.blocksLog) {
          params.blocksLog.push({ kind: "reasoning", text: stepReasoning.trim() });
        }
      }

      if (stepText.trim()) {
        finalText = finalText ? `${finalText}\n\n${stepText}` : stepText;
        if (!isChild && params.blocksLog) {
          params.blocksLog.push({ kind: "text", text: stepText.trim() });
        }
      }

      if (!toolCalls || toolCalls.length === 0) {
        break;
      }

      messages.push({
        role: "assistant",
        content: [
          ...(stepText ? [{ type: "text" as const, text: stepText }] : []),
          ...toolCalls.map((tc) => ({
            type: "tool-call" as const,
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            args: tc.args,
          })),
        ],
      });

      const pendingImages: PendingImageAttachment[] = [];

      const execCtx: ToolExecutionContext = {
        sessionId: params.sessionId,
        runId: params.runId,
        workspaceRoot: effectiveWorkspaceRoot,
        permissionMode: params.permissionMode,
        desktopMode: params.desktopMode,
        planMode: currentPlanMode,
        workflowsEnabled: Boolean(params.workflowsEnabled),
        supportsInteractiveQuestions:
          !isChild && params.supportsInteractiveQuestions !== false,
        projectId: params.activeProject?.id ?? null,
        defaultModel: params.modelId,
        setPlanMode: (enabled: boolean, reason?: string) => {
          currentPlanMode = enabled;
          this.database.updateSession(params.sessionId, { planMode: enabled });
          params.emit({
            type: "chat.plan_mode",
            sessionId: params.sessionId,
            enabled,
            reason,
          });
        },
        readFiles,
        readArtifactVersions,
        readPlanVersions,
        pendingImages,
        recordFileCheckpoint:
          this.checkpointManager && params.turnAnchorMessageId
            ? (cp) => {
                this.checkpointManager!.recordMutation({
                  sessionId: params.sessionId,
                  messageId: params.turnAnchorMessageId!,
                  toolName: cp.toolName,
                  filePath: cp.filePath,
                  existedBefore: cp.existedBefore,
                  beforeContent: cp.beforeContent,
                  afterContent: cp.afterContent,
                });
              }
            : undefined,
        emit: params.emit,
        signal: params.signal,
        depth: params.depth,
        subagentId: params.subagentId,
        runChildAgent,
        runChildWorker: async (workerParams) => {
          const named =
            workerParams.agentName && workerParams.agentName !== "subagent"
              ? this.agentRegistry.get(workerParams.agentName)
              : undefined;
          const workerModel =
            workerParams.model?.trim() ||
            named?.model?.trim() ||
            config.fastModel?.trim() ||
            params.modelId ||
            config.defaultModel;
          const workerTools = workerParams.tools ?? named?.tools ?? [];
          const workerToolCalls: ToolCallRecord[] = [];
          const workerSubagents: SubagentActivity[] = [];
          const workerAgent: AgentDefinition = {
            name: named?.name ?? workerParams.agentName ?? "subagent",
            displayName: workerParams.role,
            description: workerParams.goal,
            model: workerModel,
            temperature: workerParams.temperature ?? named?.temperature ?? 0.2,
            reasoningEffort: named?.reasoningEffort,
            tools: workerTools,
            instructions:
              workerParams.instructions ??
              named?.instructions ??
              `Eres un subagente especialista con rol "${workerParams.role}". Completa el objetivo asignado con precisión y devuelve un informe claro y verificado.`,
            isSystem: false,
            kind: "custom",
          };

          const workerRes = await this.executeLoop({
            sessionId: params.sessionId,
            runId: params.runId,
            agent: workerAgent,
            activeProject: params.activeProject,
            workspaceRoot: workerParams.workspaceRoot ?? effectiveWorkspaceRoot,
            turnAnchorMessageId: params.turnAnchorMessageId,
            modelId: workerModel,
            messages: [{ role: "user", content: workerParams.goal }],
            permissionMode: params.permissionMode,
            desktopMode: params.desktopMode,
            planMode: currentPlanMode,
            workflowsEnabled: false,
            reasoningEffort: workerAgent.reasoningEffort,
            emit: params.emit,
            signal: workerParams.signal,
            depth: params.depth + 1,
            maxTurns: workerParams.maxSteps ?? MAX_CHILD_TURNS,
            subagentId: `wf-${workerParams.role.slice(0, 12)}`,
            toolCallsLog: workerToolCalls,
            subagentsLog: workerSubagents,
          });

          totalInputTokens += workerRes.usage.inputTokens;
          totalOutputTokens += workerRes.usage.outputTokens;

          return {
            text: workerRes.text || "(Worker completado sin texto)",
            model: workerModel,
            inputTokens: workerRes.usage.inputTokens,
            outputTokens: workerRes.usage.outputTokens,
            toolCallsCount: workerToolCalls.length,
          };
        },
      };

      // Execute consecutive pure read-only non-desktop calls in parallel, while preserving
      // strict sequential order whenever mutating or desktop_* calls appear in the batch.
      // (Prevents e.g. [desktop_type_into, desktop_wait, desktop_screenshot] from running screenshot before typing!)
      const hasOrderSensitiveTool = toolCalls.some((tc) => {
        const def = this.toolCatalog.get(tc.toolName);
        if (!def) {
          if (tc.toolName.startsWith("forge_")) {
            const forged = this.toolCatalog.findForgedTool(tc.toolName, effectiveWorkspaceRoot);
            return !forged?.readOnly;
          }
          const mcpTool = this.mcpManager?.findTool(tc.toolName);
          return !mcpTool?.readOnlyHint;
        }
        return !def.descriptor.readOnly || def.descriptor.category === "desktop";
      });

      const executeSingle = async (tc: (typeof toolCalls)[number]) => {
        const startedAt = Date.now();
        if (!isChild && params.blocksLog) {
          params.blocksLog.push({ kind: "tool", toolCallId: tc.toolCallId });
        }
        if (!isChild) {
          params.emit({
            type: "chat.status",
            sessionId: params.sessionId,
            runId: params.runId,
            phase: "running_tool",
            label: `Ejecutando ${tc.toolName}…`,
            toolName: tc.toolName,
          });
        }
        params.emit({
          type: "chat.tool_start",
          sessionId: params.sessionId,
          runId: params.runId,
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          args: tc.args,
          subagentId: params.subagentId,
        });

        const def = this.toolCatalog.get(tc.toolName);
        let outcome: { output: string; isError: boolean };
        if (def) {
          outcome = await this.toolCatalog.invokeWithGuards(def, tc.args, execCtx);
        } else if (tc.toolName.startsWith("mcp__") && this.mcpManager) {
          outcome = await this.toolCatalog.invokeMcpToolWithGuards(tc.toolName, tc.args, execCtx);
        } else if (tc.toolName.startsWith("forge_")) {
          outcome = await this.toolCatalog.invokeForgedToolWithGuards(tc.toolName, tc.args, execCtx);
        } else {
          outcome = { output: `Unknown tool: ${tc.toolName}`, isError: true };
        }

        const activeWindow = this.sessionCompactor?.getModelContextWindow(params.modelId);
        const safeOutput = this.toolResultStore.maybeOffload(
          params.sessionId,
          tc.toolCallId,
          outcome.output,
          { toolName: tc.toolName, contextWindow: activeWindow }
        );
        const durationMs = Date.now() - startedAt;

        const record: ToolCallRecord = {
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          args: tc.args,
          result: safeOutput.slice(0, 4000),
          isError: outcome.isError,
          durationMs,
          subagentId: params.subagentId,
        };
        params.toolCallsLog.push(record);

        params.emit({
          type: "chat.tool_result",
          sessionId: params.sessionId,
          runId: params.runId,
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          result: safeOutput.slice(0, 4000),
          isError: outcome.isError,
          durationMs,
          subagentId: params.subagentId,
        });

        return {
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          output: safeOutput,
          isError: outcome.isError,
        };
      };

      const executedResults: Array<Awaited<ReturnType<typeof executeSingle>>> = [];
      if (hasOrderSensitiveTool) {
        for (const tc of toolCalls) {
          executedResults.push(await executeSingle(tc));
        }
      } else {
        executedResults.push(...(await Promise.all(toolCalls.map((tc) => executeSingle(tc)))));
      }

      const resultById = new Map(executedResults.map((r) => [r.toolCallId, r]));

      messages.push({
        role: "tool",
        content: toolCalls.map((tc) => {
          const r = resultById.get(tc.toolCallId)!;
          return {
            type: "tool-result" as const,
            toolCallId: r.toolCallId,
            toolName: r.toolName,
            result: r.output,
            isError: r.isError,
          };
        }),
      });

      // Inject captured screenshots as real multimodal image attachments for the next ReAct turn
      if (pendingImages.length > 0) {
        // Prune older injected screenshot messages so we never bloat context with stale PNGs
        for (let idx = messages.length - 1; idx >= 0; idx--) {
          const m = messages[idx];
          if (
            m &&
            m.role === "user" &&
            Array.isArray(m.content) &&
            m.content.some((p) => p.type === "image")
          ) {
            messages[idx] = {
              role: "user",
              content: "[Previous desktop screenshot cleared to save vision tokens]",
            };
          }
        }

        const imageParts: Array<
          | { type: "text"; text: string }
          | { type: "image"; image: Buffer; mimeType: string }
        > = [
          {
            type: "text",
            text: `Visual observation from desktop_screenshot (${pendingImages.map((i) => i.label).join(", ")}). Inspect the image carefully to verify what is actually on screen.`,
          },
        ];

        for (const img of pendingImages.slice(-2)) {
          try {
            if (fs.existsSync(img.path)) {
              imageParts.push({
                type: "image",
                image: fs.readFileSync(img.path),
                mimeType: img.mimeType,
              });
            }
          } catch {
            // ignore unreadable temp screenshot
          }
        }

        if (imageParts.length > 1) {
          messages.push({
            role: "user",
            content: imageParts,
          });
        }
      }
    }

    return {
      text: finalText,
      reasoning: finalReasoning.trim(),
      usage: {
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
      },
    };
  }
}

