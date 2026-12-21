import os from "node:os";
import path from "node:path";
import fs from "node:fs";

export interface GladosPaths {
  homeDir: string;
  configFile: string;
  secretsFile: string;
  mcpConfigFile: string;
  channelsConfigFile: string;
  channelsDir: string;
  dbFile: string;
  defaultVaultDir: string;
  agentsDir: string;
  skillsDir: string;
  toolResultsDir: string;
  transcriptsDir: string;
  modelsCatalogFile: string;
  projectsFile: string;
}

export function resolveGladosPaths(customHomeDir?: string): GladosPaths {
  const homeDir = path.resolve(
    customHomeDir ?? process.env.GLADOS_HOME ?? path.join(os.homedir(), ".glados")
  );
  return {
    homeDir,
    configFile: path.join(homeDir, "config.json"),
    secretsFile: path.join(homeDir, "secrets.enc"),
    mcpConfigFile: path.join(homeDir, "mcp.json"),
    channelsConfigFile: path.join(homeDir, "channels.json"),
    channelsDir: path.join(homeDir, "channels"),
    dbFile: path.join(homeDir, "glados.db"),
    defaultVaultDir: path.join(homeDir, "vault"),
    agentsDir: path.join(homeDir, "agents"),
    skillsDir: path.join(homeDir, "skills"),
    toolResultsDir: path.join(homeDir, "tool-results"),
    transcriptsDir: path.join(homeDir, "transcripts"),
    modelsCatalogFile: path.join(homeDir, "models-catalog.json"),
    projectsFile: path.join(homeDir, "projects.json"),
  };
}

export function ensureGladosDirs(paths: GladosPaths, vaultPath?: string): void {
  const dirs = [
    paths.homeDir,
    vaultPath || paths.defaultVaultDir,
    path.join(vaultPath || paths.defaultVaultDir, "Daily"),
    path.join(vaultPath || paths.defaultVaultDir, "Knowledge"),
    path.join(vaultPath || paths.defaultVaultDir, "Lessons"),
    paths.agentsDir,
    paths.skillsDir,
    paths.toolResultsDir,
    paths.transcriptsDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

