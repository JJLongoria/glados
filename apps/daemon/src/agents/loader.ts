import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { AgentDefinitionSchema, type AgentDefinition } from "@glados/shared";
import type { VaultService } from "../memory/vault.js";
import type { ConfigStore } from "../config/store.js";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export const ALL_GLADOS_TOOLS = [
  "fs_read",
  "fs_edit",
  "fs_write",
  "fs_glob",
  "fs_grep",
  "shell_exec",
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
] as const;

/**
 * Loads and manages persistent system agents defined as Markdown + YAML frontmatter
 * files in `~/.glados/agents/*.md`, plus the primary GLaDOS agent backed by SOUL.md.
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
      filePath: path.join(this.vault.getRoot(), "SOUL.md"),
    };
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
    return [this.getGladosAgent(), ...this.listCustomAgents()];
  }

  get(name: string): AgentDefinition | undefined {
    const normalized = name.trim().toLowerCase();
    if (normalized === "glados") return this.getGladosAgent();
    const targetFile = path.join(this.agentsDir, `${normalized}.md`);
    if (fs.existsSync(targetFile)) {
      return this.parseAgentFile(targetFile);
    }
    return this.listCustomAgents().find((agent) => agent.name === normalized);
  }

  save(input: Omit<AgentDefinition, "isSystem" | "filePath">): AgentDefinition {
    if (input.name === "glados") {
      throw new Error("Edit GLaDOS personality via SOUL.md in the Vault.");
    }
    const validated = AgentDefinitionSchema.parse({
      ...input,
      isSystem: false,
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
    if (normalized === "glados") {
      throw new Error("Cannot delete the primary GLaDOS core agent.");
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
        tools: Array.isArray(meta.tools)
          ? meta.tools.filter((item): item is string => typeof item === "string")
          : [],
        instructions: body || `Eres ${stem}, un agente especializado.`,
        isSystem: false,
        filePath,
      });
      return parsed;
    } catch {
      return undefined;
    }
  }
}

