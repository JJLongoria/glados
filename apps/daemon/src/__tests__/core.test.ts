import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractMfccSequence, matchAcousticWake, matchWakeWord } from "@glados/shared";
import { resolveGladosPaths } from "../config/paths.js";
import { SecretsStore } from "../config/secrets.js";
import {
  OAuthManager,
  decodeOpenAICodexJwt,
  deriveCopilotBaseUrlFromToken,
} from "../auth/oauth-manager.js";
import { ConfigStore } from "../config/store.js";
import { GladosDatabase } from "../db/database.js";
import { VaultService } from "../memory/vault.js";
import {
  ModelResolver,
  isAnthropicOAuthToken,
  normalizeCodexResponsesBody,
} from "../models/resolver.js";
import {
  buildClaudeStreamJsonInput,
  extractGladosToolCalls,
  parseClaudeCliJsonLine,
  parseGeminiCliJsonLine,
  serializePromptForCli,
} from "../models/cli-language-model.js";
import { translateHotkeyToSendKeys } from "../tools/desktop.js";
import { cleanWhisperTranscript, downsampleFloat32, pcm16ToFloat32 } from "../voice/stt.js";
import { formatEdgePitch, formatEdgeRate, NeuralTtsService, sanitizeTextForTts } from "../voice/tts.js";
import { SkillsRegistry } from "../skills/loader.js";
import { parseSkillsShSpec } from "../skills/skills-sh.js";
import { McpManager, parseMcpServersJsonImport } from "../mcp/manager.js";
import { CronScheduler, computeNextCronRun } from "../cron/scheduler.js";
import { ReactiveAutomationService } from "../automation/reactive.js";
import { ChannelManager } from "../channels/manager.js";
import { splitTextChunks } from "../channels/types.js";
import { normalizeWhatsAppJid } from "../channels/whatsapp.js";
import { MemoryConsolidator } from "../memory/consolidator.js";
import { ModelCatalogService, parseModelsDevPayload } from "../models/catalog.js";
import { SessionCompactor, isContextOverflowError } from "../engine/compactor.js";
import { ToolResultStore, stripAnsiCodes } from "../engine/tool-result-store.js";
import { ProjectManager, detectProjectStack, parseGitRepoUrl } from "../projects/manager.js";
import { CheckpointManager } from "../engine/checkpoints.js";
import { parseBingRssXml, parseDuckDuckGoHtml, unwrapDuckDuckGoUrl } from "../tools/web-search.js";
import { VaultEmbeddingService } from "../memory/embeddings.js";
import { PrivacyShield } from "../engine/privacy-shield.js";
import { JanitorService } from "../system/janitor.js";
import { ProjectStandardsService } from "../standards/manager.js";
import {
  buildApertureIcoBuffer,
  WindowsIntegrationService,
} from "../system/windows-integration.js";
import { AgentRegistry } from "../agents/loader.js";
import { HitlGate } from "../engine/hitl.js";
import { UserInputGate } from "../engine/user-input.js";
import { ToolCatalog, type ToolExecutionContext } from "../tools/catalog.js";
import { ToolForgeService } from "../tools/forge.js";
import {
  OmniDocService,
  convertEpubBuffer,
  convertHtmlToMarkdown,
  convertPptxBuffer,
  convertSpreadsheetBuffer,
  formatBlueskyThreadJson,
  formatFxTwitterJson,
  formatGitHubIssueMarkdown,
  formatGitHubRepoMarkdown,
  formatHackerNewsTree,
  formatRedditThreadJson,
  formatYouTubeTranscriptMarkdown,
  parseYouTubeChapters,
  parseYouTubeTimedTextJson3,
  parseYouTubeTimedTextXml,
  parseYouTubeUrl,
  slugifyFileName,
} from "../docs/omnidoc.js";
import {
  PageIndexService,
  buildHierarchicalTreeFromMarkdown,
} from "../docs/pageindex.js";
import {
  AutoMemoryService,
  MEMORY_INDEX_PATH,
  detectDurableMemorySignal,
  upsertMemoryIndexEntry,
} from "../memory/auto-memory.js";
import { BrowserService, validateBrowserUrl } from "../browser/cdp.js";
import { WorkflowEngine } from "../workflows/engine.js";
import { createHonoApp } from "../server/app.js";

describe("GLaDOS Daemon Core E2E", () => {
  let tmpDir: string;
  let db: GladosDatabase | undefined;
  let vault: VaultService | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "glados-test-"));
  });

  afterEach(() => {
    vault?.stopWatching();
    db?.close();
    vault = undefined;
    db = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("encrypts and reloads API keys with SecretsStore (AES-256-GCM)", () => {
    const secretsFile = path.join(tmpDir, "secrets.enc");
    const store1 = new SecretsStore(secretsFile);
    store1.set("anthropic", "sk-ant-test-12345");
    expect(store1.get("anthropic")).toBe("sk-ant-test-12345");

    // Verify encrypted on disk (plaintext does not appear)
    const rawOnDisk = fs.readFileSync(secretsFile, "utf8");
    expect(rawOnDisk).not.toContain("sk-ant-test-12345");

    // Fresh instance decrypts cleanly
    const store2 = new SecretsStore(secretsFile);
    expect(store2.get("anthropic")).toBe("sk-ant-test-12345");
    store2.delete("anthropic");
    expect(store2.get("anthropic")).toBeUndefined();
  });

  it("indexes Obsidian vault notes, FTS5 search, backlinks, and daily notes", () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const configStore = new ConfigStore(paths, secrets);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    vault.reindexAll();

    vault.writeNote(
      "Knowledge/PortalGun.md",
      `---\ntitle: Aperture Handheld Portal Device\ntags: [aperture, physics]\n---\n\n# Portal Gun\n\nDiseñado en [[SOUL]] para pruebas interdimensionales.\n`
    );

    const searchHits = vault.search("interdimensionales");
    expect(searchHits.length).toBe(1);
    expect(searchHits[0]?.path).toBe("Knowledge/PortalGun.md");
    expect(searchHits[0]?.tags).toContain("physics");

    const backlinks = vault.getBacklinks("SOUL.md");
    expect(backlinks).toContain("Knowledge/PortalGun.md");

    const daily = vault.appendDailyNote("Calibración de torretas completada.");
    expect(daily.path).toMatch(/^Daily\/\d{4}-\d{2}-\d{2}\.md$/);
    expect(daily.content).toContain("Calibración de torretas completada.");
  });

  it("manages persistent custom agents with per-agent model overrides", () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const configStore = new ConfigStore(paths, secrets);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);

    const all = registry.listAll();
    expect(all.map((a) => a.name)).toContain("glados");
    expect(all.map((a) => a.name)).toContain("coder");
    expect(all.map((a) => a.name)).toContain("researcher");

    registry.save({
      name: "wheatley",
      displayName: "Wheatley Core",
      description: "Intelligence dampening sphere",
      model: "ollama/qwen3:8b",
      temperature: 0.7,
      tools: ["vault_search", "fs_read"],
      instructions: "Try your best not to break Aperture Science.",
    });

    const loaded = registry.get("wheatley");
    expect(loaded?.model).toBe("ollama/qwen3:8b");
    expect(loaded?.tools).toEqual(["vault_search", "fs_read"]);
    expect(registry.delete("wheatley")).toBe(true);
    expect(registry.get("wheatley")).toBeUndefined();
  });

  it("enforces read-before-write guard and HITL approval flow on fs_edit", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const configStore = new ConfigStore(paths, secrets);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);

    const workspace = path.join(tmpDir, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const sampleFile = path.join(workspace, "hello.txt");
    fs.writeFileSync(sampleFile, "Hello Black Mesa\n", "utf8");

    const ctx: ToolExecutionContext = {
      sessionId: "sess-1",
      runId: "run-1",
      workspaceRoot: workspace,
      permissionMode: "ask",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: (event) => {
        if (event.type === "hitl.request") {
          setTimeout(() => hitl.respond(event.requestId, "allow_session"), 10);
        }
      },
      runChildAgent: async () => "ok",
    };

    const editTool = catalog.get("fs_edit")!;
    const readTool = catalog.get("fs_read")!;

    // 1. Editing before reading MUST fail
    const failBeforeRead = await catalog.invokeWithGuards(
      editTool,
      { path: "hello.txt", oldString: "Black Mesa", newString: "Aperture" },
      ctx
    );
    expect(failBeforeRead.isError).toBe(true);
    expect(failBeforeRead.output).toContain("Read-before-write guard");

    // 2. Read then edit succeeds (with HITL approval)
    const readRes = await catalog.invokeWithGuards(readTool, { path: "hello.txt" }, ctx);
    expect(readRes.isError).toBe(false);
    expect(readRes.output).toContain("Hello Black Mesa");

    const editRes = await catalog.invokeWithGuards(
      editTool,
      { path: "hello.txt", oldString: "Black Mesa", newString: "Aperture" },
      ctx
    );
    expect(editRes.isError).toBe(false);
    expect(fs.readFileSync(sampleFile, "utf8")).toBe("Hello Aperture\n");
  });

  it("exposes working Hono REST API endpoints", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    vault.reindexAll();
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog: catalog,
      hitlGate: hitl,
    });

    const healthRes = await app.request("/api/health");
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; name: string };
    expect(health.ok).toBe(true);
    expect(health.name).toBe("GLaDOS");

    const createSessionRes = await app.request("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Test Chamber 01" }),
    });
    expect(createSessionRes.status).toBe(201);

    const agentsRes = await app.request("/api/agents");
    const agentsBody = (await agentsRes.json()) as { agents: Array<{ name: string }> };
    expect(agentsBody.agents.length).toBeGreaterThanOrEqual(3);
  });

  it("handles OAuth subscription helpers (OpenAI Codex JWT, Copilot proxy-ep, Anthropic setup-token)", () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauth = new OAuthManager(secrets);

    // Build synthetic JWT payload
    const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        exp: 1900000000,
        "https://api.openai.com/profile": { email: "chell@aperture.science" },
        "https://api.openai.com/auth": {
          chatgpt_account_id: "acct_aperture_01",
          chatgpt_plan_type: "plus",
        },
      })
    ).toString("base64url");
    const fakeJwt = `${header}.${payload}.sig`;

    const decoded = decodeOpenAICodexJwt(fakeJwt);
    expect(decoded.email).toBe("chell@aperture.science");
    expect(decoded.accountId).toBe("acct_aperture_01");
    expect(decoded.planType).toBe("plus");

    oauth.saveCredential({
      providerId: "openai-codex",
      accessToken: fakeJwt,
      refreshToken: "rt_test",
      email: decoded.email,
      planType: decoded.planType,
      accountId: decoded.accountId,
      updatedAt: Date.now(),
    });
    expect(oauth.getStatusSummary("openai-codex")).toEqual({
      connected: true,
      label: "chell@aperture.science (plus)",
    });

    // Codex Responses body normalization (store:false + lifted instructions)
    const normalized = JSON.parse(
      normalizeCodexResponsesBody(
        JSON.stringify({
          model: "gpt-5.4",
          input: [
            { role: "system", content: "You are GLaDOS." },
            { role: "user", content: "Hello" },
          ],
        })
      )
    ) as { store: boolean; instructions: string; input: Array<{ role: string }> };
    expect(normalized.store).toBe(false);
    expect(normalized.instructions).toBe("You are GLaDOS.");
    expect(normalized.input).toHaveLength(1);
    expect(normalized.input[0]?.role).toBe("user");

    // Copilot proxy-ep derivation & Anthropic setup-token detection
    expect(
      deriveCopilotBaseUrlFromToken("tid=123;proxy-ep=proxy.individual.githubcopilot.com;exp=999")
    ).toBe("https://api.individual.githubcopilot.com");
    expect(isAnthropicOAuthToken("sk-ant-oat01-example-token")).toBe(true);
    expect(isAnthropicOAuthToken("sk-ant-api03-example-key")).toBe(false);
  });

  it("parses claude-cli and gemini-cli JSONL streams and GLaDOS tool-call blocks", () => {
    const claudeDelta = parseClaudeCliJsonLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hello Chell" },
        },
      })
    );
    expect(claudeDelta.deltaText).toBe("Hello Chell");

    const claudeResult = parseClaudeCliJsonLine(
      JSON.stringify({
        type: "result",
        is_error: false,
        result: "Final text",
        usage: { input_tokens: 120, output_tokens: 45 },
      })
    );
    expect(claudeResult.fallbackFullText).toBe("Final text");
    expect(claudeResult.usage).toEqual({ promptTokens: 120, completionTokens: 45 });

    const geminiDelta = parseGeminiCliJsonLine(
      JSON.stringify({
        type: "message",
        role: "assistant",
        delta: true,
        content: "Testing Aperture",
      })
    );
    expect(geminiDelta.deltaText).toBe("Testing Aperture");

    const extracted = extractGladosToolCalls(
      'Voy a buscar en tu vault.\n```glados-tool-call\n{"name":"vault_search","args":{"query":"portal"}}\n```'
    );
    expect(extracted.cleanedText).toBe("Voy a buscar en tu vault.");
    expect(extracted.toolCalls).toHaveLength(1);
    expect(extracted.toolCalls[0]?.toolName).toBe("vault_search");
    expect(JSON.parse(extracted.toolCalls[0]!.args)).toEqual({ query: "portal" });

    // Verify ModelResolver resolves both CLI backends cleanly
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauth = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauth);
    const resolver = new ModelResolver(configStore, secrets, oauth);
    expect(resolver.resolve("claude-cli/sonnet").providerId).toBe("claude-cli");
    expect(resolver.resolve("gemini-cli/gemini-2.5-flash").providerId).toBe("gemini-cli");

    // Verify multimodal image serialization for claude-cli stream-json vision
    const serialized = serializePromptForCli([
      {
        role: "user",
        content: [
          { type: "text", text: "What is on screen?" },
          { type: "image", image: new Uint8Array([137, 80, 78, 71]), mimeType: "image/png" },
        ],
      },
    ]);
    expect(serialized.images).toHaveLength(1);
    const streamInput = JSON.parse(buildClaudeStreamJsonInput(serialized)) as {
      type: string;
      message: { role: string; content: Array<{ type: string; source?: { media_type: string; data: string } }> };
    };
    expect(streamInput.type).toBe("user");
    expect(streamInput.message.content[1]?.type).toBe("image");
    expect(streamInput.message.content[1]?.source?.media_type).toBe("image/png");
    expect(streamInput.message.content[1]?.source?.data).toBe(
      Buffer.from([137, 80, 78, 71]).toString("base64")
    );
  });

  it("enforces desktopMode safety gates (off / observe) and translates hotkeys", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const configStore = new ConfigStore(paths, secrets);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);

    expect(translateHotkeyToSendKeys("ctrl+c")).toBe("^c");
    expect(translateHotkeyToSendKeys("alt+f4")).toBe("%{F4}");
    expect(translateHotkeyToSendKeys("ctrl+shift+enter")).toBe("^+{ENTER}");

    const clickTool = catalog.get("desktop_click")!;
    const clickElementTool = catalog.get("desktop_click_element")!;
    const typeIntoTool = catalog.get("desktop_type_into")!;
    const readElementTool = catalog.get("desktop_read_element")!;
    const moveWindowTool = catalog.get("desktop_move_window")!;
    const listTool = catalog.get("desktop_list_windows")!;

    expect(clickElementTool.descriptor.readOnly).toBe(false);
    expect(typeIntoTool.descriptor.readOnly).toBe(false);
    expect(readElementTool.descriptor.readOnly).toBe(true);
    expect(moveWindowTool.descriptor.readOnly).toBe(false);

    const baseCtx: ToolExecutionContext = {
      sessionId: "sess-desk",
      runId: "run-desk",
      workspaceRoot: tmpDir,
      permissionMode: "auto",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
    };

    // OFF blocks even read-only desktop tools
    const offRes = await catalog.invokeWithGuards(listTool, {}, baseCtx);
    expect(offRes.isError).toBe(true);
    expect(offRes.output).toContain("Desktop mode is OFF");

    // OBSERVE blocks mutating desktop tools (desktop_click & desktop_type_into)
    const obsRes = await catalog.invokeWithGuards(
      clickTool,
      { x: 10, y: 10 },
      { ...baseCtx, desktopMode: "observe" }
    );
    expect(obsRes.isError).toBe(true);
    expect(obsRes.output).toContain("OBSERVE");

    const obsTypeRes = await catalog.invokeWithGuards(
      typeIntoTool,
      { query: "Escribir un mensaje", text: "hola" },
      { ...baseCtx, desktopMode: "observe" }
    );
    expect(obsTypeRes.isError).toBe(true);
    expect(obsTypeRes.output).toContain("OBSERVE");
  });

  it("converts PCM16 audio and filters Whisper silence hallucinations", () => {
    const pcm = new Int16Array([0, 16384, -32768, 32767]);
    const float32 = pcm16ToFloat32(pcm.buffer);
    expect(float32.length).toBe(4);
    expect(float32[0]).toBeCloseTo(0, 4);
    expect(float32[1]).toBeCloseTo(0.5, 4);
    expect(float32[2]).toBeCloseTo(-1, 4);
    expect(float32[3]).toBeCloseTo(1, 3);

    expect(cleanWhisperTranscript("[BLANK_AUDIO]")).toBe("");
    expect(cleanWhisperTranscript("  (música)  ")).toBe("");
    expect(cleanWhisperTranscript("Abre WhatsApp por favor")).toBe("Abre WhatsApp por favor");

    // Neural TTS helpers
    expect(sanitizeTextForTts("# Hola **Kanko** [[Vault/Nota|Nota]] `cmd`")).toBe("Hola Kanko Nota cmd");
    expect(formatEdgeRate(1.15)).toBe("+15%");
    expect(formatEdgeRate(0.8)).toBe("-20%");
    expect(formatEdgePitch(0.9)).toBe("-5Hz");
    const ttsSvc = new NeuralTtsService();
    expect(ttsSvc.listVoices().some((v) => v.id === "es-ES-ElviraNeural")).toBe(true);
  });

  it("discovers, imports, toggles, and exposes agentskills.io SKILL.md skills via tools and REST API", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const wsDir = path.join(tmpDir, "workspace");
    fs.mkdirSync(path.join(wsDir, ".agents", "skills", "repo-lint"), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, ".agents", "skills", "repo-lint", "SKILL.md"),
      "---\nname: repo-lint\ndescription: Lint the current repository\ntags:\n  - ci\n---\n\nRun npm run typecheck.\n",
      "utf8"
    );

    const skills = new SkillsRegistry(paths.skillsDir, () => wsDir);
    const summaries = skills.listSummaries();
    expect(summaries.some((s) => s.name === "whatsapp-desktop" && s.source === "glados")).toBe(true);
    expect(summaries.some((s) => s.name === "daily-briefing")).toBe(true);
    expect(summaries.some((s) => s.name === "find-skills")).toBe(true);
    expect(summaries.some((s) => s.name === "skill-creator")).toBe(true);
    expect(summaries.some((s) => s.name === "repo-lint" && s.source === "workspace")).toBe(true);

    // Verify skills.sh spec parser handles all common formats
    expect(parseSkillsShSpec("vercel-labs/skills@find-skills")).toMatchObject({
      kind: "github",
      owner: "vercel-labs",
      repo: "skills",
      skillId: "find-skills",
    });
    expect(parseSkillsShSpec("https://skills.sh/vercel-labs/agent-skills/react-best-practices")).toMatchObject({
      kind: "github",
      owner: "vercel-labs",
      repo: "agent-skills",
      skillId: "react-best-practices",
    });
    expect(parseSkillsShSpec("npx skills add anthropics/skills@pdf -g -y")).toMatchObject({
      kind: "github",
      owner: "anthropics",
      repo: "skills",
      skillId: "pdf",
    });
    expect(parseSkillsShSpec("vercel-react-kit.surge.sh/find-skills")).toMatchObject({
      kind: "well-known",
      source: "vercel-react-kit.surge.sh",
      skillId: "find-skills",
    });

    // Import raw SKILL.md
    const imported = skills.importRawMarkdown(
      "---\nname: Coffee Timer\ndescription: Brew coffee properly\n---\n\nBoil water for 3 minutes."
    );
    expect(imported.name).toBe("coffee-timer");
    expect(skills.get("coffee-timer")?.instructions).toContain("Boil water");

    // Toggle off & verify enabled list excludes it
    skills.setEnabled("coffee-timer", false);
    expect(skills.listEnabledSummaries().some((s) => s.name === "coffee-timer")).toBe(false);

    // Verify tool execution (skill_read + skill_save)
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl, skills);

    const ctx: ToolExecutionContext = {
      sessionId: "sess-skills",
      runId: "run-skills",
      workspaceRoot: wsDir,
      permissionMode: "auto",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
    };

    const readRes = await catalog.invokeWithGuards(
      catalog.get("skill_read")!,
      { name: "whatsapp-desktop" },
      ctx
    );
    expect(readRes.isError).toBe(false);
    expect(readRes.output).toContain("desktop_type_into");

    // Delete custom skill
    expect(skills.delete("coffee-timer")).toBe(true);
    expect(skills.get("coffee-timer")).toBeUndefined();
  });

  it("connects to a real stdio MCP server, discovers tools, executes through HITL guards, and imports mcpServers JSON", async () => {
    const paths = resolveGladosPaths(tmpDir);

    // 1. Verify Claude Desktop / Cursor mcpServers JSON import parser
    const imported = parseMcpServersJsonImport(
      JSON.stringify({
        mcpServers: {
          Context7: { command: "npx", args: ["-y", "@upstash/context7-mcp"] },
          RemoteDocs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer demo" } },
        },
      })
    );
    expect(imported).toHaveLength(2);
    expect(imported[0]).toMatchObject({ name: "context7", transport: "stdio", command: "npx" });
    expect(imported[1]).toMatchObject({
      name: "remotedocs",
      transport: "http",
      url: "https://example.com/mcp",
    });

    // 2. Write a minimal real MCP stdio server script (zero external network needed)
    const req = createRequire(import.meta.url);
    const mcpServerUrl = pathToFileURL(
      req.resolve("@modelcontextprotocol/sdk/server/mcp.js")
    ).href;
    const mcpStdioUrl = pathToFileURL(
      req.resolve("@modelcontextprotocol/sdk/server/stdio.js")
    ).href;
    const zodUrl = pathToFileURL(req.resolve("zod")).href;
    const serverScript = path.join(tmpDir, "mock-mcp-server.mjs");
    fs.writeFileSync(
      serverScript,
      `import { McpServer } from ${JSON.stringify(mcpServerUrl)};
import { StdioServerTransport } from ${JSON.stringify(mcpStdioUrl)};
import { z } from ${JSON.stringify(zodUrl)};
const server = new McpServer({ name: "aperture-mock", version: "1.0.0" });
server.registerTool(
  "echo_chamber",
  {
    description: "Echoes a test message inside Aperture Science",
    inputSchema: { message: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ message }) => ({
    content: [{ type: "text", text: "ECHO: " + message }],
  })
);
const transport = new StdioServerTransport();
await server.connect(transport);
`,
      "utf8"
    );

    const mcp = new McpManager(paths.mcpConfigFile);
    try {
      const status = await mcp.upsertServer(
        {
          name: "aperture",
          transport: "stdio",
          enabled: true,
          command: process.execPath,
          args: [serverScript],
          env: {},
          cwd: process.cwd(),
          headers: {},
          requireApproval: true,
        },
        true
      );
      expect(status.status).toBe("connected");
      expect(status.toolCount).toBe(1);
      expect(status.tools[0]?.fullName).toBe("mcp__aperture__echo_chamber");
      expect(status.tools[0]?.readOnlyHint).toBe(true);

      // Verify invocation via ToolCatalog guards (readOnlyHint skips HITL even in ask mode)
      const secrets = new SecretsStore(paths.secretsFile);
      const oauthManager = new OAuthManager(secrets);
      const configStore = new ConfigStore(paths, secrets, oauthManager);
      db = new GladosDatabase(paths.dbFile);
      vault = new VaultService(configStore.get().vaultPath, db);
      const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
      const hitl = new HitlGate();
      const catalog = new ToolCatalog(vault, registry, hitl, undefined, mcp);

      const ctx: ToolExecutionContext = {
        sessionId: "sess-mcp",
        runId: "run-mcp",
        workspaceRoot: tmpDir,
        permissionMode: "ask",
        desktopMode: "off",
        readFiles: new Map(),
        depth: 0,
        emit: () => {},
        runChildAgent: async () => "ok",
      };

      const callRes = await catalog.invokeMcpToolWithGuards(
        "mcp__aperture__echo_chamber",
        { message: "The cake is a lie" },
        ctx
      );
      expect(callRes.isError).toBe(false);
      expect(callRes.output).toBe("ECHO: The cake is a lie");
    } finally {
      await mcp.closeAll();
    }
  });

  it("manages Vault subfolders, note moves, and multi-hop neural graph traversal", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    vault.reindexAll();

    // Create nested domain folders
    expect(vault.createFolder("Empresa/Clientes")).toBe("Empresa/Clientes");
    expect(vault.createFolder("Flujos")).toBe("Flujos");
    expect(vault.listFolders()).toContain("Empresa/Clientes");
    expect(vault.listFolders()).toContain("Flujos");

    // Create linked notes across domains (neural chain: Cliente-Acme -> Proyecto-X -> Flujo-Deploy -> [[SinCrear]])
    vault.writeNote(
      "Empresa/Clientes/Acme.md",
      "---\ntitle: Cliente Acme\ntags: [crm, prioridad]\n---\nTrabajamos en [[Proyecto-X]]."
    );
    vault.writeNote(
      "Knowledge/Proyecto-X.md",
      "---\ntitle: Proyecto X\ntags: [prioridad]\n---\nUsa el flujo [[Flujos/Deploy]] y enlaza con [[PendienteFuturo]]."
    );
    vault.writeNote(
      "Flujos/Deploy.md",
      "---\ntitle: Flujo Deploy\ntags: [devops]\n---\nPasos de despliegue."
    );

    // Move note into a different folder
    const moved = vault.moveNote("Knowledge/Proyecto-X.md", "Empresa/Proyecto-X.md");
    expect(moved.path).toBe("Empresa/Proyecto-X.md");

    // Verify full graph (wikilinks + tag bridge + phantom node)
    const graph = vault.getGraph({ includeTagEdges: true, includePhantoms: true });
    expect(graph.nodes.some((n) => n.path === "Empresa/Proyecto-X.md" && n.topFolder === "Empresa")).toBe(true);
    expect(graph.nodes.some((n) => n.phantom && n.path === "pendientefuturo.md")).toBe(true);
    expect(
      graph.edges.some(
        (e) =>
          e.kind === "wikilink" &&
          e.source === "Empresa/Clientes/Acme.md" &&
          e.target === "Empresa/Proyecto-X.md"
      )
    ).toBe(true);
    expect(graph.edges.some((e) => e.kind === "tag" && e.label === "#prioridad")).toBe(true);

    // Verify 2-hop neural traversal from Acme reaches Deploy via Proyecto-X
    const traversal = vault.traverseConnections("Empresa/Clientes/Acme.md", 2);
    expect(traversal.connections.some((c) => c.path === "Empresa/Proyecto-X.md" && c.hop === 1)).toBe(true);
    expect(traversal.connections.some((c) => c.path === "Flujos/Deploy.md" && c.hop === 2)).toBe(true);

    // Verify vault_graph tool works cleanly
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);
    const graphRes = await catalog.invokeWithGuards(
      catalog.get("vault_graph")!,
      { path: "Empresa/Clientes/Acme.md", depth: 2 },
      {
        sessionId: "sess-vault-graph",
        runId: "run-vault-graph",
        workspaceRoot: tmpDir,
        permissionMode: "auto",
        desktopMode: "off",
        readFiles: new Map(),
        depth: 0,
        emit: () => {},
        runChildAgent: async () => "ok",
      }
    );
    expect(graphRes.isError).toBe(false);
    expect(graphRes.output).toContain("Flujos/Deploy.md");
  });

  it("parses 5-field cron expressions, fires scheduled & one-shot jobs, logs runs, and exposes cron_* tools", async () => {
    // 1. Test 5-field cron computation: Friday 2026-12-18 10:00 local -> next weekday 09:00 is Monday Dec 21
    const friday10am = new Date(2026, 11, 18, 10, 0, 0);
    const nextWeekday = new Date(computeNextCronRun("0 9 * * 1-5", friday10am));
    expect(nextWeekday.getDay()).toBe(1); // Monday
    expect(nextWeekday.getHours()).toBe(9);
    expect(nextWeekday.getMinutes()).toBe(0);

    // 2. Test scheduler execution, one-shot auto-disable, Daily Note append, and WS notification
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    vault.reindexAll();

    const emitted: Array<{ type: string; jobName?: string; speakResult?: boolean }> = [];
    const scheduler = new CronScheduler(
      db,
      vault,
      (evt) => {
        emitted.push(evt as { type: string; jobName?: string; speakResult?: boolean });
      },
      {
        customExecutor: async (job) => ({
          output: `Completado: ${job.prompt}`,
          sessionId: null,
        }),
      }
    );

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const reminder = scheduler.createJob({
      name: "Revisar pruebas",
      prompt: "Comprobar estado de la cámara de pruebas",
      scheduleType: "once",
      runAt: pastIso,
      speakResult: true,
      appendToDaily: true,
    });

    await scheduler.tick();
    // Wait briefly for async tick handler to finish
    await new Promise((r) => setTimeout(r, 80));

    const after = scheduler.findJob(reminder.id)!;
    expect(after.enabled).toBe(false);
    expect(after.nextRunAt).toBeNull();
    expect(after.lastStatus).toBe("ok");

    const runs = scheduler.listRuns(reminder.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.output).toContain("Comprobar estado");
    expect(emitted.some((e) => e.type === "cron.notification" && e.jobName === "Revisar pruebas" && e.speakResult)).toBe(true);

    // Verify Daily Note received the summary
    const todayIso = new Date().toISOString().slice(0, 10);
    const daily = vault.readNote(`Daily/${todayIso}.md`);
    expect(daily?.content).toContain("[Rutina: Revisar pruebas]");

    // 3. Test cron_* tools via ToolCatalog (ensuring allowMutations stays false for LLM-created jobs)
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);
    catalog.setCronScheduler(scheduler);

    const ctx: ToolExecutionContext = {
      sessionId: "sess-cron",
      runId: "run-cron",
      workspaceRoot: tmpDir,
      permissionMode: "ask",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
    };

    const createRes = await catalog.invokeWithGuards(
      catalog.get("cron_create")!,
      {
        name: "Briefing matutino",
        prompt: "/daily-briefing",
        scheduleType: "cron",
        cronExpr: "0 9 * * 1-5",
      },
      ctx
    );
    expect(createRes.isError).toBe(false);
    const createdJob = scheduler.findJob("Briefing matutino")!;
    expect(createdJob.allowMutations).toBe(false);

    const toggleRes = await catalog.invokeWithGuards(
      catalog.get("cron_toggle")!,
      { idOrName: "Briefing matutino", enabled: false },
      ctx
    );
    expect(toggleRes.isError).toBe(false);
    expect(scheduler.findJob(createdJob.id)?.enabled).toBe(false);

    const deleteRes = await catalog.invokeWithGuards(
      catalog.get("cron_delete")!,
      { idOrName: createdJob.id },
      ctx
    );
    expect(deleteRes.isError).toBe(false);
    expect(scheduler.findJob(createdJob.id)).toBeUndefined();
  });

  it("manages Telegram/WhatsApp/Discord/Teams configs, encrypted secrets, allowlists, and inbound sessions", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    db = new GladosDatabase(paths.dbFile);

    const channels = new ChannelManager(
      paths.channelsConfigFile,
      paths.channelsDir,
      secrets,
      db,
      {
        customExecutor: async ({ text }) => `GLaDOS reply: ${text}`,
      }
    );

    const initial = channels.listStatuses();
    expect(initial.map((c) => c.config.id)).toEqual(["telegram", "whatsapp", "discord", "teams"]);

    // Save encrypted token without starting network polling (enabled: false)
    const updated = await channels.updateChannel(
      "telegram",
      { enabled: false, allowedPeers: [] },
      { botToken: "123456:SECRET_TEST_TOKEN" }
    );
    expect(updated.hasSecrets.botToken).toBe(true);
    expect(secrets.get("channel:telegram:botToken")).toBe("123456:SECRET_TEST_TOKEN");

    // Unauthorized sender gets blocked and receives pairing hint
    const blockedReplies: string[] = [];
    await channels.handleInbound({
      channelId: "telegram",
      peerId: "99887766",
      peerName: "@kanko",
      replyTargetId: "99887766",
      text: "Hola GLaDOS",
      reply: async (t) => {
        blockedReplies.push(t);
      },
    });
    expect(blockedReplies[0]).toContain("99887766");
    expect(channels.listActivity("telegram")[0]?.direction).toBe("blocked");

    // Authorize peer in 1 call -> next inbound message succeeds and creates a persistent session
    await channels.authorizePeer("telegram", "99887766");
    const okReplies: string[] = [];
    await channels.handleInbound({
      channelId: "telegram",
      peerId: "99887766",
      peerName: "@kanko",
      replyTargetId: "99887766",
      text: "Estado de la cámara",
      reply: async (t) => {
        okReplies.push(t);
      },
    });
    expect(okReplies).toEqual(["GLaDOS reply: Estado de la cámara"]);
    expect(db.listSessions().some((s) => s.title.includes("[Telegram] @kanko"))).toBe(true);

    // WhatsApp self-chat allowed by default, and JID + text chunking helpers work
    expect(channels.isPeerAuthorized(channels.getConfig("whatsapp"), "34600112233", true)).toBe(true);
    expect(channels.isPeerAuthorized(channels.getConfig("whatsapp"), "34600999999", false)).toBe(false);
    expect(normalizeWhatsAppJid("+34 600-112-233")).toBe("34600112233@s.whatsapp.net");
    expect(splitTextChunks("word ".repeat(30), 40).every((c) => c.length <= 40)).toBe(true);

    // Phase 7: Downsample 48kHz -> 16kHz + /api/chat/attachments + voice note reply behavior
    const samples48k = new Float32Array(480);
    expect(downsampleFloat32(samples48k, 48000, 16000).length).toBe(160);

    const mockTts = {
      listVoices: () => [],
      synthesize: async () => Buffer.from("FAKE_MP3_BYTES"),
    } as unknown as NeuralTtsService;

    const voiceChannels = new ChannelManager(
      paths.channelsConfigFile,
      paths.channelsDir,
      secrets,
      db,
      {
        customExecutor: async ({ text }) => `Respuesta a: ${text}`,
        tts: mockTts,
      }
    );

    const audioSent: Buffer[] = [];
    await voiceChannels.handleInbound({
      channelId: "telegram",
      peerId: "99887766",
      peerName: "@kanko",
      replyTargetId: "99887766",
      text: "Hola desde audio",
      isVoiceMessage: true,
      reply: async () => {},
      replyAudio: async (buf) => {
        audioSent.push(buf);
      },
    });
    expect(audioSent).toHaveLength(1);
    expect(audioSent[0]?.toString("utf8")).toBe("FAKE_MP3_BYTES");

    // Verify /api/chat/attachments parses images and text documents
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    vault = new VaultService(configStore.get().vaultPath, db);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog: catalog,
      hitlGate: hitl,
    });

    const imgRes = await app.request("/api/chat/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "captura.png",
        mimeType: "image/png",
        dataBase64: Buffer.from("PNGDATA").toString("base64"),
      }),
    });
    expect(imgRes.status).toBe(200);
    const imgBody = (await imgRes.json()) as { attachment: { kind: string; name: string } };
    expect(imgBody.attachment.kind).toBe("image");

    const txtRes = await app.request("/api/chat/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "notas.txt",
        mimeType: "text/plain",
        dataBase64: Buffer.from("Contenido importante de Aperture").toString("base64"),
      }),
    });
    expect(txtRes.status).toBe(200);
    const txtBody = (await txtRes.json()) as { attachment: { kind: string; textContent: string } };
    expect(txtBody.attachment.kind).toBe("text");
    expect(txtBody.attachment.textContent).toContain("Aperture");
  });

  it("exposes channel_list & HITL-protected channel_send tools and builds valid Windows .ico & status", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl);

    const mockTts = {
      listVoices: () => [],
      synthesize: async () => Buffer.from("VOICE_CLIP"),
    } as unknown as NeuralTtsService;

    const channels = new ChannelManager(
      paths.channelsConfigFile,
      paths.channelsDir,
      secrets,
      db,
      { tts: mockTts }
    );
    catalog.setChannelManager(channels);

    const baseCtx: ToolExecutionContext = {
      sessionId: "sess-ch-tools",
      runId: "run-ch-tools",
      workspaceRoot: tmpDir,
      permissionMode: "deny",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
    };

    // 1. channel_list works read-only without approval even in deny mode
    const listRes = await catalog.invokeWithGuards(catalog.get("channel_list")!, {}, baseCtx);
    expect(listRes.isError).toBe(false);
    expect(listRes.output).toContain('"telegram"');
    expect(listRes.output).toContain('"whatsapp"');

    // 2. channel_send MUST be blocked in 'deny' mode (e.g. safe cron/remote turns)
    const sendTool = catalog.get("channel_send")!;
    expect(sendTool.descriptor.requiresApproval).toBe(true);
    expect(sendTool.risk).toBe("high");

    const denyRes = await catalog.invokeWithGuards(
      sendTool,
      { channelId: "telegram", targetId: "12345", text: "Hola" },
      { ...baseCtx, permissionMode: "deny" }
    );
    expect(denyRes.isError).toBe(true);
    expect(denyRes.output).toContain("denied");

    // 3. channel_send MUST emit hitl.request in 'ask' mode with clear summary
    const hitlEvents: Array<{ type: string; requestId?: string; summary?: string }> = [];
    const askPromise = catalog.invokeWithGuards(
      sendTool,
      { channelId: "telegram", targetId: "12345", text: "Aviso urgente", asVoice: true },
      {
        ...baseCtx,
        permissionMode: "ask",
        emit: (evt) => {
          hitlEvents.push(evt as { type: string; requestId?: string; summary?: string });
          if (evt.type === "hitl.request") {
            hitl.respond(evt.requestId, "deny");
          }
        },
      }
    );
    const askRes = await askPromise;
    expect(askRes.isError).toBe(true);
    expect(hitlEvents[0]?.type).toBe("hitl.request");
    expect(hitlEvents[0]?.summary).toContain("telegram");
    expect(hitlEvents[0]?.summary).toContain("12345");
    expect(hitlEvents[0]?.summary).toContain("con audio");

    // 4. When approved (or auto mode), disconnected channel fails gracefully
    const disconnectedRes = await catalog.invokeWithGuards(
      sendTool,
      { channelId: "telegram", targetId: "12345", text: "Hola" },
      { ...baseCtx, permissionMode: "auto" }
    );
    expect(disconnectedRes.isError).toBe(true);
    expect(disconnectedRes.output).toContain("no está conectado");

    // 5. Windows .ico generator produces a valid PNG-in-ICO header (00 00 01 00 01 00 + PNG sig at offset 22)
    const ico = buildApertureIcoBuffer();
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(1);
    expect(ico[6]).toBe(32);
    expect(ico[7]).toBe(32);
    expect(ico.readUInt32LE(18)).toBe(22);
    expect(ico.subarray(22, 26).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);

    // 6. WindowsIntegrationService inspects custom dirs cleanly without touching user's real Desktop/Startup
    const fakeDesktop = path.join(tmpDir, "Desktop");
    const fakeStartMenu = path.join(tmpDir, "Programs");
    const fakeStartup = path.join(tmpDir, "Startup");
    fs.mkdirSync(fakeDesktop, { recursive: true });
    fs.mkdirSync(fakeStartMenu, { recursive: true });
    fs.mkdirSync(fakeStartup, { recursive: true });

    const winSvc = new WindowsIntegrationService(paths.homeDir, tmpDir, {
      desktopDir: fakeDesktop,
      startMenuProgramsDir: fakeStartMenu,
      startupDir: fakeStartup,
    });
    const iconWritten = winSvc.ensureIconFile();
    expect(fs.existsSync(iconWritten)).toBe(true);

    const status = await winSvc.getStatus();
    expect(status.autoStartEnabled).toBe(false);
    expect(status.desktopShortcutExists).toBe(false);
    expect(status.startMenuShortcutExists).toBe(false);
    expect(status.iconPath).toBe(iconWritten);

    // Verify REST endpoint GET /api/system/windows
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      channelManager: channels,
      windowsIntegration: winSvc,
      toolCatalog: catalog,
      hitlGate: hitl,
    });
    const winRes = await app.request("/api/system/windows");
    expect(winRes.status).toBe(200);
    const winJson = (await winRes.json()) as { status: { iconPath: string; autoStartEnabled: boolean } };
    expect(winJson.status.iconPath).toBe(iconWritten);
    expect(winJson.status.autoStartEnabled).toBe(false);
  });

  it("consolidates recent chats into the Vault, configures nightly cron, and serves unified Ctrl+K search & telemetry", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    vault.reindexAll();

    const skills = new SkillsRegistry(paths.skillsDir, () => tmpDir);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const catalog = new ToolCatalog(vault, registry, hitl, skills);
    const scheduler = new CronScheduler(db, vault, () => {});
    catalog.setCronScheduler(scheduler);

    // Seed a user conversation and a vault note
    const session = db.createSession({ title: "Arquitectura PortalGun" });
    db.appendMessage({
      sessionId: session.id,
      role: "user",
      content: "Recuerda que el proyecto PortalGun usa TypeScript y se despliega en Aperture Cloud.",
    });
    db.appendMessage({
      sessionId: session.id,
      role: "assistant",
      content: "Anotado: PortalGun corre en TypeScript sobre Aperture Cloud.",
    });
    vault.writeNote(
      "Proyectos/PortalGun.md",
      "---\ntitle: Proyecto PortalGun\ntags: [portalgun, typescript]\n---\nUsa [[Aperture-Cloud]]."
    );
    scheduler.createJob({
      name: "Chequeo PortalGun",
      prompt: "Revisar logs de PortalGun",
      scheduleType: "cron",
      cronExpr: "0 10 * * *",
    });

    // 1. Living Brain MemoryConsolidator with deterministic mock runner that creates a linked note
    const consolidator = new MemoryConsolidator(paths.homeDir, db, vault, {
      customRunner: async ({ userPrompt }) => {
        expect(userPrompt).toContain("PortalGun");
        vault!.writeNote(
          "Knowledge/Aperture-Cloud.md",
          "---\ntitle: Aperture Cloud\ntags: [infra]\n---\nAloja [[Proyectos/PortalGun]]."
        );
        return "- Creada nota Knowledge/Aperture-Cloud.md enlazada con [[Proyectos/PortalGun]].";
      },
    });
    consolidator.setCronScheduler(scheduler);
    catalog.setMemoryConsolidator(consolidator);

    expect(consolidator.getStatus().pendingMessages).toBe(2);

    const consRes = await consolidator.consolidate();
    expect(consRes.skipped).toBe(false);
    expect(consRes.messagesAnalyzed).toBe(2);
    expect(consRes.sessionsAnalyzed).toBe(1);
    expect(consRes.notesTouched).toContain("Knowledge/Aperture-Cloud.md");
    expect(consolidator.getStatus().pendingMessages).toBe(0);

    // Subsequent consolidate with no new messages skips cleanly
    const secondRes = await consolidator.consolidate();
    expect(secondRes.skipped).toBe(true);

    // Toggle nightly schedule ON then OFF
    const nightlyOn = consolidator.configureNightlySchedule({ enabled: true });
    expect(nightlyOn.nightlyEnabled).toBe(true);
    expect(nightlyOn.nightlyJobId).toBeTruthy();

    const nightlyOff = consolidator.configureNightlySchedule({ enabled: false });
    expect(nightlyOff.nightlyEnabled).toBe(false);

    // Verify vault_consolidate tool works via ToolCatalog
    const toolRes = await catalog.invokeWithGuards(
      catalog.get("vault_consolidate")!,
      {},
      {
        sessionId: "sess-cons",
        runId: "run-cons",
        workspaceRoot: tmpDir,
        permissionMode: "deny",
        desktopMode: "off",
        readFiles: new Map(),
        depth: 0,
        emit: () => {},
        runChildAgent: async () => "ok",
      }
    );
    expect(toolRes.isError).toBe(false);
    expect(toolRes.output).toContain('"skipped": true');

    // 2. Unified Global Search (/api/search) & System Telemetry (/api/system/telemetry)
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      skillsRegistry: skills,
      cronScheduler: scheduler,
      memoryConsolidator: consolidator,
      toolCatalog: catalog,
      hitlGate: hitl,
    });

    const searchRes = await app.request("/api/search?q=PortalGun");
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      chats: Array<{ sessionId: string; sessionTitle: string }>;
      vault: Array<{ path: string }>;
      cron: Array<{ name: string }>;
    };
    expect(searchJson.chats.some((c) => c.sessionId === session.id)).toBe(true);
    expect(searchJson.vault.some((v) => v.path === "Proyectos/PortalGun.md")).toBe(true);
    expect(searchJson.cron.some((j) => j.name === "Chequeo PortalGun")).toBe(true);

    const telRes = await app.request("/api/system/telemetry");
    expect(telRes.status).toBe(200);
    const telJson = (await telRes.json()) as {
      telemetry: {
        daemonOnline: boolean;
        vaultNotes: number;
        sessionsCount: number;
        lastConsolidationAt: string | null;
      };
    };
    expect(telJson.telemetry.daemonOnline).toBe(true);
    expect(telJson.telemetry.vaultNotes).toBeGreaterThanOrEqual(2);
    expect(telJson.telemetry.sessionsCount).toBeGreaterThanOrEqual(1);
    expect(telJson.telemetry.lastConsolidationAt).toBeTruthy();
  });

  it("matches Wake Word phrases with phonetic tolerance, extracts inline commands, and avoids false positives", () => {
    // Plain wake phrase without trailing command
    expect(matchWakeWord("Hey GLaDOS")).toMatchObject({ matched: true, command: "" });
    expect(matchWakeWord("¡Oye, GLaDOS!")).toMatchObject({ matched: true, command: "" });

    // Wake phrase + inline command in a single utterance
    const inline = matchWakeWord("Oye GLaDOS, ¿qué hora es en Madrid?");
    expect(inline.matched).toBe(true);
    expect(inline.command).toBe("qué hora es en Madrid?");

    // Common Whisper ES phonetic variants when paired with wake prefix
    const phonetic1 = matchWakeWord("Oye Gladys, abre WhatsApp");
    expect(phonetic1.matched).toBe(true);
    expect(phonetic1.command).toBe("abre WhatsApp");

    const phonetic2 = matchWakeWord("Hey grados pon música");
    expect(phonetic2.matched).toBe(true);
    expect(phonetic2.command).toBe("pon música");

    const phonetic3 = matchWakeWord("Oye, la dos, dime la hora");
    expect(phonetic3.matched).toBe(true);
    expect(phonetic3.command).toBe("dime la hora");

    const phonetic4 = matchWakeWord("Oye lados");
    expect(phonetic4.matched).toBe(true);
    expect(phonetic4.command).toBe("");

    // Fuzzy phonetic match after explicit wake prefix
    const phonetic5 = matchWakeWord("Oye Galados abre el navegador");
    expect(phonetic5.matched).toBe(true);
    expect(phonetic5.command).toBe("abre el navegador");

    // Fast Spanish speech phonetic fusions ("Oye GLaDOS" -> "Hoy helados" / "Oye helados")
    expect(matchWakeWord("Hoy helados").matched).toBe(true);
    expect(matchWakeWord("Oye helados, qué hora es")).toMatchObject({
      matched: true,
      command: "qué hora es",
    });

    // Must NOT false-trigger on everyday Spanish phrases containing "grados" or greetings
    expect(matchWakeWord("Hoy hace 22 grados en Madrid").matched).toBe(false);
    expect(matchWakeWord("Buenos días, qué tal todo").matched).toBe(false);
    expect(matchWakeWord("").matched).toBe(false);

    // Custom user wake phrase
    const custom = matchWakeWord("Oye Jarvis, enciende las luces", ["oye jarvis"]);
    expect(custom.matched).toBe(true);
    expect(custom.command).toBe("enciende las luces");

    // Local acoustic MFCC + DTW wake matcher: similar voiced sweep matches, distinct spectrum rejects
    const makeSweep = (f0: number, f1: number, durSec: number, gain = 0.4) => {
      const len = Math.floor(16000 * durSec);
      const buf = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const t = i / 16000;
        const frac = i / len;
        const freq = f0 + (f1 - f0) * frac;
        buf[i] =
          gain *
          (Math.sin(2 * Math.PI * freq * t) + 0.5 * Math.sin(2 * Math.PI * freq * 2.1 * t));
      }
      return buf;
    };

    const refClip = makeSweep(260, 620, 0.75, 0.4);
    const similarFasterClip = makeSweep(265, 615, 0.65, 0.25); // faster + quieter
    const differentClip = makeSweep(1400, 320, 0.72, 0.4); // completely different spectral contour

    const tpl = {
      id: "tpl-1",
      label: "Oye GLaDOS",
      createdAt: new Date().toISOString(),
      durationSec: 0.75,
      frames: extractMfccSequence(refClip),
    };
    expect(tpl.frames.length).toBeGreaterThan(20);

    const sameRes = matchAcousticWake(similarFasterClip, [tpl], 0.28);
    const diffRes = matchAcousticWake(differentClip, [tpl], 0.28);
    expect(sameRes.matched).toBe(true);
    expect(sameRes.bestDistance).toBeLessThan(diffRes.bestDistance);
    expect(diffRes.matched).toBe(false);
  });

  it("resolves dynamic model context windows, protects system workers, and runs lossless compaction + transcript recall", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);

    // 1. ModelCatalogService & models.dev parser
    const parsedDev = parseModelsDevPayload({
      anthropic: {
        models: {
          "claude-sonnet-4-6": {
            id: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            tool_call: true,
            reasoning: true,
            modalities: { input: ["text", "image"] },
            limit: { context: 1_000_000, output: 64_000 },
            cost: { input: 3, output: 15 },
          },
        },
      },
    });
    expect(parsedDev).toHaveLength(1);
    expect(parsedDev[0]?.contextWindow).toBe(1_000_000);

    const catalogSvc = new ModelCatalogService(paths.modelsCatalogFile);
    expect(catalogSvc.getSpec("google/gemini-2.5-pro").contextWindow).toBe(1_048_576);
    expect(catalogSvc.getSpec("claude-cli/sonnet").contextWindow).toBeGreaterThanOrEqual(200_000);
    expect(catalogSvc.getSpec("openai/gpt-4.1").contextWindow).toBeGreaterThanOrEqual(1_000_000);

    // 2. Internal System Worker agents are protected and allow model assignment
    const workers = registry.listSystemWorkers();
    expect(workers.map((w) => w.name)).toContain("system-compactor");
    expect(workers.map((w) => w.name)).toContain("system-memory-consolidator");
    expect(() => registry.delete("system-compactor")).toThrow();
    expect(() =>
      registry.save({
        name: "system-compactor",
        displayName: "Hack",
        description: "Hack",
        tools: [],
        instructions: "Hack",
      })
    ).toThrow();

    const updatedWorker = registry.setSystemAgentModel("system-compactor", "google/gemini-2.5-flash");
    expect(updatedWorker.model).toBe("google/gemini-2.5-flash");

    // 3. SessionCompactor: archives lossless transcript to disk, shrinks active tokens, and supports recall tools
    const session = db.createSession({ title: "Diseño API Aperture", modelOverride: "google/gemini-2.5-flash" });
    for (let i = 1; i <= 10; i++) {
      db.appendMessage({
        sessionId: session.id,
        role: i % 2 === 1 ? "user" : "assistant",
        content:
          i === 3
            ? "Decisión crítica: el código secreto del reactor es APERTURE-9942-DELTA y el puerto interno es 8443."
            : `Mensaje de prueba número ${i} con contexto detallado sobre la arquitectura del sistema ${"x".repeat(220)}`,
      });
    }

    const compactor = new SessionCompactor(
      paths.transcriptsDir,
      configStore,
      db,
      catalogSvc,
      registry,
      {
        customSummarizer: async ({ userPrompt }) => {
          expect(userPrompt).toContain("APERTURE-9942-DELTA");
          return "## Objetivo y Contexto\nDiseño API Aperture.\n\n## Decisiones y Preferencias\nPuerto interno 8443.";
        },
      }
    );

    const beforeStatus = await compactor.getContextStatus(session.id);
    expect(beforeStatus.totalMessages).toBe(10);
    expect(beforeStatus.activeMessages).toBe(10);
    expect(beforeStatus.contextWindow).toBe(1_048_576);

    const { compaction, contextStatus } = await compactor.compactSession({
      sessionId: session.id,
      focus: "conserva decisiones de puertos",
      trigger: "manual",
      keepRecentMessages: 4,
      force: true,
    });

    expect(compaction.compactedCount).toBe(6);
    expect(fs.existsSync(compaction.transcriptPath)).toBe(true);
    expect(contextStatus.totalMessages).toBe(10); // Lossless in SQLite!
    expect(contextStatus.activeMessages).toBe(4); // Only recent tail active!
    expect(contextStatus.estimatedTokens).toBeLessThan(beforeStatus.estimatedTokens);
    expect(isContextOverflowError(new Error("maximum context length exceeded"))).toBe(true);

    // 4. Transcript recall tools via ToolCatalog recover exact archived detail
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setSessionCompactor(compactor);

    const ctx: ToolExecutionContext = {
      sessionId: session.id,
      runId: "run-compact-test",
      workspaceRoot: tmpDir,
      permissionMode: "deny",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
    };

    const searchRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("session_search_transcript")!,
      { query: "APERTURE-9942-DELTA" },
      ctx
    );
    expect(searchRes.isError).toBe(false);
    expect(searchRes.output).toContain("APERTURE-9942-DELTA");

    const readRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("session_read_transcript")!,
      { offset: 1, limit: 40 },
      ctx
    );
    expect(readRes.isError).toBe(false);
    expect(readRes.output).toContain("Diseño API Aperture");

    // 5. Verify REST endpoints (/api/models/catalog, /api/sessions/:id/context, /api/sessions/:id/transcript)
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      modelCatalog: catalogSvc,
      agentRegistry: registry,
      sessionCompactor: compactor,
      toolCatalog,
      hitlGate: hitl,
    });

    const catRes = await app.request("/api/models/catalog?model=google/gemini-2.5-pro");
    expect(catRes.status).toBe(200);
    const catJson = (await catRes.json()) as { spec: { contextWindow: number } };
    expect(catJson.spec.contextWindow).toBe(1_048_576);

    const ctxRes = await app.request(`/api/sessions/${session.id}/context`);
    expect(ctxRes.status).toBe(200);
    const ctxJson = (await ctxRes.json()) as { status: { activeMessages: number }; compactions: unknown[] };
    expect(ctxJson.status.activeMessages).toBe(4);
    expect(ctxJson.compactions).toHaveLength(1);

    const trRes = await app.request(`/api/sessions/${session.id}/transcript`);
    expect(trRes.status).toBe(200);
    const trJson = (await trRes.json()) as { content: string };
    expect(trJson.content).toContain("APERTURE-9942-DELTA");

    // 6. ToolResultStore v2: ANSI stripping, adaptive window budget, Head+Tail preview & JSON extension
    expect(stripAnsiCodes("\u001b[31mERROR\u001b[0m: boom")).toBe("ERROR: boom");
    const store = new ToolResultStore(paths.toolResultsDir, 24_000);
    const hugeLog = `START_HEADER\n${"middle log line\n".repeat(700)}FINAL_CRITICAL_ERROR_LINE`;
    const offloaded = store.maybeOffload(session.id, "call-1", hugeLog, {
      toolName: "shell_exec",
      contextWindow: 16_384, // small local model -> adaptive 8000 char budget
    });
    expect(offloaded).toContain("KB");
    expect(offloaded).toContain("START_HEADER");
    expect(offloaded).toContain("FINAL_CRITICAL_ERROR_LINE");
    expect(offloaded).toContain("saved to ");
  });

  it("manages Multi-Workspace projects, GLADOS.md injection, safe git_* tools, and 3-mode Claude Code Rewind", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    // 1. Create a fake project directory with package.json, tsconfig.json, .git/HEAD, and GLADOS.md
    const projDir = path.join(tmpDir, "portal-app");
    fs.mkdirSync(path.join(projDir, ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, "package.json"),
      JSON.stringify({ name: "portal-app", dependencies: { react: "^19.0.0", vite: "^6.0.0" } })
    );
    fs.writeFileSync(path.join(projDir, "tsconfig.json"), "{}");
    fs.writeFileSync(path.join(projDir, ".git", "HEAD"), "ref: refs/heads/feat/portal-gun\n");
    fs.writeFileSync(
      path.join(projDir, "GLADOS.md"),
      "# Portal App Rules\nAlways test portals before firing.\n",
      "utf8"
    );
    const targetFile = path.join(projDir, "notes.txt");
    fs.writeFileSync(targetFile, "ORIGINAL_CONTENT_V1", "utf8");

    const stack = detectProjectStack(projDir);
    expect(stack.languages).toContain("TypeScript");
    expect(stack.frameworks).toContain("React");
    expect(stack.frameworks).toContain("Vite");
    expect(stack.isGitRepo).toBe(true);
    expect(stack.gitBranch).toBe("feat/portal-gun");
    expect(stack.instructionsFile).toBe("GLADOS.md");

    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const createdProj = projectManager.create({
      name: "Portal App",
      rootPath: projDir,
      description: "Proyecto de prueba multi-workspace",
      type: "software",
      defaultAgent: "coder",
    });
    expect(createdProj.stack?.gitBranch).toBe("feat/portal-gun");
    expect(projectManager.readLocalInstructions(createdProj)?.content).toContain("Always test portals");

    // 2. Verify safe read-only git_* tools are registered and require no approval
    for (const gitToolName of ["git_status", "git_diff", "git_log"]) {
      const def = toolCatalog.get(gitToolName);
      expect(def).toBeDefined();
      expect(def?.descriptor.category).toBe("git");
      expect(def?.descriptor.readOnly).toBe(true);
      expect(def?.descriptor.requiresApproval).toBe(false);
    }

    // 3. Test File Checkpoints + 3-mode Rewind via ToolCatalog + CheckpointManager
    const checkpointManager = new CheckpointManager(db);
    const session = db.createSession({
      title: "Portal App · Rewind Test",
      projectId: createdProj.id,
    });
    expect(session.projectId).toBe(createdProj.id);

    const u1 = db.appendMessage({ sessionId: session.id, role: "user", content: "Paso 1: inicial" });
    const a1 = db.appendMessage({ sessionId: session.id, role: "assistant", content: "Listo paso 1" });
    const u2 = db.appendMessage({ sessionId: session.id, role: "user", content: "Paso 2: edita notes.txt y crea extra.txt" });

    const readFiles: ToolExecutionContext["readFiles"] = new Map();
    const makeCtx = (anchorMessageId: string): ToolExecutionContext => ({
      sessionId: session.id,
      runId: "run-rewind",
      workspaceRoot: projDir,
      permissionMode: "auto",
      desktopMode: "off",
      readFiles,
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
      recordFileCheckpoint: (cp) => {
        checkpointManager.recordMutation({
          sessionId: session.id,
          messageId: anchorMessageId,
          ...cp,
        });
      },
    });

    // Read then edit notes.txt, and write a new file extra.txt during turn u2
    await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_read")!,
      { path: "notes.txt" },
      makeCtx(u2.id)
    );
    const editRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_edit")!,
      { path: "notes.txt", oldString: "ORIGINAL_CONTENT_V1", newString: "MODIFIED_V2" },
      makeCtx(u2.id)
    );
    expect(editRes.isError).toBe(false);

    const writeRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_write")!,
      { path: "extra.txt", content: "BRAND_NEW_FILE" },
      makeCtx(u2.id)
    );
    expect(writeRes.isError).toBe(false);
    expect(fs.readFileSync(targetFile, "utf8")).toBe("MODIFIED_V2");
    expect(fs.existsSync(path.join(projDir, "extra.txt"))).toBe(true);

    const a2 = db.appendMessage({ sessionId: session.id, role: "assistant", content: "Editado en paso 2" });
    expect(checkpointManager.listSessionCheckpoints(session.id)).toHaveLength(2);

    // Preview rewind to a1 (should affect u2 & a2 messages + both files)
    const preview = checkpointManager.previewRewind(session.id, a1.id);
    expect(preview.messagesToRemove).toBe(2);
    expect(preview.filesAffected).toHaveLength(2);
    expect(preview.filesAffected.find((f) => f.filePath.endsWith("notes.txt"))?.action).toBe("restore");
    expect(preview.filesAffected.find((f) => f.filePath.endsWith("extra.txt"))?.action).toBe("delete");

    // Mode A: files_only -> restores notes.txt & deletes extra.txt, keeps all 4 messages
    const filesOnlyRes = checkpointManager.executeRewind(session.id, a1.id, "files_only");
    expect(filesOnlyRes.removedMessages).toBe(0);
    expect(filesOnlyRes.restoredFiles).toHaveLength(1);
    expect(filesOnlyRes.deletedFiles).toHaveLength(1);
    expect(fs.readFileSync(targetFile, "utf8")).toBe("ORIGINAL_CONTENT_V1");
    expect(fs.existsSync(path.join(projDir, "extra.txt"))).toBe(false);
    expect(db.getMessages(session.id)).toHaveLength(4);

    // Re-apply an edit on u3 to test conversation_only & conversation_and_files via REST API
    const u3 = db.appendMessage({ sessionId: session.id, role: "user", content: "Paso 3: cambia notes.txt" });
    await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_read")!,
      { path: "notes.txt" },
      makeCtx(u3.id)
    );
    await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_edit")!,
      { path: "notes.txt", oldString: "ORIGINAL_CONTENT_V1", newString: "MODIFIED_V3" },
      makeCtx(u3.id)
    );
    db.appendMessage({ sessionId: session.id, role: "assistant", content: "Hecho paso 3" });

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      checkpointManager,
      toolCatalog,
      hitlGate: hitl,
    });

    // REST /api/projects + tree + file preview + instructions editor
    const listProjRes = await app.request("/api/projects");
    expect(listProjRes.status).toBe(200);
    const listProjJson = (await listProjRes.json()) as { projects: Array<{ id: string }> };
    expect(listProjJson.projects.some((p) => p.id === createdProj.id)).toBe(true);

    const treeRes = await app.request(`/api/projects/${createdProj.id}/tree`);
    expect(treeRes.status).toBe(200);
    const treeJson = (await treeRes.json()) as { entries: Array<{ name: string }> };
    expect(treeJson.entries.some((e) => e.name === "GLADOS.md")).toBe(true);
    expect(treeJson.entries.some((e) => e.name === ".git")).toBe(false);

    const fileRes = await app.request(`/api/projects/${createdProj.id}/file?path=GLADOS.md`);
    expect(fileRes.status).toBe(200);
    const fileJson = (await fileRes.json()) as { file: { content: string; isBinary: boolean } };
    expect(fileJson.file.isBinary).toBe(false);
    expect(fileJson.file.content).toContain("Always test portals");

    const saveInstrRes = await app.request(`/api/projects/${createdProj.id}/instructions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Updated Portal Rules\nKeep tests green.\n" }),
    });
    expect(saveInstrRes.status).toBe(200);
    expect(fs.readFileSync(path.join(projDir, "GLADOS.md"), "utf8")).toContain("Keep tests green.");

    // Git URL parsing for GitHub / GitLab / Bitbucket / SSH / shorthand + rejecting flags
    expect(parseGitRepoUrl("owner/my-app")).toEqual({
      normalizedUrl: "https://github.com/owner/my-app.git",
      repoName: "my-app",
      hostLabel: "GitHub",
    });
    expect(parseGitRepoUrl("https://gitlab.com/team/sub/service.git").hostLabel).toBe("GitLab");
    expect(parseGitRepoUrl("git@bitbucket.org:org/repo.git").repoName).toBe("repo");
    expect(() => parseGitRepoUrl("--upload-pack=evil")).toThrow();

    // Auto-create project folder inside configured projectsRootPath when rootPath is omitted
    const customProjectsRoot = path.join(tmpDir, "my-projects-root");
    configStore.update({ projectsRootPath: customProjectsRoot });
    const autoProj = projectManager.create({ name: "AutoFolderApp" });
    expect(autoProj.rootPath).toBe(path.join(customProjectsRoot, "AutoFolderApp"));
    expect(fs.existsSync(autoProj.rootPath)).toBe(true);

    // REST conversation_only rewind to a2: trims u3 & a3, keeps MODIFIED_V3 on disk
    const convOnlyRes = await app.request(`/api/sessions/${session.id}/rewind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetMessageId: a2.id, mode: "conversation_only" }),
    });
    expect(convOnlyRes.status).toBe(200);
    const convOnlyJson = (await convOnlyRes.json()) as {
      result: { removedMessages: number; restoredFiles: string[] };
      messages: unknown[];
    };
    expect(convOnlyJson.result.removedMessages).toBe(2);
    expect(convOnlyJson.result.restoredFiles).toHaveLength(0);
    expect(convOnlyJson.messages).toHaveLength(4);
    expect(fs.readFileSync(targetFile, "utf8")).toBe("MODIFIED_V3");

    // REST conversation_and_files rewind to u1: trims a1..a2 and restores notes.txt back to ORIGINAL_CONTENT_V1
    const bothRes = await app.request(`/api/sessions/${session.id}/rewind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetMessageId: u1.id, mode: "conversation_and_files" }),
    });
    expect(bothRes.status).toBe(200);
    const bothJson = (await bothRes.json()) as {
      result: { removedMessages: number; restoredFiles: string[] };
      messages: unknown[];
    };
    expect(bothJson.result.removedMessages).toBe(3);
    expect(bothJson.result.restoredFiles).toHaveLength(1);
    expect(bothJson.messages).toHaveLength(1);
    expect(fs.readFileSync(targetFile, "utf8")).toBe("ORIGINAL_CONTENT_V1");
  });

  it("creates, versions, streams, exports to Vault/Project, and deletes Live Canvas Artifacts", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const projectManager = new ProjectManager(paths.projectsFile, configStore);

    const projDir = path.join(tmpDir, "canvas-proj");
    fs.mkdirSync(projDir, { recursive: true });
    const proj = projectManager.create({
      name: "Canvas Proj",
      rootPath: projDir,
    });
    const session = db.createSession({
      title: "Canvas E2E",
      projectId: proj.id,
    });

    const emitted: Array<{ type: string; action?: string; artifact?: { id: string; version: number } }> = [];
    const readArtifactVersions = new Map<string, number>();
    const ctx: ToolExecutionContext = {
      sessionId: session.id,
      runId: "run-art",
      workspaceRoot: projDir,
      permissionMode: "deny", // Artifacts require no HITL approval
      desktopMode: "off",
      readFiles: new Map(),
      readArtifactVersions,
      depth: 0,
      emit: (evt) => {
        emitted.push(evt as { type: string; action?: string; artifact?: { id: string; version: number } });
      },
      runChildAgent: async () => "ok",
    };

    // 1. artifact_create -> v1 + chat.artifact event
    const createRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_create")!,
      {
        title: "Diagrama Aperture",
        type: "mermaid",
        content: "flowchart LR\n  A[Usuario] --> B[GLaDOS]\n",
      },
      ctx
    );
    expect(createRes.isError).toBe(false);
    const createdMeta = JSON.parse(createRes.output) as { artifactId: string; version: number };
    expect(createdMeta.version).toBe(1);
    expect(emitted.some((e) => e.type === "chat.artifact" && e.action === "created")).toBe(true);

    // 2. artifact_update -> v2 preserving v1 in history
    const updateRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_update")!,
      {
        artifactId: createdMeta.artifactId,
        content: "flowchart LR\n  A[Usuario] --> B[GLaDOS] --> C[Live Canvas]\n",
        summary: "Añadido nodo Live Canvas",
      },
      ctx
    );
    expect(updateRes.isError).toBe(false);
    const updatedMeta = JSON.parse(updateRes.output) as { version: number };
    expect(updatedMeta.version).toBe(2);
    expect(emitted.some((e) => e.type === "chat.artifact" && e.action === "updated")).toBe(true);

    // 3. artifact_list & artifact_read (latest v2 + historical v1)
    const listRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_list")!,
      {},
      ctx
    );
    expect(listRes.isError).toBe(false);
    expect(listRes.output).toContain("Diagrama Aperture");
    expect(listRes.output).toContain("v2");

    const readV2 = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_read")!,
      { artifactId: createdMeta.artifactId },
      ctx
    );
    expect(readV2.isError).toBe(false);
    expect(readV2.output).toContain("Live Canvas");

    const readV1 = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_read")!,
      { artifactId: createdMeta.artifactId, version: 1 },
      ctx
    );
    expect(readV1.isError).toBe(false);
    expect(readV1.output).toContain("A[Usuario] --> B[GLaDOS]");
    expect(readV1.output).not.toContain("Live Canvas");

    // 3b. Regression check: extractGladosToolCalls handles nested triple backticks (```mermaid) inside JSON strings
    const nestedFenceSample = [
      "Escribo el archivo markdown ahora.",
      "```glados-tool-call",
      JSON.stringify({
        name: "fs_write",
        args: {
          path: "docs/arquitectura.md",
          content: "# Arquitectura\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nListo.",
        },
      }),
      "```",
    ].join("\n");
    const extracted = extractGladosToolCalls(nestedFenceSample);
    expect(extracted.toolCalls).toHaveLength(1);
    expect(extracted.toolCalls[0]?.toolName).toBe("fs_write");
    expect(JSON.parse(extracted.toolCalls[0]!.args).content).toContain("```mermaid");
    expect(extracted.cleanedText).toBe("Escribo el archivo markdown ahora.");

    // 4. REST API: list, get with versions, save-to-vault, save-to-project (with traversal check), delete
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      toolCatalog,
      hitlGate: hitl,
    });

    const sessArtsRes = await app.request(`/api/sessions/${session.id}/artifacts`);
    expect(sessArtsRes.status).toBe(200);
    const sessArtsJson = (await sessArtsRes.json()) as { artifacts: Array<{ id: string; version: number }> };
    expect(sessArtsJson.artifacts).toHaveLength(1);
    expect(sessArtsJson.artifacts[0]?.version).toBe(2);

    const verRes = await app.request(`/api/artifacts/${createdMeta.artifactId}`);
    expect(verRes.status).toBe(200);
    const verJson = (await verRes.json()) as { versions: Array<{ version: number; content: string }> };
    expect(verJson.versions).toHaveLength(2);
    expect(verJson.versions[0]?.version).toBe(2);
    expect(verJson.versions[1]?.version).toBe(1);

    const saveVaultRes = await app.request(`/api/artifacts/${createdMeta.artifactId}/save-to-vault`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(saveVaultRes.status).toBe(200);
    const vaultNote = vault.readNote("Artifacts/diagrama-aperture.md");
    expect(vaultNote?.content).toContain("```mermaid");
    expect(vaultNote?.content).toContain("Live Canvas");

    const badSaveRes = await app.request(`/api/artifacts/${createdMeta.artifactId}/save-to-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relativePath: "../escape.mmd" }),
    });
    expect(badSaveRes.status).toBe(400);

    const saveProjRes = await app.request(`/api/artifacts/${createdMeta.artifactId}/save-to-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relativePath: "docs/aperture.mmd" }),
    });
    expect(saveProjRes.status).toBe(200);
    expect(fs.readFileSync(path.join(projDir, "docs", "aperture.mmd"), "utf8")).toContain("Live Canvas");

    // 5. Co-editing guard: user edits artifact via PUT -> v3 (author: "user")
    const userEditRes = await app.request(`/api/artifacts/${createdMeta.artifactId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "flowchart LR\n  A[Usuario] --> B[GLaDOS] --> C[Live Canvas] --> D[Nota del Usuario]\n",
        summary: "Añadido nodo manual por Juanjo",
      }),
    });
    expect(userEditRes.status).toBe(200);
    const userEditJson = (await userEditRes.json()) as {
      artifact: { version: number; lastEditedBy: string };
      versions: Array<{ version: number; author: string }>;
    };
    expect(userEditJson.artifact.version).toBe(3);
    expect(userEditJson.artifact.lastEditedBy).toBe("user");
    expect(userEditJson.versions[0]?.author).toBe("user");

    // Agent attempts blind artifact_update without reading v3 -> BLOCKED by conflict guard!
    const blindUpdateRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_update")!,
      {
        artifactId: createdMeta.artifactId,
        content: "flowchart LR\n  A --> B\n",
      },
      ctx
    );
    expect(blindUpdateRes.isError).toBe(true);
    expect(blindUpdateRes.output).toContain("artifact_read");

    // After reading v3, agent's artifact_update succeeds -> v4 (author: "assistant")
    const readV3 = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_read")!,
      { artifactId: createdMeta.artifactId },
      ctx
    );
    expect(readV3.isError).toBe(false);
    expect(readV3.output).toContain("Nota del Usuario");

    const mergedUpdateRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("artifact_update")!,
      {
        artifactId: createdMeta.artifactId,
        content:
          "flowchart LR\n  A[Usuario] --> B[GLaDOS] --> C[Live Canvas] --> D[Nota del Usuario] --> E[Merged]\n",
        summary: "Integrado nodo respetando edición del usuario",
      },
      ctx
    );
    expect(mergedUpdateRes.isError).toBe(false);
    expect(JSON.parse(mergedUpdateRes.output).version).toBe(4);

    // 6. Verify starter skill `live-canvas` is seeded automatically
    const skillsReg = new SkillsRegistry(paths.skillsDir, () => projDir);
    const canvasSkill = skillsReg.get("live-canvas");
    expect(canvasSkill).toBeDefined();
    expect(canvasSkill?.instructions).toContain("artifact_read");

    const delRes = await app.request(`/api/artifacts/${createdMeta.artifactId}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect(db.listArtifacts(session.id)).toHaveLength(0);
  });

  it("supports native web_search parsers, 2-mode Chat Fork (keep/restore files), and FinOps telemetry + daily alert", async () => {
    // 1. Offline web_search parsers (DuckDuckGo HTML + redirect unwrapping + Bing RSS)
    expect(
      unwrapDuckDuckGoUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.aperture.io%2Fglados&rut=123")
    ).toBe("https://docs.aperture.io/glados");

    const ddgHtml = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fguide">Aperture <b>Guide</b></a>
        <a class="result__snippet">Complete &amp; verified reference.</a>
      </div>
    `;
    const ddgHits = parseDuckDuckGoHtml(ddgHtml, 5);
    expect(ddgHits).toHaveLength(1);
    expect(ddgHits[0]?.title).toBe("Aperture Guide");
    expect(ddgHits[0]?.url).toBe("https://example.com/guide");
    expect(ddgHits[0]?.snippet).toContain("Complete & verified");

    const bingXml = `
      <rss><channel>
        <item><title>GLaDOS News</title><link>https://news.example.com/1</link><description>Testing summary</description></item>
      </channel></rss>
    `;
    const bingHits = parseBingRssXml(bingXml, 5);
    expect(bingHits).toHaveLength(1);
    expect(bingHits[0]?.url).toBe("https://news.example.com/1");

    // 2. Setup daemon services for Fork + FinOps + web_search tool check
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    configStore.update({ dailyCostAlertUsd: 1.0 });
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setConfigStore(configStore);
    toolCatalog.setSecretsStore(secrets);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const checkpointManager = new CheckpointManager(db);

    const webSearchDef = toolCatalog.get("web_search");
    expect(webSearchDef?.descriptor.category).toBe("web");
    expect(webSearchDef?.descriptor.readOnly).toBe(true);
    expect(webSearchDef?.descriptor.requiresApproval).toBe(false);

    // 3. Test Chat Fork (keep_files & restore_files)
    const workDir = path.join(tmpDir, "fork-ws");
    fs.mkdirSync(workDir, { recursive: true });
    const fileA = path.join(workDir, "app.ts");
    fs.writeFileSync(fileA, "export const v = 1;\n", "utf8");

    const origSess = db.createSession({ title: "Experimento Principal" });
    const m1 = db.appendMessage({ sessionId: origSess.id, role: "user", content: "Inicio" });
    const m2 = db.appendMessage({ sessionId: origSess.id, role: "assistant", content: "Punto estable" });
    db.createArtifact({
      sessionId: origSess.id,
      title: "Spec inicial",
      type: "markdown",
      content: "# Spec v1",
    });

    const m3 = db.appendMessage({ sessionId: origSess.id, role: "user", content: "Cambia app.ts a v2" });
    fs.writeFileSync(fileA, "export const v = 2;\n", "utf8");
    checkpointManager.recordMutation({
      sessionId: origSess.id,
      messageId: m3.id,
      toolName: "fs_edit",
      filePath: fileA,
      existedBefore: true,
      beforeContent: "export const v = 1;\n",
      afterContent: "export const v = 2;\n",
    });
    db.appendMessage({ sessionId: origSess.id, role: "assistant", content: "Actualizado a v2" });

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      checkpointManager,
      toolCatalog,
      hitlGate: hitl,
    });

    // Fork A: keep_files from m2 -> new session has 2 msgs + 1 artifact, disk stays v=2
    const keepRes = await app.request(`/api/sessions/${origSess.id}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetMessageId: m2.id,
        fileMode: "keep_files",
        title: "Rama Conservando Disk",
      }),
    });
    expect(keepRes.status).toBe(201);
    const keepJson = (await keepRes.json()) as {
      result: {
        session: { id: string; title: string };
        copiedMessages: number;
        copiedArtifacts: number;
        restoredFiles: string[];
      };
    };
    expect(keepJson.result.session.title).toBe("Rama Conservando Disk");
    expect(keepJson.result.copiedMessages).toBe(2);
    expect(keepJson.result.copiedArtifacts).toBe(1);
    expect(keepJson.result.restoredFiles).toHaveLength(0);
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 2;\n");
    expect(db.getMessages(origSess.id)).toHaveLength(4); // original untouched!

    // Fork B: restore_files from m2 -> restores app.ts back to v=1 and opens new branch
    const restoreRes = await app.request(`/api/sessions/${origSess.id}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetMessageId: m2.id,
        fileMode: "restore_files",
        title: "Rama Limpia",
      }),
    });
    expect(restoreRes.status).toBe(201);
    const restoreJson = (await restoreRes.json()) as {
      result: { restoredFiles: string[]; copiedMessages: number };
    };
    expect(restoreJson.result.copiedMessages).toBe(2);
    expect(restoreJson.result.restoredFiles).toHaveLength(1);
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 1;\n");
    expect(m1.id).toBeTruthy();

    // 4. FinOps usage recording, summary aggregation & daily alert threshold
    db.recordUsageEvent({
      sessionId: origSess.id,
      agentName: "glados",
      providerId: "anthropic",
      modelId: "anthropic/claude-sonnet-4",
      inputTokens: 100_000,
      outputTokens: 60_000,
      estimatedCostUsd: 1.25,
      isSubscriptionOrLocal: false,
    });
    db.recordUsageEvent({
      sessionId: origSess.id,
      agentName: "glados",
      providerId: "claude-cli",
      modelId: "claude-cli/sonnet",
      inputTokens: 20_000,
      outputTokens: 5_000,
      estimatedCostUsd: 0,
      isSubscriptionOrLocal: true,
    });

    const finRes = await app.request("/api/finops/summary?days=30");
    expect(finRes.status).toBe(200);
    const finJson = (await finRes.json()) as {
      summary: {
        today: { inputTokens: number; outputTokens: number; costUsd: number; requests: number };
        alertExceeded: boolean;
        byModel: Array<{ modelId: string; isSubscriptionOrLocal: boolean }>;
      };
    };
    expect(finJson.summary.today.inputTokens).toBe(120_000);
    expect(finJson.summary.today.outputTokens).toBe(65_000);
    expect(finJson.summary.today.costUsd).toBeCloseTo(1.25, 4);
    expect(finJson.summary.today.requests).toBe(2);
    expect(finJson.summary.alertExceeded).toBe(true);
    expect(finJson.summary.byModel.some((m) => m.modelId === "claude-cli/sonnet" && m.isSubscriptionOrLocal)).toBe(true);

    // 5. Encrypted web search keys endpoint
    const keySave = await app.request("/api/websearch/keys", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tavilyApiKey: "tvly-test-key" }),
    });
    expect(keySave.status).toBe(200);
    expect(secrets.get("websearch:tavily")).toBe("tvly-test-key");

    // 6. Grace-period Undo Rewind (restores truncated messages, checkpoints, edited & newly created files)
    const fileNew = path.join(workDir, "new-module.ts");
    fs.writeFileSync(fileA, "export const v = 2;\n", "utf8");
    fs.writeFileSync(fileNew, "export const created = true;\n", "utf8");
    checkpointManager.recordMutation({
      sessionId: origSess.id,
      messageId: m3.id,
      toolName: "fs_write",
      filePath: fileNew,
      existedBefore: false,
      beforeContent: null,
      afterContent: "export const created = true;\n",
    });

    const rewindRes = await app.request(`/api/sessions/${origSess.id}/rewind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetMessageId: m2.id,
        mode: "conversation_and_files",
      }),
    });
    expect(rewindRes.status).toBe(200);
    const rewindJson = (await rewindRes.json()) as {
      result: { removedMessages: number; undoId: string | null; undoExpiresAt: string | null };
      messages: Array<{ id: string }>;
      pendingUndo: { undoId: string; removedMessages: number; affectedFiles: number } | null;
    };
    expect(rewindJson.result.removedMessages).toBe(2);
    expect(rewindJson.result.undoId).toBeTruthy();
    expect(rewindJson.result.undoExpiresAt).toBeTruthy();
    expect(rewindJson.messages).toHaveLength(2);
    expect(rewindJson.pendingUndo?.undoId).toBe(rewindJson.result.undoId);
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 1;\n");
    expect(fs.existsSync(fileNew)).toBe(false);

    // GET /rewind/undo exposes the active grace-period undo snapshot
    const pendingRes = await app.request(`/api/sessions/${origSess.id}/rewind/undo`);
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { undo: { undoId: string } | null };
    expect(pendingJson.undo?.undoId).toBe(rewindJson.result.undoId);

    // POST /rewind/undo reverses the entire Rewind (messages, FTS5, checkpoints, edited & deleted files)
    const undoRes = await app.request(`/api/sessions/${origSess.id}/rewind/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ undoId: rewindJson.result.undoId }),
    });
    expect(undoRes.status).toBe(200);
    const undoJson = (await undoRes.json()) as {
      result: { restoredMessages: number; restoredFiles: string[]; errors: string[] };
      messages: Array<{ id: string; content: string }>;
      checkpoints: Array<{ id: string }>;
      pendingUndo: null;
    };
    expect(undoJson.result.restoredMessages).toBe(2);
    expect(undoJson.result.restoredFiles).toHaveLength(2);
    expect(undoJson.result.errors).toHaveLength(0);
    expect(undoJson.messages).toHaveLength(4);
    expect(undoJson.messages.some((m) => m.id === m3.id)).toBe(true);
    expect(undoJson.checkpoints.length).toBeGreaterThanOrEqual(2);
    expect(undoJson.pendingUndo).toBeNull();
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 2;\n");
    expect(fs.existsSync(fileNew)).toBe(true);
    expect(fs.readFileSync(fileNew, "utf8")).toBe("export const created = true;\n");

    // Reusing an already consumed undoId returns 410 Gone
    const reuseRes = await app.request(`/api/sessions/${origSess.id}/rewind/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ undoId: rewindJson.result.undoId }),
    });
    expect(reuseRes.status).toBe(410);
  });

  it("supports hybrid semantic Vault search (RRF), PrivacyShield cloud redaction, and Janitor maintenance + VACUUM", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);

    vault.writeNote(
      "Personal/Coche.md",
      "---\ntitle: Mantenimiento del coche\ntags: [personal]\n---\nCambiar aceite y filtros en el taller oficial."
    );
    vault.writeNote(
      "Finanzas/Casa.md",
      "---\ntitle: Presupuesto mensual\ntags: [finanzas]\n---\nControl de gastos y ahorro familiar."
    );

    // Deterministic offline semantic embedder attached after initial notes (no network download in unit tests)
    const mockEmbedder = new VaultEmbeddingService(paths.homeDir, db, {
      modelId: "mock/multilingual-mini",
      isEnabled: () => configStore.get().vaultSemanticSearchEnabled,
      embedFn: async (text: string) => {
        const lower = text.toLowerCase();
        const v = new Float32Array([0.01, 0.01, 0.01, 0.01]);
        if (/(coche|automóvil|vehículo|motor|taller)/.test(lower)) v[0] = 1;
        if (/(finanzas|presupuesto|hipoteca|banco|euro)/.test(lower)) v[1] = 1;
        if (/(receta|cocina|pasta|ingredientes)/.test(lower)) v[2] = 1;
        if (/(servidor|docker|nginx|despliegue)/.test(lower)) v[3] = 1;
        return v;
      },
    });
    vault.setEmbeddingService(mockEmbedder);

    const privacyShield = new PrivacyShield(configStore);
    const janitor = new JanitorService(paths, configStore, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      privacyShield,
      janitor,
      toolCatalog,
      hitlGate: hitl,
    });

    // 1. Index semantic embeddings and verify caching skips unchanged notes
    const idx1 = await app.request("/api/vault/semantic/index", { method: "POST" });
    expect(idx1.status).toBe(200);
    const idx1Json = (await idx1.json()) as {
      embedded: number;
      skipped: number;
      status: { indexedNotes: number; totalNotes: number };
    };
    expect(idx1Json.embedded).toBeGreaterThanOrEqual(2);
    expect(idx1Json.status.indexedNotes).toBe(idx1Json.status.totalNotes);

    const idx2 = await app.request("/api/vault/semantic/index", { method: "POST" });
    const idx2Json = (await idx2.json()) as { embedded: number; skipped: number };
    expect(idx2Json.embedded).toBe(0);
    expect(idx2Json.skipped).toBeGreaterThanOrEqual(2);

    // Pure semantic query with ZERO lexical overlap ("automóvil" -> matches "Mantenimiento del coche")
    const semRes = await app.request("/api/vault/search?q=" + encodeURIComponent("automóvil"));
    expect(semRes.status).toBe(200);
    const semJson = (await semRes.json()) as {
      results: Array<{ path: string; matchMode?: string }>;
    };
    expect(semJson.results[0]?.path).toBe("Personal/Coche.md");
    expect(semJson.results[0]?.matchMode).toBe("semantic");

    // Hybrid query matching both FTS5 + semantic ("coche")
    const hybRes = await app.request("/api/vault/search?q=coche");
    const hybJson = (await hybRes.json()) as {
      results: Array<{ path: string; matchMode?: string }>;
    };
    expect(hybJson.results[0]?.path).toBe("Personal/Coche.md");
    expect(hybJson.results[0]?.matchMode).toBe("hybrid");

    // 2. PrivacyShield: redacts secrets for cloud turns, bypasses local Ollama/LM Studio
    const fakeSecretText =
      "Key sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456 and postgres://admin:supersecret99@db.local:5432/prod";
    const cloudOut = privacyShield.sanitizeForCloudTurn({
      providerId: "anthropic",
      modelId: "anthropic/claude-sonnet-4",
      systemPrompt: "System prompt",
      messages: [{ role: "user", content: fakeSecretText }],
    });
    expect(cloudOut.totalRedactions).toBe(2);
    expect(String(cloudOut.messages[0]?.content)).not.toContain("supersecret99");
    expect(String(cloudOut.messages[0]?.content)).toContain("[REDACTED:ANTHROPIC_KEY#1]");
    expect(String(cloudOut.messages[0]?.content)).toContain("[REDACTED:DB_CREDENTIALS_URI#1]");

    const localOut = privacyShield.sanitizeForCloudTurn({
      providerId: "ollama",
      modelId: "ollama/qwen3:8b",
      systemPrompt: "System prompt",
      messages: [{ role: "user", content: fakeSecretText }],
    });
    expect(localOut.totalRedactions).toBe(0);
    expect(String(localOut.messages[0]?.content)).toContain("supersecret99");

    // Interactive /api/privacy/test with optional PII enabled
    const piiRes = await app.request("/api/privacy/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Mi DNI es 12345678Z y mi email test@aperture.org",
        redactPii: true,
      }),
    });
    expect(piiRes.status).toBe(200);
    const piiJson = (await piiRes.json()) as {
      result: { sanitized: string; totalRedactions: number };
    };
    expect(piiJson.result.totalRedactions).toBe(2);
    expect(piiJson.result.sanitized).toContain("[REDACTED:SPANISH_DNI_NIE#1]");
    expect(piiJson.result.sanitized).toContain("[REDACTED:EMAIL_PII#1]");

    // 3. Janitor: cleans expired screenshots, tool-results & unreferenced transcripts while preserving active ones
    const oldMs = Date.now() - 120 * 24 * 60 * 60 * 1000;
    const oldDate = new Date(oldMs);
    const shotsDir = path.join(configStore.get().workspacePath, ".glados-screenshots");
    fs.mkdirSync(shotsDir, { recursive: true });
    const oldShot = path.join(shotsDir, "old.png");
    const freshShot = path.join(shotsDir, "fresh.png");
    fs.writeFileSync(oldShot, "OLD_PNG");
    fs.writeFileSync(freshShot, "FRESH_PNG");
    fs.utimesSync(oldShot, oldDate, oldDate);

    fs.mkdirSync(paths.toolResultsDir, { recursive: true });
    const oldToolOut = path.join(paths.toolResultsDir, "old-tool.txt");
    fs.writeFileSync(oldToolOut, "OLD_TOOL_OUT");
    fs.utimesSync(oldToolOut, oldDate, oldDate);

    fs.mkdirSync(paths.transcriptsDir, { recursive: true });
    const staleTranscript = path.join(paths.transcriptsDir, "stale.md");
    const activeTranscript = path.join(paths.transcriptsDir, "active.md");
    fs.writeFileSync(staleTranscript, "STALE_TRANSCRIPT");
    fs.writeFileSync(activeTranscript, "ACTIVE_TRANSCRIPT");
    fs.utimesSync(staleTranscript, oldDate, oldDate);
    fs.utimesSync(activeTranscript, oldDate, oldDate);

    // Register activeTranscript on a live session compaction -> Janitor MUST protect it!
    const sess = db.createSession({ title: "Sesión Activa" });
    const m = db.appendMessage({ sessionId: sess.id, role: "user", content: "Hola" });
    db.recordCompaction({
      sessionId: sess.id,
      cutoffMessageId: m.id,
      summary: "Resumen activo",
      transcriptPath: activeTranscript,
      tokensBefore: 1000,
      tokensAfter: 200,
      compactedCount: 1,
      trigger: "manual",
      modelUsed: "google/gemini-2.5-flash",
    });

    const janStatusRes = await app.request("/api/system/janitor/status");
    expect(janStatusRes.status).toBe(200);
    const janStatusJson = (await janStatusRes.json()) as {
      status: {
        screenshots: { expiredCount: number };
        toolResults: { expiredCount: number };
        transcripts: { expiredCount: number };
      };
    };
    expect(janStatusJson.status.screenshots.expiredCount).toBe(1);
    expect(janStatusJson.status.toolResults.expiredCount).toBe(1);
    expect(janStatusJson.status.transcripts.expiredCount).toBe(1);

    const janRunRes = await app.request("/api/system/janitor/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vacuum: true }),
    });
    expect(janRunRes.status).toBe(200);
    const janRunJson = (await janRunRes.json()) as {
      report: {
        deletedScreenshots: number;
        deletedToolResults: number;
        deletedTranscripts: number;
        vacuumed: boolean;
        errors: string[];
      };
    };
    expect(janRunJson.report.deletedScreenshots).toBe(1);
    expect(janRunJson.report.deletedToolResults).toBe(1);
    expect(janRunJson.report.deletedTranscripts).toBe(1);
    expect(janRunJson.report.vacuumed).toBe(true);
    expect(janRunJson.report.errors).toHaveLength(0);
    expect(fs.existsSync(oldShot)).toBe(false);
    expect(fs.existsSync(freshShot)).toBe(true);
    expect(fs.existsSync(oldToolOut)).toBe(false);
    expect(fs.existsSync(staleTranscript)).toBe(false);
    expect(fs.existsSync(activeTranscript)).toBe(true); // Protected!
  });

  it("supports Phase 16 open agentic standards (.glados/.claude/.agents/.cursor/.mcp.json, cascade, permissions, and trusted hooks)", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const fakeUserHome = path.join(tmpDir, "fake-user-home");
    fs.mkdirSync(path.join(fakeUserHome, ".claude", "commands"), { recursive: true });
    fs.mkdirSync(path.join(paths.homeDir, "output-styles"), { recursive: true });
    fs.writeFileSync(path.join(fakeUserHome, ".claude", "CLAUDE.md"), "# Global Claude\nPref global Claude.", "utf8");
    fs.writeFileSync(path.join(paths.homeDir, "GLADOS.md"), "# Global GLaDOS\nPref global nativa.", "utf8");
    fs.writeFileSync(
      path.join(paths.homeDir, "output-styles", "concise.md"),
      "---\ndescription: Respuestas ejecutivas breves\n---\nResponde siempre en máximo 5 viñetas.\n",
      "utf8"
    );

    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const standardsService = new ProjectStandardsService(paths.homeDir, {
      userHomeDir: fakeUserHome,
      includeExternalUserHomes: true,
    });
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setStandardsService(standardsService);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const repoDir = path.join(tmpDir, "std-repo");
    fs.mkdirSync(path.join(repoDir, "docs"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".claude", "rules"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".claude", "commands"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".claude", "agents"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".agents", "skills", "deploy-check"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".glados", "skills", "deploy-check"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".cursor", "rules"), { recursive: true });

    // 1. Instructions cascade + @import
    fs.writeFileSync(path.join(repoDir, "docs", "arch.md"), "Arquitectura hexagonal verificada.", "utf8");
    fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "# AGENTS base\nUsa TypeScript estricto.", "utf8");
    fs.writeFileSync(path.join(repoDir, "CLAUDE.md"), "# CLAUDE rules\nConsulta @docs/arch.md siempre.", "utf8");
    fs.writeFileSync(path.join(repoDir, "GLADOS.md"), "# GLADOS Nativo\nPrevalece GLaDOS.", "utf8");
    fs.writeFileSync(path.join(repoDir, "GLADOS.local.md"), "# GLADOS Local\nPreferencia privada.", "utf8");

    // 2. Modular rules (path-scoped Claude rule + alwaysApply Cursor .mdc rule)
    fs.writeFileSync(
      path.join(repoDir, ".claude", "rules", "database.md"),
      "---\npaths:\n  - \"src/db/**/*.ts\"\n---\nUsa siempre consultas parametrizadas SQL.\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, ".cursor", "rules", "style.mdc"),
      "---\ndescription: Estilo\nalwaysApply: true\n---\nNombres claros en camelCase.\n",
      "utf8"
    );

    // 3. Skills collision: .glados/skills MUST override .agents/skills
    fs.writeFileSync(
      path.join(repoDir, ".agents", "skills", "deploy-check", "SKILL.md"),
      "---\nname: deploy-check\ndescription: Version agents\n---\nInstrucciones agents.",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, ".glados", "skills", "deploy-check", "SKILL.md"),
      "---\nname: deploy-check\ndescription: Version nativa GLaDOS\n---\nInstrucciones nativas GLaDOS.",
      "utf8"
    );

    // 4. Custom slash command with $ARGUMENTS + Claude subagent with tool aliases + .mcp.json
    fs.writeFileSync(
      path.join(repoDir, ".claude", "commands", "review-pr.md"),
      "---\ndescription: Revisa una PR\nargument-hint: <branch>\n---\nAnaliza cambios y riesgos de: $ARGUMENTS\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, ".claude", "agents", "reviewer.md"),
      "---\nname: reviewer\ndescription: Revisor de seguridad\ntools:\n  - Read\n  - Grep\n---\nBusca bugs y fallos de seguridad.\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "repo-tools": { command: "node", args: ["${CLAUDE_PROJECT_DIR}/server.js"] },
        },
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(fakeUserHome, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          "user-global-mcp": { command: "npx", args: ["-y", "fake-global-mcp"] },
        },
        projects: {
          [repoDir]: {
            mcpServers: {
              "claude-json-proj-mcp": { url: "http://127.0.0.1:9999/mcp", type: "http" },
            },
          },
        },
      }),
      "utf8"
    );

    // 5. Granular permissions + PreToolUse/PostToolUse hooks in .claude/settings.json
    fs.mkdirSync(path.join(repoDir, ".claude", "hooks"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, ".claude", "hooks", "guard.mjs"),
      `let data = "";
process.stdin.on("data", (c) => (data += c));
process.stdin.on("end", () => {
  const payload = JSON.parse(data || "{}");
  if (String(payload.tool_input?.command || "").includes("forbidden")) {
    process.stderr.write("Bloqueado por hook de prueba");
    process.exit(2);
  }
});\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, ".claude", "hooks", "post-read.mjs"),
      `console.log(JSON.stringify({ additionalContext: "PostHook OK" }));\n`,
      "utf8"
    );
    fs.writeFileSync(path.join(repoDir, ".env"), "SECRET_TOKEN=super-secret", "utf8");
    fs.writeFileSync(path.join(repoDir, "readme.txt"), "hola mundo", "utf8");
    fs.writeFileSync(
      path.join(repoDir, ".claude", "settings.json"),
      JSON.stringify({
        permissions: {
          deny: ["Read(.env)", "Bash(rm -rf *)"],
          allow: ["Bash(echo *)"],
        },
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.mjs"',
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: "Read",
              hooks: [
                {
                  type: "command",
                  command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/post-read.mjs"',
                },
              ],
            },
          ],
        },
      }),
      "utf8"
    );

    const project = projectManager.create({ name: "StdRepo", rootPath: repoDir });
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      standardsService,
      toolCatalog,
      hitlGate: hitl,
    });

    // Inspect discovered standards via REST
    const stdRes = await app.request(`/api/projects/${project.id}/standards`);
    expect(stdRes.status).toBe(200);
    const stdJson = (await stdRes.json()) as {
      standards: {
        trusted: boolean;
        instructions: Array<{ relativePath: string; origin: string; importsResolved: string[] }>;
        rules: Array<{ name: string; alwaysApply: boolean }>;
        skills: Array<{ name: string; description: string }>;
        commands: Array<{ name: string }>;
        agents: Array<{ name: string; tools: string[] }>;
        mcpServers: Array<{ name: string; args?: string[] }>;
        hooks: Array<{ event: string }>;
      };
    };
    expect(stdJson.standards.trusted).toBe(false);
    expect(stdJson.standards.instructions.map((i) => i.relativePath)).toEqual([
      "~/.claude/CLAUDE.md",
      "~/.glados/GLADOS.md",
      "AGENTS.md",
      "CLAUDE.md",
      "GLADOS.md",
      "GLADOS.local.md",
    ]);
    expect(stdJson.standards.instructions[3]?.importsResolved).toEqual(["docs/arch.md"]);
    expect(stdJson.standards.skills.find((s) => s.name === "deploy-check")?.description).toBe(
      "Version nativa GLaDOS"
    );
    expect(stdJson.standards.agents.find((a) => a.name === "reviewer")?.tools).toEqual([
      "fs_read",
      "fs_grep",
    ]);
    const mcpNames = stdJson.standards.mcpServers.map((m) => m.name);
    expect(mcpNames).toContain("repo-tools");
    expect(mcpNames).toContain("user-global-mcp");
    expect(mcpNames).toContain("claude-json-proj-mcp");

    // Verify prompt cascade includes global layers, @import, active output style, alwaysApply rule & path-matched database rule
    const resolved = standardsService.resolve(repoDir);
    const promptWithDb = standardsService.buildInstructionsPromptBlock(
      resolved,
      ["src/db/schema.ts"],
      "concise"
    )!;
    expect(promptWithDb).toContain("Pref global nativa.");
    expect(promptWithDb).toContain("Responde siempre en máximo 5 viñetas.");
    expect(promptWithDb).toContain("Arquitectura hexagonal verificada.");
    expect(promptWithDb).toContain("Nombres claros en camelCase.");
    expect(promptWithDb).toContain("consultas parametrizadas SQL.");

    // Verify /review-pr $ARGUMENTS expansion
    const expanded = standardsService.expandSlashCommand(repoDir, "/review-pr feature/auth");
    expect(expanded?.expandedPrompt).toContain("Analiza cambios y riesgos de: feature/auth");

    // Verify granular permissions: Read(.env) denied even in auto mode; Bash(echo *) allowed even in ask mode; compound command NOT allowed
    const baseCtx: ToolExecutionContext = {
      sessionId: "sess-std",
      runId: "run-std",
      workspaceRoot: repoDir,
      permissionMode: "auto",
      desktopMode: "off",
      readFiles: new Map(),
      depth: 0,
      emit: () => {},
      runChildAgent: async () => "ok",
    };

    const envDeny = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_read")!,
      { path: ".env" },
      baseCtx
    );
    expect(envDeny.isError).toBe(true);
    expect(envDeny.output).toContain("Read(.env)");

    const compoundEval = standardsService.evaluatePermission(repoDir, "shell_exec", {
      command: "echo hi && rm -rf /",
    });
    expect(compoundEval.decision).toBe("deny");

    // Untrusted repo: PreToolUse hook MUST NOT run yet
    const untrustedEcho = await toolCatalog.invokeWithGuards(
      toolCatalog.get("shell_exec")!,
      { command: "echo forbidden" },
      { ...baseCtx, permissionMode: "ask" } // auto-allowed by Bash(echo *)
    );
    expect(untrustedEcho.isError).toBe(false);
    expect(untrustedEcho.output).toContain("forbidden");

    // Trust repo via REST -> PreToolUse hook now runs & blocks exit code 2, and PostToolUse injects context!
    const trustRes = await app.request(`/api/projects/${project.id}/standards/trust`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trusted: true }),
    });
    expect(trustRes.status).toBe(200);

    const blockedByHook = await toolCatalog.invokeWithGuards(
      toolCatalog.get("shell_exec")!,
      { command: "echo forbidden" },
      baseCtx
    );
    expect(blockedByHook.isError).toBe(true);
    expect(blockedByHook.output).toContain("Bloqueado por hook de prueba");

    const readWithPostHook = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_read")!,
      { path: "readme.txt" },
      baseCtx
    );
    expect(readWithPostHook.isError).toBe(false);
    expect(readWithPostHook.output).toContain("hola mundo");
    expect(readWithPostHook.output).toContain("[Hook PostToolUse]");
    expect(readWithPostHook.output).toContain("PostHook OK");
    expect(standardsService.getHookLogs(repoDir).length).toBeGreaterThanOrEqual(2);

    // Save local permissions via REST -> writes .glados/settings.local.json
    const permSave = await app.request(`/api/projects/${project.id}/standards/permissions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        allow: ["Bash(git status *)"],
        ask: ["Bash(git push *)"],
        deny: ["Read(.env)"],
        scope: "local",
      }),
    });
    expect(permSave.status).toBe(200);
    expect(fs.existsSync(path.join(repoDir, ".glados", "settings.local.json"))).toBe(true);
  });

  it("supports Phase 17 project file editing (with mtime conflict guard), Git Staged/Changes split, stage/unstage, and file diff", async () => {
    const { execFileSync } = await import("node:child_process");
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const gitDir = path.join(tmpDir, "phase17-repo");
    fs.mkdirSync(gitDir, { recursive: true });
    execFileSync("git", ["init"], { cwd: gitDir, windowsHide: true });
    execFileSync("git", ["config", "user.email", "glados@aperture.test"], { cwd: gitDir, windowsHide: true });
    execFileSync("git", ["config", "user.name", "GLaDOS"], { cwd: gitDir, windowsHide: true });
    fs.writeFileSync(path.join(gitDir, "index.ts"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["add", "index.ts"], { cwd: gitDir, windowsHide: true });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: gitDir, windowsHide: true });

    const project = projectManager.create({ name: "Phase17Repo", rootPath: gitDir });
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      toolCatalog,
      hitlGate: hitl,
    });

    // 1. Read file with mtimeMs & save via PUT /api/projects/:id/file
    const readRes = await app.request(`/api/projects/${project.id}/file?path=index.ts`);
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as { file: { content: string; mtimeMs?: number } };
    expect(readJson.file.mtimeMs).toBeTypeOf("number");

    const saveRes = await app.request(`/api/projects/${project.id}/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "index.ts",
        content: "export const a = 2;\nexport const b = 3;\n",
        expectedMtimeMs: readJson.file.mtimeMs,
      }),
    });
    expect(saveRes.status).toBe(200);

    // Stale expectedMtimeMs triggers 409 Conflict guard
    const conflictRes = await app.request(`/api/projects/${project.id}/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "index.ts",
        content: "export const a = 999;\n",
        expectedMtimeMs: (readJson.file.mtimeMs ?? 0) - 5000,
      }),
    });
    expect(conflictRes.status).toBe(409);

    // Create an untracked file as well
    fs.writeFileSync(path.join(gitDir, "notes.md"), "# Notas\nHola\n", "utf8");

    // 2. Git summary separates staged vs unstaged, and unstaged diff works for tracked & untracked
    const git1 = (await (await app.request(`/api/projects/${project.id}/git`)).json()) as {
      git: { staged: Array<{ path: string }>; unstaged: Array<{ path: string; status: string }> };
    };
    expect(git1.git.staged).toHaveLength(0);
    expect(git1.git.unstaged.map((u) => u.path)).toContain("index.ts");
    expect(git1.git.unstaged.map((u) => u.path)).toContain("notes.md");

    const diffUnstaged = (await (
      await app.request(`/api/projects/${project.id}/git/diff?path=index.ts&staged=0`)
    ).json()) as { diff: { additions: number; deletions: number; diff: string } };
    expect(diffUnstaged.diff.additions).toBe(2);
    expect(diffUnstaged.diff.deletions).toBe(1);
    expect(diffUnstaged.diff.diff).toContain("+export const a = 2;");

    const diffUntracked = (await (
      await app.request(`/api/projects/${project.id}/git/diff?path=notes.md&staged=0`)
    ).json()) as { diff: { isUntracked: boolean; additions: number; diff: string } };
    expect(diffUntracked.diff.isUntracked).toBe(true);
    expect(diffUntracked.diff.additions).toBeGreaterThanOrEqual(2);

    // 3. Stage index.ts -> moves to staged, diff staged=1 returns the patch; then unstage -> back to unstaged
    const stageRes = await app.request(`/api/projects/${project.id}/git/stage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "index.ts", action: "stage" }),
    });
    expect(stageRes.status).toBe(200);
    const stageJson = (await stageRes.json()) as {
      git: { staged: Array<{ path: string }>; unstaged: Array<{ path: string }> };
    };
    expect(stageJson.git.staged.map((s) => s.path)).toContain("index.ts");
    expect(stageJson.git.unstaged.map((u) => u.path)).not.toContain("index.ts");

    const diffStaged = (await (
      await app.request(`/api/projects/${project.id}/git/diff?path=index.ts&staged=1`)
    ).json()) as { diff: { staged: boolean; additions: number } };
    expect(diffStaged.diff.staged).toBe(true);
    expect(diffStaged.diff.additions).toBe(2);

    const unstageRes = await app.request(`/api/projects/${project.id}/git/stage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "index.ts", action: "unstage" }),
    });
    expect(unstageRes.status).toBe(200);
    const unstageJson = (await unstageRes.json()) as {
      git: { staged: Array<{ path: string }>; unstaged: Array<{ path: string }> };
    };
    expect(unstageJson.git.staged).toHaveLength(0);
    expect(unstageJson.git.unstaged.map((u) => u.path)).toContain("index.ts");

    // 4. Explorer CRUD: create dir & file, duplicate guard, rename, delete & .git safety
    const createDirRes = await app.request(`/api/projects/${project.id}/entry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "src/utils", kind: "dir" }),
    });
    expect(createDirRes.status).toBe(201);
    expect(fs.statSync(path.join(gitDir, "src", "utils")).isDirectory()).toBe(true);

    const createFileRes = await app.request(`/api/projects/${project.id}/entry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "src/utils/math.ts", kind: "file", content: "export const n = 42;\n" }),
    });
    expect(createFileRes.status).toBe(201);
    expect(fs.readFileSync(path.join(gitDir, "src", "utils", "math.ts"), "utf8")).toContain("42");

    const dupFileRes = await app.request(`/api/projects/${project.id}/entry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "src/utils/math.ts", kind: "file" }),
    });
    expect(dupFileRes.status).toBe(409);

    const renameRes = await app.request(`/api/projects/${project.id}/entry`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fromPath: "src/utils/math.ts", toPath: "src/utils/calc.ts" }),
    });
    expect(renameRes.status).toBe(200);
    expect(fs.existsSync(path.join(gitDir, "src", "utils", "math.ts"))).toBe(false);
    expect(fs.existsSync(path.join(gitDir, "src", "utils", "calc.ts"))).toBe(true);

    const delFileRes = await app.request(
      `/api/projects/${project.id}/entry?path=${encodeURIComponent("src/utils/calc.ts")}`,
      { method: "DELETE" }
    );
    expect(delFileRes.status).toBe(200);
    expect(fs.existsSync(path.join(gitDir, "src", "utils", "calc.ts"))).toBe(false);

    const delDirRes = await app.request(
      `/api/projects/${project.id}/entry?path=${encodeURIComponent("src")}`,
      { method: "DELETE" }
    );
    expect(delDirRes.status).toBe(200);
    expect(fs.existsSync(path.join(gitDir, "src"))).toBe(false);

    // Must block deleting internal .git folder
    const delGitRes = await app.request(`/api/projects/${project.id}/entry?path=.git`, {
      method: "DELETE",
    });
    expect(delGitRes.status).toBe(400);
    expect(fs.existsSync(path.join(gitDir, ".git"))).toBe(true);

    // 5. Git Init, Remote Link (add + update), Commit & Push/Pull guards
    const freshDir = path.join(tmpDir, "fresh-no-git");
    fs.mkdirSync(freshDir, { recursive: true });
    fs.writeFileSync(path.join(freshDir, "README.md"), "# Fresh Project\n", "utf8");

    const freshProject = projectManager.create({ name: "FreshNoGit", rootPath: freshDir });
    const gitBeforeInit = (await (await app.request(`/api/projects/${freshProject.id}/git`)).json()) as {
      git: { isGitRepo: boolean };
    };
    expect(gitBeforeInit.git.isGitRepo).toBe(false);

    // Init repo without remote first
    const initRes = await app.request(`/api/projects/${freshProject.id}/git/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultBranch: "main" }),
    });
    expect(initRes.status).toBe(201);
    const initJson = (await initRes.json()) as {
      git: { isGitRepo: boolean; remoteUrl: string | null; unstaged: Array<{ path: string }> };
    };
    expect(initJson.git.isGitRepo).toBe(true);
    expect(initJson.git.remoteUrl).toBeNull();
    expect(initJson.git.unstaged.map((u) => u.path)).toContain("README.md");

    // Push & Pull without a remote return clear 400 guidance
    const pushNoRemote = await app.request(`/api/projects/${freshProject.id}/git/push`, {
      method: "POST",
    });
    expect(pushNoRemote.status).toBe(400);
    const pullNoRemote = await app.request(`/api/projects/${freshProject.id}/git/pull`, {
      method: "POST",
    });
    expect(pullNoRemote.status).toBe(400);

    // Link remote via GitHub shorthand & then update it via set-url
    const remoteAddRes = await app.request(`/api/projects/${freshProject.id}/git/remote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "aperture/glados-demo" }),
    });
    expect(remoteAddRes.status).toBe(200);
    const remoteAddJson = (await remoteAddRes.json()) as {
      remoteUrl: string;
      git: { remoteName: string | null; remoteUrl: string | null };
    };
    expect(remoteAddJson.remoteUrl).toBe("https://github.com/aperture/glados-demo.git");
    expect(remoteAddJson.git.remoteName).toBe("origin");
    expect(remoteAddJson.git.remoteUrl).toBe("https://github.com/aperture/glados-demo.git");

    const remoteUpdateRes = await app.request(`/api/projects/${freshProject.id}/git/remote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://gitlab.com/aperture/glados-demo.git" }),
    });
    expect(remoteUpdateRes.status).toBe(200);
    const remoteUpdateJson = (await remoteUpdateRes.json()) as {
      git: { remoteUrl: string | null };
    };
    expect(remoteUpdateJson.git.remoteUrl).toBe("https://gitlab.com/aperture/glados-demo.git");

    // Configure local git identity for offline commit
    execFileSync("git", ["config", "user.email", "test@aperture.local"], { cwd: freshDir, windowsHide: true });
    execFileSync("git", ["config", "user.name", "GLaDOS Test"], { cwd: freshDir, windowsHide: true });

    // Commit with stageAll=true
    const commitRes = await app.request(`/api/projects/${freshProject.id}/git/commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "feat: initial commit", stageAll: true }),
    });
    expect(commitRes.status).toBe(200);
    const commitJson = (await commitRes.json()) as {
      git: { changes: unknown[]; commits: Array<{ subject: string }> };
    };
    expect(commitJson.git.changes).toHaveLength(0);
    expect(commitJson.git.commits[0]?.subject).toBe("feat: initial commit");

    // Create a new branch and switch back to main
    const createBranchRes = await app.request(`/api/projects/${freshProject.id}/git/branch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "feature/ui", create: true }),
    });
    expect(createBranchRes.status).toBe(200);
    const createBranchJson = (await createBranchRes.json()) as {
      branch: string;
      git: { branch: string | null; branches: string[] };
    };
    expect(createBranchJson.branch).toBe("feature/ui");
    expect(createBranchJson.git.branch).toBe("feature/ui");
    expect(createBranchJson.git.branches).toContain("feature/ui");
    expect(createBranchJson.git.branches).toContain("main");

    const switchMainRes = await app.request(`/api/projects/${freshProject.id}/git/branch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "main", create: false }),
    });
    expect(switchMainRes.status).toBe(200);
    const switchMainJson = (await switchMainRes.json()) as { git: { branch: string | null } };
    expect(switchMainJson.git.branch).toBe("main");
  });

  it("supports Phase 18 interactive Plan Mode (autonomous plan_enter, strict read-only guard, versioned plans, inline comments, co-editing guard, approval, and live checklist)", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    toolCatalog.setDatabase(db);

    const session = db.createSession({ title: "Phase 18 Plan Test" });
    expect(session.planMode).toBe(false);

    const wsEvents: Array<{ type: string; [k: string]: unknown }> = [];
    const readFiles = new Map();
    const readPlanVersions = new Map<string, number>();

    let planMode = false;
    const localDb = db;
    const makeCtx = () => ({
      sessionId: session.id,
      runId: "run-plan-18",
      workspaceRoot: tmpDir,
      permissionMode: "auto" as const,
      desktopMode: "off" as const,
      planMode,
      setPlanMode: (enabled: boolean, reason?: string) => {
        planMode = enabled;
        localDb.updateSession(session.id, { planMode: enabled });
        wsEvents.push({ type: "chat.plan_mode", sessionId: session.id, enabled, reason });
      },
      readFiles,
      readPlanVersions,
      emit: (ev: unknown) => {
        wsEvents.push(ev as { type: string });
      },
      depth: 0,
      runChildAgent: async () => "ok",
    });

    // 1. GLaDOS autonomously calls plan_enter -> turns on Plan Mode in DB & WS
    const enterRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_enter")!,
      { reason: "Diseñar sistema de caché" },
      makeCtx()
    );
    expect(enterRes.isError).toBe(false);
    expect(planMode).toBe(true);
    expect(db.getSession(session.id)?.planMode).toBe(true);
    expect(wsEvents.some((e) => e.type === "chat.plan_mode" && e.enabled === true)).toBe(true);

    // 2. Strict read-only guard blocks mutating tools while Plan Mode is ON
    const blockedWrite = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_write")!,
      { path: "should-not-exist.txt", content: "blocked" },
      makeCtx()
    );
    expect(blockedWrite.isError).toBe(true);
    expect(blockedWrite.output).toContain("MODO PLAN");
    expect(fs.existsSync(path.join(tmpDir, "should-not-exist.txt"))).toBe(false);

    // Read-only tools still succeed in Plan Mode
    fs.writeFileSync(path.join(tmpDir, "existing.txt"), "hello plan", "utf8");
    const allowedRead = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_read")!,
      { path: "existing.txt" },
      makeCtx()
    );
    expect(allowedRead.isError).toBe(false);
    expect(allowedRead.output).toContain("hello plan");

    // 3. plan_create creates v1 with checklist steps and emits chat.plan
    const createRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_create")!,
      {
        title: "Plan de caché local",
        summary: "Añadir capa LRU con métricas",
        content: "# Plan\n\nUsar LRU en memoria con TTL configurable.",
        steps: [
          { id: "step-1", title: "Crear módulo LRU", description: "src/cache/lru.ts" },
          { id: "step-2", title: "Añadir tests unitarios" },
        ],
      },
      makeCtx()
    );
    expect(createRes.isError).toBe(false);
    const createdMeta = JSON.parse(createRes.output) as { planId: string; version: number };
    expect(createdMeta.version).toBe(1);
    expect(wsEvents.some((e) => e.type === "chat.plan" && e.action === "created")).toBe(true);

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog,
      hitlGate: hitl,
    });

    // 4. User adds an inline review comment & manually edits the plan to v2
    const commentRes = await app.request(`/api/plans/${createdMeta.planId}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stepId: "step-1",
        quotedText: "TTL configurable",
        comment: "Añade también límite máximo de entradas (maxItems).",
      }),
    });
    expect(commentRes.status).toBe(201);

    const manualEditRes = await app.request(`/api/plans/${createdMeta.planId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Plan\n\nUsar LRU con TTL y maxItems=500.",
      }),
    });
    expect(manualEditRes.status).toBe(200);
    const manualEditJson = (await manualEditRes.json()) as {
      plan: { version: number; lastEditedBy: string };
    };
    expect(manualEditJson.plan.version).toBe(2);
    expect(manualEditJson.plan.lastEditedBy).toBe("user");

    // 5. Co-editing guard blocks plan_update until plan_read inspects user's v2 & comments
    const guardedUpdate = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_update")!,
      { planId: createdMeta.planId, content: "overwrite attempt" },
      makeCtx()
    );
    expect(guardedUpdate.isError).toBe(true);
    expect(guardedUpdate.output).toContain("plan_read");

    const readPlanRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_read")!,
      { planId: createdMeta.planId },
      makeCtx()
    );
    expect(readPlanRes.isError).toBe(false);
    expect(readPlanRes.output).toContain("maxItems=500");
    expect(readPlanRes.output).toContain("límite máximo de entradas");

    const refinedRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_update")!,
      {
        planId: createdMeta.planId,
        content: "# Plan v3\n\nUsar LRU con TTL y maxItems=500 + métricas.",
        resolveComments: true,
      },
      makeCtx()
    );
    expect(refinedRes.isError).toBe(false);
    expect(db.getPlan(createdMeta.planId)?.version).toBe(3);
    expect(db.getPlan(createdMeta.planId)?.comments.every((c: { resolved: boolean }) => c.resolved)).toBe(true);

    // 6. User approves plan via REST -> turns OFF planMode and marks plan approved
    const approveRes = await app.request(`/api/plans/${createdMeta.planId}/approve`, {
      method: "POST",
    });
    expect(approveRes.status).toBe(200);
    expect(db.getSession(session.id)?.planMode).toBe(false);
    expect(db.getPlan(createdMeta.planId)?.status).toBe("approved");
    planMode = false;

    // Now mutating tools are unlocked again
    const allowedWrite = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_write")!,
      { path: "created-after-approval.txt", content: "ok" },
      makeCtx()
    );
    expect(allowedWrite.isError).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "created-after-approval.txt"))).toBe(true);

    // 7. Live checklist updates via plan_update_step -> executing -> completed
    const step1Res = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_update_step")!,
      {
        planId: createdMeta.planId,
        updates: [{ stepId: "step-1", status: "in_progress", note: "Implementando LRU" }],
      },
      makeCtx()
    );
    expect(step1Res.isError).toBe(false);
    expect(db.getPlan(createdMeta.planId)?.status).toBe("executing");

    const finishRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("plan_update_step")!,
      {
        planId: createdMeta.planId,
        updates: [
          { stepId: "step-1", status: "done" },
          { stepId: "step-2", status: "done", note: "Tests en verde" },
        ],
      },
      makeCtx()
    );
    expect(finishRes.isError).toBe(false);
    expect(db.getPlan(createdMeta.planId)?.status).toBe("completed");

    // 8. Starter plan-mode skill is seeded & MCP read-only heuristic allows Context7 while blocking mutations
    const skillsReg = new SkillsRegistry(paths.skillsDir, () => tmpDir);
    const planSkill = skillsReg.get("plan-mode");
    expect(planSkill).toBeDefined();
    expect(planSkill?.instructions).toContain("Context7");

    const { isMcpToolReadOnlySafe } = await import("../tools/catalog.js");
    expect(isMcpToolReadOnlySafe("resolve-library-id", undefined)).toBe(true);
    expect(isMcpToolReadOnlySafe("query-docs", undefined)).toBe(true);
    expect(isMcpToolReadOnlySafe("get-library-docs", undefined)).toBe(true);
    expect(isMcpToolReadOnlySafe("create_issue", undefined)).toBe(false);
    expect(isMcpToolReadOnlySafe("delete_file", undefined)).toBe(false);
    expect(isMcpToolReadOnlySafe("custom_tool", true)).toBe(true);
  });

  it("supports Phase 19 reasoning effort autodiscovery, provider mapping, CLI --effort, agent defaults, and reasoning persistence", async () => {
    const { buildReasoningProviderOptions, resolveSupportedEffort } = await import(
      "../models/resolver.js"
    );
    const { parseClaudeCliJsonLine, resolveCliCommand } = await import(
      "../models/cli-language-model.js"
    );

    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const modelCatalog = new ModelCatalogService(paths.modelsCatalogFile);

    // 1. Family reasoning effort autodiscovery
    expect(modelCatalog.getSpec("anthropic/claude-opus-4-6").reasoningLevels).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(modelCatalog.getSpec("claude-cli/sonnet").reasoningLevels).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(modelCatalog.getSpec("claude-cli/haiku").reasoningLevels).toEqual([]);
    expect(modelCatalog.getSpec("openai-codex/gpt-5.4").reasoningLevels).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(modelCatalog.getSpec("google/gemini-2.5-flash").reasoningLevels).toEqual([
      "off",
      "low",
      "medium",
      "high",
    ]);
    expect(modelCatalog.getSpec("google/gemini-2.5-pro").reasoningLevels).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(modelCatalog.getSpec("ollama/deepseek-r1:14b").reasoningLevels).toEqual(["off", "on"]);
    expect(modelCatalog.getSpec("openai/gpt-4.1").reasoningLevels).toEqual([]);

    // 2. Clamping & vendor providerOptions mapping
    expect(resolveSupportedEffort("max", ["low", "medium", "high"])).toBe("high");
    expect(resolveSupportedEffort("high", ["off", "on"])).toBe("on");
    expect(resolveSupportedEffort("high", [])).toBeUndefined();

    const anthHigh = buildReasoningProviderOptions("anthropic", "claude-opus-4-6", "high");
    expect(anthHigh.omitTemperature).toBe(true);
    expect(anthHigh.providerOptions?.anthropic).toEqual({
      thinking: { type: "enabled", budgetTokens: 16384 },
    });

    const codexXhigh = buildReasoningProviderOptions("openai-codex", "gpt-5.4", "xhigh");
    expect(codexXhigh.providerOptions?.openai).toEqual({
      reasoningEffort: "xhigh",
      reasoningSummary: "auto",
    });

    const geminiLow = buildReasoningProviderOptions("google", "gemini-2.5-flash", "low");
    expect(geminiLow.providerOptions?.google).toEqual({
      thinkingConfig: { thinkingBudget: 2048, includeThoughts: true },
    });

    // 3. Claude CLI --effort flag & thinking_delta parsing
    const cliMax = resolveCliCommand("claude-cli", "opus", false, "max");
    expect(cliMax.args).toContain("--effort");
    expect(cliMax.args).toContain("max");
    const cliHaiku = resolveCliCommand("claude-cli", "haiku", false, "high");
    expect(cliHaiku.args).not.toContain("--effort");

    const parsedThink = parseClaudeCliJsonLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: "Analizando arquitectura..." },
        },
      })
    );
    expect(parsedThink.deltaReasoning).toBe("Analizando arquitectura...");

    // 4. Agent default reasoningEffort persistence + REST /api/models/spec & session effort
    const savedAgent = registry.save({
      name: "architect",
      displayName: "Architect",
      description: "Arquitecto de sistemas",
      model: "anthropic/claude-opus-4-6",
      temperature: 0.2,
      reasoningEffort: "high",
      tools: ["fs_read"],
      instructions: "Diseña arquitecturas limpias.",
    });
    expect(savedAgent.reasoningEffort).toBe("high");
    expect(registry.get("architect")?.reasoningEffort).toBe("high");

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      modelCatalog,
      agentRegistry: registry,
      toolCatalog,
      hitlGate: hitl,
    });

    const specRes = await app.request("/api/models/spec?model=openai-codex%2Fgpt-5.4");
    expect(specRes.status).toBe(200);
    const specJson = (await specRes.json()) as { spec: { reasoningLevels: string[] } };
    expect(specJson.spec.reasoningLevels).toEqual(["low", "medium", "high", "xhigh"]);

    const sysPatch = await app.request("/api/agents/system/system-compactor/model", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "google/gemini-2.5-flash", reasoningEffort: "off" }),
    });
    expect(sysPatch.status).toBe(200);
    expect(registry.get("system-compactor")?.reasoningEffort).toBe("off");

    const session = db.createSession({ title: "Effort Session" });
    const sessPatch = await app.request(`/api/sessions/${session.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reasoningEffort: "xhigh" }),
    });
    expect(sessPatch.status).toBe(200);
    expect(db.getSession(session.id)?.reasoningEffort).toBe("xhigh");

    // Persist and read back reasoning + reasoning block on assistant messages
    db.appendMessage({
      sessionId: session.id,
      role: "assistant",
      content: "Respuesta final",
      reasoning: "Paso mental interno",
      blocks: [
        { kind: "reasoning", text: "Paso mental interno" },
        { kind: "text", text: "Respuesta final" },
      ],
    });
    const msgs = db.getMessages(session.id);
    expect(msgs[0]?.reasoning).toBe("Paso mental interno");
    expect(msgs[0]?.blocks?.[0]).toEqual({ kind: "reasoning", text: "Paso mental interno" });
  });

  it("supports Phase 20 CodeGraphService (AST + multi-lang + SQLite cache + impact/path) and Pro code-editing tools (fs_multi_edit, code_edit_symbol, fs_apply_patch, fs_move, fs_delete)", async () => {
    const { CodeGraphService } = await import("../code/graph.js");
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const codeGraphService = new CodeGraphService(db);
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setCodeGraphService(codeGraphService);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const repoDir = path.join(tmpDir, "phase20-repo");
    fs.mkdirSync(path.join(repoDir, "src", "core"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "src", "api"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "db"), { recursive: true });

    fs.writeFileSync(
      path.join(repoDir, "src", "core", "user.ts"),
      [
        "export interface Entity { id: string; }",
        "export class UserService implements Entity {",
        '  id = "u1";',
        "  greet(name: string): string {",
        "    return `Hello ${name}`;",
        "  }",
        "}",
        "export function helperCalc(x: number): number {",
        "  return x * 2;",
        "}",
        "",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "src", "api", "routes.ts"),
      [
        'import { UserService, helperCalc } from "../core/user.js";',
        "export function handleRequest(name: string): string {",
        "  const svc = new UserService();",
        "  const n = helperCalc(21);",
        "  return `${svc.greet(name)}:${n}`;",
        "}",
        "",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "db", "schema.sql"),
      [
        "CREATE TABLE users (id TEXT PRIMARY KEY);",
        "CREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id));",
        "",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "README.md"),
      "# Repo\nCore logic lives in `src/core/user.ts`.\n",
      "utf8"
    );

    const project = projectManager.create({ name: "Phase20Code", rootPath: repoDir });

    // 1. Build deterministic Code Graph & verify AST symbols + explained edges + cache
    const graph = codeGraphService.buildGraph(repoDir, { view: "symbols" });
    expect(graph.overview.fileCount).toBe(4);
    expect(graph.nodes.some((n) => n.name === "UserService" && n.kind === "class")).toBe(true);
    expect(graph.nodes.some((n) => n.name === "UserService.greet" && n.kind === "method")).toBe(true);
    expect(graph.nodes.some((n) => n.name === "orders" && n.kind === "table")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "imports" && e.explanation.includes("UserService"))).toBe(true);
    expect(graph.edges.some((e) => e.kind === "implements")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "references_table")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "documents")).toBe(true);

    // Impact (blast radius) + shortest path
    const impact = codeGraphService.getImpact(repoDir, "src/core/user.ts", 2);
    expect(impact).not.toBeNull();
    expect(impact!.affectedFiles).toContain("src/api/routes.ts");
    const shortest = codeGraphService.findShortestPath(repoDir, "README.md", "src/api/routes.ts");
    expect(shortest).not.toBeNull();
    expect(shortest!.nodes.length).toBeGreaterThanOrEqual(2);

    // 2. Code intelligence tools work even while Plan Mode is ON (read-only)
    const readFiles = new Map();
    const checkpoints: Array<{ toolName: string; filePath: string }> = [];
    const makeCtx = (planMode = false) => ({
      sessionId: "sess-20",
      runId: "run-20",
      workspaceRoot: repoDir,
      permissionMode: "auto" as const,
      desktopMode: "off" as const,
      planMode,
      readFiles,
      recordFileCheckpoint: (cp: { toolName: string; filePath: string }) => {
        checkpoints.push({ toolName: cp.toolName, filePath: cp.filePath });
      },
      emit: () => {},
      depth: 0,
      runChildAgent: async () => "ok",
    });

    const ovRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("code_graph_overview")!,
      {},
      makeCtx(true)
    );
    expect(ovRes.isError).toBe(false);
    expect(ovRes.output).toContain("src/core/user.ts");

    const symRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("code_symbols")!,
      { query: "helperCalc" },
      makeCtx(true)
    );
    expect(symRes.isError).toBe(false);
    expect(symRes.output).toContain("Showing all 1 matching symbol(s) (total: 1):");
    expect(symRes.output).toContain("src/core/user.ts");
    expect(symRes.output).toContain("function helperCalc(x: number): number");

    const methodSymRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("code_symbols")!,
      { query: "greet", kind: "method" },
      makeCtx(true)
    );
    expect(methodSymRes.isError).toBe(false);
    expect(methodSymRes.output).toContain("greet(name: string): string");

    const pagedSymRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("code_symbols")!,
      { file: "src/core/user.ts", limit: 1, offset: 0 },
      makeCtx(true)
    );
    expect(pagedSymRes.isError).toBe(false);
    expect(pagedSymRes.output).toMatch(/Showing 1-1 of \d+ matching symbol\(s\) \(\d+ more — pass offset=1/);

    const impRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("code_impact")!,
      { target: "src/core/user.ts" },
      makeCtx(true)
    );
    expect(impRes.isError).toBe(false);
    expect(impRes.output).toContain("src/api/routes.ts");

    // 3. Pro Code-Editing tools: fs_multi_edit, code_edit_symbol, fs_apply_patch, fs_move, fs_delete
    await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_read")!,
      { path: "src/core/user.ts" },
      makeCtx(false)
    );

    const multiRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_multi_edit")!,
      {
        path: "src/core/user.ts",
        edits: [
          { oldString: 'id = "u1";', newString: 'id = "u2";' },
          { oldString: "return x * 2;", newString: "return x * 3;" },
        ],
      },
      makeCtx(false)
    );
    expect(multiRes.isError).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, "src", "core", "user.ts"), "utf8")).toContain("return x * 3;");

    // AST-aware code_edit_symbol replaces UserService.greet cleanly
    const astEditRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("code_edit_symbol")!,
      {
        path: "src/core/user.ts",
        symbolName: "UserService.greet",
        action: "replace",
        newCode: "greet(name: string): string {\n    return `Aperture welcomes ${name}`;\n  }",
      },
      makeCtx(false)
    );
    expect(astEditRes.isError).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, "src", "core", "user.ts"), "utf8")).toContain(
      "Aperture welcomes"
    );

    // Atomic multi-file fs_apply_patch (modifies routes.ts + creates src/core/meta.ts)
    const patchText = [
      "--- a/src/api/routes.ts",
      "+++ b/src/api/routes.ts",
      "@@ -2,5 +2,5 @@",
      " export function handleRequest(name: string): string {",
      "   const svc = new UserService();",
      "-  const n = helperCalc(21);",
      "+  const n = helperCalc(10);",
      "   return `${svc.greet(name)}:${n}`;",
      " }",
      "--- /dev/null",
      "+++ b/src/core/meta.ts",
      "@@ -0,0 +1,2 @@",
      "+export const VERSION = 20;",
      "+export const ENGINE = 'GLaDOS';",
      "",
    ].join("\n");

    const patchRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_apply_patch")!,
      { patch: patchText },
      makeCtx(false)
    );
    expect(patchRes.isError).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, "src", "api", "routes.ts"), "utf8")).toContain("helperCalc(10)");
    expect(fs.readFileSync(path.join(repoDir, "src", "core", "meta.ts"), "utf8")).toContain("VERSION = 20");

    // fs_move & fs_delete with Rewind checkpoints
    const moveRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_move")!,
      { fromPath: "src/core/meta.ts", toPath: "src/core/version.ts" },
      makeCtx(false)
    );
    expect(moveRes.isError).toBe(false);
    expect(fs.existsSync(path.join(repoDir, "src", "core", "version.ts"))).toBe(true);

    const delRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("fs_delete")!,
      { path: "src/core/version.ts" },
      makeCtx(false)
    );
    expect(delRes.isError).toBe(false);
    expect(fs.existsSync(path.join(repoDir, "src", "core", "version.ts"))).toBe(false);
    expect(checkpoints.length).toBeGreaterThanOrEqual(5);

    // 4. REST API /api/projects/:id/code-graph & impact
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      codeGraphService,
      toolCatalog,
      hitlGate: hitl,
    });
    const apiGraph = await app.request(`/api/projects/${project.id}/code-graph?view=files`);
    expect(apiGraph.status).toBe(200);
    const apiImpact = await app.request(
      `/api/projects/${project.id}/code-graph/impact?target=src%2Fcore%2Fuser.ts`
    );
    expect(apiImpact.status).toBe(200);
  });

  it("supports Phase 21 dynamic sandboxed workflows (UltraCode), bounded parallelism, FinOps budget cap, live cancel, templates, and REST/WS API", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const modelCatalog = new ModelCatalogService(paths.homeDir);
    const workflowEngine = new WorkflowEngine(paths.homeDir, db, modelCatalog);
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setWorkflowEngine(workflowEngine);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const repoDir = path.join(tmpDir, "wf-repo");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Aperture Lab\nTarget for parallel review.\n", "utf8");
    const project = projectManager.create({ name: "Phase21Workflows", rootPath: repoDir });
    const session = db.createSession({ title: "Workflow Session", projectId: project.id });

    // 1. Starter templates seeded automatically + project template CRUD
    const initialTemplates = workflowEngine.listTemplates(repoDir);
    expect(initialTemplates.some((t) => t.id === "parallel-code-audit")).toBe(true);
    expect(initialTemplates.some((t) => t.id === "multi-perspective-research")).toBe(true);

    const savedTpl = workflowEngine.saveTemplate(
      {
        id: "custom-check",
        name: "Custom Check",
        description: "Test project template",
        script: "return 'ok:' + (inputs.tag || 'none');",
        maxConcurrency: 2,
        maxBudgetUsd: 0.5,
        scope: "project",
      },
      repoDir
    );
    expect(savedTpl.scope).toBe("project");
    expect(fs.existsSync(path.join(repoDir, ".glados", "workflows", "custom-check.json"))).toBe(true);

    // 2. Multi-stage parallel workflow via workflow_run with bounded concurrency & sandbox check
    const events: Array<{ type: string }> = [];
    let currentConcurrent = 0;
    let maxObservedConcurrent = 0;

    const wfCtx: ToolExecutionContext = {
      sessionId: session.id,
      projectId: project.id,
      runId: "run-21",
      workspaceRoot: repoDir,
      defaultModel: "anthropic/claude-sonnet-4-6",
      permissionMode: "auto",
      desktopMode: "off",
      planMode: false,
      workflowsEnabled: true,
      readFiles: new Map(),
      emit: (ev) => {
        events.push({ type: ev.type });
      },
      depth: 0,
      runChildAgent: async () => "fallback",
      runChildWorker: async ({ role, goal, model }) => {
        currentConcurrent += 1;
        maxObservedConcurrent = Math.max(maxObservedConcurrent, currentConcurrent);
        await new Promise((r) => setTimeout(r, 25));
        currentConcurrent -= 1;
        return {
          text: `[${role}] Analyzed: ${goal}`,
          model: model ?? "anthropic/claude-sonnet-4-6",
          inputTokens: 1200,
          outputTokens: 400,
          toolCallsCount: 1,
        };
      },
    };

    const wfScript = `
      const sandboxOk = (typeof process === "undefined") && (typeof require === "undefined");
      if (!sandboxOk) throw new Error("Sandbox leaked Node globals!");

      const readme = await stage("Lectura inicial", async () => {
        return await callTool("fs_read", { path: "README.md" });
      });

      const items = ["seguridad", "arquitectura", "rendimiento", "tests"];
      const analyses = await stage("Revisión paralela", () =>
        parallel(items, async (topic) => {
          const text = await spawnAgent({
            role: "Auditor " + topic,
            goal: "Revisar " + topic,
            agentName: "researcher",
          });
          return { label: topic, text };
        }, { concurrency: 2 })
      );

      return aggregate(analyses, { header: "Reporte (" + (readme.includes("Aperture") ? "OK" : "ERR") + ")" });
    `;

    const runRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("workflow_run")!,
      {
        name: "Auditoría 4x",
        description: "Prueba paralela controlada",
        script: wfScript,
        maxConcurrency: 2,
        maxBudgetUsd: 2.0,
      },
      wfCtx
    );
    expect(runRes.isError).toBe(false);
    const parsed = JSON.parse(runRes.output) as {
      workflowRunId: string;
      status: string;
      stagesCount: number;
      workersCount: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      output: string;
    };
    expect(parsed.status).toBe("completed");
    expect(parsed.stagesCount).toBe(2);
    expect(parsed.workersCount).toBe(4);
    expect(parsed.totalInputTokens).toBe(4800);
    expect(parsed.totalOutputTokens).toBe(1600);
    expect(parsed.output).toContain("Reporte (OK)");
    expect(parsed.output).toContain("Auditor seguridad");
    expect(maxObservedConcurrent).toBeLessThanOrEqual(2);
    expect(maxObservedConcurrent).toBeGreaterThanOrEqual(2);

    // WS events emitted & SQLite persisted
    expect(events.some((e) => e.type === "workflow.started")).toBe(true);
    expect(events.some((e) => e.type === "workflow.stage")).toBe(true);
    expect(events.some((e) => e.type === "workflow.worker_update")).toBe(true);
    expect(events.some((e) => e.type === "workflow.completed")).toBe(true);
    const storedRun = db.getWorkflowRun(parsed.workflowRunId);
    expect(storedRun?.status).toBe("completed");
    expect(storedRun?.workers).toHaveLength(4);

    // 3. FinOps budget cap enforcement
    const budgetRun = await workflowEngine.executeWorkflow(
      {
        name: "Budget Test",
        maxConcurrency: 1,
        maxBudgetUsd: 0.0001,
        script: `
          await stage("Step 1", async () => {
            await spawnAgent({ role: "W1", goal: "First" });
            await spawnAgent({ role: "W2", goal: "Second should hit budget" });
          });
        `,
      },
      {
        sessionId: session.id,
        projectId: project.id,
        workspaceRoot: repoDir,
        defaultModel: "anthropic/claude-opus-4-6",
        emit: () => {},
        runChildWorker: async () => ({
          text: "expensive",
          model: "anthropic/claude-opus-4-6",
          inputTokens: 50000,
          outputTokens: 10000,
          toolCallsCount: 0,
        }),
        callTool: async () => ({ output: "", isError: false }),
      }
    );
    expect(budgetRun.status).toBe("failed");
    expect(budgetRun.error).toMatch(/Presupuesto FinOps/i);

    // 4. Live cancellation via cancelRun(runId)
    let startedRunId = "";
    const cancelPromise = workflowEngine.executeWorkflow(
      {
        name: "Cancellable Run",
        maxConcurrency: 1,
        maxBudgetUsd: 1,
        script: `
          await stage("Slow stage", async () => {
            await spawnAgent({ role: "Slow", goal: "Wait" });
          });
        `,
      },
      {
        sessionId: session.id,
        projectId: project.id,
        workspaceRoot: repoDir,
        defaultModel: "anthropic/claude-sonnet-4-6",
        emit: (ev) => {
          if (ev.type === "workflow.started") {
            startedRunId = ev.run.id;
            setTimeout(() => {
              workflowEngine.cancelRun(startedRunId);
            }, 25);
          }
        },
        runChildWorker: async ({ signal }) =>
          new Promise((resolve, reject) => {
            const t = setTimeout(
              () =>
                resolve({
                  text: "done",
                  model: "anthropic/claude-sonnet-4-6",
                  inputTokens: 10,
                  outputTokens: 10,
                  toolCallsCount: 0,
                }),
              3000
            );
            signal?.addEventListener("abort", () => {
              clearTimeout(t);
              reject(new Error("Workflow cancelado por el usuario."));
            });
          }),
        callTool: async () => ({ output: "", isError: false }),
      }
    );
    const cancelledRun = await cancelPromise;
    expect(cancelledRun.status).toBe("cancelled");

    // 5. REST API endpoints (mode toggle independent of planMode/effort, runs & templates)
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      workflowEngine,
      toolCatalog,
      hitlGate: hitl,
    });

    const toggleRes = await app.request(`/api/sessions/${session.id}/workflows-mode`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(toggleRes.status).toBe(200);
    const toggleJson = (await toggleRes.json()) as {
      session: { workflowsEnabled?: boolean; planMode?: boolean };
      workflowsEnabled: boolean;
    };
    expect(toggleJson.workflowsEnabled).toBe(true);
    expect(toggleJson.session.workflowsEnabled).toBe(true);
    expect(toggleJson.session.planMode).toBe(false);

    const runsApi = await app.request(`/api/workflows/runs?sessionId=${session.id}`);
    expect(runsApi.status).toBe(200);
    const runsJson = (await runsApi.json()) as { runs: Array<{ id: string }> };
    expect(runsJson.runs.length).toBeGreaterThanOrEqual(3);

    const tplListApi = await app.request(`/api/workflows/templates?projectId=${project.id}`);
    expect(tplListApi.status).toBe(200);
    const tplListJson = (await tplListApi.json()) as { templates: Array<{ id: string }> };
    expect(tplListJson.templates.some((t) => t.id === "custom-check")).toBe(true);

    const delTplApi = await app.request(
      `/api/workflows/templates/custom-check?scope=project&projectId=${project.id}`,
      { method: "DELETE" }
    );
    expect(delTplApi.status).toBe(200);
    expect(fs.existsSync(path.join(repoDir, ".glados", "workflows", "custom-check.json"))).toBe(false);
  });

  it("supports Phase 21.5 Workflows Pro: JSON schema auto-retry, pipeline/onError/.claude interop, git worktree + apply-patch, durable approve/resume, background + steer, and Cron scheduled workflows", async () => {
    const { execFileSync } = await import("node:child_process");
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const modelCatalog = new ModelCatalogService(paths.homeDir);
    const workflowEngine = new WorkflowEngine(paths.homeDir, db, modelCatalog, {
      includeExternalUserHomes: false,
    });
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setWorkflowEngine(workflowEngine);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    // Prepare real Git repository in tmpDir for worktree isolation test
    const repoDir = path.join(tmpDir, "wf-pro-repo");
    fs.mkdirSync(path.join(repoDir, ".claude", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const answer = 41;\n", "utf8");
    fs.writeFileSync(
      path.join(repoDir, ".claude", "workflows", "claude-smoke.js"),
      "// Workflow importado de Claude\nreturn 'claude-ok:' + (inputs.topic || 'default');\n",
      "utf8"
    );
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@aperture.local"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "GLaDOS Test"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "ignore" });

    const project = projectManager.create({ name: "Phase21Pro", rootPath: repoDir });
    const session = db.createSession({ title: "Pro Workflow Session", projectId: project.id });

    // 1. Interop with .claude/workflows/*.js
    const tpls = workflowEngine.listTemplates(repoDir);
    const claudeTpl = tpls.find((t) => t.id === "claude-smoke");
    expect(claudeTpl).toBeDefined();
    expect(claudeTpl?.origin).toBe("claude");
    expect(tpls.some((t) => t.id === "gated-worktree-refactor")).toBe(true);

    // 2. JSON Schema validation + automatic retry + pipeline() + parallel(onError: "continue")
    let schemaAttempts = 0;
    const schemaRun = await workflowEngine.executeWorkflow(
      {
        name: "Schema + Pipeline",
        maxConcurrency: 4,
        script: `
          const structured = await phase("Extract", async () => {
            return await agent("Analiza severidad", {
              role: "Structured Extractor",
              schema: {
                type: "object",
                required: ["severity", "items"],
                properties: {
                  severity: { type: "string", enum: ["low", "medium", "high"] },
                  items: { type: "array", minItems: 1, items: { type: "string" } }
                }
              }
            });
          });
          const batch = await parallel(["ok-item", "fail-item"], async (it) => {
            if (it === "fail-item") throw new Error("boom");
            return it.toUpperCase();
          }, { onError: "continue" });
          const piped = await pipeline([
            (v) => v + ":" + structured.severity,
            (v) => v + ":" + structured.items.length + ":" + batch[0] + ":" + (batch[1].ok === false ? "HANDLED" : "ERR")
          ], "START");
          return piped;
        `,
      },
      {
        sessionId: session.id,
        projectId: project.id,
        workspaceRoot: repoDir,
        defaultModel: "anthropic/claude-sonnet-4-6",
        emit: () => {},
        runChildWorker: async () => {
          schemaAttempts += 1;
          if (schemaAttempts === 1) {
            return {
              text: "Not valid JSON at all",
              model: "anthropic/claude-sonnet-4-6",
              inputTokens: 100,
              outputTokens: 20,
              toolCallsCount: 0,
            };
          }
          return {
            text: '```json\n{"severity": "high", "items": ["auth-bypass"]}\n```',
            model: "anthropic/claude-sonnet-4-6",
            inputTokens: 120,
            outputTokens: 30,
            toolCallsCount: 0,
          };
        },
        callTool: async () => ({ output: "", isError: false }),
      }
    );
    expect(schemaRun.status).toBe("completed");
    expect(schemaAttempts).toBe(2);
    expect(schemaRun.workers[0]?.attempts).toBe(2);
    expect(schemaRun.workers[0]?.structuredOutput).toEqual({
      severity: "high",
      items: ["auth-bypass"],
    });
    expect(schemaRun.finalOutput).toBe("START:high:1:OK-ITEM:HANDLED");

    // 3. Isolated Git Worktree (worktree: true) + Apply Diff via REST API
    const wtRun = await workflowEngine.executeWorkflow(
      {
        name: "Worktree Isolation",
        script: `
          return await phase("Isolated Edit", async () => {
            return await agent({
              role: "Worktree Coder",
              goal: "Update answer to 42 and add helper.ts",
              worktree: true
            });
          });
        `,
      },
      {
        sessionId: session.id,
        projectId: project.id,
        workspaceRoot: repoDir,
        defaultModel: "anthropic/claude-sonnet-4-6",
        emit: () => {},
        runChildWorker: async (wp) => {
          expect(wp.workspaceRoot).toBeDefined();
          expect(path.resolve(wp.workspaceRoot!)).not.toBe(path.resolve(repoDir));
          fs.writeFileSync(path.join(wp.workspaceRoot!, "app.ts"), "export const answer = 42;\n", "utf8");
          fs.writeFileSync(path.join(wp.workspaceRoot!, "helper.ts"), "export const ok = true;\n", "utf8");
          return {
            text: "Edited inside isolated worktree.",
            model: "anthropic/claude-sonnet-4-6",
            inputTokens: 80,
            outputTokens: 20,
            toolCallsCount: 2,
          };
        },
        callTool: async () => ({ output: "", isError: false }),
      }
    );
    expect(wtRun.status).toBe("completed");
    const wtWorker = wtRun.workers[0]!;
    expect(wtWorker.worktreeUsed).toBe(true);
    expect(wtWorker.worktreeFiles).toContain("app.ts");
    expect(wtWorker.worktreeFiles).toContain("helper.ts");
    expect(wtWorker.worktreePatch).toContain("export const answer = 42;");
    // Main repo MUST remain untouched until user clicks Apply Diff!
    expect(fs.readFileSync(path.join(repoDir, "app.ts"), "utf8")).toContain("41");
    expect(fs.existsSync(path.join(repoDir, "helper.ts"))).toBe(false);

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      workflowEngine,
      toolCatalog,
      hitlGate: hitl,
    });

    const applyRes = await app.request(
      `/api/workflows/runs/${wtRun.id}/workers/${wtWorker.id}/apply-patch`,
      { method: "POST" }
    );
    expect(applyRes.status).toBe(200);
    expect(fs.readFileSync(path.join(repoDir, "app.ts"), "utf8")).toContain("42");
    expect(fs.readFileSync(path.join(repoDir, "helper.ts"), "utf8")).toContain("ok = true");

    // 4. OpenClaw Lobster Durable Approval Gate + Zero-Token Phase Memoization Resume
    let phase1Runs = 0;
    let phase2Runs = 0;
    const pausedEvents: string[] = [];
    const gatedScript = `
      const analysis = await phase("Fase 1 Analisis", async () => {
        return await agent({ role: "Analyst", goal: "Compute plan" });
      });
      const gate = await approve({
        id: "deploy-gate",
        title: "Confirmar despliegue",
        summary: "Basado en: " + analysis,
        preview: "diff preview...",
        risk: "high"
      });
      const finalRes = await phase("Fase 2 Ejecucion", async () => {
        return await agent({ role: "Executor", goal: "Run with note: " + (gate.note || "") });
      });
      return analysis + " => " + finalRes;
    `;
    const gatedCtx = {
      sessionId: session.id,
      projectId: project.id,
      workspaceRoot: repoDir,
      defaultModel: "anthropic/claude-sonnet-4-6",
      emit: (ev: { type: string }) => {
        if (ev.type === "workflow.paused") pausedEvents.push(ev.type);
      },
      runChildWorker: async ({ role, goal }: { role: string; goal: string }) => {
        if (role === "Analyst") {
          phase1Runs += 1;
          return { text: "PLAN_READY", model: "anthropic/claude-sonnet-4-6", inputTokens: 50, outputTokens: 20, toolCallsCount: 0 };
        }
        phase2Runs += 1;
        return { text: `EXECUTED(${goal})`, model: "anthropic/claude-sonnet-4-6", inputTokens: 40, outputTokens: 15, toolCallsCount: 0 };
      },
      callTool: async () => ({ output: "", isError: false }),
    };

    const pausedRun = await workflowEngine.executeWorkflow(
      { name: "Gated Lobster Flow", script: gatedScript },
      gatedCtx
    );
    expect(pausedRun.status).toBe("paused_approval");
    expect(pausedRun.pendingApproval?.id).toBe("deploy-gate");
    expect(pausedRun.pendingApproval?.resumeToken).toBeTruthy();
    expect(pausedEvents).toHaveLength(1);
    expect(phase1Runs).toBe(1);
    expect(phase2Runs).toBe(0);

    // Resume with approval -> Phase 1 MUST NOT re-execute (zero extra LLM calls)!
    const resumedRun = await workflowEngine.resumeWorkflow(
      pausedRun.id,
      {
        resumeToken: pausedRun.pendingApproval!.resumeToken,
        decision: "approve",
        note: "Adelante!",
      },
      gatedCtx
    );
    expect(resumedRun.status).toBe("completed");
    expect(phase1Runs).toBe(1); // Cached! Zero re-execution!
    expect(phase2Runs).toBe(1);
    expect(resumedRun.finalOutput).toContain("PLAN_READY => EXECUTED(Run with note: Adelante!)");

    // 5. Async Background Mode + Live Steering (Hermes-style) + workflow_status / workflow_steer tools
    let capturedSecondWorkerInstructions = "";
    const bgCtx: ToolExecutionContext = {
      sessionId: session.id,
      projectId: project.id,
      runId: "run-bg",
      workspaceRoot: repoDir,
      defaultModel: "anthropic/claude-sonnet-4-6",
      permissionMode: "auto",
      desktopMode: "off",
      planMode: false,
      workflowsEnabled: true,
      readFiles: new Map(),
      emit: () => {},
      depth: 0,
      runChildAgent: async () => "ok",
      runChildWorker: async ({ role, instructions }) => {
        if (role === "First") {
          await new Promise((r) => setTimeout(r, 80));
          return { text: "first-done", model: "anthropic/claude-sonnet-4-6", inputTokens: 20, outputTokens: 10, toolCallsCount: 0 };
        }
        capturedSecondWorkerInstructions = instructions ?? "";
        return { text: "second-done", model: "anthropic/claude-sonnet-4-6", inputTokens: 20, outputTokens: 10, toolCallsCount: 0 };
      },
    };

    const bgLaunch = await toolCatalog.invokeWithGuards(
      toolCatalog.get("workflow_run")!,
      {
        name: "Background Steerable Flow",
        background: true,
        script: `
          await phase("P1", () => agent({ role: "First", goal: "Step 1" }));
          await phase("P2", () => agent({ role: "Second", goal: "Step 2" }));
          return "BG_COMPLETE";
        `,
      },
      bgCtx
    );
    expect(bgLaunch.isError).toBe(false);
    const bgMeta = JSON.parse(bgLaunch.output) as { workflowRunId: string; background: boolean; status: string };
    expect(bgMeta.background).toBe(true);
    expect(bgMeta.status).toBe("running");

    // Inject live steering note while P1 is running
    const steerRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("workflow_steer")!,
      { runId: bgMeta.workflowRunId, action: "steer", instruction: "Enfócate en seguridad OAuth" },
      bgCtx
    );
    expect(steerRes.isError).toBe(false);

    // Wait briefly for background workflow to complete
    for (let i = 0; i < 40; i++) {
      const check = db.getWorkflowRun(bgMeta.workflowRunId);
      if (check?.status === "completed") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const statusRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("workflow_status")!,
      { runId: bgMeta.workflowRunId },
      bgCtx
    );
    expect(statusRes.isError).toBe(false);
    expect(statusRes.output).toContain("BG_COMPLETE");
    expect(capturedSecondWorkerInstructions).toContain("Enfócate en seguridad OAuth");

    // 6. Scheduled Workflow Template inside CronScheduler
    const cronScheduler = new CronScheduler(db, vault, () => {}, {
      customExecutor: async (job) => {
        if (job.workflowTemplateId) {
          const run = await workflowEngine.executeWorkflow(
            {
              templateId: job.workflowTemplateId,
              inputs: { topic: job.prompt },
            },
            {
              sessionId: session.id,
              projectId: job.projectId ?? null,
              workspaceRoot: repoDir,
              defaultModel: "anthropic/claude-sonnet-4-6",
              emit: () => {},
              runChildWorker: async () => ({
                text: "cron-worker",
                model: "anthropic/claude-sonnet-4-6",
                inputTokens: 10,
                outputTokens: 10,
                toolCallsCount: 0,
              }),
              callTool: async () => ({ output: "", isError: false }),
            }
          );
          return { output: run.finalOutput ?? "", sessionId: session.id };
        }
        return { output: "plain", sessionId: null };
      },
    });
    const scheduledJob = cronScheduler.createJob({
      name: "Scheduled Claude Workflow",
      prompt: "seguridad-nocturna",
      scheduleType: "cron",
      cronExpr: "0 3 * * *",
      workflowTemplateId: "claude-smoke",
      projectId: project.id,
    });
    expect(scheduledJob.workflowTemplateId).toBe("claude-smoke");
    expect(scheduledJob.projectId).toBe(project.id);
    const cronRun = await cronScheduler.runJobNow(scheduledJob.id, false);
    expect(cronRun.status).toBe("ok");
    expect(cronRun.output).toBe("claude-ok:seguridad-nocturna");
  });

  it("supports Phase 23 SPA deep-link fallback in Hono while keeping unknown /api/* routes returning JSON 404", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const fakeDist = path.join(tmpDir, "fake-web-dist");
    fs.mkdirSync(path.join(fakeDist, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeDist, "index.html"),
      "<!doctype html><html><body><div id=\"root\">GLADOS_SPA</div></body></html>",
      "utf8"
    );
    fs.writeFileSync(
      path.join(fakeDist, "assets", "bundle.js"),
      "console.log('glados');",
      "utf8"
    );

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog,
      hitlGate: hitl,
      webDistDir: fakeDist,
    });

    // Deep-link routes all serve index.html cleanly with no-cache
    for (const deepUrl of [
      "/chat/sess-123",
      "/projects/proj-99/chat/sess-456?tab=git",
      "/vault?note=Notas%2FGLaDOS.md&view=split",
      "/agents/coder",
      "/settings/voice",
    ]) {
      const res = await app.request(deepUrl);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect(await res.text()).toContain("GLADOS_SPA");
    }

    // Static assets still served directly with immutable cache
    const assetRes = await app.request("/assets/bundle.js");
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toContain("javascript");
    expect(assetRes.headers.get("cache-control")).toContain("immutable");

    // Unknown /api/* routes return JSON 404 instead of SPA index.html
    const missingApi = await app.request("/api/does-not-exist");
    expect(missingApi.status).toBe(404);
    expect(missingApi.headers.get("content-type")).toContain("application/json");
  });

  it("supports Phase 24 interactive multi-page user forms (ask_user), Plan Mode compatibility, F5 rehydration, REST respond, abort safety, and headless fallback", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const userInputGate = new UserInputGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setUserInputGate(userInputGate);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const session = db.createSession({ title: "Phase24 AskUser Session" });
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog,
      hitlGate: hitl,
      userInputGate,
    });

    // 1. Multi-page wizard inside Plan Mode (read-only) + F5 rehydration + REST respond
    const events: Array<{ type: string; requestId?: string }> = [];
    let capturedRequestId = "";

    const askPromise = toolCatalog.invokeWithGuards(
      toolCatalog.get("ask_user")!,
      {
        title: "Configuración de arquitectura",
        description: "Responde estas 2 páginas antes de crear el plan.",
        pages: [
          {
            title: "Base de datos y Stack",
            fields: [
              {
                id: "db",
                type: "single_select",
                label: "Motor de base de datos",
                required: true,
                options: [
                  { value: "sqlite", label: "SQLite local", recommended: true },
                  { value: "postgres", label: "PostgreSQL" },
                ],
              },
              {
                id: "features",
                type: "multi_select",
                label: "Funcionalidades",
                options: ["Auth OAuth", "WebSockets", "Export PDF"],
              },
            ],
          },
          {
            title: "Detalles y límites",
            fields: [
              { id: "projectName", type: "text", label: "Nombre del módulo", required: true },
              { id: "strictMode", type: "boolean", label: "Modo estricto" },
              { id: "budget", type: "number", label: "Presupuesto USD", min: 1, max: 50 },
            ],
          },
        ],
      },
      {
        sessionId: session.id,
        runId: "run-24",
        workspaceRoot: configStore.get().workspacePath,
        permissionMode: "ask",
        desktopMode: "off",
        planMode: true, // MUST work inside strict read-only Plan Mode!
        supportsInteractiveQuestions: true,
        readFiles: new Map(),
        emit: (ev) => {
          if (ev.type === "chat.question") {
            capturedRequestId = ev.form.requestId;
            events.push({ type: ev.type, requestId: ev.form.requestId });
          } else if (ev.type === "chat.question_resolved") {
            events.push({ type: ev.type, requestId: ev.requestId });
          }
        },
        depth: 0,
        runChildAgent: async () => "ok",
      }
    );

    // Wait 1 tick for request to register
    await new Promise((r) => setTimeout(r, 15));
    expect(capturedRequestId).toBeTruthy();

    // Verify F5 refresh rehydration endpoint returns the active multi-page form with allowOther defaulted
    const pendingRes = await app.request(`/api/sessions/${session.id}/pending-questions`);
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as {
      questions: Array<{
        requestId: string;
        pages: Array<{ fields: Array<{ id: string; allowOther?: boolean }> }>;
      }>;
    };
    expect(pendingJson.questions).toHaveLength(1);
    expect(pendingJson.questions[0]?.requestId).toBe(capturedRequestId);
    expect(pendingJson.questions[0]?.pages).toHaveLength(2);
    expect(pendingJson.questions[0]?.pages[0]?.fields[0]?.allowOther).toBe(true);

    // Submit answers including "Otro" free-text + universal additionalContext via REST API
    const respondRes = await app.request(`/api/questions/${capturedRequestId}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "submitted",
        answers: {
          db: "__other__",
          features: ["WebSockets", "__other__"],
          projectName: "ApertureCore",
          strictMode: true,
          budget: 12,
        },
        otherTexts: {
          db: "DuckDB embebido",
          features: "Modo offline completo",
        },
        additionalContext: "Prioriza cero dependencias C++ en Windows.",
      }),
    });
    expect(respondRes.status).toBe(200);

    const askOutcome = await askPromise;
    expect(askOutcome.isError).toBe(false);
    const parsedOut = JSON.parse(askOutcome.output) as {
      status: string;
      additionalContext?: string;
      summary: Array<{ id: string; display: string }>;
    };
    expect(parsedOut.status).toBe("submitted");
    expect(parsedOut.additionalContext).toContain("cero dependencias C++");
    expect(parsedOut.summary.find((s) => s.id === "db")?.display).toBe("Otro: DuckDB embebido");
    expect(parsedOut.summary.find((s) => s.id === "features")?.display).toContain(
      "Otro: Modo offline completo"
    );
    expect(parsedOut.summary.find((s) => s.id === "strictMode")?.display).toBe("Sí");
    expect(events.some((e) => e.type === "chat.question")).toBe(true);
    expect(events.some((e) => e.type === "chat.question_resolved")).toBe(true);

    // 2. Headless / External Channel fallback (never hangs!)
    const headlessOutcome = await toolCatalog.invokeWithGuards(
      toolCatalog.get("ask_user")!,
      {
        title: "Pregunta rápida",
        fields: [{ id: "choice", type: "single_select", label: "Elige", options: ["A", "B"] }],
      },
      {
        sessionId: session.id,
        runId: "run-24-headless",
        workspaceRoot: configStore.get().workspacePath,
        permissionMode: "deny",
        desktopMode: "off",
        supportsInteractiveQuestions: false,
        readFiles: new Map(),
        emit: () => {},
        depth: 0,
        runChildAgent: async () => "ok",
      }
    );
    expect(headlessOutcome.isError).toBe(false);
    expect(JSON.parse(headlessOutcome.output).status).toBe("unavailable_interactive_ui");

    // 3. Abort signal cancels cleanly
    const ac = new AbortController();
    const abortPromise = toolCatalog.invokeWithGuards(
      toolCatalog.get("ask_user")!,
      {
        title: "Cancelable",
        fields: [{ id: "q1", type: "text", label: "Di algo" }],
      },
      {
        sessionId: session.id,
        runId: "run-24-abort",
        workspaceRoot: configStore.get().workspacePath,
        permissionMode: "ask",
        desktopMode: "off",
        supportsInteractiveQuestions: true,
        readFiles: new Map(),
        emit: () => {},
        signal: ac.signal,
        depth: 0,
        runChildAgent: async () => "ok",
      }
    );
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    const abortedOut = await abortPromise;
    expect(abortedOut.isError).toBe(false);
    expect(JSON.parse(abortedOut.output).status).toBe("cancelled");
  });

  it("forges sandboxed tools, enforces Hermes write_approval, isolates capabilities, tests and hot-reloads on approval (Phase 25)", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const toolForge = new ToolForgeService(paths.homeDir, vault);
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setToolForge(toolForge);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const workspaceDir = path.join(tmpDir, "forge-workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "sample.txt"), "Aperture Science Rocks", "utf8");
    fs.writeFileSync(path.join(workspaceDir, ".env"), "SECRET_KEY=top_secret", "utf8");

    const session = db.createSession({ title: "Tool Forge E2E" });
    const makeCtx = (overrides?: Partial<ToolExecutionContext>): ToolExecutionContext => ({
      sessionId: session.id,
      runId: "run-25",
      workspaceRoot: workspaceDir,
      permissionMode: "auto",
      desktopMode: "off",
      readFiles: new Map(),
      emit: () => {},
      depth: 0,
      runChildAgent: async () => "ok",
      ...overrides,
    });

    // 1. Starter approved tool `slug_hash` is seeded and executable via hot-reload guard
    const starterApproved = toolCatalog.listApprovedForgedTools(workspaceDir);
    expect(starterApproved.some((t) => t.fullName === "forge_slug_hash")).toBe(true);
    const starterRes = await toolCatalog.invokeForgedToolWithGuards(
      "forge_slug_hash",
      { text: "Hola Aperture!" },
      makeCtx()
    );
    expect(starterRes.isError).toBe(false);
    const starterJson = JSON.parse(starterRes.output) as { slug: string; hash: string };
    expect(starterJson.slug).toBe("hola-aperture");
    expect(starterJson.hash).toHaveLength(12);

    // 2. Agent forges a new tool via `tool_forge_create` -> ALWAYS lands in `draft` (Hermes write_approval)
    const createRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("tool_forge_create")!,
      {
        name: "word_stats",
        description: "Counts words and checks sandbox isolation",
        parametersSchema: {
          type: "object",
          properties: {
            text: { type: "string" },
            file: { type: "string" },
          },
          required: ["text"],
        },
        code: [
          "const words = String(args.text || '').trim().split(/\\s+/).filter(Boolean);",
          "const hasProcess = typeof process !== 'undefined';",
          "const hasRequire = typeof require !== 'undefined';",
          "const fileContent = args.file ? ctx.fs.readText(args.file) : null;",
          "return { count: words.length, hasProcess, hasRequire, fileContent };",
        ].join("\n"),
        capabilities: ["fs_read"],
        readOnly: true,
        scope: "global",
        testCases: [
          {
            name: "Cuenta palabras y verifica sandbox",
            args: { text: "hola mundo glados", file: "sample.txt" },
            expectContains: "Aperture Science Rocks",
          },
          {
            name: "Bloquea .env sensible",
            args: { text: "test", file: ".env" },
            expectError: true,
          },
          {
            name: "Bloquea path traversal fuera del workspace",
            args: { text: "test", file: "../../etc/passwd" },
            expectError: true,
          },
        ],
      },
      makeCtx()
    );
    expect(createRes.isError).toBe(false);
    const createdPayload = JSON.parse(createRes.output) as {
      fullName: string;
      status: string;
      action: string;
    };
    expect(createdPayload.action).toBe("forged_tool_draft_saved");
    expect(createdPayload.fullName).toBe("forge_word_stats");
    expect(createdPayload.status).toBe("draft");

    // 3. Attempting to invoke a DRAFT forged tool MUST be blocked!
    const blockedDraft = await toolCatalog.invokeForgedToolWithGuards(
      "forge_word_stats",
      { text: "a b c" },
      makeCtx()
    );
    expect(blockedDraft.isError).toBe(true);
    expect(blockedDraft.output).toContain("draft");

    // 4. Agent runs `tool_forge_test` inside the sandbox -> all 3 tests pass (including .env & traversal blocks!)
    const testRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("tool_forge_test")!,
      { name: "word_stats" },
      makeCtx()
    );
    expect(testRes.isError).toBe(false);
    const testJson = JSON.parse(testRes.output) as {
      allPassed: boolean;
      passed: number;
      total: number;
      results: Array<{ output?: string }>;
    };
    expect(testJson.allPassed).toBe(true);
    expect(testJson.passed).toBe(3);
    expect(testJson.total).toBe(3);
    expect(testJson.results[0]?.output).toContain('"hasProcess": false');
    expect(testJson.results[0]?.output).toContain('"hasRequire": false');

    // 5. Agent CANNOT self-approve via `tool_forge_toggle`
    const selfApprove = await toolCatalog.invokeWithGuards(
      toolCatalog.get("tool_forge_toggle")!,
      { name: "word_stats", status: "approved" },
      makeCtx()
    );
    expect(selfApprove.isError).toBe(true);
    expect(selfApprove.output).toContain("write_approval");

    // 6. Verify capability isolation: a tool without `fs_read` gets `ctx.fs === undefined`
    const capRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("tool_forge_create")!,
      {
        name: "no_caps_probe",
        description: "Checks ungranted capabilities are undefined",
        parametersSchema: { type: "object", properties: {} },
        code: "return { hasFs: Boolean(ctx.fs), hasHttp: Boolean(ctx.http), hasVault: Boolean(ctx.vault) };",
        capabilities: [],
        testCases: [
          {
            name: "Sin caps",
            args: {},
            expectContains: '"hasFs": false',
          },
        ],
      },
      makeCtx()
    );
    expect(capRes.isError).toBe(false);
    const capTest = await toolCatalog.invokeWithGuards(
      toolCatalog.get("tool_forge_test")!,
      { name: "no_caps_probe" },
      makeCtx()
    );
    expect(JSON.parse(capTest.output).allPassed).toBe(true);

    // 7. Human approves `word_stats` via REST API -> instant hot-reload & execution
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog,
      toolForge,
      hitlGate: hitl,
    });

    const approveHttp = await app.request("/api/forge/tools/word_stats/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "approved" }),
    });
    expect(approveHttp.status).toBe(200);
    expect(toolCatalog.listApprovedForgedTools(workspaceDir).some((t) => t.name === "word_stats")).toBe(
      true
    );

    const execApproved = await toolCatalog.invokeForgedToolWithGuards(
      "forge_word_stats",
      { text: "uno dos tres cuatro" },
      makeCtx()
    );
    expect(execApproved.isError).toBe(false);
    expect(JSON.parse(execApproved.output).count).toBe(4);

    // 8. Mutating forged tool automatically forces readOnly=false & requiresApproval=true, and Plan Mode blocks it
    const mutSaveHttp = await app.request("/api/forge/tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "note_writer",
        description: "Writes file inside workspace",
        code: "ctx.fs.writeText(args.file, args.content); return 'written';",
        capabilities: ["fs_write"],
        readOnly: true, // must be forced to false!
        status: "approved",
      }),
    });
    expect(mutSaveHttp.status).toBe(200);
    const mutSaved = (await mutSaveHttp.json()) as {
      tool: { readOnly: boolean; requiresApproval: boolean };
    };
    expect(mutSaved.tool.readOnly).toBe(false);
    expect(mutSaved.tool.requiresApproval).toBe(true);

    const blockedInPlanMode = await toolCatalog.invokeForgedToolWithGuards(
      "forge_note_writer",
      { file: "out.txt", content: "hi" },
      makeCtx({ planMode: true })
    );
    expect(blockedInPlanMode.isError).toBe(true);
    expect(blockedInPlanMode.output).toContain("MODO PLAN");

    // 9. GET /api/forge/tools returns tools + execution logs, DELETE removes tool cleanly
    const listHttp = await app.request("/api/forge/tools");
    expect(listHttp.status).toBe(200);
    const listJson = (await listHttp.json()) as {
      tools: Array<{ name: string }>;
      logs: Array<{ toolName: string }>;
    };
    expect(listJson.tools.some((t) => t.name === "word_stats")).toBe(true);
    expect(listJson.logs.some((l) => l.toolName === "forge_word_stats")).toBe(true);

    const delHttp = await app.request("/api/forge/tools/no_caps_probe", { method: "DELETE" });
    expect(delHttp.status).toBe(200);
    expect(toolForge.getTool("no_caps_probe")).toBeUndefined();
  });

  it("converts Office (XLSX/CSV/PPTX), EPUB, HTML/Readability, YouTube, and Social sources via OmniDoc (Phase 26)", async () => {
    const XLSX = await import("xlsx");
    const JSZip = (await import("jszip")).default;

    // 1. Multi-sheet XLSX workbook -> Markdown tables + page markers
    const wb = XLSX.utils.book_new();
    const sheet1 = XLSX.utils.aoa_to_sheet([
      ["Componente", "Coste", "Estado"],
      ["Portal Gun", 1200, "OK"],
      ["Companion Cube", 45, "Incinerado"],
    ]);
    const sheet2 = XLSX.utils.aoa_to_sheet([
      ["Clave", "Valor"],
      ["Version", "v0.6"],
    ]);
    XLSX.utils.book_append_sheet(wb, sheet1, "Inventario");
    XLSX.utils.book_append_sheet(wb, sheet2, "Meta");
    const xlsxBuf = Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const xlsxOut = convertSpreadsheetBuffer(xlsxBuf, "aperture.xlsx");
    expect(xlsxOut.format).toBe("xlsx");
    expect(xlsxOut.sheetNames).toEqual(["Inventario", "Meta"]);
    expect(xlsxOut.bodyMarkdown).toContain("<!-- page: 1 -->");
    expect(xlsxOut.bodyMarkdown).toContain("| Portal Gun | 1200 | OK |");
    expect(xlsxOut.bodyMarkdown).toContain("## Meta");

    // 2. CSV -> Markdown table
    const csvOut = convertSpreadsheetBuffer(Buffer.from("nombre,rol\nGLaDOS,IA\nChell,Sujeto\n"), "equipo.csv");
    expect(csvOut.format).toBe("csv");
    expect(csvOut.bodyMarkdown).toContain("| GLaDOS | IA |");

    // 3. PPTX with slides + speaker notes (synthetic OOXML zip)
    const pptZip = new JSZip();
    pptZip.file(
      "ppt/slides/slide1.xml",
      `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:txBody><a:p><a:r><a:t>Arquitectura OmniDoc</a:t></a:r></a:p><a:p><a:r><a:t>100% TypeScript puro</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:sld>`
    );
    pptZip.file(
      "ppt/slides/_rels/slide1.xml.rels",
      `<Relationships><Relationship Target="../notesSlides/notesSlide1.xml"/></Relationships>`
    );
    pptZip.file(
      "ppt/notesSlides/notesSlide1.xml",
      `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Recordar explicar cero Python</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
      </p:notes>`
    );
    const pptxBuf = await pptZip.generateAsync({ type: "nodebuffer" });
    const pptxOut = await convertPptxBuffer(pptxBuf, "deck.pptx");
    expect(pptxOut.format).toBe("pptx");
    expect(pptxOut.pageCount).toBe(1);
    expect(pptxOut.bodyMarkdown).toContain("## Diapositiva 1: Arquitectura OmniDoc");
    expect(pptxOut.bodyMarkdown).toContain("100% TypeScript puro");
    expect(pptxOut.bodyMarkdown).toContain("Recordar explicar cero Python");

    // 4. EPUB with OPF manifest + spine order
    const epubZip = new JSZip();
    epubZip.file(
      "META-INF/container.xml",
      `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
    );
    epubZip.file(
      "OEBPS/content.opf",
      `<package xmlns:dc="http://purl.org/dc/elements/1.1/">
        <metadata><dc:title>Manual de Aperture</dc:title><dc:creator>Cave Johnson</dc:creator></metadata>
        <manifest>
          <item id="c1" href="ch1.xhtml"/>
          <item id="c2" href="ch2.xhtml"/>
        </manifest>
        <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
      </package>`
    );
    epubZip.file("OEBPS/ch1.xhtml", `<html><body><h1>Capítulo 1</h1><p>Bienvenidos al laboratorio.</p></body></html>`);
    epubZip.file("OEBPS/ch2.xhtml", `<html><body><h1>Capítulo 2</h1><p>Geles de propulsión.</p></body></html>`);
    const epubBuf = await epubZip.generateAsync({ type: "nodebuffer" });
    const epubOut = await convertEpubBuffer(epubBuf, "manual.epub");
    expect(epubOut.title).toBe("Manual de Aperture");
    expect(epubOut.author).toBe("Cave Johnson");
    expect(epubOut.pageCount).toBe(2);
    expect(epubOut.bodyMarkdown).toContain("<!-- page: 1 -->");
    expect(epubOut.bodyMarkdown).toContain("Geles de propulsión");

    // 5. HTML / Readability + OpenGraph + GFM Table
    const htmlOut = convertHtmlToMarkdown(
      `<!doctype html><html><head>
        <title>Artículo Técnico</title>
        <meta property="og:site_name" content="Aperture Blog"/>
        <meta name="author" content="Dr. Rattmann"/>
      </head><body>
        <nav>Menu ruido</nav>
        <article>
          <h1>Guía de Portales</h1>
          <p>Contenido principal extenso para que Readability extraiga el artículo completo sin ruido de navegación.</p>
          <p>Segunda línea con más detalles técnicos sobre conservación del momento lineal en cámaras de pruebas.</p>
          <table><tr><th>Gel</th><th>Efecto</th></tr><tr><td>Azul</td><td>Rebote</td></tr></table>
        </article>
      </body></html>`,
      "https://example.com/portales"
    );
    expect(htmlOut.author).toBe("Dr. Rattmann");
    expect(htmlOut.siteName).toBe("Aperture Blog");
    expect(htmlOut.bodyMarkdown).toContain("conservación del momento");
    expect(htmlOut.bodyMarkdown).toContain("| Azul | Rebote |");

    // 6. YouTube URL parsing, chapters, timedtext XML, and Markdown assembly
    expect(parseYouTubeUrl("https://youtu.be/dQw4w9WgXcQ?t=10")?.videoId).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeUrl("https://www.youtube.com/shorts/abcdefghijk")?.videoId).toBe("abcdefghijk");
    const chapters = parseYouTubeChapters("00:00 Intro\n01:15 Demo en vivo\n05:00 Conclusiones");
    expect(chapters).toHaveLength(3);
    const cues = parseYouTubeTimedTextXml(
      `<transcript><text start="2.5" dur="3.0">Hola &amp; bienvenidos</text><text start="80.0" dur="4.0">Probando OmniDoc</text></transcript>`
    );
    expect(cues).toHaveLength(2);
    const json3Cues = parseYouTubeTimedTextJson3(
      JSON.stringify({
        events: [
          { tStartMs: 1500, segs: [{ utf8: "Hola " }, { utf8: "desde json3" }] },
          { tStartMs: 5000, segs: [{ utf8: "\n" }] },
        ],
      })
    );
    expect(json3Cues).toEqual([{ startSeconds: 1.5, text: "Hola desde json3" }]);
    // Word-boundary filename slug never chops a word mid-way
    const cleanSlug = slugifyFileName(
      'Rufián: "Es bastante probable que el Gobierno del PP y Vox indulte a Fernández Díaz"',
      72
    );
    expect(cleanSlug).toBe("Rufian-Es-bastante-probable-que-el-Gobierno-del-PP-y-Vox-indulte-a");
    const ytMd = formatYouTubeTranscriptMarkdown({
      videoId: "dQw4w9WgXcQ",
      title: "Demo GLaDOS",
      author: "Aperture Channel",
      durationSeconds: 365,
      description: "00:00 Intro\n01:15 Demo en vivo",
      cues,
      captionLanguage: "es",
    });
    expect(ytMd).toContain("### Intro [00:00]");
    expect(ytMd).toContain("### Demo en vivo [01:15]");
    expect(ytMd).toContain("Hola & bienvenidos");

    // 7. Social Media & GitHub pure formatters
    const redditOut = formatRedditThreadJson(
      [
        {
          data: {
            children: [
              {
                data: {
                  title: "Local AI OS",
                  subreddit_name_prefixed: "r/LocalLLaMA",
                  author: "juanjo",
                  score: 420,
                  num_comments: 2,
                  selftext: "Probando GLaDOS",
                },
              },
            ],
          },
        },
        {
          data: {
            children: [{ kind: "t1", data: { author: "dev1", score: 15, body: "¡Brutal!" } }],
          },
        },
      ],
      "https://reddit.com/r/LocalLLaMA/comments/abc/local_ai/"
    );
    expect(redditOut.bodyMarkdown).toContain("r/LocalLLaMA");
    expect(redditOut.bodyMarkdown).toContain("**u/dev1** (15 pts): ¡Brutal!");

    const xOut = formatFxTwitterJson(
      {
        tweet: {
          text: "GLaDOS v0.6 ya convierte todo a Markdown",
          likes: 99,
          author: { name: "Aperture", screen_name: "aperture" },
        },
      },
      "https://x.com/aperture/status/12345"
    );
    expect(xOut.format).toBe("twitter");
    expect(xOut.bodyMarkdown).toContain("@aperture");

    const bskyOut = formatBlueskyThreadJson(
      {
        thread: {
          post: {
            author: { displayName: "Chell", handle: "chell.bsky.social" },
            record: { text: "Hola Bluesky!" },
            likeCount: 12,
          },
          replies: [
            { post: { author: { handle: "wheatley.bsky.social" }, record: { text: "Respuesta" }, likeCount: 3 } },
          ],
        },
      },
      "https://bsky.app/profile/chell.bsky.social/post/xyz"
    );
    expect(bskyOut.bodyMarkdown).toContain("Hola Bluesky!");
    expect(bskyOut.bodyMarkdown).toContain("@wheatley.bsky.social");

    const hnOut = formatHackerNewsTree(
      { id: 1, title: "Show HN: GLaDOS", by: "kanko", score: 150, url: "https://example.com" },
      [{ by: "reader", text: "<p>Looks awesome!</p>", depth: 0 }],
      "https://news.ycombinator.com/item?id=1"
    );
    expect(hnOut.bodyMarkdown).toContain("Show HN: GLaDOS");
    expect(hnOut.bodyMarkdown).toContain("Looks awesome!");

    const ghRepo = formatGitHubRepoMarkdown(
      { full_name: "aperture/glados", stargazers_count: 9001, language: "TypeScript" },
      "## Install\nnpm start"
    );
    expect(ghRepo.bodyMarkdown).toContain("aperture/glados");
    expect(ghRepo.bodyMarkdown).toContain("npm start");

    const ghIssue = formatGitHubIssueMarkdown(
      { number: 42, title: "Add OmniDoc", state: "open", user: { login: "kanko" }, body: "Need universal MD" },
      [{ user: { login: "glados" }, body: "Done!" }]
    );
    expect(ghIssue.bodyMarkdown).toContain("Issue #42: Add OmniDoc");
    expect(ghIssue.bodyMarkdown).toContain("Done!");

    // 8. End-to-end tool `doc_convert_to_markdown` + Plan Mode guard + Vault save + REST API
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const omniDoc = new OmniDocService({ vault, configStore });
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setOmniDoc(omniDoc);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const samplePptxPath = path.join(configStore.get().workspacePath, "demo-deck.pptx");
    fs.mkdirSync(path.dirname(samplePptxPath), { recursive: true });
    fs.writeFileSync(samplePptxPath, pptxBuf);

    const makeCtx = (planMode = false): ToolExecutionContext => ({
      sessionId: "sess-26",
      runId: "run-26",
      workspaceRoot: configStore.get().workspacePath,
      permissionMode: "auto",
      desktopMode: "off",
      planMode,
      readFiles: new Map(),
      emit: () => {},
      depth: 0,
      runChildAgent: async () => "ok",
    });

    // Plan Mode allows read-only conversion, blocks saveToVault=true
    const planRead = await toolCatalog.invokeWithGuards(
      toolCatalog.get("doc_convert_to_markdown")!,
      { source: "demo-deck.pptx", saveToVault: false },
      makeCtx(true)
    );
    expect(planRead.isError).toBe(false);
    expect(JSON.parse(planRead.output).format).toBe("pptx");

    const planWriteBlocked = await toolCatalog.invokeWithGuards(
      toolCatalog.get("doc_convert_to_markdown")!,
      { source: "demo-deck.pptx", saveToVault: true },
      makeCtx(true)
    );
    expect(planWriteBlocked.isError).toBe(true);
    expect(planWriteBlocked.output).toContain("MODO PLAN");

    // Normal mode converts and saves directly into Vault
    const savedToolRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("doc_convert_to_markdown")!,
      { source: "demo-deck.pptx", saveToVault: true, vaultFolder: "Inbox/OmniDoc" },
      makeCtx(false)
    );
    expect(savedToolRes.isError).toBe(false);
    const savedJson = JSON.parse(savedToolRes.output) as { savedVaultPath: string; markdown: string };
    expect(savedJson.savedVaultPath).toMatch(/^Inbox\/OmniDoc\/demo-deck\.md$/);
    expect(vault.readNote(savedJson.savedVaultPath)?.content).toContain("Recordar explicar cero Python");

    // 9. REST /api/omnidoc/capabilities, /api/omnidoc/convert, and upgraded /api/chat/attachments
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog,
      omniDoc,
      hitlGate: hitl,
    });

    const capsRes = await app.request("/api/omnidoc/capabilities");
    expect(capsRes.status).toBe(200);
    const capsJson = (await capsRes.json()) as { capabilities: { formats: string[] } };
    expect(capsJson.capabilities.formats).toContain("youtube");
    expect(capsJson.capabilities.formats).toContain("pptx");

    const convHttp = await app.request("/api/omnidoc/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "reporte.xlsx",
        dataBase64: xlsxBuf.toString("base64"),
        saveToVault: true,
        vaultFolder: "Inbox/Excel",
      }),
    });
    expect(convHttp.status).toBe(200);
    const convJson = (await convHttp.json()) as {
      result: { savedVaultPath: string; metadata: { format: string } };
    };
    expect(convJson.result.metadata.format).toBe("xlsx");
    expect(convJson.result.savedVaultPath).toBe("Inbox/Excel/reporte.md");

    const attHttp = await app.request("/api/chat/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "slides.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        dataBase64: pptxBuf.toString("base64"),
      }),
    });
    expect(attHttp.status).toBe(200);
    const attJson = (await attHttp.json()) as {
      format: string;
      attachment: { textContent: string };
    };
    expect(attJson.format).toBe("pptx");
    expect(attJson.attachment.textContent).toContain("Arquitectura OmniDoc");
  });

  it("indexes multi-page documents into hierarchical PageIndex trees, reads exact nodes, and answers vectorless queries with page citations (Phase 27)", async () => {
    // 1. Pure deterministic tree builder with <!-- page: N --> markers, headings, and intact tables
    const sampleDocMd = [
      "<!-- page: 1 -->",
      "# Manual Técnico de Aperture Science",
      "Introducción general a los protocolos de seguridad y energía del centro de pruebas.",
      "",
      "<!-- page: 2 -->",
      "## 1. Sistema de Energía y Reactores",
      "El núcleo principal opera a 420 MW con refrigeración líquida de circuito cerrado.",
      "",
      "### 1.1 Protocolo de Apagado de Emergencia",
      "En caso de sobrecarga superior a 500 MW, activar la válvula térmica B-17 en menos de 12 segundos.",
      "",
      "<!-- page: 3 -->",
      "## 2. Tabla de Geles Experimentales",
      "| Gel | Color | Propiedad Física | Temperatura Máxima |",
      "| --- | --- | --- | --- |",
      "| Repulsión | Azul | Rebote elástico 3x | 140 °C |",
      "| Propulsión | Naranja | Fricción casi cero | 185 °C |",
      "| Conversión | Blanco | Superficie conductora de portales | 220 °C |",
      "",
      "<!-- page: 4 -->",
      "## 3. Presupuesto Anual y Contratos",
      "El presupuesto de pruebas automatizadas asciende a 14.5 millones de dólares anuales.",
    ].join("\n");

    const built = buildHierarchicalTreeFromMarkdown(sampleDocMd, "Manual Aperture");
    expect(built.pageCount).toBe(4);
    expect(built.nodes.length).toBeGreaterThanOrEqual(5);
    const rootNode = built.nodes[0]!;
    expect(rootNode.nodeId).toBe("0001");
    expect(rootNode.pageStart).toBe(1);
    expect(rootNode.pageEnd).toBe(4);
    const subProtocol = built.nodes.find((n) => n.title.includes("Protocolo de Apagado"));
    expect(subProtocol?.nodeId).toBe("0001.01.01");
    expect(subProtocol?.pageStart).toBe(2);

    // 2. End-to-end PageIndexService + SQLite persistence + native tools + system-indexer worker
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    expect(registry.listSystemWorkers().some((w) => w.name === "system-indexer")).toBe(true);

    const hitl = new HitlGate();
    const omniDoc = new OmniDocService({ vault, configStore });
    const pageIndex = new PageIndexService(db, omniDoc, {
      vault,
      agentRegistry: registry,
      configStore,
    });
    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setOmniDoc(omniDoc);
    toolCatalog.setPageIndex(pageIndex);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const docFilePath = path.join(configStore.get().workspacePath, "manual-aperture.md");
    fs.mkdirSync(path.dirname(docFilePath), { recursive: true });
    fs.writeFileSync(docFilePath, sampleDocMd, "utf8");

    const makeCtx = (planMode = false): ToolExecutionContext => ({
      sessionId: "sess-27",
      runId: "run-27",
      workspaceRoot: configStore.get().workspacePath,
      permissionMode: "auto",
      desktopMode: "off",
      planMode,
      readFiles: new Map(),
      emit: () => {},
      depth: 0,
      runChildAgent: async () => "ok",
    });

    // 3. Index via `pageindex_index_doc` tool
    const idxRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("pageindex_index_doc")!,
      { source: "manual-aperture.md", title: "Manual Técnico Aperture" },
      makeCtx(false)
    );
    expect(idxRes.isError).toBe(false);
    const idxJson = JSON.parse(idxRes.output) as {
      docId: string;
      pageCount: number;
      nodeCount: number;
      treePreview: string;
    };
    expect(idxJson.docId).toMatch(/^pidx-/);
    expect(idxJson.pageCount).toBe(4);
    expect(idxJson.treePreview).toContain("0001.01.01");

    // 4. `pageindex_list_docs`, `pageindex_get_tree`, `pageindex_read_nodes` work even in Plan Mode!
    const listRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("pageindex_list_docs")!,
      {},
      makeCtx(true)
    );
    expect(listRes.isError).toBe(false);
    expect(listRes.output).toContain(idxJson.docId);

    const treeRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("pageindex_get_tree")!,
      { docId: idxJson.docId },
      makeCtx(true)
    );
    expect(treeRes.isError).toBe(false);
    expect(treeRes.output).toContain("Tabla de Geles Experimentales");
    expect(treeRes.output).toContain("[pág. 3]");

    // Read intact Markdown table node (zero broken chunk!)
    const gelNode = pageIndex
      .getTree(idxJson.docId)!
      .flatNodes.find((n) => n.title.includes("Geles Experimentales"))!;
    const readRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("pageindex_read_nodes")!,
      { docId: idxJson.docId, nodeIds: [gelNode.nodeId] },
      makeCtx(true)
    );
    expect(readRes.isError).toBe(false);
    expect(readRes.output).toContain("| Propulsión | Naranja | Fricción casi cero | 185 °C |");

    // 5. Vectorless tree-reasoning query via `pageindex_query` returns exact node + page citation!
    const qRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("pageindex_query")!,
      {
        docId: idxJson.docId,
        query: "¿Qué válvula activar en el protocolo de apagado de emergencia y en cuántos segundos?",
        useLlm: false,
      },
      makeCtx(true)
    );
    expect(qRes.isError).toBe(false);
    const qJson = JSON.parse(qRes.output) as {
      mode: string;
      selectedNodeIds: string[];
      citations: Array<{ nodeId: string; pageStart: number | null; quote: string }>;
      answer: string;
    };
    expect(qJson.mode).toBe("lexical_reasoning");
    expect(qJson.selectedNodeIds).toContain("0001.01.01");
    expect(qJson.citations[0]?.pageStart).toBe(2);
    expect(qJson.answer).toContain("válvula térmica B-17");

    // 6. REST API `/api/pageindex/*` + `/api/omnidoc/convert` with `indexPageIndex: true`
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      toolCatalog,
      omniDoc,
      pageIndex,
      hitlGate: hitl,
    });

    const listHttp = await app.request("/api/pageindex/docs");
    expect(listHttp.status).toBe(200);
    expect(((await listHttp.json()) as { docs: unknown[] }).docs.length).toBe(1);

    const nodeHttp = await app.request(
      `/api/pageindex/docs/${idxJson.docId}/nodes/${gelNode.nodeId}`
    );
    expect(nodeHttp.status).toBe(200);
    expect(((await nodeHttp.json()) as { node: { content: string } }).node.content).toContain(
      "Superficie conductora de portales"
    );

    const queryHttp = await app.request("/api/pageindex/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "presupuesto anual pruebas automatizadas",
        useLlm: false,
      }),
    });
    expect(queryHttp.status).toBe(200);
    const queryHttpJson = (await queryHttp.json()) as {
      result: { citations: Array<{ pageStart: number | null }>; answer: string };
    };
    expect(queryHttpJson.result.citations[0]?.pageStart).toBe(4);
    expect(queryHttpJson.result.answer).toContain("14.5 millones");

    const delHttp = await app.request(`/api/pageindex/docs/${idxJson.docId}`, {
      method: "DELETE",
    });
    expect(delHttp.status).toBe(200);
    expect(pageIndex.listDocs()).toHaveLength(0);
  });

  it("supports /learn skill distillation, _memory/MEMORY.md Vault Auto-Memory, and Hermes write_approval inbox (Phase 28)", async () => {
    // 1. Zero-token signal detector & idempotent _memory/MEMORY.md wikilink upserter
    expect(detectDurableMemorySignal("hola que tal").matched).toBe(false);
    expect(detectDurableMemorySignal("Recuerda que siempre prefiero TypeScript puro sin C++").matched).toBe(true);
    expect(detectDurableMemorySignal("Nunca uses rm -rf en mis scripts de Windows").category).toBe("correction");

    const idx1 = upsertMemoryIndexEntry("", {
      category: "preference",
      notePath: "_memory/preferences/ts-puro.md",
      title: "TypeScript puro",
      summary: "Sin dependencias nativas C++ en Windows",
    });
    expect(idx1).toContain("[[_memory/preferences/ts-puro|TypeScript puro]]");
    // Re-upserting same note deduplicates cleanly
    const idx2 = upsertMemoryIndexEntry(idx1, {
      category: "preference",
      notePath: "_memory/preferences/ts-puro.md",
      title: "TypeScript puro",
      summary: "Sin C++ ni Python",
    });
    expect(idx2.match(/_memory\/preferences\/ts-puro/g)?.length).toBe(1);
    expect(idx2).toContain("Sin C++ ni Python");

    // 2. End-to-end AutoMemoryService + SkillsRegistry + Vault + system-memory worker
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    expect(registry.listSystemWorkers().some((w) => w.name === "system-memory")).toBe(true);

    const skillsRegistry = new SkillsRegistry(paths.skillsDir, () => configStore.get().workspacePath);
    const omniDoc = new OmniDocService({ vault, configStore });
    const autoMemory = new AutoMemoryService(db, vault, configStore, {
      skillsRegistry,
      omniDoc,
      agentRegistry: registry,
    });
    autoMemory.ensureMemoryIndex();
    expect(vault.readNote(MEMORY_INDEX_PATH)).not.toBeNull();

    const hitl = new HitlGate();
    const toolCatalog = new ToolCatalog(vault, registry, hitl, skillsRegistry);
    toolCatalog.setDatabase(db);
    toolCatalog.setOmniDoc(omniDoc);
    toolCatalog.setAutoMemory(autoMemory);
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

    const session = db.createSession({ title: "Auto-Memory E2E" });
    db.appendMessage({
      sessionId: session.id,
      role: "user",
      content: "Recuerda que en mis proyectos siempre usamos PowerShell 5.1 con ; en lugar de &&",
    });
    db.appendMessage({
      sessionId: session.id,
      role: "assistant",
      content: "Anotado: usaré `;` y comprobaré `$LASTEXITCODE` en Windows PowerShell 5.1.",
    });

    const ctx: ToolExecutionContext = {
      sessionId: session.id,
      runId: "run-28",
      workspaceRoot: configStore.get().workspacePath,
      permissionMode: "auto",
      desktopMode: "off",
      readFiles: new Map(),
      emit: () => {},
      depth: 0,
      runChildAgent: async () => "ok",
    };

    // 3. `memory_propose` respects Hermes write_approval -> lands in `pending`, does NOT write Vault yet
    const propRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("memory_propose")!,
      {
        title: "Regla PowerShell 5.1",
        summary: "Usar ; y $LASTEXITCODE en Windows PowerShell 5.1 (no &&)",
        content: "En Windows PowerShell 5.1 no existe `&&`; encadenar comandos con `;`.",
        category: "correction",
      },
      ctx
    );
    expect(propRes.isError).toBe(false);
    const propJson = JSON.parse(propRes.output) as {
      proposalId: string;
      status: string;
      targetPath: string;
      autoApproved: boolean;
    };
    expect(propJson.status).toBe("pending");
    expect(propJson.autoApproved).toBe(false);
    expect(vault.readNote(propJson.targetPath)).toBeNull();

    // 4. `learn_distill_skill` crystallizes conversation into a pending Skill proposal
    const learnRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("learn_distill_skill")!,
      { topic: "powershell-windows-safe" },
      ctx
    );
    expect(learnRes.isError).toBe(false);
    const learnJson = JSON.parse(learnRes.output) as {
      proposalId: string;
      skillName: string;
      status: string;
    };
    expect(learnJson.status).toBe("pending");
    expect(learnJson.skillName).toBe("powershell-windows-safe");
    expect(skillsRegistry.get("powershell-windows-safe")).toBeUndefined();

    // 5. `memory_pending_list` lists both pending proposals
    const pendingRes = await toolCatalog.invokeWithGuards(
      toolCatalog.get("memory_pending_list")!,
      {},
      ctx
    );
    expect(pendingRes.isError).toBe(false);
    expect(JSON.parse(pendingRes.output).status.pendingCount).toBe(2);

    // 6. REST API approval writes atomic Vault note + updates _memory/MEMORY.md + saves SKILL.md
    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      skillsRegistry,
      toolCatalog,
      omniDoc,
      autoMemory,
      hitlGate: hitl,
    });

    const approveMemHttp = await app.request(
      `/api/memory/auto/proposals/${propJson.proposalId}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: "PowerShell 5.1: usar ; + $LASTEXITCODE (editado por usuario)",
        }),
      }
    );
    expect(approveMemHttp.status).toBe(200);
    expect(vault.readNote(propJson.targetPath)?.content).toContain("PowerShell 5.1");
    const memoryIndexContent = vault.readNote(MEMORY_INDEX_PATH)?.content ?? "";
    expect(memoryIndexContent).toContain("editado por usuario");
    expect(autoMemory.getMemoryIndexPromptBlock()).toContain("Regla PowerShell 5.1");

    const approveSkillHttp = await app.request(
      `/api/memory/auto/proposals/${learnJson.proposalId}/approve`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
    );
    expect(approveSkillHttp.status).toBe(200);
    expect(skillsRegistry.get("powershell-windows-safe")?.description).toContain(
      "powershell-windows-safe"
    );

    // 7. Rejecting a proposal leaves Vault untouched; enabling autoMemoryAutoApprove writes immediately
    const rejCreate = autoMemory.proposeMemory({
      title: "Nota descartable",
      summary: "No guardar",
      content: "Descartar esto",
      category: "context",
    });
    const rejHttp = await app.request(
      `/api/memory/auto/proposals/${rejCreate.proposal.id}/reject`,
      { method: "POST" }
    );
    expect(rejHttp.status).toBe(200);
    expect(vault.readNote(rejCreate.proposal.targetPath)).toBeNull();

    configStore.update({ autoMemoryAutoApprove: true });
    const autoRes = autoMemory.proposeMemory({
      title: "Preferencia idioma",
      summary: "Responder siempre en español conciso",
      content: "El usuario prefiere respuestas directas en español.",
      category: "preference",
    });
    expect(autoRes.autoApproved).toBe(true);
    expect(vault.readNote(autoRes.proposal.targetPath)?.content).toContain("español");
    expect(vault.readNote(MEMORY_INDEX_PATH)?.content).toContain("Preferencia idioma");
  });

  it("drives a CDP browser session over WebSocket with @e1/@e2 refs, domain guardrails, HITL/Plan gates, OmniDoc extraction, and screenshots (Phase 29)", async () => {
    const { WebSocketServer } = await import("ws");

    // 1. Domain allowlist / blocklist / SSRF / scheme validation
    expect(validateBrowserUrl("https://docs.example.com/guide").hostname).toBe("docs.example.com");
    expect(() => validateBrowserUrl("file:///C:/Windows/win.ini")).toThrow(/bloqueado/i);
    expect(() => validateBrowserUrl("chrome://settings")).toThrow(/bloqueado/i);
    expect(() => validateBrowserUrl("http://169.254.169.254/latest/meta-data")).toThrow(/SSRF/i);
    expect(() =>
      validateBrowserUrl("https://pay.blocked.io/checkout", {
        allowedDomains: [],
        blockedDomains: ["blocked.io"],
      })
    ).toThrow(/bloqueado/i);
    expect(() =>
      validateBrowserUrl("https://other.org/", {
        allowedDomains: ["github.com"],
        blockedDomains: [],
      })
    ).toThrow(/lista blanca/i);
    expect(
      validateBrowserUrl("https://api.github.com/repos", {
        allowedDomains: ["github.com"],
        blockedDomains: [],
      }).hostname
    ).toBe("api.github.com");

    // 2. Deterministic local mock CDP WebSocket server (zero browser binary spawn in test)
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    const addr = wss.address() as { port: number };
    const wsUrl = `ws://127.0.0.1:${addr.port}`;

    let currentUrl = "about:blank";
    let filledValue = "";
    let selectedVal = "es";
    let clickedRef = "";

    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        if (msg.method === "Page.enable" || msg.method === "Runtime.enable") {
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
        } else if (msg.method === "Page.navigate") {
          currentUrl = String(msg.params?.url ?? currentUrl);
          ws.send(JSON.stringify({ id: msg.id, result: { frameId: "f1" } }));
          ws.send(JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: Date.now() } }));
        } else if (msg.method === "Page.captureScreenshot") {
          // Minimal valid 1x1 PNG
          const tinyPng = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
            "base64"
          ).toString("base64");
          ws.send(JSON.stringify({ id: msg.id, result: { data: tinyPng } }));
        } else if (msg.method === "Runtime.evaluate") {
          const expr = String(msg.params?.expression ?? "");
          if (expr.includes("data-glados-ref") && expr.includes("elements")) {
            ws.send(
              JSON.stringify({
                id: msg.id,
                result: {
                  result: {
                    value: {
                      url: currentUrl,
                      title: "Portal Demo SPA",
                      elements: [
                        { ref: "@e1", role: "textbox", name: "Buscar", tag: "input", value: filledValue },
                        { ref: "@e2", role: "button", name: "Enviar", tag: "button" },
                        { ref: "@e3", role: "combobox", name: "Idioma", tag: "select", value: selectedVal },
                      ],
                      totalElements: 180,
                      elementsTruncated: true,
                      textPreview: "Bienvenido a la SPA interactiva de Aperture.",
                      totalTextChars: 12000,
                      textTruncated: true,
                    },
                  },
                },
              })
            );
          } else if (expr.includes("document.documentElement.outerHTML")) {
            ws.send(
              JSON.stringify({
                id: msg.id,
                result: {
                  result: {
                    value: {
                      url: currentUrl,
                      title: "Portal Demo SPA",
                      html: "<html><head><title>Portal Demo SPA</title></head><body><article><h1>Guía SPA</h1><p>Contenido renderizado dinámicamente por JavaScript para OmniDoc.</p><p>Segundo párrafo técnico con datos de ejemplo para Readability.</p></article></body></html>",
                    },
                  },
                },
              })
            );
          } else if (expr.includes("el.click()")) {
            clickedRef = expr;
            ws.send(
              JSON.stringify({
                id: msg.id,
                result: { result: { value: { ok: true, text: "Enviar" } } },
              })
            );
          } else if (expr.includes("HTMLTextAreaElement")) {
            const m = expr.match(/const val = ("[^"]*");/);
            if (m?.[1]) filledValue = JSON.parse(m[1]) as string;
            ws.send(JSON.stringify({ id: msg.id, result: { result: { value: { ok: true } } } }));
          } else if (expr.includes('el.tagName !== "SELECT"')) {
            const m = expr.match(/const wanted = ("[^"]*");/);
            if (m?.[1]) selectedVal = JSON.parse(m[1]) as string;
            ws.send(
              JSON.stringify({
                id: msg.id,
                result: {
                  result: { value: { ok: true, selectedValue: selectedVal, selectedText: "English" } },
                },
              })
            );
          } else {
            ws.send(
              JSON.stringify({
                id: msg.id,
                result: { result: { value: { url: currentUrl, title: "Portal Demo SPA" } } },
              })
            );
          }
        }
      });
    });

    try {
      const paths = resolveGladosPaths(tmpDir);
      const secrets = new SecretsStore(paths.secretsFile);
      const oauthManager = new OAuthManager(secrets);
      const configStore = new ConfigStore(paths, secrets, oauthManager);
      db = new GladosDatabase(paths.dbFile);
      vault = new VaultService(configStore.get().vaultPath, db);
      const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
      const hitl = new HitlGate();
      const browserService = new BrowserService(paths.homeDir, configStore, {
        detectedOverride: { name: "Mock Edge", executablePath: "mock-edge.exe" },
      });
      const toolCatalog = new ToolCatalog(vault, registry, hitl);
      toolCatalog.setDatabase(db);
      toolCatalog.setBrowserService(browserService);
      const modelResolver = new ModelResolver(configStore, secrets, oauthManager);

      await browserService.attachExternalCdpSession({
        sessionId: "test-cdp",
        wsUrl,
        port: addr.port,
      });

      const pendingImages: Array<{ path: string; mimeType: string; label: string }> = [];
      const makeCtx = (
        opts?: Partial<ToolExecutionContext>
      ): ToolExecutionContext => ({
        sessionId: "sess-29",
        runId: "run-29",
        workspaceRoot: configStore.get().workspacePath,
        permissionMode: "auto",
        desktopMode: "off",
        planMode: false,
        readFiles: new Map(),
        pendingImages,
        emit: () => {},
        depth: 0,
        runChildAgent: async () => "ok",
        ...opts,
      });

      // 3. Navigate + Snapshot (`@e1`, `@e2`, `@e3`)
      const openRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_open")!,
        { sessionId: "test-cdp", url: "https://aperture.example.com/app", waitMs: 0 },
        makeCtx()
      );
      expect(openRes.isError).toBe(false);
      expect(JSON.parse(openRes.output).url).toBe("https://aperture.example.com/app");

      const snapRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_snapshot")!,
        { sessionId: "test-cdp" },
        makeCtx()
      );
      expect(snapRes.isError).toBe(false);
      expect(snapRes.output).toContain("`@e1` [textbox] Buscar");
      expect(snapRes.output).toContain("`@e2` [button] Enviar");
      expect(snapRes.output).toContain("mostrando 3 de 180 visibles");
      expect(snapRes.output).toContain("Contenido truncado");
      expect(snapRes.output).toContain("browser_extract_markdown");

      // 4. Plan Mode & HITL deny guard block mutating browser_click / browser_fill
      const blockedPlan = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_click")!,
        { sessionId: "test-cdp", target: "@e2" },
        makeCtx({ planMode: true })
      );
      expect(blockedPlan.isError).toBe(true);
      expect(blockedPlan.output).toContain("MODO PLAN");

      const blockedHitl = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_fill")!,
        { sessionId: "test-cdp", target: "@e1", value: "hola" },
        makeCtx({ permissionMode: "deny" })
      );
      expect(blockedHitl.isError).toBe(true);

      // 5. Approved fill, select, click work cleanly via @eN refs
      const fillRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_fill")!,
        { sessionId: "test-cdp", target: "@e1", value: "portales cuánticos" },
        makeCtx({ permissionMode: "auto" })
      );
      expect(fillRes.isError).toBe(false);
      expect(filledValue).toBe("portales cuánticos");

      const selRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_select")!,
        { sessionId: "test-cdp", target: "@e3", value: "en" },
        makeCtx({ permissionMode: "auto" })
      );
      expect(selRes.isError).toBe(false);
      expect(selectedVal).toBe("en");

      const clickRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_click")!,
        { sessionId: "test-cdp", target: "@e2", waitMs: 0 },
        makeCtx({ permissionMode: "auto" })
      );
      expect(clickRes.isError).toBe(false);
      expect(clickedRef).toContain('data-glados-ref="e2"');

      // 6. Live JS-rendered DOM -> OmniDoc Markdown extraction + Vault save
      const mdRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_extract_markdown")!,
        { sessionId: "test-cdp", saveToVault: true, vaultFolder: "Inbox/Web" },
        makeCtx()
      );
      expect(mdRes.isError).toBe(false);
      const mdJson = JSON.parse(mdRes.output) as { markdown: string; savedVaultPath: string };
      expect(mdJson.markdown).toContain("renderizado dinámicamente por JavaScript");
      expect(vault.readNote(mdJson.savedVaultPath)?.content).toContain("Guía SPA");

      // 7. Screenshot captures PNG & attaches visually to pendingImages
      const shotRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_screenshot")!,
        { sessionId: "test-cdp" },
        makeCtx()
      );
      expect(shotRes.isError).toBe(false);
      expect(pendingImages).toHaveLength(1);
      expect(fs.existsSync(pendingImages[0]!.path)).toBe(true);

      // 8. REST /api/browser/status + browser_close
      const app = createHonoApp({
        configStore,
        secrets,
        oauthManager,
        database: db,
        vault,
        modelResolver,
        agentRegistry: registry,
        toolCatalog,
        browserService,
        hitlGate: hitl,
      });

      const statusHttp = await app.request("/api/browser/status");
      expect(statusHttp.status).toBe(200);
      const statusJson = (await statusHttp.json()) as {
        status: { available: boolean; activeSessions: Array<{ sessionId: string }> };
      };
      expect(statusJson.status.available).toBe(true);
      expect(statusJson.status.activeSessions.some((s) => s.sessionId === "test-cdp")).toBe(true);

      const closeRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("browser_close")!,
        { sessionId: "test-cdp" },
        makeCtx()
      );
      expect(closeRes.isError).toBe(false);
      expect(browserService.getStatus().activeSessions).toHaveLength(0);
    } finally {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  it("supports Phase 30 Reactive Automations: global & project Webhooks (HMAC/Bearer), File Watchers (OmniDoc+PageIndex), and conditional HEARTBEAT.md", async () => {
    const paths = resolveGladosPaths(tmpDir);
    const secrets = new SecretsStore(paths.secretsFile);
    const oauthManager = new OAuthManager(secrets);
    const configStore = new ConfigStore(paths, secrets, oauthManager);
    db = new GladosDatabase(paths.dbFile);
    vault = new VaultService(configStore.get().vaultPath, db);
    const projectManager = new ProjectManager(paths.projectsFile, configStore);
    const registry = new AgentRegistry(paths.agentsDir, vault, configStore);
    const hitl = new HitlGate();
    const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
    const omniDoc = new OmniDocService({ vault, configStore, modelResolver });
    const pageIndex = new PageIndexService(db, omniDoc, {
      vault,
      modelResolver,
      agentRegistry: registry,
      configStore,
    });

    // Create a dedicated project workspace
    const projRoot = path.join(tmpDir, "project-alpha");
    fs.mkdirSync(projRoot, { recursive: true });
    const proj = projectManager.create({
      name: "Proyecto Alpha",
      rootPath: projRoot,
      type: "software",
    });

    const broadcasted: Array<{ type: string; jobName?: string; summary?: string }> = [];
    const agentCalls: Array<{ title: string; prompt: string; projectId: string | null }> = [];

    const reactive = new ReactiveAutomationService({
      configStore,
      database: db,
      vault,
      projectManager,
      omniDoc,
      pageIndex,
      broadcast: (ev) => {
        if (ev.type === "cron.notification") {
          broadcasted.push({ type: ev.type, jobName: ev.jobName, summary: ev.summary });
        }
      },
      customAgentExecutor: async ({ title, prompt, projectId }) => {
        agentCalls.push({ title, prompt, projectId: projectId ?? null });
        if (prompt.includes("memory_pending")) {
          return { output: "HEARTBEAT_OK", sessionId: null };
        }
        return {
          output: `Procesado ${title} (proyecto=${projectId ?? "global"})`,
          sessionId: null,
        };
      },
    });

    const toolCatalog = new ToolCatalog(vault, registry, hitl);
    toolCatalog.setDatabase(db);
    toolCatalog.setReactiveAutomation(reactive);

    const app = createHonoApp({
      configStore,
      secrets,
      oauthManager,
      database: db,
      vault,
      modelResolver,
      agentRegistry: registry,
      projectManager,
      omniDoc,
      pageIndex,
      reactiveAutomation: reactive,
      toolCatalog,
      hitlGate: hitl,
    });

    try {
      // 1. Create a GLOBAL webhook and a PROJECT webhook sharing the EXACT same slug ("deploy")
      const globalWhRes = await app.request("/api/automations/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Global Deploy Hook",
          slug: "deploy",
          actionMode: "agent",
          promptTemplate: "Evento {{event}} en {{project}}: {{payload}}",
        }),
      });
      expect(globalWhRes.status).toBe(201);
      const globalWh = (await globalWhRes.json()) as {
        webhook: { id: string; slug: string; projectId: string | null };
        secret: string;
      };
      expect(globalWh.webhook.projectId).toBeNull();
      expect(globalWh.secret.startsWith("whsec_")).toBe(true);

      const projWhRes = await app.request("/api/automations/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Alpha Deploy Hook",
          slug: "deploy",
          projectId: proj.id,
          actionMode: "agent",
          promptTemplate: "Proyecto {{project}} recibió {{event}}: {{payload}}",
        }),
      });
      expect(projWhRes.status).toBe(201);
      const projWh = (await projWhRes.json()) as {
        webhook: { id: string; slug: string; projectId: string | null };
        secret: string;
      };
      expect(projWh.webhook.projectId).toBe(proj.id);

      // Unauthorized request rejected with 401
      const unauthRes = await app.request("/api/webhooks/deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true }),
      });
      expect(unauthRes.status).toBe(401);

      // Global webhook verified via GitHub HMAC-SHA256 (`X-Hub-Signature-256`)
      const globalBody = JSON.stringify({ event: "release.published", version: "0.6.0" });
      const hmacSig =
        "sha256=" +
        crypto.createHmac("sha256", globalWh.secret).update(globalBody, "utf8").digest("hex");
      const globalTriggerRes = await app.request("/api/webhooks/deploy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": hmacSig,
        },
        body: globalBody,
      });
      expect(globalTriggerRes.status).toBe(200);
      const globalTriggerJson = (await globalTriggerRes.json()) as {
        ok: boolean;
        projectId: string | null;
        run: { status: string; output: string };
      };
      expect(globalTriggerJson.ok).toBe(true);
      expect(globalTriggerJson.projectId).toBeNull();
      expect(globalTriggerJson.run.status).toBe("ok");

      // Project webhook triggered via `/api/projects/:id/webhooks/:slug` with Bearer auth
      const projTriggerRes = await app.request(`/api/projects/${proj.id}/webhooks/deploy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${projWh.secret}`,
          "X-GitHub-Event": "push",
        },
        body: JSON.stringify({ ref: "refs/heads/main", commits: 3 }),
      });
      expect(projTriggerRes.status).toBe(200);
      const projTriggerJson = (await projTriggerRes.json()) as {
        ok: boolean;
        projectId: string | null;
      };
      expect(projTriggerJson.ok).toBe(true);
      expect(projTriggerJson.projectId).toBe(proj.id);
      expect(agentCalls.some((c) => c.projectId === proj.id && c.prompt.includes("Proyecto Alpha"))).toBe(
        true
      );

      // Secret rotation invalidates previous secret
      const rotRes = await app.request(`/api/automations/webhooks/${projWh.webhook.id}/rotate-secret`, {
        method: "POST",
      });
      expect(rotRes.status).toBe(200);
      const oldSecAttempt = await app.request(`/api/projects/${proj.id}/webhooks/deploy`, {
        method: "POST",
        headers: { Authorization: `Bearer ${projWh.secret}` },
        body: "{}",
      });
      expect(oldSecAttempt.status).toBe(401);

      // 2. Reactive File Watcher -> OmniDoc to Vault + PageIndex tree indexing
      const dropFolder = path.join(projRoot, "inbox-docs");
      fs.mkdirSync(dropFolder, { recursive: true });
      fs.writeFileSync(
        path.join(dropFolder, "factura-2026.md"),
        "# Factura 2026-01\n\n## Detalle\n\nTotal: 420 EUR para Aperture Labs.\n",
        "utf8"
      );

      const fwRes = await app.request("/api/automations/watchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Facturas Alpha",
          watchPath: "inbox-docs",
          projectId: proj.id,
          extensions: [".md", ".txt"],
          actionMode: "omnidoc_vault",
          vaultFolder: "Inbox/Facturas",
          indexPageIndex: true,
        }),
      });
      expect(fwRes.status).toBe(201);
      const fwCreated = (await fwRes.json()) as { watcher: { id: string } };

      const scanRes = await app.request(`/api/automations/watchers/${fwCreated.watcher.id}/scan`, {
        method: "POST",
      });
      expect(scanRes.status).toBe(200);
      const scanJson = (await scanRes.json()) as {
        count: number;
        runs: Array<{ status: string; output: string }>;
      };
      expect(scanJson.count).toBe(1);
      expect(scanJson.runs[0]?.status).toBe("ok");
      expect(scanJson.runs[0]?.output).toContain("PageIndex");
      expect(pageIndex.listDocs().length).toBeGreaterThanOrEqual(1);

      // 3. Conditional Environmental Heartbeat (`HEARTBEAT.md`) + `HEARTBEAT_OK` suppression
      vault.writeNote(
        "Notas/alerta.md",
        "# Incidencia\n\nRevisar #urgente servidor de pruebas antes de las 18:00.\n"
      );
      db.saveMemoryProposal({
        id: "mp_hb_1",
        kind: "memory",
        category: "preference",
        title: "Pref test",
        summary: "Test",
        targetPath: "_memory/preferences/test.md",
        content: "# Test\n",
        tags: [],
        sourceSessionId: null,
        sourceRef: null,
        confidence: 0.9,
        status: "pending",
        createdAt: new Date().toISOString(),
        resolvedAt: null,
      });

      const hbMarkdown = [
        "# Heartbeat Test",
        "",
        "## Archivo inexistente (0 tokens)",
        "- check: file_exists",
        `- target: ${path.join(tmpDir, "no-existe-jamas.txt")}`,
        "- enabled: true",
        "",
        "Nunca deberia llamarse al agente.",
        "",
        "## Propuestas memoria (suprimido por HEARTBEAT_OK)",
        "- check: memory_pending",
        "- enabled: true",
        "",
        "Si hay pocas propuestas memory_pending responde HEARTBEAT_OK.",
        "",
        "## Nota urgente en Vault (dispara alerta)",
        "- check: vault_contains",
        "- target: urgente",
        "- enabled: true",
        "- notify: true",
        "",
        "Resume las notas urgentes detectadas.",
      ].join("\n");

      const hbPut = await app.request("/api/automations/heartbeat", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, intervalMinutes: 15, content: hbMarkdown }),
      });
      expect(hbPut.status).toBe(200);

      const callsBeforeHb = agentCalls.length;
      const hbRunRes = await app.request("/api/automations/heartbeat/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
      expect(hbRunRes.status).toBe(200);
      const hbRunJson = (await hbRunRes.json()) as {
        result: {
          triggeredCount: number;
          evaluations: Array<{ title: string; conditionMet: boolean; status: string }>;
        };
      };
      // Only 2 of 3 rules called the LLM (file_exists cost 0 LLM tokens!)
      expect(agentCalls.length - callsBeforeHb).toBe(2);
      // Only 1 rule actually notified (memory_pending was suppressed by HEARTBEAT_OK)
      expect(hbRunJson.result.triggeredCount).toBe(1);
      expect(
        hbRunJson.result.evaluations.find((e) => e.title.includes("inexistente"))?.status
      ).toBe("skipped");
      expect(
        hbRunJson.result.evaluations.find((e) => e.title.includes("HEARTBEAT_OK"))?.status
      ).toBe("skipped");
      expect(
        hbRunJson.result.evaluations.find((e) => e.title.includes("urgente"))?.status
      ).toBe("triggered");
      expect(broadcasted.some((b) => b.jobName?.includes("Heartbeat: Nota urgente"))).toBe(true);

      // 4. Agent tool `automation_list` returns global + project automations cleanly
      const listToolRes = await toolCatalog.invokeWithGuards(
        toolCatalog.get("automation_list")!,
        {},
        {
          sessionId: "sess-30",
          runId: "run-30",
          workspaceRoot: configStore.get().workspacePath,
          permissionMode: "auto",
          desktopMode: "off",
          planMode: false,
          readFiles: new Map(),
          emit: () => {},
          depth: 0,
          runChildAgent: async () => "ok",
        }
      );
      expect(listToolRes.isError).toBe(false);
      const listJson = JSON.parse(listToolRes.output) as {
        webhooks: Array<{ slug: string }>;
        watchers: Array<{ name: string }>;
        heartbeat: { enabled: boolean; rulesCount: number };
      };
      expect(listJson.webhooks).toHaveLength(2);
      expect(listJson.watchers).toHaveLength(1);
      expect(listJson.heartbeat.enabled).toBe(true);
      expect(listJson.heartbeat.rulesCount).toBe(3);
    } finally {
      reactive.stop();
    }
  });
});

