import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import WebSocket from "ws";
import type {
  BrowserElementRef,
  BrowserEngineStatus,
  BrowserSessionInfo,
  BrowserSnapshot,
} from "@glados/shared";
import type { ConfigStore } from "../config/store.js";
import { convertHtmlToMarkdown } from "../docs/omnidoc.js";

export interface DetectedBrowser {
  name: string;
  executablePath: string;
}

export interface BrowserDomainPolicy {
  allowedDomains: string[];
  blockedDomains: string[];
}

const HARD_BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
]);

function matchesDomainRule(hostname: string, rawRule: string): boolean {
  const host = hostname.toLowerCase().trim();
  const rule = rawRule
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^\*\./, "");
  if (!rule) return false;
  return host === rule || host.endsWith(`.${rule}`);
}

/**
 * Validates that a navigation URL uses http(s) and respects configured allowlist/blocklist
 * and SSRF metadata protections.
 */
export function validateBrowserUrl(rawUrl: string, policy?: BrowserDomainPolicy): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`URL inválida: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Esquema "${parsed.protocol}" bloqueado por seguridad en el navegador CDP (solo http/https).`
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (HARD_BLOCKED_HOSTS.has(host)) {
    throw new Error(`Host bloqueado por protección SSRF: ${host}`);
  }

  const blocked = policy?.blockedDomains?.filter((d) => d.trim().length > 0) ?? [];
  for (const rule of blocked) {
    if (matchesDomainRule(host, rule)) {
      throw new Error(`Dominio bloqueado por política de seguridad (${rule}): ${host}`);
    }
  }

  const allowed = policy?.allowedDomains?.filter((d) => d.trim().length > 0) ?? [];
  if (allowed.length > 0) {
    const permitted = allowed.some((rule) => matchesDomainRule(host, rule));
    if (!permitted) {
      throw new Error(
        `Dominio "${host}" no está en la lista blanca configurada (${allowed.join(", ")}).`
      );
    }
  }

  return parsed;
}

export function detectLocalChromiumBrowser(): DetectedBrowser | null {
  const envPath = process.env.GLADOS_BROWSER_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return { name: path.basename(envPath), executablePath: envPath };
  }

  const candidates: Array<{ name: string; paths: string[] }> = [];

  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    candidates.push(
      {
        name: "Microsoft Edge",
        paths: [
          path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
          local ? path.join(local, "Microsoft", "Edge", "Application", "msedge.exe") : "",
        ],
      },
      {
        name: "Google Chrome",
        paths: [
          path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
          local ? path.join(local, "Google", "Chrome", "Application", "chrome.exe") : "",
        ],
      },
      {
        name: "Brave",
        paths: [
          path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          local ? path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") : "",
        ],
      }
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      {
        name: "Google Chrome",
        paths: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
      },
      {
        name: "Microsoft Edge",
        paths: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
      },
      {
        name: "Brave",
        paths: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
      }
    );
  } else {
    candidates.push(
      {
        name: "Google Chrome",
        paths: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
      },
      {
        name: "Chromium",
        paths: ["/usr/bin/chromium", "/usr/bin/chromium-browser"],
      },
      {
        name: "Microsoft Edge",
        paths: ["/usr/bin/microsoft-edge"],
      }
    );
  }

  for (const browser of candidates) {
    for (const p of browser.paths) {
      if (p && fs.existsSync(p)) {
        return { name: browser.name, executablePath: p };
      }
    }
  }
  return null;
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("Could not allocate ephemeral CDP port.")));
      }
    });
  });
}

// ============================================================================
// Lightweight Native CDP WebSocket Client (Zero Playwright / Puppeteer)
// ============================================================================

interface PendingCdpCall {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CdpClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCdpCall>();
  private readonly eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(private readonly wsUrl: string) {}

  async connect(timeoutMs = 10_000): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timeout conectando al WebSocket CDP (${this.wsUrl})`));
      }, timeoutMs);

      ws.once("open", () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });

      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      ws.on("message", (data) => {
        try {
          const msg = JSON.parse(String(data)) as {
            id?: number;
            result?: Record<string, unknown>;
            error?: { message?: string; code?: number };
            method?: string;
            params?: Record<string, unknown>;
          };
          if (typeof msg.id === "number") {
            const call = this.pending.get(msg.id);
            if (call) {
              clearTimeout(call.timer);
              this.pending.delete(msg.id);
              if (msg.error) {
                call.reject(new Error(msg.error.message || `CDP error ${msg.error.code ?? ""}`));
              } else {
                call.resolve(msg.result ?? {});
              }
            }
          } else if (msg.method) {
            const listeners = this.eventListeners.get(msg.method);
            if (listeners) {
              for (const fn of listeners) {
                fn(msg.params ?? {});
              }
            }
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.on("close", () => {
        for (const [id, call] of this.pending.entries()) {
          clearTimeout(call.timer);
          call.reject(new Error("Conexión CDP cerrada inesperadamente."));
          this.pending.delete(id);
        }
      });
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000
  ): Promise<Record<string, unknown>> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Cliente CDP no conectado."));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout ejecutando comando CDP "${method}"`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method: string, timeoutMs = 12_000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      let set = this.eventListeners.get(method);
      if (!set) {
        set = new Set();
        this.eventListeners.set(method, set);
      }
      const timer = setTimeout(() => {
        set?.delete(handler);
        reject(new Error(`Timeout esperando evento CDP "${method}"`));
      }, timeoutMs);
      const handler = (params: Record<string, unknown>) => {
        clearTimeout(timer);
        set?.delete(handler);
        resolve(params);
      };
      set.add(handler);
    });
  }

  async evaluate<T = unknown>(expression: string, timeoutMs = 15_000): Promise<T> {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
      },
      timeoutMs
    );
    const exc = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
    if (exc) {
      throw new Error(exc.exception?.description || exc.text || "Error JS en página");
    }
    const remote = res.result as { value?: T } | undefined;
    return remote?.value as T;
  }

  close(): void {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }
}

// ============================================================================
// Accessibility / Interactive Snapshot JS Expression (`@e1`, `@e2`, …)
// ============================================================================

export function buildSnapshotExpression(maxElements = 120): string {
  return `(() => {
    const MAX = ${Math.max(10, Math.min(250, maxElements))};
    const isVisible = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const inferRole = (el) => {
      const explicit = el.getAttribute("role");
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === "a") return "link";
      if (tag === "button") return "button";
      if (tag === "select") return "combobox";
      if (tag === "textarea") return "textbox";
      if (tag === "input") {
        const t = (el.getAttribute("type") || "text").toLowerCase();
        if (t === "checkbox") return "checkbox";
        if (t === "radio") return "radio";
        if (t === "submit" || t === "button" || t === "reset") return "button";
        return "textbox";
      }
      if (/^h[1-6]$/.test(tag)) return "heading";
      return tag;
    };
    const inferName = (el) => {
      const aria = el.getAttribute("aria-label");
      if (aria && aria.trim()) return aria.trim();
      const id = el.getAttribute("id");
      if (id) {
        const lbl = document.querySelector('label[for="' + CSS.escape(id) + '"]');
        if (lbl && lbl.textContent && lbl.textContent.trim()) return lbl.textContent.trim();
      }
      const placeholder = el.getAttribute("placeholder");
      const title = el.getAttribute("title");
      const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      return (text || placeholder || title || el.getAttribute("name") || "").slice(0, 140);
    };

    document.querySelectorAll("[data-glados-ref]").forEach((el) => el.removeAttribute("data-glados-ref"));

    const selector = [
      "a[href]",
      "button",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "[role=button]",
      "[role=link]",
      "[role=textbox]",
      "[role=combobox]",
      "[role=checkbox]",
      "[role=radio]",
      "[role=tab]",
      "[role=menuitem]",
      "summary",
    ].join(",");

    const nodes = Array.from(document.querySelectorAll(selector));
    const elements = [];
    let counter = 0;
    let totalElements = 0;

    for (const el of nodes) {
      if (!isVisible(el)) continue;
      totalElements += 1;
      if (elements.length >= MAX) continue;
      counter += 1;
      const refId = "e" + counter;
      el.setAttribute("data-glados-ref", refId);
      const tag = el.tagName.toLowerCase();
      const item = {
        ref: "@" + refId,
        role: inferRole(el),
        name: inferName(el),
        tag,
      };
      if (tag === "input" || tag === "textarea" || tag === "select") {
        const val = typeof el.value === "string" ? el.value : "";
        if (val) item.value = val.slice(0, 120);
      }
      if (tag === "a" && el.href) {
        item.href = String(el.href).slice(0, 200);
      }
      if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) {
        item.checked = Boolean(el.checked);
      }
      if (el.disabled || el.getAttribute("aria-disabled") === "true") {
        item.disabled = true;
      }
      elements.push(item);
    }

    const MAX_TEXT = 4000;
    const fullText = (document.body ? document.body.innerText : "")
      .replace(/\\n{3,}/g, "\\n\\n")
      .trim();
    const totalTextChars = fullText.length;
    const bodyText = fullText.slice(0, MAX_TEXT);

    return {
      url: window.location.href,
      title: document.title || "",
      elements,
      totalElements,
      elementsTruncated: totalElements > elements.length,
      textPreview: bodyText,
      totalTextChars,
      textTruncated: totalTextChars > bodyText.length,
    };
  })()`;
}

export function formatSnapshotMarkdown(snapshot: BrowserSnapshot): string {
  const totalElements = snapshot.totalElements ?? snapshot.elements.length;
  const elementsTruncated =
    snapshot.elementsTruncated ?? totalElements > snapshot.elements.length;
  const elementsLine = elementsTruncated
    ? `- **Elementos interactivos:** mostrando ${snapshot.elements.length} de ${totalElements} visibles _(truncado: pasa \`maxElements\` mayor hasta 250 si necesitas más referencias \`@eN\`)_`
    : `- **Elementos interactivos:** ${snapshot.elements.length}`;

  const lines: string[] = [
    `# Browser Snapshot: ${snapshot.title || "(Sin título)"}`,
    `- **Session:** \`${snapshot.sessionId}\``,
    `- **URL:** ${snapshot.url}`,
    elementsLine,
    "",
    "## Árbol de Accesibilidad (`@eN`)",
  ];
  if (snapshot.elements.length === 0) {
    lines.push("_(No se detectaron elementos interactivos visibles)_");
  } else {
    for (const el of snapshot.elements) {
      const extras: string[] = [];
      if (el.value) extras.push(`value="${el.value}"`);
      if (el.checked !== undefined) extras.push(el.checked ? "checked" : "unchecked");
      if (el.disabled) extras.push("disabled");
      if (el.href) extras.push(`href=${el.href}`);
      lines.push(
        `- \`${el.ref}\` [${el.role}] ${el.name || "(sin etiqueta)"}${extras.length ? ` (${extras.join(", ")})` : ""}`
      );
    }
  }
  const preview = snapshot.textPreview.trim();
  if (preview) {
    const totalTextChars = snapshot.totalTextChars ?? preview.length;
    const textTruncated =
      snapshot.textTruncated ?? totalTextChars > preview.length;
    lines.push("", "## Texto visible (resumen)", "", preview);
    if (textTruncated) {
      lines.push(
        "",
        `> ⚠️ _Contenido truncado: mostrando ${preview.length} de ${totalTextChars} caracteres visibles en la página. Usa \`browser_extract_markdown\` si necesitas leer el contenido completo sin recortes._`
      );
    }
  }
  return lines.join("\n");
}

function buildSelectorLookupJs(target: string): string {
  const trimmed = target.trim();
  const refMatch = trimmed.match(/^@?(e\d+)$/i);
  if (refMatch?.[1]) {
    const id = refMatch[1].toLowerCase();
    return `document.querySelector('[data-glados-ref="${id}"]')`;
  }
  return `document.querySelector(${JSON.stringify(trimmed)})`;
}

// ============================================================================
// BrowserService — Isolated Local Chrome/Edge CDP Session Manager
// ============================================================================

interface ActiveBrowserSession {
  sessionId: string;
  url: string;
  title: string;
  headless: boolean;
  port: number;
  profileDir: string;
  child: ChildProcess | null;
  client: CdpClient;
  createdAt: string;
  lastUsedAt: string;
}

export class BrowserService {
  private readonly sessions = new Map<string, ActiveBrowserSession>();
  private readonly profilesRoot: string;
  private readonly screenshotsDir: string;
  private readonly detected: DetectedBrowser | null;

  constructor(
    homeDir: string,
    private readonly configStore: ConfigStore,
    opts?: { detectedOverride?: DetectedBrowser | null }
  ) {
    this.profilesRoot = path.join(homeDir, "browser-profiles");
    this.screenshotsDir = path.join(homeDir, "screenshots");
    this.detected =
      opts?.detectedOverride !== undefined
        ? opts.detectedOverride
        : detectLocalChromiumBrowser();
  }

  getDomainPolicy(): BrowserDomainPolicy {
    const cfg = this.configStore.get();
    return {
      allowedDomains: cfg.browserAllowedDomains ?? [],
      blockedDomains: cfg.browserBlockedDomains ?? [],
    };
  }

  getStatus(): BrowserEngineStatus {
    const policy = this.getDomainPolicy();
    const activeSessions: BrowserSessionInfo[] = [...this.sessions.values()].map((s) => ({
      sessionId: s.sessionId,
      url: s.url,
      title: s.title,
      headless: s.headless,
      port: s.port,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
    }));
    return {
      available: Boolean(this.detected),
      browserName: this.detected?.name ?? null,
      executablePath: this.detected?.executablePath ?? null,
      activeSessions,
      allowedDomains: policy.allowedDomains,
      blockedDomains: policy.blockedDomains,
    };
  }

  /**
   * Attaches directly to an already-running CDP WebSocket endpoint (also used for deterministic tests).
   */
  async attachExternalCdpSession(params: {
    sessionId?: string;
    wsUrl: string;
    port?: number;
    url?: string;
    headless?: boolean;
  }): Promise<BrowserSessionInfo> {
    const sessionId = params.sessionId?.trim() || `br-${crypto.randomUUID().slice(0, 8)}`;
    const client = new CdpClient(params.wsUrl);
    await client.connect();
    await client.send("Page.enable").catch(() => {});
    await client.send("Runtime.enable").catch(() => {});
    const now = new Date().toISOString();
    const sess: ActiveBrowserSession = {
      sessionId,
      url: params.url ?? "about:blank",
      title: "",
      headless: params.headless ?? true,
      port: params.port ?? 0,
      profileDir: "",
      child: null,
      client,
      createdAt: now,
      lastUsedAt: now,
    };
    this.sessions.set(sessionId, sess);
    return this.toInfo(sess);
  }

  private toInfo(s: ActiveBrowserSession): BrowserSessionInfo {
    return {
      sessionId: s.sessionId,
      url: s.url,
      title: s.title,
      headless: s.headless,
      port: s.port,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
    };
  }

  private async launchSession(sessionId: string, headless: boolean): Promise<ActiveBrowserSession> {
    if (!this.detected) {
      throw new Error(
        "No se encontró Chrome, Edge ni Brave instalado en el equipo (puedes configurar GLADOS_BROWSER_PATH)."
      );
    }

    const port = await findFreePort();
    const profileDir = path.join(this.profilesRoot, sessionId);
    fs.mkdirSync(profileDir, { recursive: true });

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--window-size=1366,900",
      ...(headless ? ["--headless=new", "--disable-gpu"] : []),
      "about:blank",
    ];

    const child = spawn(this.detected.executablePath, args, {
      stdio: "ignore",
      windowsHide: headless,
    });

    // Wait for CDP JSON endpoint to respond
    let pageWsUrl: string | null = null;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`El navegador ${this.detected.name} se cerró inesperadamente (código ${child.exitCode}).`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(1200),
        });
        if (res.ok) {
          const targets = (await res.json()) as Array<{
            type?: string;
            webSocketDebuggerUrl?: string;
          }>;
          const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
          if (page?.webSocketDebuggerUrl) {
            pageWsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry until ready
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    if (!pageWsUrl) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      throw new Error(`No se pudo inicializar el puerto CDP (${port}) en ${this.detected.name}.`);
    }

    const client = new CdpClient(pageWsUrl);
    await client.connect();
    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: 1366,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    }).catch(() => {});

    const now = new Date().toISOString();
    const sess: ActiveBrowserSession = {
      sessionId,
      url: "about:blank",
      title: "",
      headless,
      port,
      profileDir,
      child,
      client,
      createdAt: now,
      lastUsedAt: now,
    };

    child.once("exit", () => {
      if (this.sessions.get(sessionId)?.child === child) {
        this.sessions.delete(sessionId);
      }
    });

    this.sessions.set(sessionId, sess);
    return sess;
  }

  private getSessionOrThrow(sessionId?: string): ActiveBrowserSession {
    if (sessionId && this.sessions.has(sessionId)) {
      return this.sessions.get(sessionId)!;
    }
    const first = [...this.sessions.values()].pop();
    if (!first) {
      throw new Error("No hay ninguna sesión de navegador abierta. Llama primero a `browser_open`.");
    }
    return first;
  }

  async open(params: {
    url: string;
    sessionId?: string;
    headless?: boolean;
    waitMs?: number;
  }): Promise<BrowserSessionInfo> {
    const validated = validateBrowserUrl(params.url, this.getDomainPolicy());
    const sid = params.sessionId?.trim() || "default";
    let sess = this.sessions.get(sid);
    if (!sess) {
      sess = await this.launchSession(sid, params.headless ?? true);
    }

    const loadPromise = sess.client.waitForEvent("Page.loadEventFired", 15_000).catch(() => null);
    await sess.client.send("Page.navigate", { url: validated.toString() });
    await loadPromise;

    const extraWait = Math.min(5000, Math.max(0, params.waitMs ?? 350));
    if (extraWait > 0) {
      await new Promise((r) => setTimeout(r, extraWait));
    }

    const meta = await sess.client
      .evaluate<{ url?: string; title?: string }>(
        `({ url: window.location.href, title: document.title || "" })`
      )
      .catch(() => ({ url: validated.toString(), title: "" }));

    sess.url = meta?.url || validated.toString();
    sess.title = meta?.title || "";
    sess.lastUsedAt = new Date().toISOString();
    return this.toInfo(sess);
  }

  async snapshot(sessionId?: string, maxElements = 120): Promise<BrowserSnapshot> {
    const sess = this.getSessionOrThrow(sessionId);
    const data = await sess.client.evaluate<{
      url: string;
      title: string;
      elements: BrowserElementRef[];
      totalElements?: number;
      elementsTruncated?: boolean;
      textPreview: string;
      totalTextChars?: number;
      textTruncated?: boolean;
    }>(buildSnapshotExpression(maxElements));

    sess.url = data?.url || sess.url;
    sess.title = data?.title || sess.title;
    sess.lastUsedAt = new Date().toISOString();

    const elements = Array.isArray(data?.elements) ? data.elements : [];
    const textPreview = typeof data?.textPreview === "string" ? data.textPreview : "";
    const totalElements =
      typeof data?.totalElements === "number" ? data.totalElements : elements.length;
    const totalTextChars =
      typeof data?.totalTextChars === "number" ? data.totalTextChars : textPreview.length;

    return {
      sessionId: sess.sessionId,
      url: sess.url,
      title: sess.title,
      elements,
      totalElements,
      elementsTruncated:
        typeof data?.elementsTruncated === "boolean"
          ? data.elementsTruncated
          : totalElements > elements.length,
      textPreview,
      totalTextChars,
      textTruncated:
        typeof data?.textTruncated === "boolean"
          ? data.textTruncated
          : totalTextChars > textPreview.length,
      capturedAt: new Date().toISOString(),
    };
  }

  async click(params: { target: string; sessionId?: string; waitMs?: number }): Promise<{
    ok: boolean;
    url: string;
    title: string;
    clickedText: string;
  }> {
    const sess = this.getSessionOrThrow(params.sessionId);
    const lookup = buildSelectorLookupJs(params.target);
    const res = await sess.client.evaluate<{ ok: boolean; error?: string; text?: string }>(`(() => {
      const el = ${lookup};
      if (!el) return { ok: false, error: "Elemento no encontrado: " + ${JSON.stringify(params.target)} };
      el.scrollIntoView({ block: "center", inline: "center" });
      el.focus?.();
      el.click();
      return { ok: true, text: (el.innerText || el.value || el.getAttribute("aria-label") || el.tagName).slice(0, 120) };
    })()`);

    if (!res?.ok) {
      throw new Error(res?.error || `No se pudo hacer clic en ${params.target}`);
    }

    const waitMs = Math.min(4000, Math.max(0, params.waitMs ?? 300));
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));

    const meta = await sess.client
      .evaluate<{ url?: string; title?: string }>(
        `({ url: window.location.href, title: document.title || "" })`
      )
      .catch(() => ({ url: sess.url, title: sess.title }));
    sess.url = meta?.url || sess.url;
    sess.title = meta?.title || sess.title;
    sess.lastUsedAt = new Date().toISOString();

    return {
      ok: true,
      url: sess.url,
      title: sess.title,
      clickedText: res.text ?? params.target,
    };
  }

  async fill(params: {
    target: string;
    value: string;
    submit?: boolean;
    sessionId?: string;
  }): Promise<{ ok: boolean; url: string; title: string; valueLength: number }> {
    const sess = this.getSessionOrThrow(params.sessionId);
    const lookup = buildSelectorLookupJs(params.target);
    const res = await sess.client.evaluate<{ ok: boolean; error?: string }>(`(() => {
      const el = ${lookup};
      if (!el) return { ok: false, error: "Campo no encontrado: " + ${JSON.stringify(params.target)} };
      el.scrollIntoView({ block: "center", inline: "center" });
      el.focus?.();
      const val = ${JSON.stringify(params.value)};
      const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement?.prototype : window.HTMLInputElement?.prototype;
      const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      if (${Boolean(params.submit)}) {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
        if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
      }
      return { ok: true };
    })()`);

    if (!res?.ok) {
      throw new Error(res?.error || `No se pudo rellenar ${params.target}`);
    }

    if (params.submit) {
      await new Promise((r) => setTimeout(r, 400));
    }

    const meta = await sess.client
      .evaluate<{ url?: string; title?: string }>(
        `({ url: window.location.href, title: document.title || "" })`
      )
      .catch(() => ({ url: sess.url, title: sess.title }));
    sess.url = meta?.url || sess.url;
    sess.title = meta?.title || sess.title;
    sess.lastUsedAt = new Date().toISOString();

    return {
      ok: true,
      url: sess.url,
      title: sess.title,
      valueLength: params.value.length,
    };
  }

  async select(params: {
    target: string;
    value: string;
    sessionId?: string;
  }): Promise<{ ok: boolean; selectedValue: string; selectedText: string }> {
    const sess = this.getSessionOrThrow(params.sessionId);
    const lookup = buildSelectorLookupJs(params.target);
    const res = await sess.client.evaluate<{
      ok: boolean;
      error?: string;
      selectedValue?: string;
      selectedText?: string;
    }>(`(() => {
      const el = ${lookup};
      if (!el || el.tagName !== "SELECT") {
        return { ok: false, error: "Selector <select> no encontrado: " + ${JSON.stringify(params.target)} };
      }
      const wanted = ${JSON.stringify(params.value)};
      const opts = Array.from(el.options || []);
      const match = opts.find((o) => o.value === wanted) ||
        opts.find((o) => (o.text || "").trim().toLowerCase() === wanted.trim().toLowerCase()) ||
        opts.find((o) => (o.text || "").trim().toLowerCase().includes(wanted.trim().toLowerCase()));
      if (!match) return { ok: false, error: "Opción no encontrada: " + wanted };
      el.value = match.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, selectedValue: match.value, selectedText: (match.text || "").trim() };
    })()`);

    if (!res?.ok) {
      throw new Error(res?.error || `No se pudo seleccionar "${params.value}" en ${params.target}`);
    }
    sess.lastUsedAt = new Date().toISOString();
    return {
      ok: true,
      selectedValue: res.selectedValue ?? params.value,
      selectedText: res.selectedText ?? params.value,
    };
  }

  async extractMarkdown(sessionId?: string): Promise<{
    url: string;
    title: string;
    markdown: string;
  }> {
    const sess = this.getSessionOrThrow(sessionId);
    const data = await sess.client.evaluate<{ url: string; title: string; html: string }>(
      `({ url: window.location.href, title: document.title || "", html: document.documentElement.outerHTML })`
    );
    sess.url = data?.url || sess.url;
    sess.title = data?.title || sess.title;
    sess.lastUsedAt = new Date().toISOString();

    const converted = convertHtmlToMarkdown(data?.html ?? "", sess.url, sess.title || "Página web");
    return {
      url: sess.url,
      title: converted.title,
      markdown: converted.bodyMarkdown,
    };
  }

  async screenshot(params?: {
    sessionId?: string;
    fullPage?: boolean;
  }): Promise<{ filePath: string; url: string; title: string; bytes: number }> {
    const sess = this.getSessionOrThrow(params?.sessionId);
    const res = await sess.client.send("Page.captureScreenshot", {
      format: "png",
      ...(params?.fullPage ? { captureBeyondViewport: true } : {}),
    });
    const base64 = typeof res.data === "string" ? res.data : "";
    if (!base64) {
      throw new Error("CDP no devolvió datos PNG de la captura.");
    }
    fs.mkdirSync(this.screenshotsDir, { recursive: true });
    const filePath = path.join(
      this.screenshotsDir,
      `browser-${sess.sessionId}-${Date.now()}.png`
    );
    const buf = Buffer.from(base64, "base64");
    fs.writeFileSync(filePath, buf);
    sess.lastUsedAt = new Date().toISOString();
    return {
      filePath,
      url: sess.url,
      title: sess.title,
      bytes: buf.byteLength,
    };
  }

  async closeSession(sessionId?: string): Promise<boolean> {
    const targetId = sessionId?.trim() || [...this.sessions.keys()].pop();
    if (!targetId) return false;
    const sess = this.sessions.get(targetId);
    if (!sess) return false;
    this.sessions.delete(targetId);
    sess.client.close();
    if (sess.child) {
      try {
        sess.child.kill();
      } catch {
        // ignore
      }
    }
    return true;
  }

  async closeAll(): Promise<number> {
    const ids = [...this.sessions.keys()];
    for (const id of ids) {
      await this.closeSession(id);
    }
    return ids.length;
  }
}

