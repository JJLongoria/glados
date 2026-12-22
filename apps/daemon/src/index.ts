import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { WebSocketServer, type WebSocket } from "ws";
import { ClientWsMessageSchema, type ServerWsMessage } from "@glados/shared";
import { resolveGladosPaths } from "./config/paths.js";
import { SecretsStore } from "./config/secrets.js";
import { OAuthManager } from "./auth/oauth-manager.js";
import { ConfigStore } from "./config/store.js";
import { GladosDatabase } from "./db/database.js";
import { VaultService } from "./memory/vault.js";
import { VaultEmbeddingService } from "./memory/embeddings.js";
import { ModelResolver } from "./models/resolver.js";
import { ModelCatalogService } from "./models/catalog.js";
import { AgentRegistry } from "./agents/loader.js";
import { SkillsRegistry } from "./skills/loader.js";
import { McpManager } from "./mcp/manager.js";
import { HitlGate } from "./engine/hitl.js";
import { UserInputGate } from "./engine/user-input.js";
import { ToolResultStore } from "./engine/tool-result-store.js";
import { ToolCatalog } from "./tools/catalog.js";
import { ToolForgeService } from "./tools/forge.js";
import { OmniDocService } from "./docs/omnidoc.js";
import { PageIndexService } from "./docs/pageindex.js";
import { AutoMemoryService } from "./memory/auto-memory.js";
import { BrowserService } from "./browser/cdp.js";
import { SessionCompactor } from "./engine/compactor.js";
import { ProjectManager } from "./projects/manager.js";
import { CheckpointManager } from "./engine/checkpoints.js";
import { PrivacyShield } from "./engine/privacy-shield.js";
import { ReactEngine } from "./engine/react-loop.js";
import { LocalWhisperStt } from "./voice/stt.js";
import { NeuralTtsService } from "./voice/tts.js";
import { OverlayManager } from "./overlay/manager.js";
import { CronScheduler } from "./cron/scheduler.js";
import { ReactiveAutomationService } from "./automation/reactive.js";
import { ChannelManager } from "./channels/manager.js";
import { MemoryConsolidator } from "./memory/consolidator.js";
import { WindowsIntegrationService } from "./system/windows-integration.js";
import { JanitorService } from "./system/janitor.js";
import { ProjectStandardsService } from "./standards/manager.js";
import { CodeGraphService } from "./code/graph.js";
import { WorkflowEngine } from "./workflows/engine.js";
import { createHonoApp } from "./server/app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface GladosDaemonHandle {
  port: number;
  close: () => Promise<void>;
}

export function startGladosDaemon(options?: {
  homeDir?: string;
  port?: number;
  host?: string;
}): GladosDaemonHandle {
  const paths = resolveGladosPaths(options?.homeDir);
  const secrets = new SecretsStore(paths.secretsFile);
  const oauthManager = new OAuthManager(secrets);
  const configStore = new ConfigStore(paths, secrets, oauthManager);
  const config = configStore.get();

  const database = new GladosDatabase(paths.dbFile);
  const vault = new VaultService(config.vaultPath, database);
  const vaultEmbeddings = new VaultEmbeddingService(paths.homeDir, database, {
    isEnabled: () => configStore.get().vaultSemanticSearchEnabled,
  });
  vault.setEmbeddingService(vaultEmbeddings);
  const indexedNotes = vault.reindexAll();
  vault.startWatching();

  const modelResolver = new ModelResolver(configStore, secrets, oauthManager);
  const modelCatalog = new ModelCatalogService(paths.modelsCatalogFile);
  modelCatalog.syncInBackground();
  const agentRegistry = new AgentRegistry(paths.agentsDir, vault, configStore);
  const skillsRegistry = new SkillsRegistry(paths.skillsDir, () => configStore.get().workspacePath);
  const mcpManager = new McpManager(paths.mcpConfigFile);
  mcpManager.connectAllEnabledBackground();
  const hitlGate = new HitlGate();
  const userInputGate = new UserInputGate();
  const toolResultStore = new ToolResultStore(paths.toolResultsDir);
  const toolCatalog = new ToolCatalog(vault, agentRegistry, hitlGate, skillsRegistry, mcpManager);
  toolCatalog.setDatabase(database);
  toolCatalog.setConfigStore(configStore);
  toolCatalog.setSecretsStore(secrets);
  const stt = new LocalWhisperStt(paths.homeDir);
  const tts = new NeuralTtsService();
  const sessionCompactor = new SessionCompactor(
    paths.transcriptsDir,
    configStore,
    database,
    modelCatalog,
    agentRegistry
  );
  const projectManager = new ProjectManager(paths.projectsFile, configStore);
  const checkpointManager = new CheckpointManager(database);
  const privacyShield = new PrivacyShield(configStore);
  const standardsService = new ProjectStandardsService(paths.homeDir);
  const codeGraphService = new CodeGraphService(database);
  const workflowEngine = new WorkflowEngine(paths.homeDir, database, modelCatalog);
  const toolForge = new ToolForgeService(paths.homeDir, vault);
  const omniDoc = new OmniDocService({ vault, stt, modelResolver, configStore });
  const pageIndex = new PageIndexService(database, omniDoc, {
    vault,
    modelResolver,
    agentRegistry,
    configStore,
  });
  const autoMemory = new AutoMemoryService(database, vault, configStore, {
    skillsRegistry,
    omniDoc,
    modelResolver,
    agentRegistry,
  });
  autoMemory.ensureMemoryIndex();
  const browserService = new BrowserService(paths.homeDir, configStore);
  const janitor = new JanitorService(paths, configStore, database, projectManager);
  janitor.startAutoSchedule();
  const reactEngine = new ReactEngine(
    configStore,
    database,
    vault,
    modelResolver,
    agentRegistry,
    toolCatalog,
    toolResultStore,
    skillsRegistry,
    mcpManager
  );
  sessionCompactor.setReactEngine(reactEngine);
  sessionCompactor.setStandardsService(standardsService);
  reactEngine.setSessionCompactor(sessionCompactor);
  reactEngine.setModelCatalog(modelCatalog);
  reactEngine.setProjectManager(projectManager);
  reactEngine.setCheckpointManager(checkpointManager);
  reactEngine.setPrivacyShield(privacyShield);
  reactEngine.setStandardsService(standardsService);
  reactEngine.setAutoMemory(autoMemory);
  toolCatalog.setSessionCompactor(sessionCompactor);
  toolCatalog.setStandardsService(standardsService);
  toolCatalog.setCodeGraphService(codeGraphService);
  toolCatalog.setWorkflowEngine(workflowEngine);
  toolCatalog.setUserInputGate(userInputGate);
  toolCatalog.setToolForge(toolForge);
  toolCatalog.setOmniDoc(omniDoc);
  toolCatalog.setPageIndex(pageIndex);
  toolCatalog.setAutoMemory(autoMemory);
  toolCatalog.setBrowserService(browserService);

  // Locate compiled web SPA (works in both src/ and dist/ execution)
  const webDistCandidates = [
    path.resolve(__dirname, "../../web/dist"),
    path.resolve(__dirname, "../../../web/dist"),
  ];
  const webDistDir = webDistCandidates.find((candidate) =>
    fs.existsSync(path.join(candidate, "index.html"))
  );

  const port = options?.port ?? config.port;
  const host = options?.host ?? process.env.GLADOS_HOST ?? "127.0.0.1";

  const clients = new Set<WebSocket>();
  const activeRuns = new Map<string, AbortController>();

  const broadcast = (event: ServerWsMessage) => {
    const serialized = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(serialized);
      }
    }
  };

  const overlayManager = new OverlayManager({
    homeDir: paths.homeDir,
    port,
    host,
    broadcast,
  });

  const channelManager = new ChannelManager(
    paths.channelsConfigFile,
    paths.channelsDir,
    secrets,
    database,
    { reactEngine, stt, tts }
  );
  toolCatalog.setChannelManager(channelManager);
  channelManager.startAllEnabledBackground();

  const projectRootCandidates = [
    path.resolve(__dirname, "../../.."),
    path.resolve(__dirname, "../../../.."),
    process.cwd(),
  ];
  const projectRoot =
    projectRootCandidates.find((dir) => fs.existsSync(path.join(dir, "apps", "overlay"))) ??
    path.resolve(__dirname, "../../..");
  const windowsIntegration = new WindowsIntegrationService(paths.homeDir, projectRoot);

  const cronScheduler = new CronScheduler(database, vault, broadcast, {
    reactEngine,
    workflowEngine,
    projectManager,
    overlayManager,
    channelManager,
  });
  toolCatalog.setCronScheduler(cronScheduler);

  const reactiveAutomation = new ReactiveAutomationService({
    configStore,
    database,
    vault,
    projectManager,
    reactEngine,
    workflowEngine,
    omniDoc,
    pageIndex,
    channelManager,
    broadcast,
  });
  toolCatalog.setReactiveAutomation(reactiveAutomation);

  const memoryConsolidator = new MemoryConsolidator(paths.homeDir, database, vault, {
    reactEngine,
    agentRegistry,
  });
  memoryConsolidator.setCronScheduler(cronScheduler);
  toolCatalog.setMemoryConsolidator(memoryConsolidator);

  cronScheduler.start();
  reactiveAutomation.start();

  const app = createHonoApp({
    configStore,
    secrets,
    oauthManager,
    database,
    vault,
    modelResolver,
    modelCatalog,
    agentRegistry,
    skillsRegistry,
    skillsDir: paths.skillsDir,
    mcpManager,
    mcpConfigFile: paths.mcpConfigFile,
    cronScheduler,
    reactiveAutomation,
    channelManager,
    memoryConsolidator,
    sessionCompactor,
    projectManager,
    checkpointManager,
    windowsIntegration,
    privacyShield,
    janitor,
    standardsService,
    codeGraphService,
    workflowEngine,
    reactEngine,
    toolCatalog,
    toolForge,
    omniDoc,
    pageIndex,
    autoMemory,
    browserService,
    hitlGate,
    userInputGate,
    stt,
    tts,
    overlayManager,
    homeDir: paths.homeDir,
    broadcastWs: broadcast,
    webDistDir,
  });

  const server = serve({
    fetch: app.fetch,
    port,
    hostname: host,
    // Keep Node's native global Request/Response intact so `fetch() instanceof Response`
    // stays true for @huggingface/transformers FileCache (Whisper + semantic embeddings).
    overrideGlobalObjects: false,
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  wss.on("connection", (ws) => {
    clients.add(ws);

    ws.on("close", () => {
      clients.delete(ws);
    });

    ws.on("message", (raw) => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }

      const parsed = ClientWsMessageSchema.safeParse(parsedJson);
      if (!parsed.success) {
        ws.send(
          JSON.stringify({
            type: "chat.error",
            sessionId: "",
            error: `Invalid WS message: ${parsed.error.message}`,
          } satisfies ServerWsMessage)
        );
        return;
      }

      const msg = parsed.data;

      if (msg.type === "hitl.respond") {
        hitlGate.respond(msg.requestId, msg.decision);
        return;
      }

      if (msg.type === "chat.question_respond") {
        userInputGate.respond(msg.requestId, {
          status: msg.status,
          answers: msg.answers,
          otherTexts: msg.otherTexts,
          additionalContext: msg.additionalContext,
        });
        return;
      }

      if (msg.type === "chat.abort") {
        userInputGate.cancelSession(msg.sessionId);
        const controller = activeRuns.get(msg.sessionId);
        if (controller) {
          controller.abort();
          activeRuns.delete(msg.sessionId);
        }
        return;
      }

      if (msg.type === "chat.send") {
        const previous = activeRuns.get(msg.sessionId);
        if (previous) {
          previous.abort();
        }
        const controller = new AbortController();
        activeRuns.set(msg.sessionId, controller);

        void reactEngine
          .runChatTurn({
            sessionId: msg.sessionId,
            userContent: msg.content,
            attachments: msg.attachments,
            modelOverride: msg.modelOverride,
            agentOverride: msg.agentOverride,
            permissionMode: msg.permissionMode,
            desktopMode: msg.desktopMode,
            planMode: msg.planMode,
            workflowsEnabled: msg.workflowsEnabled,
            reasoningEffort: msg.reasoningEffort,
            emit: broadcast,
            signal: controller.signal,
          })
          .catch((error) => {
            broadcast({
              type: "chat.error",
              sessionId: msg.sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          })
          .finally(() => {
            if (activeRuns.get(msg.sessionId) === controller) {
              activeRuns.delete(msg.sessionId);
            }
          });
      }
    });
  });

  console.log(`\n[GLaDOS] Aperture Science Enrichment Daemon online`);
  console.log(`[GLaDOS] URL:        http://${host}:${port}`);
  console.log(`[GLaDOS] Home:       ${paths.homeDir}`);
  console.log(`[GLaDOS] Vault:      ${vault.getRoot()} (${indexedNotes} notes indexed)`);
  console.log(`[GLaDOS] Model:      ${config.defaultModel}`);
  console.log(`[GLaDOS] Web UI:     ${webDistDir ? "served directly" : "dev mode (Vite :5173)"}\n`);

  return {
    port,
    close: async () => {
      janitor.stopAutoSchedule();
      cronScheduler.stop();
      reactiveAutomation.stop();
      await channelManager.stopAll();
      for (const controller of activeRuns.values()) {
        controller.abort();
      }
      await mcpManager.closeAll();
      await browserService.closeAll();
      vault.stopWatching();
      wss.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      database.close();
    },
  };
}

// Run directly when executed as main entry point
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  // Keep the daemon resilient against transient third-party transport errors (e.g. Baileys retry rejections)
  process.on("unhandledRejection", (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    console.error(`[GLaDOS] Background unhandled rejection (daemon kept alive): ${msg}`);
  });
  process.on("uncaughtException", (err) => {
    console.error(`[GLaDOS] Uncaught exception (daemon kept alive): ${err.message}`);
  });

  const handle = startGladosDaemon();
  const shutdown = () => {
    void handle.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
