import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { SkillDefinition, SkillSource, SkillSummary } from "@glados/shared";
import {
  installSkillFromSkillsSh,
  type InstallSkillResult,
} from "./skills-sh.js";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

const STARTER_SKILLS: Array<{
  name: string;
  description: string;
  tags: string[];
  instructions: string;
}> = [
  {
    name: "whatsapp-desktop",
    description:
      "Abrir WhatsApp Desktop en Windows, seleccionar un contacto y escribir un borrador o mensaje con verificación visual y UI Automation.",
    tags: ["desktop", "windows", "whatsapp"],
    instructions: `# WhatsApp Desktop (Windows)

Sigue esta receta paso a paso para operar WhatsApp Desktop de forma rápida y fiable:

1. **Restaurar / abrir la app:** llama a \`desktop_open_app({ target: "whatsapp:" })\` seguido de \`desktop_wait({ ms: 1500 })\`.
   - El contenido real vive en el proceso \`msedgewebview2\` con título \`WhatsApp\` (puede incluir contador como \`(1) WhatsApp\`).
2. **Comprobar estado visual:** llama a \`desktop_screenshot({ windowTitle: "WhatsApp", annotate: true })\` para ver si el chat deseado ya está abierto o si la ventana está en la pantalla inicial.
3. **Abrir el chat (si no está abierto):** usa \`desktop_click_element({ windowTitle: "WhatsApp", query: "<Nombre del contacto>", controlType: "dataitem" })\` y espera \`desktop_wait({ ms: 1000 })\`.
   - **Nunca** cliques en el nombre del contacto en la cabecera superior si el chat ya está abierto (eso abre la ficha de información del contacto).
4. **Escribir el mensaje:** llama a \`desktop_type_into({ windowTitle: "WhatsApp", query: "Escribir un mensaje", text: "<mensaje>", clear: true, pressEnter: false })\`.
   - Mantén \`pressEnter: false\` salvo que el usuario pida explícitamente enviarlo ahora.
   - Comprueba \`hasKeyboardFocus: true\` y \`verifiedValue\`.
5. **Confirmación visual:** espera \`desktop_wait({ ms: 400 })\` y haz \`desktop_screenshot({ windowTitle: "WhatsApp", annotate: false })\` para confirmar con tus propios ojos que el texto está escrito una sola vez.`,
  },
  {
    name: "daily-briefing",
    description:
      "Generar o actualizar la nota diaria en el Vault Obsidian con prioridades, tareas pendientes y resumen del día.",
    tags: ["vault", "obsidian", "productividad"],
    instructions: `# Daily Briefing (Vault Obsidian)

Cuando el usuario pida su resumen diario, plan del día o actualizar su nota diaria:

1. Busca notas recientes o tareas relevantes usando \`vault_search\` (por ejemplo: \`TODO\`, \`pendiente\`, \`proyecto\`).
2. Lee si ya existe la nota diaria actual (o añade una sección estructurada con \`vault_append_daily\`).
3. Organiza la entrada en tres bloques breves y accionables:
   - **Foco principal** (máximo 3 prioridades).
   - **Pendientes / Seguimiento** (enlazando notas relevantes con \`[[wikilinks]]\`).
   - **Notas rápidas / Registro**.
4. Resume al usuario en 3–5 líneas claras lo que se ha anotado.`,
  },
  {
    name: "find-skills",
    description:
      "Ayuda a descubrir e instalar nuevas skills desde el directorio abierto skills.sh cuando el usuario pregunta '¿cómo hago X?', 'busca una skill para X', '¿hay alguna skill de...?' o quiere ampliar las capacidades de GLaDOS.",
    tags: ["skills.sh", "descubrimiento", "meta"],
    instructions: `# Find Skills (skills.sh)

Esta skill te permite descubrir e instalar nuevas capacidades del ecosistema abierto [skills.sh](https://skills.sh/) directamente en \`~/.glados/skills/\`.

## Cuándo usarla

Actívala cuando el usuario:
- Pregunte *"busca una skill para..."*, *"¿hay alguna skill que haga...?"* o *"quiero ampliar tus capacidades en X"*.
- Pida ayuda en un dominio especializado (React, Next.js, Playwright, PDF, Docker, diseño UI, Obsidian, Git, testing, etc.) donde una skill comunitaria aporte mejores prácticas contrastadas.

## Procedimiento paso a paso

1. **Busca en el directorio \`skills.sh\`:**
   - Llama a \`skill_search_registry({ query: "<palabras clave específicas en inglés>", limit: 10 })\`.
   - Usa términos concretos (ej. \`"react testing"\` mejor que \`"testing"\`, \`"playwright"\`, \`"pdf"\`, \`"tailwind"\`). Si el usuario pregunta en español, traduce la búsqueda a palabras clave en inglés porque la mayoría del directorio está en inglés.
2. **Evalúa la calidad antes de recomendar:**
   - **Instalaciones (\`installs\`):** prioriza skills con miles de instalaciones (1K+); desconfía de las que tienen muy pocas (<100).
   - **Reputación de la fuente (\`source\`):** repos oficiales como \`vercel-labs/agent-skills\`, \`vercel-labs/skills\`, \`anthropics/skills\`, \`microsoft/...\` son los más fiables.
3. **Presenta las 2–3 mejores opciones al usuario:**
   - Nombre de la skill y qué aporta.
   - Fuente (\`owner/repo\`), número de instalaciones y enlace a \`https://skills.sh/<source>/<skillId>\`.
   - Pregunta si quiere que la instales ahora.
4. **Instala si el usuario confirma (o si pidió instalarla directamente):**
   - Llama a \`skill_install_from_registry({ spec: "<source>@<skillId>" })\`.
   - También acepta URLs completas de \`https://skills.sh/...\` o comandos \`npx skills add ...\`.
   - Una vez instalada, queda disponible inmediatamente en \`~/.glados/skills/<nombre>/SKILL.md\` y puedes leerla con \`skill_read\` o invocarla con \`/<nombre>\`.
5. **Si no existe ninguna skill adecuada:**
   - Díselo con claridad, ayuda directamente con tus herramientas actuales y ofrece crear una skill propia con \`skill_save\`.`,
  },
  {
    name: "live-canvas",
    description:
      "Guía de trabajo colaborativo en GLaDOS Live Canvas: qué tipos de artifacts renderiza (HTML interactivo, Mermaid con zoom/pan, SVG, Markdown enriquecido con alertas GitHub, CSV, JSON y código) y cómo co-editar con el usuario sin pisar nunca sus cambios manuales.",
    tags: ["canvas", "artifacts", "mermaid", "markdown", "colaboracion"],
    instructions: `# Live Canvas y Co-edición de Artifacts

El **Live Canvas** es el panel lateral interactivo compartido entre el usuario y los agentes de GLaDOS. Úsalo siempre que el resultado sea un entregable vivo o iterativo en lugar de volcar bloques largos en el chat.

## Capacidades soportadas por tipo

1. **\`html\` (iframe sandboxed):** calculadoras, dashboards, simuladores, prototipos UI interactivos.
   - Escribe HTML/CSS/JS autocontenido (sin depender de CDNs externos salvo que sea imprescindible), tema oscuro cuidado (\`#0d1118\`, acentos \`#ff8c1a\` / \`#00c8ff\`) y diseño responsivo.
2. **\`mermaid\`:** diagramas de arquitectura, flujo, secuencia, ER o estado. El Canvas incluye zoom, arrastre (pan) y ajuste automático.
   - Usa etiquetas claras y entrecomilladas si llevan paréntesis o símbolos especiales (\`id["Label (info)"]\`).
3. **\`svg\`:** gráficos vectoriales, iconos, esquemas técnicos (también con zoom y pan interactivo).
4. **\`markdown\` (RichMarkdown):** informes, especificaciones, documentación técnica.
   - Soporta **diagramas \`\`\`mermaid\`\`\` incrustados en vivo** con zoom/pan.
   - Soporta **alertas GitHub** (\`> [!NOTE]\`, \`> [!TIP]\`, \`> [!IMPORTANT]\`, \`> [!WARNING]\`, \`> [!CAUTION]\`).
   - Soporta tablas GFM, listas de tareas, imágenes con lightbox y bloques de código con botón copiar.
5. **\`csv\` y \`json\`:** se muestran automáticamente como tablas interactivas descargables.
6. **\`code\`:** módulos o scripts completos con numeración de líneas y lenguaje (\`language\`).

## Reglas de oro de co-edición (CRÍTICO — no pises el trabajo del usuario)

El usuario puede pulsar **Editar** en cualquier momento dentro del Live Canvas para modificar títulos, textos, nodos o código manualmente (eso crea una nueva versión marcada como \`editado por usuario\`).

1. **Lee siempre antes de actualizar:** antes de llamar a \`artifact_update\`, ejecuta \`artifact_list\` y \`artifact_read({ artifactId })\` para revisar la última versión real.
   - El sistema incluye un *conflict guard*: si el usuario editó un artifact manualmente, \`artifact_update\` bloqueará la escritura hasta que leas su última versión con \`artifact_read\`.
2. **Respeta y construye sobre sus cambios:** conserva intactos los textos, ajustes, estilos o comentarios que haya añadido el usuario salvo que te pida expresamente eliminarlos o rehacerlos.
3. **Documenta cada revisión:** incluye siempre un \`summary\` breve y descriptivo en \`artifact_update\` (ej. \`"Añadido filtro por meses respetando estilos del usuario"\`) para que el selector de versiones (\`v1\`, \`v2\`, \`v3\`…) sea claro y auditable.
4. **Reutilización entre formatos:** si el usuario pide exportar un artifact (p. ej. meter un Mermaid dentro de un Markdown o guardarlo en un archivo del proyecto), lee primero su contenido exacto con \`artifact_read\` en lugar de reconstruirlo de memoria.`,
  },
  {
    name: "plan-mode",
    description:
      "Metodología de planificación estructurada para GLaDOS y sus agentes: investigación 360° (código, web, MCPs de consulta como Context7 y Vault), detección de ambigüedades, auto-crítica de riesgos, checklist verificable y co-edición con comentarios inline.",
    tags: ["plan", "arquitectura", "investigacion", "metodologia"],
    instructions: `# Metodología de Modo Plan (Investigación 360° → Diseño → Checklist → Ejecución)

Usa esta guía siempre que el usuario quiera planificar una tarea, arquitectura, investigación, proyecto personal o cambio complejo antes de ejecutar acciones.

## 1. Activación y proporcionalidad
- Si el Modo Plan aún no está activo y el usuario pide planificar o diseñar antes de tocar nada, llama primero a \`plan_enter({ reason })\`.
- **Adapta el nivel de detalle al tamaño de la tarea:**
  - Tarea pequeña y clara → investiga lo imprescindible y presenta un plan conciso (3–5 pasos).
  - Tarea compleja, arquitectónica o abierta → realiza investigación profunda y aclara decisiones importantes antes de cerrar el plan.

## 2. Investigación 360° basada en evidencia (NO te limites solo al código)
Antes de proponer soluciones de memoria, recopila hechos reales usando todas las fuentes de solo lectura a tu alcance:
- **Proyecto y código (si aplica):** \`fs_glob\`, \`fs_grep\`, \`fs_read\`, \`git_status\`, \`git_diff\`, \`git_log\` y \`GLADOS.md\`. Cita siempre rutas y símbolos verificados; nunca inventes nombres de archivos o APIs.
- **Internet y estado del arte:** \`web_search\` y \`web_fetch\` para contrastar documentación oficial, repositorios de referencia, comparativas de librerías, precios, normativa o mejores prácticas actualizadas.
- **Servidores MCP de consulta:** si hay servidores MCP conectados como **Context7** (documentación viva de frameworks/librerías) u otras herramientas MCP de lectura/búsqueda, úsalos para verificar firmas, versiones y patrones reales.
- **Memoria propia (Vault Obsidian):** \`vault_search\`, \`vault_read\` y \`vault_graph\` para revisar preferencias del usuario, proyectos previos o decisiones ya tomadas.
- **Exploración en paralelo:** en tareas amplias puedes delegar sub-investigaciones simultáneas con \`spawn_subagent\` o \`@researcher\` (heredan automáticamente el modo solo lectura).

## 3. Alineación, alternativas y auto-crítica
- Si existen **ambigüedades reales** o decisiones con compromisos claros (p. ej. arquitectura A vs B, dependencias, alcance), presenta brevemente 2–3 enfoques con pros/contras y tu recomendación antes o dentro del plan.
- Antes de publicar el plan, haz una **auto-crítica rápida**:
  - ¿Falta alguna dependencia, migración o requisito previo oculto?
  - ¿Qué podría romperse o qué casos borde existen?
  - ¿Estamos sobre-ingenierizando algo que tiene una solución más limpia y mantenible?

## 4. Redacción del plan estructurado (\`plan_create\`)
Llama a \`plan_create\` con:
- **\`title\` y \`summary\`:** objetivo claro en 1–2 frases.
- **\`content\` (Markdown enriquecido):**
  - Contexto y hallazgos clave de la investigación (con fuentes/rutas reales).
  - Enfoque elegido y, si ayuda a visualizar el flujo o arquitectura, un diagrama \`\`\`mermaid\`\`\` o alertas \`> [!IMPORTANT]\` / \`> [!WARNING]\`.
  - Cambios/entregables concretos, riesgos conocidos y **criterios de verificación** (cómo probar que funciona: build, typecheck, tests o validación manual).
- **\`steps\` (checklist atómico de 3–10 pasos):** cada paso con título claro e imperativo, descripción breve (archivos o entregables concretos) y estado inicial \`pending\`.

## 5. Revisión colaborativa y ejecución con checklist en vivo
- **Comentarios inline y ediciones del usuario:** el usuario puede seleccionar texto o pasos del plan para dejar comentarios inline o editar el Markdown manualmente. Llama siempre a \`plan_read\` para revisar sus ediciones y comentarios, y actualiza con \`plan_update(..., resolveComments: true)\` sin pisar su trabajo.
- **Nunca ejecutes mutaciones hasta la aprobación del usuario.**
- **Una vez aprobado el plan:** avanza paso a paso llamando a \`plan_update_step\` (\`in_progress\` al iniciar cada paso, \`done\` con nota breve al verificarlo, o \`failed\`/\`skipped\` si procede) y ejecuta la verificación final antes de dar el plan por completado.`,
  },
  {
    name: "skill-creator",
    description:
      "Crear o actualizar una nueva skill reutilizable en formato SKILL.md (estándar agentskills.io) a partir de una instrucción o flujo completado.",
    tags: ["meta", "skills", "automatizacion"],
    instructions: `# Creador de Skills (SKILL.md)

Cuando el usuario pida guardar un procedimiento, receta o flujo de trabajo como skill reutilizable:

1. Elige un slug corto en minúsculas con guiones (ej: \`deploy-app\`, \`resumen-reunion\`).
2. Redacta una \`description\` clara en 1–2 frases indicando **cuándo** debe activarse la skill.
3. Escribe instrucciones concretas en Markdown con pasos ordenados, herramientas exactas a usar, criterios de verificación y advertencias de seguridad.
4. Guarda la skill usando \`skill_save({ name, description, tags, instructions })\`.
5. Informa al usuario de que ya puede invocarla en cualquier momento con \`/<name>\` o simplemente describiendo la tarea.`,
  },
];

export function slugifySkillName(input: string): string {
  const slug = input
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  if (!slug || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
    throw new Error(`Invalid skill name "${input}". Use letters, numbers, hyphens, or underscores.`);
  }
  return slug;
}

function listCompanionFiles(dirPath: string): string[] {
  const files: string[] = [];
  const walk = (current: string, relBase: string) => {
    if (files.length >= 25) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 25) break;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        walk(full, rel);
      } else if (entry.isFile() && rel.toLowerCase() !== "skill.md") {
        files.push(rel);
      }
    }
  };
  walk(dirPath, "");
  return files.sort();
}

export function parseSkillMarkdown(
  rawMarkdown: string,
  fallbackName: string,
  meta: { source: SkillSource; filePath: string; dirPath: string; updatedAt: string }
): SkillDefinition {
  const match = rawMarkdown.match(FRONTMATTER_REGEX);
  let fm: Record<string, unknown> = {};
  let body = rawMarkdown.trim();

  if (match?.[1]) {
    try {
      const parsed = YAML.parse(match[1]);
      if (parsed && typeof parsed === "object") {
        fm = parsed as Record<string, unknown>;
      }
    } catch {
      // Malformed YAML frontmatter — fall back to defaults cleanly
    }
    body = rawMarkdown.slice(match[0].length).trim();
  }

  const rawName = typeof fm.name === "string" && fm.name.trim() ? fm.name.trim() : fallbackName;
  const name = slugifySkillName(rawName);
  const description =
    typeof fm.description === "string" && fm.description.trim()
      ? fm.description.trim()
      : body.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#"))?.trim().slice(0, 180) ||
        `Skill ${name}`;
  const enabled = typeof fm.enabled === "boolean" ? fm.enabled : true;
  const tags = Array.isArray(fm.tags)
    ? fm.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];

  return {
    name,
    description,
    enabled,
    tags,
    source: meta.source,
    filePath: meta.filePath,
    dirPath: meta.dirPath,
    companionFiles: listCompanionFiles(meta.dirPath),
    updatedAt: meta.updatedAt,
    instructions: body,
    rawMarkdown,
  };
}

/**
 * Discovers, loads, and manages agentskills.io-compatible SKILL.md bundles
 * across `~/.glados/skills/` and workspace `.glados/skills/` + `.agents/skills/`.
 */
export class SkillsRegistry {
  constructor(
    private readonly globalSkillsDir: string,
    private readonly getWorkspacePath: () => string
  ) {
    this.seedDefaultsOnce();
  }

  private seedDefaultsOnce(): void {
    fs.mkdirSync(this.globalSkillsDir, { recursive: true });
    const marker = path.join(this.globalSkillsDir, ".seeded-v4");
    if (fs.existsSync(marker)) return;

    for (const starter of STARTER_SKILLS) {
      const dir = path.join(this.globalSkillsDir, starter.name);
      const file = path.join(dir, "SKILL.md");
      if (!fs.existsSync(file)) {
        this.save({
          name: starter.name,
          description: starter.description,
          tags: starter.tags,
          enabled: true,
          instructions: starter.instructions,
        });
      }
    }
    try {
      fs.writeFileSync(marker, new Date().toISOString(), "utf8");
    } catch {
      // ignore
    }
  }

  private getDiscoveryRoots(): Array<{ dir: string; source: SkillSource }> {
    const roots: Array<{ dir: string; source: SkillSource }> = [];
    const ws = this.getWorkspacePath();
    if (ws) {
      roots.push({ dir: path.join(ws, ".glados", "skills"), source: "workspace" });
      roots.push({ dir: path.join(ws, ".agents", "skills"), source: "workspace" });
    }
    roots.push({ dir: this.globalSkillsDir, source: "glados" });
    return roots;
  }

  private scanDir(rootDir: string, source: SkillSource): SkillDefinition[] {
    if (!fs.existsSync(rootDir)) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const found: SkillDefinition[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(rootDir, entry.name);
      const skillFile = path.join(dirPath, "SKILL.md");
      if (!fs.existsSync(skillFile)) continue;

      try {
        const raw = fs.readFileSync(skillFile, "utf8");
        const stat = fs.statSync(skillFile);
        const parsed = parseSkillMarkdown(raw, entry.name, {
          source,
          filePath: skillFile,
          dirPath,
          updatedAt: stat.mtime.toISOString(),
        });
        found.push(parsed);
      } catch {
        // skip unreadable skill
      }
    }
    return found;
  }

  listAll(): SkillDefinition[] {
    const byName = new Map<string, SkillDefinition>();
    // Workspace roots scanned first so workspace overrides global skill with same name
    for (const root of this.getDiscoveryRoots()) {
      for (const skill of this.scanDir(root.dir, root.source)) {
        if (!byName.has(skill.name)) {
          byName.set(skill.name, skill);
        }
      }
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  listSummaries(): SkillSummary[] {
    return this.listAll().map(({ instructions: _i, rawMarkdown: _r, ...summary }) => summary);
  }

  listEnabledSummaries(): SkillSummary[] {
    return this.listSummaries().filter((s) => s.enabled);
  }

  get(name: string): SkillDefinition | undefined {
    const normalized = name.trim().toLowerCase();
    return this.listAll().find((s) => s.name === normalized);
  }

  save(input: {
    name: string;
    description: string;
    instructions: string;
    tags?: string[];
    enabled?: boolean;
  }): SkillDefinition {
    const slug = slugifySkillName(input.name);
    const description = input.description.trim();
    if (!description) {
      throw new Error("Skill description cannot be empty.");
    }

    const dirPath = path.join(this.globalSkillsDir, slug);
    fs.mkdirSync(dirPath, { recursive: true });
    const filePath = path.join(dirPath, "SKILL.md");

    const frontmatter: Record<string, unknown> = {
      name: slug,
      description,
      enabled: input.enabled ?? true,
    };
    const cleanTags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
    if (cleanTags.length > 0) {
      frontmatter.tags = cleanTags;
    }

    const yamlText = YAML.stringify(frontmatter).trimEnd();
    const rawMarkdown = `---\n${yamlText}\n---\n\n${input.instructions.trim()}\n`;
    fs.writeFileSync(filePath, rawMarkdown, "utf8");

    const stat = fs.statSync(filePath);
    return parseSkillMarkdown(rawMarkdown, slug, {
      source: "glados",
      filePath,
      dirPath,
      updatedAt: stat.mtime.toISOString(),
    });
  }

  importRawMarkdown(rawMarkdown: string, fallbackName = "custom-skill"): SkillDefinition {
    const trimmed = rawMarkdown.trim();
    if (!trimmed) {
      throw new Error("SKILL.md content cannot be empty.");
    }
    const preview = parseSkillMarkdown(trimmed, fallbackName, {
      source: "glados",
      filePath: "",
      dirPath: "",
      updatedAt: new Date().toISOString(),
    });

    const dirPath = path.join(this.globalSkillsDir, preview.name);
    fs.mkdirSync(dirPath, { recursive: true });
    const filePath = path.join(dirPath, "SKILL.md");

    // Preserve external frontmatter if present; otherwise wrap with standard frontmatter
    let finalContent = trimmed + "\n";
    if (!FRONTMATTER_REGEX.test(trimmed)) {
      const yamlText = YAML.stringify({
        name: preview.name,
        description: preview.description,
        enabled: true,
      }).trimEnd();
      finalContent = `---\n${yamlText}\n---\n\n${trimmed}\n`;
    }

    fs.writeFileSync(filePath, finalContent, "utf8");
    const stat = fs.statSync(filePath);
    return parseSkillMarkdown(finalContent, preview.name, {
      source: "glados",
      filePath,
      dirPath,
      updatedAt: stat.mtime.toISOString(),
    });
  }

  setEnabled(name: string, enabled: boolean): SkillDefinition {
    const existing = this.get(name);
    if (!existing) {
      throw new Error(`Skill "${name}" not found.`);
    }
    if (existing.source !== "glados") {
      throw new Error(`Workspace skill "${name}" must be edited directly in ${existing.filePath}.`);
    }
    return this.save({
      name: existing.name,
      description: existing.description,
      tags: existing.tags,
      enabled,
      instructions: existing.instructions,
    });
  }

  delete(name: string): boolean {
    const slug = slugifySkillName(name);
    const dirPath = path.join(this.globalSkillsDir, slug);
    if (!fs.existsSync(dirPath)) return false;
    fs.rmSync(dirPath, { recursive: true, force: true });
    return true;
  }

  async installFromRegistry(spec: string): Promise<InstallSkillResult> {
    return installSkillFromSkillsSh(spec, this.globalSkillsDir);
  }
}

