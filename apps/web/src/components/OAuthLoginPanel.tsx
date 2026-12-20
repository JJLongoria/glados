import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Terminal,
  XCircle,
} from "lucide-react";
import type { OAuthFlowMethod, OAuthFlowState, PublicProviderStatus } from "@glados/shared";
import { api } from "../api.js";

interface OAuthLoginPanelProps {
  provider: PublicProviderStatus;
  onAuthenticated: () => Promise<void>;
}

export function OAuthLoginPanel({ provider, onAuthenticated }: OAuthLoginPanelProps) {
  const [flow, setFlow] = useState<OAuthFlowState | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!flow || flow.status !== "pending") return;
    const timer = setInterval(() => {
      void api
        .pollOAuthFlow(flow.flowId)
        .then(async (res) => {
          setFlow(res.flow);
          if (res.flow.status === "completed") {
            await onAuthenticated();
          }
        })
        .catch(() => {
          // keep polling transiently
        });
    }, 1500);
    return () => clearInterval(timer);
  }, [flow, onAuthenticated]);

  const startFlow = async (method: OAuthFlowMethod, autoOpenBrowser: boolean) => {
    setBusy(true);
    setLocalError(null);
    try {
      const res = await api.startOAuthFlow(method);
      setFlow(res.flow);
      if (autoOpenBrowser && res.flow.authUrl) {
        window.open(res.flow.authUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportGh = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      const res = await api.importGhCliToken();
      if (!res.ok) {
        setLocalError(res.error ?? "No se pudo importar el token de gh CLI.");
      } else {
        await onAuthenticated();
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!flow) return;
    await api.cancelOAuthFlow(flow.flowId).catch(() => {});
    setFlow(null);
  };

  const handleLogout = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      await api.logoutOAuth(provider.id);
      setFlow(null);
      await onAuthenticated();
    } finally {
      setBusy(false);
    }
  };

  const copyCode = () => {
    if (!flow?.userCode) return;
    void navigator.clipboard.writeText(flow.userCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const isOpenAICodex = provider.type === "openai-codex";
  const isCopilot = provider.type === "github-copilot";

  return (
    <div className="space-y-3">
      {provider.oauthConnected ? (
        <div className="flex items-center justify-between p-3 rounded-lg bg-emerald-950/30 border border-emerald-700/50">
          <div className="flex items-center gap-2 text-xs text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Sesión activa: <strong>{provider.oauthAccountLabel ?? "Conectado"}</strong>
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleLogout()}
            className="px-2.5 py-1 rounded-md bg-[#171c28] hover:bg-red-950/60 border border-[#252e40] hover:border-red-500 text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer"
          >
            <LogOut className="w-3 h-3" />
            Cerrar sesión
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {isOpenAICodex && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void startFlow("openai_pkce", true)}
                className="px-3.5 py-2 rounded-lg bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                Iniciar sesión con ChatGPT (Navegador)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void startFlow("openai_device", false)}
                className="px-3 py-2 rounded-lg bg-[#171c28] hover:bg-[#222b3d] border border-[#252e40] text-xs text-slate-200 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-[#00c8ff]" />
                Usar código de dispositivo
              </button>
            </>
          )}

          {isCopilot && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void startFlow("github_copilot_device", false)}
                className="px-3.5 py-2 rounded-lg bg-[#00c8ff] hover:bg-[#3ad6ff] text-[#0b0d11] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                Iniciar sesión con GitHub Copilot
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleImportGh()}
                className="px-3 py-2 rounded-lg bg-[#171c28] hover:bg-[#222b3d] border border-[#252e40] text-xs text-slate-200 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                Importar sesión de `gh` CLI
              </button>
            </>
          )}
        </div>
      )}

      {flow && flow.status === "pending" && (
        <div className="p-3.5 rounded-xl bg-[#131926] border border-[#00c8ff]/50 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-cyan-200 font-medium flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00c8ff]" />
              Esperando autorización…
            </span>
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="text-slate-400 hover:text-red-300 underline cursor-pointer"
            >
              Cancelar
            </button>
          </div>

          {flow.message && <p className="text-slate-300">{flow.message}</p>}

          {flow.userCode && (
            <div className="flex items-center gap-2">
              <div className="px-3.5 py-2 rounded-lg bg-[#090b10] border border-[#ff8c1a]/60 font-mono text-base tracking-widest text-[#ff8c1a] font-bold select-all">
                {flow.userCode}
              </div>
              <button
                type="button"
                onClick={copyCode}
                className="px-2.5 py-2 rounded-lg bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                {copied ? "Copiado" : "Copiar"}
              </button>
            </div>
          )}

          {flow.authUrl && (
            <a
              href={flow.authUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-cyan-300 hover:text-cyan-200 underline"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Abrir página de autorización
            </a>
          )}
        </div>
      )}

      {flow && flow.status === "error" && (
        <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-700/60 text-red-200 text-xs flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{flow.error}</span>
        </div>
      )}

      {localError && (
        <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-700/60 text-red-200 text-xs flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{localError}</span>
        </div>
      )}
    </div>
  );
}

