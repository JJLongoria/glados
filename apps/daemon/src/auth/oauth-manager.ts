import crypto from "node:crypto";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { OAuthFlowMethod, OAuthFlowState } from "@glados/shared";
import type { SecretsStore } from "../config/secrets.js";

const execFileAsync = promisify(execFile);

// ============================================================================
// Provider OAuth Constants (matching OpenClaw / Hermes / official CLIs)
// ============================================================================

const OPENAI_AUTH_BASE = "https://auth.openai.com";
const OPENAI_CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const OPENAI_CODEX_CALLBACK_PORT = 1455;
const OPENAI_CODEX_CALLBACK_PATH = "/auth/callback";
const OPENAI_CODEX_REDIRECT_URI = `http://localhost:${OPENAI_CODEX_CALLBACK_PORT}${OPENAI_CODEX_CALLBACK_PATH}`;
const OPENAI_CODEX_DEVICE_CALLBACK_URI = `${OPENAI_AUTH_BASE}/deviceauth/callback`;
const OPENAI_CODEX_SCOPE = "openid profile email offline_access";

const GITHUB_COPILOT_CLIENT_ID = "Iv1.b507a08c87ecfe98";
const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
const GITHUB_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_COPILOT_EXCHANGE_URL = "https://api.github.com/copilot_internal/v2/token";

const TOKEN_REFRESH_MARGIN_MS = 120_000;

export interface StoredOAuthCredential {
  providerId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  accountId?: string;
  email?: string;
  planType?: string;
  label?: string;
  updatedAt: number;
}

interface ActiveFlow {
  state: OAuthFlowState;
  abortController: AbortController;
  cleanup?: () => void;
}

interface CachedCopilotSession {
  apiToken: string;
  expiresAtMs: number;
  baseUrl: string;
}

function secretKeyForOAuth(providerId: string): string {
  return `oauth:${providerId}`;
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = base64UrlEncode(crypto.randomBytes(32));
  const challenge = base64UrlEncode(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function decodeOpenAICodexJwt(accessToken: string): {
  accountId?: string;
  email?: string;
  planType?: string;
  expiresAt?: number;
} {
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) return {};
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const auth = payload["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
    const profile = payload["https://api.openai.com/profile"] as Record<string, unknown> | undefined;
    const exp = typeof payload.exp === "number" ? payload.exp * 1000 : undefined;
    return {
      accountId: typeof auth?.chatgpt_account_id === "string" ? auth.chatgpt_account_id : undefined,
      planType: typeof auth?.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : undefined,
      email: typeof profile?.email === "string" ? profile.email : undefined,
      expiresAt: exp,
    };
  } catch {
    return {};
  }
}

export function deriveCopilotBaseUrlFromToken(apiToken: string): string | undefined {
  const match = apiToken.match(/(?:^|;)\s*proxy-ep=([^;\s]+)/i);
  if (!match?.[1]) return undefined;
  const host = match[1].replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const apiHost = host.startsWith("proxy.") ? `api.${host.slice("proxy.".length)}` : host;
  return `https://${apiHost}`;
}

function buildSuccessHtml(title: string, detail: string): string {
  return `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><title>${title}</title>
<style>
  body{background:#0b0d11;color:#e2e8f0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
  .card{background:#11151e;border:1px solid #ff8c1a;border-radius:16px;padding:32px;max-width:440px;text-align:center}
  h1{color:#ff8c1a;font-size:20px;margin:0 0 10px}
  p{color:#94a3b8;font-size:14px;line-height:1.5;margin:0}
</style></head>
<body><div class="card"><h1>${title}</h1><p>${detail}</p></div></body></html>`;
}

/**
 * Manages subscription OAuth logins (OpenAI ChatGPT Plus/Pro Codex OAuth & GitHub Copilot OAuth)
 * with encrypted local token storage and automatic token refresh.
 */
export class OAuthManager {
  private readonly activeFlows = new Map<string, ActiveFlow>();
  private readonly copilotSessionCache = new Map<string, CachedCopilotSession>();

  constructor(private readonly secrets: SecretsStore) {}

  // ==========================================================================
  // Credential Persistence
  // ==========================================================================

  getCredential(providerId: string): StoredOAuthCredential | undefined {
    const raw = this.secrets.get(secretKeyForOAuth(providerId));
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as StoredOAuthCredential;
      if (parsed && typeof parsed.accessToken === "string" && parsed.accessToken.length > 0) {
        return parsed;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  saveCredential(cred: StoredOAuthCredential): void {
    this.secrets.set(secretKeyForOAuth(cred.providerId), JSON.stringify(cred));
    if (cred.providerId === "github-copilot") {
      this.copilotSessionCache.clear();
    }
  }

  logout(providerId: string): void {
    this.secrets.delete(secretKeyForOAuth(providerId));
    if (providerId === "github-copilot") {
      this.copilotSessionCache.clear();
    }
  }

  getStatusSummary(providerId: string): { connected: boolean; label?: string } {
    const cred = this.getCredential(providerId);
    if (!cred) return { connected: false };
    const label =
      cred.label ||
      [cred.email, cred.planType ? `(${cred.planType})` : ""].filter(Boolean).join(" ") ||
      "Sesión conectada";
    return { connected: true, label };
  }

  // ==========================================================================
  // Runtime Token Resolution (with auto-refresh / exchange)
  // ==========================================================================

  async getFreshOpenAICodexToken(): Promise<{ accessToken: string; accountId?: string }> {
    const cred = this.getCredential("openai-codex");
    if (!cred) {
      throw new Error(
        "No has iniciado sesión con OpenAI ChatGPT. Ve a Modelos o Setup y pulsa 'Iniciar sesión con OpenAI'."
      );
    }

    const now = Date.now();
    const needsRefresh =
      cred.expiresAt !== undefined && now >= cred.expiresAt - TOKEN_REFRESH_MARGIN_MS;

    if (!needsRefresh) {
      return { accessToken: cred.accessToken, accountId: cred.accountId };
    }

    if (!cred.refreshToken) {
      throw new Error(
        "Tu sesión de OpenAI ha expirado y no hay refresh token. Vuelve a iniciar sesión en Modelos."
      );
    }

    const response = await fetch(`${OPENAI_AUTH_BASE}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: cred.refreshToken,
        client_id: OPENAI_CODEX_CLIENT_ID,
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `No se pudo renovar el token de OpenAI (${response.status}): ${text || response.statusText}. Vuelve a iniciar sesión.`
      );
    }

    const json = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) {
      throw new Error("OpenAI no devolvió access_token al renovar la sesión.");
    }

    const jwtInfo = decodeOpenAICodexJwt(json.access_token);
    const updated: StoredOAuthCredential = {
      providerId: "openai-codex",
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? cred.refreshToken,
      expiresAt:
        typeof json.expires_in === "number"
          ? Date.now() + json.expires_in * 1000
          : jwtInfo.expiresAt ?? cred.expiresAt,
      accountId: jwtInfo.accountId ?? cred.accountId,
      email: jwtInfo.email ?? cred.email,
      planType: jwtInfo.planType ?? cred.planType,
      label: cred.label,
      updatedAt: Date.now(),
    };
    this.saveCredential(updated);
    return { accessToken: updated.accessToken, accountId: updated.accountId };
  }

  async getFreshCopilotApiToken(): Promise<{ apiToken: string; baseUrl: string }> {
    const cred = this.getCredential("github-copilot");
    if (!cred) {
      throw new Error(
        "No has iniciado sesión con GitHub Copilot. Ve a Modelos o Setup y pulsa 'Iniciar sesión con GitHub Copilot'."
      );
    }

    const fingerprint = crypto.createHash("sha256").update(cred.accessToken).digest("hex").slice(0, 16);
    const cached = this.copilotSessionCache.get(fingerprint);
    if (cached && Date.now() < cached.expiresAtMs - TOKEN_REFRESH_MARGIN_MS) {
      return { apiToken: cached.apiToken, baseUrl: cached.baseUrl };
    }

    const response = await fetch(GITHUB_COPILOT_EXCHANGE_URL, {
      method: "GET",
      headers: {
        Authorization: `token ${cred.accessToken}`,
        Accept: "application/json",
        "User-Agent": "GitHubCopilotChat/0.26.7",
        "Editor-Version": "vscode/1.104.1",
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `GitHub Copilot rechazó el intercambio de token (${response.status}): ${text || response.statusText}. Verifica que tu cuenta tiene Copilot activado (Free o Pro).`
      );
    }

    const data = (await response.json()) as {
      token?: string;
      expires_at?: number;
      endpoints?: { api?: string };
    };
    if (!data.token) {
      throw new Error("GitHub Copilot no devolvió un token de sesión válido.");
    }

    const expiresAtMs =
      typeof data.expires_at === "number" && data.expires_at > 0
        ? data.expires_at * 1000
        : Date.now() + 25 * 60_000;
    const baseUrl =
      data.endpoints?.api?.trim().replace(/\/+$/, "") ||
      deriveCopilotBaseUrlFromToken(data.token) ||
      "https://api.githubcopilot.com";

    const session: CachedCopilotSession = {
      apiToken: data.token,
      expiresAtMs,
      baseUrl,
    };
    this.copilotSessionCache.set(fingerprint, session);
    return { apiToken: session.apiToken, baseUrl: session.baseUrl };
  }

  // ==========================================================================
  // Interactive OAuth Flows (triggered from Web UI)
  // ==========================================================================

  getFlow(flowId: string): OAuthFlowState | undefined {
    return this.activeFlows.get(flowId)?.state;
  }

  cancelFlow(flowId: string): boolean {
    const active = this.activeFlows.get(flowId);
    if (!active) return false;
    active.abortController.abort();
    active.cleanup?.();
    active.state = { ...active.state, status: "cancelled", message: "Inicio de sesión cancelado." };
    return true;
  }

  async startFlow(method: OAuthFlowMethod): Promise<OAuthFlowState> {
    if (method === "openai_pkce") {
      return this.startOpenAIPkceFlow();
    }
    if (method === "openai_device") {
      return this.startOpenAIDeviceFlow();
    }
    return this.startGitHubCopilotDeviceFlow();
  }

  async importGitHubCliToken(): Promise<{ ok: boolean; label?: string; error?: string }> {
    try {
      const { stdout } = await execFileAsync("gh", ["auth", "token"], {
        timeout: 5000,
        env: { ...process.env, GITHUB_TOKEN: "", GH_TOKEN: "" },
      });
      const token = stdout.trim();
      if (!token) {
        return { ok: false, error: "gh CLI no devolvió ningún token. Ejecuta `gh auth login` primero." };
      }
      if (token.startsWith("ghp_")) {
        return {
          ok: false,
          error:
            "El token de `gh` es un Classic PAT (ghp_*), incompatible con Copilot. Usa el botón de inicio de sesión con código de dispositivo.",
        };
      }

      const label = await this.fetchGitHubUserLabel(token);
      this.saveCredential({
        providerId: "github-copilot",
        accessToken: token,
        label: label ? `${label} (gh CLI)` : "GitHub CLI",
        updatedAt: Date.now(),
      });

      // Verify token works with Copilot exchange immediately
      await this.getFreshCopilotApiToken();
      return { ok: true, label: label ?? "GitHub CLI" };
    } catch (error) {
      this.logout("github-copilot");
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async fetchGitHubUserLabel(token: string): Promise<string | undefined> {
    try {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "GLaDOS-AgenticOS/0.1",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return undefined;
      const json = (await res.json()) as { login?: string };
      return json.login ? `@${json.login}` : undefined;
    } catch {
      return undefined;
    }
  }

  private async startOpenAIPkceFlow(): Promise<OAuthFlowState> {
    // Cancel any existing openai_pkce flow holding port 1455
    for (const [id, flow] of this.activeFlows.entries()) {
      if (flow.state.method === "openai_pkce" && flow.state.status === "pending") {
        this.cancelFlow(id);
      }
    }

    const flowId = crypto.randomUUID();
    const { verifier, challenge } = generatePkcePair();
    const stateParam = crypto.randomBytes(16).toString("hex");
    const abortController = new AbortController();

    const authUrl = new URL(`${OPENAI_AUTH_BASE}/oauth/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", OPENAI_CODEX_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", OPENAI_CODEX_REDIRECT_URI);
    authUrl.searchParams.set("scope", OPENAI_CODEX_SCOPE);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", stateParam);
    authUrl.searchParams.set("id_token_add_organizations", "true");
    authUrl.searchParams.set("codex_cli_simplified_flow", "true");
    authUrl.searchParams.set("originator", "glados");

    const flowState: OAuthFlowState = {
      flowId,
      providerId: "openai-codex",
      method: "openai_pkce",
      status: "pending",
      authUrl: authUrl.toString(),
      message: "Abre el enlace en tu navegador e inicia sesión con tu cuenta de ChatGPT.",
    };

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", `http://localhost:${OPENAI_CODEX_CALLBACK_PORT}`);
        if (reqUrl.pathname !== OPENAI_CODEX_CALLBACK_PATH) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("Not found");
          return;
        }

        const returnedState = reqUrl.searchParams.get("state");
        const code = reqUrl.searchParams.get("code");
        const oauthError = reqUrl.searchParams.get("error");

        if (oauthError) {
          const desc = reqUrl.searchParams.get("error_description") ?? oauthError;
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(buildSuccessHtml("Error de autenticación", desc));
          this.failFlow(flowId, desc);
          server.close();
          return;
        }

        if (returnedState !== stateParam || !code) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(buildSuccessHtml("Callback inválido", "Falta el código o state no coincide."));
          this.failFlow(flowId, "Invalid OAuth callback state or missing code.");
          server.close();
          return;
        }

        const tokenRes = await fetch(`${OPENAI_AUTH_BASE}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: OPENAI_CODEX_CLIENT_ID,
            code,
            code_verifier: verifier,
            redirect_uri: OPENAI_CODEX_REDIRECT_URI,
          }),
          signal: AbortSignal.timeout(20_000),
        });

        if (!tokenRes.ok) {
          const text = await tokenRes.text().catch(() => "");
          const msg = `Error intercambiando token OpenAI (${tokenRes.status}): ${text}`;
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end(buildSuccessHtml("Error al conectar", msg));
          this.failFlow(flowId, msg);
          server.close();
          return;
        }

        const json = (await tokenRes.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };

        if (!json.access_token) {
          const msg = "OpenAI no devolvió access_token.";
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end(buildSuccessHtml("Error al conectar", msg));
          this.failFlow(flowId, msg);
          server.close();
          return;
        }

        const jwtInfo = decodeOpenAICodexJwt(json.access_token);
        const label =
          [jwtInfo.email, jwtInfo.planType ? `(${jwtInfo.planType})` : ""]
            .filter(Boolean)
            .join(" ") || "Cuenta ChatGPT";

        this.saveCredential({
          providerId: "openai-codex",
          accessToken: json.access_token,
          refreshToken: json.refresh_token,
          expiresAt:
            typeof json.expires_in === "number"
              ? Date.now() + json.expires_in * 1000
              : jwtInfo.expiresAt,
          accountId: jwtInfo.accountId,
          email: jwtInfo.email,
          planType: jwtInfo.planType,
          label,
          updatedAt: Date.now(),
        });

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          buildSuccessHtml(
            "GLaDOS conectada a OpenAI",
            `Sesión iniciada correctamente (${label}). Ya puedes cerrar esta pestaña y volver a GLaDOS.`
          )
        );
        this.completeFlow(flowId, label);
        server.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.failFlow(flowId, msg);
        server.close();
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", (err) => reject(err));
      server.listen(OPENAI_CODEX_CALLBACK_PORT, "127.0.0.1", () => resolve());
    }).catch((err) => {
      throw new Error(
        `No se pudo abrir el callback local en el puerto ${OPENAI_CODEX_CALLBACK_PORT}: ${
          err instanceof Error ? err.message : String(err)
        }. Prueba el modo 'Código de dispositivo'.`
      );
    });

    const timeout = setTimeout(() => {
      const current = this.activeFlows.get(flowId);
      if (current && current.state.status === "pending") {
        this.failFlow(flowId, "Tiempo de espera agotado (5 minutos).");
        server.close();
      }
    }, 5 * 60_000);
    timeout.unref?.();

    this.activeFlows.set(flowId, {
      state: flowState,
      abortController,
      cleanup: () => {
        clearTimeout(timeout);
        try {
          server.close();
        } catch {
          // ignore
        }
      },
    });

    return flowState;
  }

  private async startOpenAIDeviceFlow(): Promise<OAuthFlowState> {
    const response = await fetch(`${OPENAI_AUTH_BASE}/api/accounts/deviceauth/usercode`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        originator: "glados",
        "User-Agent": "glados/0.1",
      },
      body: JSON.stringify({ client_id: OPENAI_CODEX_CLIENT_ID }),
      signal: AbortSignal.timeout(15_000),
    });

    const bodyText = await response.text();
    if (!response.ok) {
      throw new Error(`OpenAI device code falló (${response.status}): ${bodyText}`);
    }

    const payload = JSON.parse(bodyText) as {
      device_auth_id?: string;
      user_code?: string;
      usercode?: string;
      interval?: number;
    };
    const deviceAuthId = payload.device_auth_id;
    const userCode = payload.user_code ?? payload.usercode;
    if (!deviceAuthId || !userCode) {
      throw new Error("OpenAI no devolvió device_auth_id o user_code.");
    }

    const flowId = crypto.randomUUID();
    const abortController = new AbortController();
    const intervalMs = Math.max(Number(payload.interval ?? 5) * 1000, 2000);

    const flowState: OAuthFlowState = {
      flowId,
      providerId: "openai-codex",
      method: "openai_device",
      status: "pending",
      authUrl: `${OPENAI_AUTH_BASE}/codex/device`,
      userCode,
      message: "Abre el enlace e introduce el código para autorizar tu suscripción ChatGPT.",
    };

    this.activeFlows.set(flowId, { state: flowState, abortController });

    // Background polling loop
    void (async () => {
      const deadline = Date.now() + 10 * 60_000;
      try {
        while (Date.now() < deadline && !abortController.signal.aborted) {
          await new Promise((r) => setTimeout(r, intervalMs));
          if (abortController.signal.aborted) return;

          const pollRes = await fetch(`${OPENAI_AUTH_BASE}/api/accounts/deviceauth/token`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              originator: "glados",
              "User-Agent": "glados/0.1",
            },
            body: JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }),
            signal: abortController.signal,
          });

          if (pollRes.status === 403 || pollRes.status === 404) {
            continue;
          }
          if (!pollRes.ok) {
            const errText = await pollRes.text().catch(() => "");
            this.failFlow(flowId, `Error OpenAI device auth (${pollRes.status}): ${errText}`);
            return;
          }

          const codeJson = (await pollRes.json()) as {
            authorization_code?: string;
            code_verifier?: string;
          };
          if (!codeJson.authorization_code || !codeJson.code_verifier) {
            this.failFlow(flowId, "Respuesta incompleta al intercambiar el código de dispositivo.");
            return;
          }

          const tokenRes = await fetch(`${OPENAI_AUTH_BASE}/oauth/token`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code: codeJson.authorization_code,
              redirect_uri: OPENAI_CODEX_DEVICE_CALLBACK_URI,
              client_id: OPENAI_CODEX_CLIENT_ID,
              code_verifier: codeJson.code_verifier,
            }),
            signal: abortController.signal,
          });

          if (!tokenRes.ok) {
            const errText = await tokenRes.text().catch(() => "");
            this.failFlow(flowId, `Error obteniendo token OpenAI (${tokenRes.status}): ${errText}`);
            return;
          }

          const tokenJson = (await tokenRes.json()) as {
            access_token?: string;
            refresh_token?: string;
            expires_in?: number;
          };
          if (!tokenJson.access_token) {
            this.failFlow(flowId, "OpenAI no devolvió access_token.");
            return;
          }

          const jwtInfo = decodeOpenAICodexJwt(tokenJson.access_token);
          const label =
            [jwtInfo.email, jwtInfo.planType ? `(${jwtInfo.planType})` : ""]
              .filter(Boolean)
              .join(" ") || "Cuenta ChatGPT";

          this.saveCredential({
            providerId: "openai-codex",
            accessToken: tokenJson.access_token,
            refreshToken: tokenJson.refresh_token,
            expiresAt:
              typeof tokenJson.expires_in === "number"
                ? Date.now() + tokenJson.expires_in * 1000
                : jwtInfo.expiresAt,
            accountId: jwtInfo.accountId,
            email: jwtInfo.email,
            planType: jwtInfo.planType,
            label,
            updatedAt: Date.now(),
          });
          this.completeFlow(flowId, label);
          return;
        }
        if (!abortController.signal.aborted) {
          this.failFlow(flowId, "El código ha expirado. Inténtalo de nuevo.");
        }
      } catch (err) {
        if (!abortController.signal.aborted) {
          this.failFlow(flowId, err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return flowState;
  }

  private async startGitHubCopilotDeviceFlow(): Promise<OAuthFlowState> {
    const response = await fetch(GITHUB_DEVICE_CODE_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "GLaDOS-AgenticOS/0.1",
      },
      body: new URLSearchParams({
        client_id: GITHUB_COPILOT_CLIENT_ID,
        scope: "read:user",
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(`GitHub device code falló (${response.status}).`);
    }

    const payload = (await response.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      interval?: number;
      expires_in?: number;
    };

    if (!payload.device_code || !payload.user_code) {
      throw new Error("GitHub no devolvió device_code o user_code.");
    }

    const flowId = crypto.randomUUID();
    const abortController = new AbortController();
    let intervalMs = Math.max(Number(payload.interval ?? 5) * 1000, 5000);
    const deadline = Date.now() + Number(payload.expires_in ?? 600) * 1000;

    const flowState: OAuthFlowState = {
      flowId,
      providerId: "github-copilot",
      method: "github_copilot_device",
      status: "pending",
      authUrl: payload.verification_uri || "https://github.com/login/device",
      userCode: payload.user_code,
      message: "Abre GitHub, pega el código y autoriza GitHub Copilot (funciona con Copilot Free y Pro).",
    };

    this.activeFlows.set(flowId, { state: flowState, abortController });

    void (async () => {
      try {
        while (Date.now() < deadline && !abortController.signal.aborted) {
          await new Promise((r) => setTimeout(r, intervalMs + 1500));
          if (abortController.signal.aborted) return;

          const pollRes = await fetch(GITHUB_ACCESS_TOKEN_URL, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/x-www-form-urlencoded",
              "User-Agent": "GLaDOS-AgenticOS/0.1",
            },
            body: new URLSearchParams({
              client_id: GITHUB_COPILOT_CLIENT_ID,
              device_code: payload.device_code!,
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            }),
            signal: abortController.signal,
          });

          if (!pollRes.ok) continue;

          const result = (await pollRes.json()) as {
            access_token?: string;
            error?: string;
            interval?: number;
          };

          if (result.access_token) {
            const label = (await this.fetchGitHubUserLabel(result.access_token)) ?? "GitHub Copilot";
            this.saveCredential({
              providerId: "github-copilot",
              accessToken: result.access_token,
              label,
              updatedAt: Date.now(),
            });
            // Pre-verify Copilot access
            try {
              await this.getFreshCopilotApiToken();
            } catch (exchangeErr) {
              this.logout("github-copilot");
              this.failFlow(
                flowId,
                exchangeErr instanceof Error ? exchangeErr.message : String(exchangeErr)
              );
              return;
            }
            this.completeFlow(flowId, label);
            return;
          }

          if (result.error === "authorization_pending") {
            continue;
          }
          if (result.error === "slow_down") {
            intervalMs = result.interval ? result.interval * 1000 : intervalMs + 5000;
            continue;
          }
          if (result.error) {
            this.failFlow(flowId, `GitHub OAuth error: ${result.error}`);
            return;
          }
        }
        if (!abortController.signal.aborted) {
          this.failFlow(flowId, "El código de GitHub expiró.");
        }
      } catch (err) {
        if (!abortController.signal.aborted) {
          this.failFlow(flowId, err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return flowState;
  }

  private completeFlow(flowId: string, accountLabel: string): void {
    const active = this.activeFlows.get(flowId);
    if (!active) return;
    active.cleanup?.();
    active.state = {
      ...active.state,
      status: "completed",
      accountLabel,
      message: `Conectado como ${accountLabel}`,
    };
  }

  private failFlow(flowId: string, error: string): void {
    const active = this.activeFlows.get(flowId);
    if (!active) return;
    active.cleanup?.();
    active.state = {
      ...active.state,
      status: "error",
      error,
    };
  }
}

