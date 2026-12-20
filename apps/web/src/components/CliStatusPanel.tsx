import { useState } from "react";
import { CheckCircle2, Copy, RefreshCw, Terminal, XCircle } from "lucide-react";
import type { CliStatus } from "@glados/shared";

interface CliStatusPanelProps {
  status?: CliStatus;
  onRescan: () => Promise<void>;
  scanning?: boolean;
}

export function CliStatusPanel({ status, onRescan, scanning }: CliStatusPanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!status) {
    return (
      <div className="text-xs text-slate-400">
        Comprobando si el CLI oficial está instalado en tu equipo…
      </div>
    );
  }

  const copyCmd = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  return (
    <div className="space-y-3 text-xs">
      <div
        className={`p-3 rounded-lg border flex items-center justify-between gap-2 ${
          status.installed
            ? "bg-emerald-950/30 border-emerald-700/50 text-emerald-200"
            : "bg-amber-950/30 border-amber-700/50 text-amber-200"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {status.installed ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 text-amber-400 shrink-0" />
          )}
          <div className="min-w-0">
            <div className="font-medium">
              {status.installed
                ? `CLI \`${status.binary}\` detectado${status.version ? ` (${status.version})` : ""}`
                : `CLI \`${status.binary}\` no instalado todavía`}
            </div>
            {status.path && (
              <div className="text-[10px] font-mono text-emerald-300/70 truncate">{status.path}</div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void onRescan()}
          disabled={scanning}
          className="px-2.5 py-1 rounded-md bg-[#171c28] border border-[#252e40] hover:border-[#00c8ff] text-slate-200 flex items-center gap-1 shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${scanning ? "animate-spin" : ""}`} />
          Re-escanear
        </button>
      </div>

      <div className="p-3 rounded-lg bg-[#0b0d11] border border-[#252e40] space-y-2">
        <div className="text-slate-300 font-medium flex items-center gap-1.5">
          <Terminal className="w-3.5 h-3.5 text-[#00c8ff]" />
          Configuración oficial en 2 pasos (sin API key):
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#141923] border border-[#252e40]">
            <code className="text-[11px] text-cyan-200 truncate">1. {status.installCommand}</code>
            <button
              type="button"
              onClick={() => copyCmd("install", status.installCommand)}
              className="text-[10px] text-slate-300 hover:text-white flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              {copiedKey === "install" ? "Copiado" : "Copiar"}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#141923] border border-[#252e40]">
            <code className="text-[11px] text-amber-200 truncate">2. {status.loginCommand}</code>
            <button
              type="button"
              onClick={() => copyCmd("login", status.loginCommand)}
              className="text-[10px] text-slate-300 hover:text-white flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              {copiedKey === "login" ? "Copiado" : "Copiar"}
            </button>
          </div>
        </div>

        <p className="text-[11px] text-slate-400">
          Una vez iniciada la sesión en el CLI oficial, pulsa <strong>Re-escanear</strong> y luego{" "}
          <strong>Probar conexión</strong>. GLaDOS usará tu suscripción directamente.
        </p>
      </div>
    </div>
  );
}

