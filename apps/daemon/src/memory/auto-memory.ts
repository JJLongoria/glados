import crypto from "node:crypto";
import { generateText } from "ai";
import type {
  AutoMemoryStatus,
  MemoryProposal,
  MemoryProposalCategory,
  MemoryProposalKind,
  MemoryProposalStatus,
} from "@glados/shared";
import type { GladosDatabase } from "../db/database.js";
import type { VaultService } from "./vault.js";
import type { ConfigStore } from "../config/store.js";
import type { ModelResolver } from "../models/resolver.js";
import type { AgentRegistry } from "../agents/loader.js";
import { slugifySkillName, type SkillsRegistry } from "../skills/loader.js";
import type { OmniDocService } from "../docs/omnidoc.js";

export const MEMORY_INDEX_PATH = "_memory/MEMORY.md";
const MAX_MEMORY_INDEX_PROMPT_CHARS = 6_000;

const CATEGORY_SECTION_HEADING: Record<MemoryProposalCategory, string> = {
  preference: "## Preferencias y Estilo",
  decision: "## Decisiones Técnicas",
  correction: "## Correcciones Recurrentes",
  context: "## Contexto Estable",
  procedure: "## Procedimientos y Aprendizajes",
};

const CATEGORY_SUBFOLDER: Record<MemoryProposalCategory, string> = {
  preference: "_memory/preferences",
  decision: "_memory/decisions",
  correction: "_memory/lessons",
  context: "_memory/context",
  procedure: "_memory/procedures",
};

const DEFAULT_MEMORY_INDEX_TEMPLATE = [
  "---",
  'title: "Auto-Memory Index"',
  "tags: [auto-memory, index]",
  "---",
  "",
  "# Auto-Memory de GLaDOS (`_memory/MEMORY.md`)",
  "",
  "> Índice compacto vivo integrado en tu Vault Obsidian. Se inyecta automáticamente al inicio de cada sesión y enlaza a notas atómicas mediante `[[wikilinks]]`.",
  "",
  "## Preferencias y Estilo",
  "",
  "## Decisiones Técnicas",
  "",
  "## Correcciones Recurrentes",
  "",
  "## Contexto Estable",
  "",
  "## Procedimientos y Aprendizajes",
  "",
].join("\n");

// Zero-token heuristic signal detector for durable preferences/corrections/decisions
const MEMORY_SIGNAL_PATTERNS: Array<{ category: MemoryProposalCategory; regex: RegExp }> = [
  {
    category: "correction",
    regex:
      /\b(no hagas|no vuelvas a|nunca uses|deja de|corrige esto|recuerda no|acu[eé]rdate de no|en lugar de eso usa|never use|stop doing|don't ever)\b/i,
  },
  {
    category: "preference",
    regex:
      /\b(prefiero que|siempre usa|siempre responde|me gusta m[aá]s que|a partir de ahora|recuerda que|acu[eé]rdate de que|ten en cuenta siempre|remember that|from now on|i prefer)\b/i,
  },
  {
    category: "decision",
    regex:
      /\b(hemos decidido|decisi[oó]n de arquitectura|la estrategia es|usaremos siempre|est[aá]ndar del proyecto|our stack is|mi stack es)\b/i,
  },
];

export function detectDurableMemorySignal(
  userText: string
): { matched: boolean; category: MemoryProposalCategory } {
  const clean = userText.trim();
  if (clean.length < 18 || clean.startsWith("/")) {
    return { matched: false, category: "context" };
  }
  for (const p of MEMORY_SIGNAL_PATTERNS) {
    if (p.regex.test(clean)) {
      return { matched: true, category: p.category };
    }
  }
  return { matched: false, category: "context" };
}

function slugifyNoteName(raw: string): string {
  const slug = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || `nota-${Date.now().toString().slice(-5)}`;
}

/**
 * Pure function that upserts a compact `[[wikilink]]` bullet line into `_memory/MEMORY.md`
 * under the section matching `category`, deduplicating by target note path.
 */
export function upsertMemoryIndexEntry(
  existingIndex: string,
  params: {
    category: MemoryProposalCategory;
    notePath: string;
    title: string;
    summary: string;
  }
): string {
  const base = existingIndex.trim() ? existingIndex : DEFAULT_MEMORY_INDEX_TEMPLATE;
  const heading = CATEGORY_SECTION_HEADING[params.category] ?? CATEGORY_SECTION_HEADING.context;
  const linkTarget = params.notePath.replace(/\\/g, "/").replace(/\.md$/i, "");
  const cleanSummary = params.summary.replace(/\r?\n/g, " ").trim().slice(0, 220);
  const bullet = `- [[${linkTarget}|${params.title.trim()}]] — ${cleanSummary}`;

  const lines = base.replace(/\r\n/g, "\n").split("\n");
  // Remove any previous entry pointing to the same wikilink target
  const linkToken = `[[${linkTarget}`;
  const filtered = lines.filter((l) => !l.includes(linkToken));

  const headingIdx = filtered.findIndex((l) => l.trim().toLowerCase() === heading.toLowerCase());
  if (headingIdx === -1) {
    return `${filtered.join("\n").trimEnd()}\n\n${heading}\n${bullet}\n`;
  }

  // Insert right after the heading (and any immediate blank line / existing bullets in this section)
  let insertAt = headingIdx + 1;
  while (
    insertAt < filtered.length &&
    !filtered[insertAt]!.trim().startsWith("## ")
  ) {
    insertAt += 1;
  }
  // Walk back over trailing empty lines before next section so bullet stays tidy inside section
  while (insertAt > headingIdx + 1 && filtered[insertAt - 1]!.trim() === "") {
    insertAt -= 1;
  }
  filtered.splice(insertAt, 0, bullet);
  return `${filtered.join("\n").trimEnd()}\n`;
}

export interface ProposeMemoryInput {
  title: string;
  summary: string;
  content: string;
  category?: MemoryProposalCategory;
  targetPath?: string;
  tags?: string[];
  sourceSessionId?: string | null;
  sourceRef?: string | null;
  confidence?: number;
  forcePending?: boolean;
}

export interface ProposeSkillInput {
  name: string;
  description: string;
  instructions: string;
  tags?: string[];
  sourceSessionId?: string | null;
  sourceRef?: string | null;
  confidence?: number;
  forcePending?: boolean;
}

export interface DistillSkillOptions {
  sessionId?: string;
  topic?: string;
  source?: string;
  workspaceRoot?: string;
  forcePending?: boolean;
  signal?: AbortSignal;
}

/**
 * Auto-Memory & Procedural `/learn` Service (Phase 28).
 * Lives directly inside the Obsidian Vault (`_memory/MEMORY.md` + atomic linked notes)
 * and enforces Hermes-style `write_approval` pending review before mutating Vault/Skills
 * unless the user opts into auto-approval in Settings.
 */
export class AutoMemoryService {
  constructor(
    private readonly database: GladosDatabase,
    private readonly vault: VaultService,
    private readonly configStore: ConfigStore,
    private readonly deps: {
      skillsRegistry?: SkillsRegistry;
      omniDoc?: OmniDocService;
      modelResolver?: ModelResolver;
      agentRegistry?: AgentRegistry;
    } = {}
  ) {}

  ensureMemoryIndex(): string {
    const existing = this.vault.readNote(MEMORY_INDEX_PATH);
    if (existing) return existing.content;
    try {
      this.vault.createFolder("_memory");
    } catch {
      // already exists
    }
    const created = this.vault.writeNote(MEMORY_INDEX_PATH, DEFAULT_MEMORY_INDEX_TEMPLATE);
    return created.content;
  }

  getStatus(): AutoMemoryStatus {
    const cfg = this.configStore.get();
    const indexNote = this.vault.readNote(MEMORY_INDEX_PATH);
    const counts = this.database.countMemoryProposalsByStatus();
    const entryCount = indexNote
      ? (indexNote.content.match(/^- \[\[/gm) ?? []).length
      : 0;
    return {
      enabled: cfg.autoMemoryEnabled,
      autoApprove: cfg.autoMemoryAutoApprove,
      memoryIndexPath: MEMORY_INDEX_PATH,
      memoryIndexExists: Boolean(indexNote),
      memoryIndexEntries: entryCount,
      pendingCount: counts.pending,
      approvedCount: counts.approved,
      rejectedCount: counts.rejected,
    };
  }

  /**
   * Returns a compact prompt block containing `_memory/MEMORY.md` so GLaDOS always
   * remembers durable preferences, corrections, and technical decisions on every turn.
   */
  getMemoryIndexPromptBlock(): string | null {
    const cfg = this.configStore.get();
    if (!cfg.autoMemoryEnabled) return null;
    const note = this.vault.readNote(MEMORY_INDEX_PATH);
    if (!note) return null;
    const entries = note.content.match(/^- \[\[/gm) ?? [];
    if (entries.length === 0) return null;
    const clipped = note.content.trim().slice(0, MAX_MEMORY_INDEX_PROMPT_CHARS);
    return [
      `## Auto-Memory Activa (\`${MEMORY_INDEX_PATH}\` — ${entries.length} recuerdos indexados)`,
      "Usa este índice para respetar preferencias, correcciones y decisiones previas sin tener que adivinar; si necesitas el detalle completo de una entrada, lee su nota con `vault_read`.",
      "",
      clipped,
    ].join("\n");
  }

  listProposals(filter?: {
    status?: MemoryProposalStatus | "all";
    kind?: MemoryProposalKind;
    limit?: number;
  }): MemoryProposal[] {
    return this.database.listMemoryProposals(filter);
  }

  getProposal(id: string): MemoryProposal | undefined {
    return this.database.getMemoryProposal(id);
  }

  deleteProposal(id: string): boolean {
    return this.database.deleteMemoryProposal(id);
  }

  proposeMemory(input: ProposeMemoryInput): {
    proposal: MemoryProposal;
    autoApproved: boolean;
  } {
    const category: MemoryProposalCategory = input.category ?? "context";
    const title = input.title.trim();
    const summary = input.summary.trim() || title;
    const defaultFolder = CATEGORY_SUBFOLDER[category] ?? "_memory/context";
    const targetPath = (
      input.targetPath?.trim() || `${defaultFolder}/${slugifyNoteName(title)}.md`
    )
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    const finalTarget = targetPath.endsWith(".md") ? targetPath : `${targetPath}.md`;

    const proposal: MemoryProposal = {
      id: `mem-${crypto.randomUUID().slice(0, 10)}`,
      kind: "memory",
      category,
      title,
      summary,
      targetPath: finalTarget,
      content: input.content.trim(),
      tags: [...new Set(["auto-memory", category, ...(input.tags ?? [])])],
      sourceSessionId: input.sourceSessionId ?? null,
      sourceRef: input.sourceRef ?? null,
      confidence: Math.max(0, Math.min(1, input.confidence ?? 0.85)),
      status: "pending",
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };

    this.database.saveMemoryProposal(proposal);

    const cfg = this.configStore.get();
    if (cfg.autoMemoryAutoApprove && !input.forcePending) {
      const approved = this.approveProposal(proposal.id);
      return { proposal: approved.proposal, autoApproved: true };
    }
    return { proposal, autoApproved: false };
  }

  proposeSkill(input: ProposeSkillInput): {
    proposal: MemoryProposal;
    autoApproved: boolean;
  } {
    const slug = slugifySkillName(input.name);
    const proposal: MemoryProposal = {
      id: `skl-${crypto.randomUUID().slice(0, 10)}`,
      kind: "skill",
      category: "procedure",
      title: slug,
      summary: input.description.trim(),
      targetPath: slug,
      content: input.instructions.trim(),
      tags: [...new Set(["learned", ...(input.tags ?? [])])],
      sourceSessionId: input.sourceSessionId ?? null,
      sourceRef: input.sourceRef ?? null,
      confidence: Math.max(0, Math.min(1, input.confidence ?? 0.85)),
      status: "pending",
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };

    this.database.saveMemoryProposal(proposal);

    const cfg = this.configStore.get();
    if (cfg.autoMemoryAutoApprove && !input.forcePending) {
      const approved = this.approveProposal(proposal.id);
      return { proposal: approved.proposal, autoApproved: true };
    }
    return { proposal, autoApproved: false };
  }

  approveProposal(
    id: string,
    edits?: {
      title?: string;
      summary?: string;
      targetPath?: string;
      content?: string;
      tags?: string[];
      category?: MemoryProposalCategory;
    }
  ): { proposal: MemoryProposal; appliedTarget: string } {
    const existing = this.database.getMemoryProposal(id);
    if (!existing) {
      throw new Error(`Propuesta de memoria/skill no encontrada: ${id}`);
    }

    const updated: MemoryProposal = {
      ...existing,
      title: edits?.title?.trim() || existing.title,
      summary: edits?.summary?.trim() || existing.summary,
      targetPath: edits?.targetPath?.trim() || existing.targetPath,
      content: edits?.content?.trim() || existing.content,
      tags: edits?.tags ? [...new Set(edits.tags.filter(Boolean))] : existing.tags,
      category: edits?.category ?? existing.category,
      status: "approved",
      resolvedAt: new Date().toISOString(),
    };

    let appliedTarget = updated.targetPath;

    if (updated.kind === "skill") {
      if (!this.deps.skillsRegistry) {
        throw new Error("SkillsRegistry not initialized.");
      }
      const slug = slugifySkillName(updated.targetPath || updated.title);
      const savedSkill = this.deps.skillsRegistry.save({
        name: slug,
        description: updated.summary,
        tags: updated.tags,
        enabled: true,
        instructions: updated.content,
      });
      updated.targetPath = savedSkill.name;
      appliedTarget = savedSkill.filePath;
    } else {
      const rel = updated.targetPath.replace(/\\/g, "/").replace(/^\/+/, "");
      const finalPath = rel.endsWith(".md") ? rel : `${rel}.md`;
      const slash = finalPath.lastIndexOf("/");
      if (slash > 0) {
        try {
          this.vault.createFolder(finalPath.slice(0, slash));
        } catch {
          // folder already exists
        }
      }

      const hasFrontmatter = /^---\r?\n/.test(updated.content);
      const fullMarkdown = hasFrontmatter
        ? updated.content
        : [
            "---",
            `title: "${updated.title.replace(/"/g, '\\"')}"`,
            `category: ${updated.category}`,
            `tags: [${updated.tags.join(", ")}]`,
            `updated_at: "${new Date().toISOString()}"`,
            "---",
            "",
            `# ${updated.title}`,
            "",
            updated.content,
            "",
            `> Enlazado desde [[_memory/MEMORY|Auto-Memory Index]]`,
            "",
          ].join("\n");

      const written = this.vault.writeNote(finalPath, fullMarkdown);
      updated.targetPath = written.path;
      appliedTarget = written.path;

      // Update live _memory/MEMORY.md index with [[wikilink]]
      const currentIdx = this.ensureMemoryIndex();
      const nextIdx = upsertMemoryIndexEntry(currentIdx, {
        category: updated.category,
        notePath: written.path,
        title: updated.title,
        summary: updated.summary,
      });
      this.vault.writeNote(MEMORY_INDEX_PATH, nextIdx);
    }

    this.database.saveMemoryProposal(updated);
    return { proposal: updated, appliedTarget };
  }

  rejectProposal(id: string): MemoryProposal {
    const existing = this.database.getMemoryProposal(id);
    if (!existing) {
      throw new Error(`Propuesta no encontrada: ${id}`);
    }
    const rejected: MemoryProposal = {
      ...existing,
      status: "rejected",
      resolvedAt: new Date().toISOString(),
    };
    this.database.saveMemoryProposal(rejected);
    return rejected;
  }

  private resolveSystemMemoryModel(): ReturnType<ModelResolver["resolve"]> | null {
    if (!this.deps.modelResolver) return null;
    try {
      const worker = this.deps.agentRegistry
        ?.listSystemWorkers()
        .find((a) => a.name === "system-memory");
      const cfg = this.configStore.get();
      const modelId = worker?.model?.trim() || cfg.fastModel?.trim() || cfg.defaultModel;
      if (!modelId) return null;
      return this.deps.modelResolver.resolve(modelId);
    } catch {
      return null;
    }
  }

  /**
   * `/learn` — Crystallizes a completed conversation, topic, or external OmniDoc source
   * (URL, YouTube video, PDF, DOCX, etc.) into a reusable `SKILL.md` proposal.
   */
  async distillSkill(options: DistillSkillOptions): Promise<{
    proposal: MemoryProposal;
    autoApproved: boolean;
    mode: "llm" | "deterministic";
  }> {
    const contextParts: string[] = [];
    let sourceRef: string | null = null;
    let topicLabel = options.topic?.trim() || "";

    // 1. Optional OmniDoc source (URL, YouTube, PDF, DOCX, etc.)
    const rawSource = options.source?.trim();
    if (rawSource && this.deps.omniDoc) {
      const converted = await this.deps.omniDoc.convert({
        source: rawSource,
        workspaceRoot: options.workspaceRoot ?? this.configStore.get().workspacePath,
        includeFrontmatter: false,
        signal: options.signal,
      });
      sourceRef = converted.metadata.source;
      if (!topicLabel) topicLabel = converted.metadata.title;
      contextParts.push(
        `### Fuente ingerida vía OmniDoc (${converted.metadata.format}: ${converted.metadata.title})\n${converted.bodyMarkdown.slice(0, 14_000)}`
      );
    }

    // 2. Optional conversation history
    if (options.sessionId) {
      const msgs = this.database.getMessages(options.sessionId).slice(-14);
      if (msgs.length > 0) {
        const transcript = msgs
          .map((m) => {
            const toolsUsed = m.toolCalls?.length
              ? ` [tools: ${m.toolCalls.map((t) => t.toolName).join(", ")}]`
              : "";
            return `**${m.role.toUpperCase()}**${toolsUsed}: ${m.content.slice(0, 900)}`;
          })
          .join("\n\n");
        contextParts.push(`### Conversación reciente (sesión ${options.sessionId})\n${transcript}`);
        if (!sourceRef) sourceRef = `session://${options.sessionId}`;
      }
    }

    if (topicLabel) {
      contextParts.unshift(`### Tema / Enfoque solicitado\n${topicLabel}`);
    }

    if (contextParts.length === 0) {
      throw new Error(
        "Indica un tema, una URL/archivo (`source`) o lanza `/learn` dentro de una conversación con contenido."
      );
    }

    const material = contextParts.join("\n\n---\n\n");
    const resolved = this.resolveSystemMemoryModel();

    if (resolved) {
      try {
        const res = await generateText({
          model: resolved.languageModel,
          temperature: 0.2,
          system:
            'Eres system-memory de GLaDOS. Cristaliza el material en una skill reutilizable SKILL.md clara y accionable. Devuelve SOLO JSON válido: {"name": "slug-corto-en-minusculas", "description": "Cuándo activar esta skill y qué consigue (1-2 frases)", "tags": ["tag1", "tag2"], "instructions": "# Título\\n\\n## Cuándo usar\\n...\\n## Procedimiento paso a paso\\n1. ...\\n## Verificación y errores comunes\\n..."}',
          prompt: `Material para cristalizar en skill reutilizable:\n\n${material.slice(0, 18_000)}`,
          abortSignal: options.signal,
        });
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as {
            name?: string;
            description?: string;
            tags?: string[];
            instructions?: string;
          };
          if (parsed.name && parsed.description && parsed.instructions) {
            const { proposal, autoApproved } = this.proposeSkill({
              name: parsed.name,
              description: parsed.description,
              instructions: parsed.instructions,
              tags: Array.isArray(parsed.tags) ? parsed.tags : ["learned"],
              sourceSessionId: options.sessionId ?? null,
              sourceRef,
              confidence: 0.9,
              forcePending: options.forcePending,
            });
            return { proposal, autoApproved, mode: "llm" };
          }
        }
      } catch {
        // Fall through cleanly to deterministic skill distiller
      }
    }

    // Deterministic offline fallback (zero API cost / unit tests)
    const fallbackTitle = topicLabel || "procedimiento-aprendido";
    const slug = slugifySkillName(fallbackTitle);
    const instructions = [
      `# ${fallbackTitle}`,
      "",
      "## Cuándo activar esta skill",
      `Úsala cuando necesites repetir el flujo o aplicar el conocimiento sobre **${fallbackTitle}**.`,
      "",
      "## Procedimiento y notas destiladas",
      material.slice(0, 4000),
      "",
      "## Verificación",
      "- Confirma que el resultado cumple las expectativas del usuario antes de cerrar la tarea.",
    ].join("\n");

    const { proposal, autoApproved } = this.proposeSkill({
      name: slug,
      description: `Procedimiento reutilizable aprendido sobre ${fallbackTitle}.`,
      instructions,
      tags: ["learned", "auto"],
      sourceSessionId: options.sessionId ?? null,
      sourceRef,
      confidence: 0.72,
      forcePending: options.forcePending,
    });
    return { proposal, autoApproved, mode: "deterministic" };
  }

  /**
   * Continuous extraction after a relevant chat turn or on manual demand.
   * Zero extra tokens on casual turns unless `force: true` or a durable memory signal is detected.
   */
  async extractMemoriesFromSession(params: {
    sessionId: string;
    latestUserMessage?: string;
    latestAssistantMessage?: string;
    force?: boolean;
    forcePending?: boolean;
    signal?: AbortSignal;
  }): Promise<{ proposals: MemoryProposal[]; skipped: boolean }> {
    const cfg = this.configStore.get();
    if (!cfg.autoMemoryEnabled && !params.force) {
      return { proposals: [], skipped: true };
    }

    const latestUser = params.latestUserMessage?.trim() ?? "";
    const signalCheck = detectDurableMemorySignal(latestUser);
    if (!params.force && !signalCheck.matched) {
      return { proposals: [], skipped: true };
    }

    const recentMsgs = this.database.getMessages(params.sessionId).slice(-8);
    const transcript =
      recentMsgs.length > 0
        ? recentMsgs
            .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 700)}`)
            .join("\n\n")
        : `USER: ${latestUser}\nASSISTANT: ${params.latestAssistantMessage ?? ""}`;

    const existingIndex = this.vault.readNote(MEMORY_INDEX_PATH)?.content ?? "";
    const resolved = this.resolveSystemMemoryModel();

    if (resolved) {
      try {
        const res = await generateText({
          model: resolved.languageModel,
          temperature: 0.1,
          system:
            'Eres system-memory de GLaDOS. Extrae SOLO recuerdos duraderos y útiles (preferencias, correcciones recurrentes, decisiones técnicas, contexto estable) que NO estén ya en _memory/MEMORY.md. Devuelve SOLO JSON válido: {"memories": [{"category": "preference|decision|correction|context", "title": "título corto", "summary": "resumen 1 línea para MEMORY.md", "content": "detalle atómico en Markdown", "tags": ["tag1"]}]} (o {"memories": []} si no hay nada duradero).',
          prompt: `Índice actual (_memory/MEMORY.md):\n${existingIndex.slice(0, 2500)}\n\nConversación reciente:\n${transcript}`,
          abortSignal: params.signal,
        });
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as {
            memories?: Array<{
              category?: MemoryProposalCategory;
              title?: string;
              summary?: string;
              content?: string;
              tags?: string[];
            }>;
          };
          const created: MemoryProposal[] = [];
          for (const item of (parsed.memories ?? []).slice(0, 3)) {
            if (!item.title?.trim() || !item.content?.trim()) continue;
            const { proposal } = this.proposeMemory({
              category: item.category ?? signalCheck.category,
              title: item.title,
              summary: item.summary || item.title,
              content: item.content,
              tags: item.tags,
              sourceSessionId: params.sessionId,
              sourceRef: `session://${params.sessionId}`,
              confidence: 0.88,
              forcePending: params.forcePending,
            });
            created.push(proposal);
          }
          return { proposals: created, skipped: false };
        }
      } catch {
        // Fall through to deterministic extraction on explicit signal
      }
    }

    // Deterministic fallback when user explicitly gave a preference/correction rule and LLM is offline
    if (latestUser && signalCheck.matched) {
      const cleanLine = latestUser.replace(/\s+/g, " ").trim();
      const title = cleanLine.slice(0, 56).replace(/[.?!,:;]+$/, "");
      const { proposal } = this.proposeMemory({
        category: signalCheck.category,
        title,
        summary: cleanLine.slice(0, 180),
        content: `Regla/preferencia indicada por el usuario:\n\n> ${cleanLine}`,
        tags: [signalCheck.category],
        sourceSessionId: params.sessionId,
        sourceRef: `session://${params.sessionId}`,
        confidence: 0.78,
        forcePending: params.forcePending,
      });
      return { proposals: [proposal], skipped: false };
    }

    return { proposals: [], skipped: false };
  }
}

