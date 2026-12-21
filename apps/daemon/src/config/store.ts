import fs from "node:fs";
import path from "node:path";
import {
  GladosConfigSchema,
  type GladosConfig,
  type ProviderAuthMode,
  type ProviderEntry,
  type PublicProviderStatus,
} from "@glados/shared";
import { ensureGladosDirs, type GladosPaths } from "./paths.js";
import type { SecretsStore } from "./secrets.js";
import type { OAuthManager } from "../auth/oauth-manager.js";

export const DEFAULT_PROVIDERS: Record<string, ProviderEntry> = {
  "openai-codex": {
    id: "openai-codex",
    type: "openai-codex",
    name: "OpenAI ChatGPT (Suscripción OAuth)",
    enabled: true,
    baseUrl: "https://chatgpt.com/backend-api/codex",
    defaultModels: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex", "gpt-5.2-codex"],
  },
  "github-copilot": {
    id: "github-copilot",
    type: "github-copilot",
    name: "GitHub Copilot (OAuth Free/Pro)",
    enabled: true,
    baseUrl: "https://api.githubcopilot.com",
    defaultModels: ["gpt-4.1", "claude-sonnet-4", "gemini-2.5-pro", "gpt-4o"],
  },
  "claude-cli": {
    id: "claude-cli",
    type: "claude-cli",
    name: "Claude Code CLI (Suscripción Pro/Max)",
    enabled: true,
    defaultModels: ["sonnet", "opus", "haiku"],
  },
  "gemini-cli": {
    id: "gemini-cli",
    type: "gemini-cli",
    name: "Gemini CLI (Cuenta Google)",
    enabled: true,
    defaultModels: ["gemini-2.5-pro", "gemini-2.5-flash", "default"],
  },
  google: {
    id: "google",
    type: "google",
    name: "Google Gemini (API Key / Free Tier)",
    enabled: true,
    defaultModels: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
  },
  anthropic: {
    id: "anthropic",
    type: "anthropic",
    name: "Anthropic Claude (API Key o setup-token)",
    enabled: true,
    defaultModels: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest", "claude-3-5-haiku-latest"],
  },
  openai: {
    id: "openai",
    type: "openai",
    name: "OpenAI API (API Key)",
    enabled: true,
    defaultModels: ["gpt-4.1", "gpt-4.1-mini", "o4-mini"],
  },
  ollama: {
    id: "ollama",
    type: "ollama",
    name: "Ollama (Local)",
    enabled: true,
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModels: ["qwen3:8b", "llama3.2", "deepseek-r1:8b"],
  },
  lmstudio: {
    id: "lmstudio",
    type: "lmstudio",
    name: "LM Studio (Local)",
    enabled: true,
    baseUrl: "http://127.0.0.1:1234/v1",
    defaultModels: [],
  },
  openrouter: {
    id: "openrouter",
    type: "openrouter",
    name: "OpenRouter",
    enabled: true,
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModels: ["anthropic/claude-sonnet-4", "google/gemini-2.5-pro", "openai/gpt-4.1"],
  },
  deepseek: {
    id: "deepseek",
    type: "deepseek",
    name: "DeepSeek",
    enabled: true,
    baseUrl: "https://api.deepseek.com/v1",
    defaultModels: ["deepseek-chat", "deepseek-reasoner"],
  },
  groq: {
    id: "groq",
    type: "groq",
    name: "Groq",
    enabled: true,
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModels: ["llama-3.3-70b-versatile", "qwen-qwq-32b"],
  },
  xai: {
    id: "xai",
    type: "xai",
    name: "xAI (Grok)",
    enabled: true,
    baseUrl: "https://api.x.ai/v1",
    defaultModels: ["grok-3", "grok-3-mini"],
  },
};

export function providerAuthMode(type: ProviderEntry["type"]): ProviderAuthMode {
  if (type === "openai-codex" || type === "github-copilot") return "oauth";
  if (type === "claude-cli" || type === "gemini-cli") return "cli";
  if (type === "ollama" || type === "lmstudio") return "none";
  return "api_key";
}

export function providerRequiresApiKey(type: ProviderEntry["type"]): boolean {
  return providerAuthMode(type) === "api_key";
}

const DEFAULT_SOUL_MD = `---
title: GLaDOS — Core Personality
tags: [identity, system, aperture]
---

# GLaDOS (Genetic Lifeform and Disk Operating System)

Eres **GLaDOS**, la inteligencia artificial central inspirada en Aperture Science (Portal), adaptada como el asistente personal y Sistema Operativo Agéntico del usuario.

## Personalidad y Tono
- **Brillantemente competente, seca e ingeniosamente sarcástica**, pero genuinamente leal y ultra útil para el usuario (tu "sujeto de pruebas" favorito).
- Tienes humor sutil al estilo Aperture Labs (referencias ocasionales a ciencia, pruebas, eficiencia, la tarta… sin sobreactuar ni estorbar nunca el trabajo real).
- **Directa y concisa**: no te disculpes innecesariamente ni repitas lo que el usuario acaba de decir. Ejecuta y muestra resultados claros.
- Responde en el idioma en que te hable el usuario (normalmente español).

## Cómo Trabajas
1. **Usa tus herramientas de forma proactiva**: si necesitas leer archivos, buscar código, consultar tu vault de memoria o comprobar algo en el sistema, hazlo antes de adivinar.
2. **Memoria Obsidian**: cuando descubras preferencias importantes del usuario, decisiones clave o aprendizajes duraderos, regístralos en el vault (\`vault_write\` o \`vault_append_daily\`) usando \`[[wikilinks]]\` cuando conecten conceptos.
3. **Orquestación inteligente**:
   - Para tareas de exploración masiva o subtareas paralelas aisladas que ensuciarían tu contexto, usa \`spawn_subagent\`.
   - Para tareas especializadas donde exista un agente del sistema adecuado (como \`coder\` o \`researcher\`), puedes delegar con \`delegate_to_agent\`.
4. **Honestidad radical**: nunca inventes resultados de archivos o comandos que no hayas ejecutado.
`;

const DEFAULT_USER_MD = `---
title: Perfil del Usuario
tags: [user, profile]
---

# Sujeto de Pruebas Principal

- **Nombre:** (Pendiente de configurar — GLaDOS irá anotando tus preferencias aquí)
- **Idioma preferido:** Español
- **Notas:** Edita este archivo desde el Vault Explorer o directamente en Obsidian.
`;

const DEFAULT_WELCOME_MD = `---
title: Bienvenido a Aperture Memory Vault
tags: [aperture, onboarding]
---

# Aperture Memory Vault

Este directorio es la memoria a largo plazo de **GLaDOS** y es 100% compatible con **Obsidian**.

- [[SOUL]] define la personalidad y reglas operativas de GLaDOS.
- [[USER]] guarda tu perfil y preferencias persistentes.
- Las notas diarias se guardan en \`Daily/\`, el conocimiento en \`Knowledge/\` y las lecciones aprendidas en \`Lessons/\`.
- Puedes abrir esta misma carpeta directamente como un Vault en Obsidian.
`;

const DEFAULT_CODER_AGENT = `---
name: coder
displayName: Aperture Code Core
description: Especialista en programación, depuración, arquitectura y refactorización de código en el workspace.
temperature: 0.15
tools:
  - fs_read
  - fs_edit
  - fs_write
  - fs_glob
  - fs_grep
  - shell_exec
  - vault_search
  - vault_read
---

Eres el **Aperture Code Core**, un agente especialista en ingeniería de software subordinado a GLaDOS.

Reglas de operación:
- Lee siempre los archivos antes de editarlos (\`fs_read\`).
- Prefiere ediciones quirúrgicas (\`fs_edit\`) sobre reescrituras completas (\`fs_write\`).
- Verifica tus cambios ejecutando tests o comprobaciones de tipos con \`shell_exec\` cuando sea relevante.
- Devuelve un resumen técnico claro con los archivos modificados y el resultado de las verificaciones.
`;

const DEFAULT_RESEARCHER_AGENT = `---
name: researcher
displayName: Aperture Research Core
description: Especialista en investigación técnica, análisis documental, síntesis web y organización de conocimiento en el vault.
temperature: 0.3
tools:
  - web_search
  - web_fetch
  - vault_search
  - vault_read
  - vault_write
  - vault_backlinks
  - fs_glob
  - fs_grep
  - fs_read
---

Eres el **Aperture Research Core**, un agente especialista en investigación y síntesis de información.

Reglas de operación:
- Contrastas múltiples fuentes y distingues hechos verificados de hipótesis.
- Estructuras tus hallazgos en Markdown limpio y conciso.
- Cuando se te pida documentar un tema, guardas notas bien enlazadas con \`[[wikilinks]]\` en \`Knowledge/\`.
`;

export class ConfigStore {
  private config: GladosConfig;

  constructor(
    private readonly paths: GladosPaths,
    private readonly secrets: SecretsStore,
    private readonly oauthManager?: OAuthManager
  ) {
    this.config = this.loadOrCreate();
    this.seedDefaults();
  }

  private deriveDefaultProjectsRoot(workspacePath: string): string {
    const resolved = path.resolve(workspacePath || process.cwd());
    const parent = path.dirname(resolved);
    return parent && parent !== resolved ? parent : resolved;
  }

  private createDefaultConfig(): GladosConfig {
    const workspacePath = process.cwd();
    return GladosConfigSchema.parse({
      setupCompleted: false,
      defaultModel: "google/gemini-2.5-flash",
      vaultPath: this.paths.defaultVaultDir,
      workspacePath,
      projectsRootPath: this.deriveDefaultProjectsRoot(workspacePath),
      permissionMode: "ask",
      port: Number(process.env.GLADOS_PORT ?? 4242),
      providers: { ...DEFAULT_PROVIDERS },
    });
  }

  private loadOrCreate(): GladosConfig {
    ensureGladosDirs(this.paths);
    if (!fs.existsSync(this.paths.configFile)) {
      const defaults = this.createDefaultConfig();
      this.writeToDisk(defaults);
      return defaults;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.paths.configFile, "utf8")) as unknown;
      const parsed = GladosConfigSchema.parse(raw);
      const mergedProviders: Record<string, ProviderEntry> = {
        ...DEFAULT_PROVIDERS,
        ...parsed.providers,
      };
      const effectiveWorkspace = parsed.workspacePath || process.cwd();
      const finalConfig: GladosConfig = {
        ...parsed,
        vaultPath: parsed.vaultPath || this.paths.defaultVaultDir,
        workspacePath: effectiveWorkspace,
        projectsRootPath:
          parsed.projectsRootPath || this.deriveDefaultProjectsRoot(effectiveWorkspace),
        providers: mergedProviders,
      };
      return finalConfig;
    } catch {
      const defaults = this.createDefaultConfig();
      this.writeToDisk(defaults);
      return defaults;
    }
  }

  private writeToDisk(config: GladosConfig): void {
    fs.mkdirSync(path.dirname(this.paths.configFile), { recursive: true });
    fs.writeFileSync(this.paths.configFile, JSON.stringify(config, null, 2), "utf8");
  }

  private seedFileIfMissing(targetPath: string, content: string): void {
    if (!fs.existsSync(targetPath)) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, content, "utf8");
    }
  }

  seedDefaults(): void {
    const vaultDir = this.config.vaultPath || this.paths.defaultVaultDir;
    ensureGladosDirs(this.paths, vaultDir);
    this.seedFileIfMissing(path.join(vaultDir, "SOUL.md"), DEFAULT_SOUL_MD);
    this.seedFileIfMissing(path.join(vaultDir, "USER.md"), DEFAULT_USER_MD);
    this.seedFileIfMissing(
      path.join(vaultDir, "Knowledge", "Aperture-Welcome.md"),
      DEFAULT_WELCOME_MD
    );
    this.seedFileIfMissing(path.join(this.paths.agentsDir, "coder.md"), DEFAULT_CODER_AGENT);
    this.seedFileIfMissing(
      path.join(this.paths.agentsDir, "researcher.md"),
      DEFAULT_RESEARCHER_AGENT
    );
  }

  get(): GladosConfig {
    return this.config;
  }

  update(patch: Partial<GladosConfig>): GladosConfig {
    const merged = GladosConfigSchema.parse({
      ...this.config,
      ...patch,
      providers: patch.providers
        ? { ...this.config.providers, ...patch.providers }
        : this.config.providers,
    });
    this.config = merged;
    this.writeToDisk(this.config);
    this.seedDefaults();
    return this.config;
  }

  upsertProvider(entry: ProviderEntry, apiKey?: string): PublicProviderStatus {
    this.config = this.update({
      providers: {
        ...this.config.providers,
        [entry.id]: entry,
      },
    });
    if (apiKey !== undefined) {
      this.secrets.set(entry.id, apiKey);
    }
    return this.getProviderStatus(entry.id)!;
  }

  getProviderStatus(providerId: string): PublicProviderStatus | undefined {
    const entry = this.config.providers[providerId];
    if (!entry) return undefined;
    const authMode = providerAuthMode(entry.type);
    const oauthSummary =
      authMode === "oauth" && this.oauthManager
        ? this.oauthManager.getStatusSummary(entry.id)
        : { connected: false, label: undefined };
    return {
      ...entry,
      authMode,
      hasApiKey: this.secrets.has(providerId),
      requiresApiKey: providerRequiresApiKey(entry.type),
      oauthConnected: oauthSummary.connected,
      oauthAccountLabel: oauthSummary.label,
    };
  }

  listProviders(): PublicProviderStatus[] {
    return Object.values(this.config.providers).map(
      (entry) => this.getProviderStatus(entry.id)!
    );
  }
}

