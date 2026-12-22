import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  Globe,
  Loader2,
  Save,
  Sparkles,
  Upload,
  X,
  Youtube,
} from "lucide-react";
import type { OmniDocConvertResult } from "@glados/shared";
import { api } from "../api.js";

interface OmniDocImportModalProps {
  open: boolean;
  folders: string[];
  initialFile?: File | null;
  onClose: () => void;
  onSavedToVault: (notePath: string) => void;
}

const ACCEPTED_FILES =
  ".pdf,.docx,.xlsx,.xls,.ods,.csv,.tsv,.pptx,.epub,.html,.htm,.md,.txt,.mp3,.wav,.ogg,.opus,.m4a,.mp4,.webm,.mov,.mkv,image/*";

export function OmniDocImportModal({
  open,
  folders,
  initialFile,
  onClose,
  onSavedToVault,
}: OmniDocImportModalProps) {
  const [mode, setMode] = useState<"file" | "url">("file");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [vaultFolder, setVaultFolder] = useState("Inbox/OmniDoc");
  const [titleOverride, setTitleOverride] = useState("");
  const [language, setLanguage] = useState("es");
  const [describeImages, setDescribeImages] = useState(true);
  const [indexPageIndex, setIndexPageIndex] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<OmniDocConvertResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPreview(null);
    if (initialFile) {
      setMode("file");
      setFile(initialFile);
      setTitleOverride("");
    }
  }, [initialFile, open]);

  if (!open) return null;

  const runConvert = async (saveToVault: boolean) => {
    setError(null);
    setBusy(true);
    try {
      let res: { result: OmniDocConvertResult };
      if (mode === "file") {
        if (!file) throw new Error("Selecciona o arrastra un archivo primero.");
        res = await api.convertOmniDocFile(file, {
          saveToVault,
          vaultFolder: vaultFolder.trim() || "Inbox/OmniDoc",
          titleOverride: titleOverride.trim() || undefined,
          language,
          describeImages,
          indexPageIndex: saveToVault ? indexPageIndex : false,
        });
      } else {
        const cleanUrl = url.trim();
        if (!/^https?:\/\//i.test(cleanUrl)) {
          throw new Error("Introduce una URL válida (http:// o https://).");
        }
        res = await api.convertOmniDoc({
          source: cleanUrl,
          saveToVault,
          vaultFolder: vaultFolder.trim() || "Inbox/OmniDoc",
          titleOverride: titleOverride.trim() || undefined,
          language,
          describeImages,
          indexPageIndex: saveToVault ? indexPageIndex : false,
        });
      }

      setPreview(res.result);
      if (saveToVault && res.result.savedVaultPath) {
        onSavedToVault(res.result.savedVaultPath);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[90vh] rounded-2xl border border-[#252e40] bg-[#0e121a] shadow-[0_24px_80px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-5 py-3.5 border-b border-[#252e40] bg-[#0b0e15] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-cyan-950/70 border border-[#00c8ff]/50 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-[#00c8ff]" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">OmniDoc · Importar a Markdown</h2>
              <p className="text-[11px] text-slate-400">
                PDF, Word, Excel, PowerPoint, EPUB, Audio/Vídeo (Whisper), YouTube, GitHub, Reddit, X, Bluesky y Webs
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1a2232] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Source Type Toggle */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setMode("file");
                setError(null);
              }}
              className={`px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                mode === "file"
                  ? "bg-[#1a2436] border-[#00c8ff] text-white"
                  : "bg-[#11151e] border-[#252e40] text-slate-400 hover:text-slate-200"
              }`}
            >
              <FileUp className="w-3.5 h-3.5 text-[#00c8ff]" />
              Archivo local (Office / PDF / Audio / Vídeo)
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("url");
                setError(null);
              }}
              className={`px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                mode === "url"
                  ? "bg-[#1a2436] border-[#ff8c1a] text-white"
                  : "bg-[#11151e] border-[#252e40] text-slate-400 hover:text-slate-200"
              }`}
            >
              <Globe className="w-3.5 h-3.5 text-[#ff8c1a]" />
              URL (YouTube / Web / Redes Sociales)
            </button>
          </div>

          {mode === "file" ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragOver(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) {
                  setFile(dropped);
                  setPreview(null);
                  setError(null);
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`p-6 rounded-xl border-2 border-dashed text-center cursor-pointer transition space-y-2 ${
                isDragOver
                  ? "border-[#00c8ff] bg-cyan-950/25"
                  : "border-[#2a354a] bg-[#090c12] hover:border-[#00c8ff]/60"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_FILES}
                className="hidden"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) {
                    setFile(chosen);
                    setPreview(null);
                    setError(null);
                  }
                  e.target.value = "";
                }}
              />
              <Upload className="w-7 h-7 text-[#00c8ff] mx-auto" />
              {file ? (
                <div>
                  <div className="text-xs font-semibold text-white font-mono">{file.name}</div>
                  <div className="text-[11px] text-slate-400">
                    {(file.size / 1024).toFixed(1)} KB · clic para cambiar archivo
                  </div>
                </div>
              ) : (
                <div>
                  <div className="text-xs font-semibold text-slate-200">
                    Arrastra aquí cualquier documento, audio o vídeo, o haz clic para seleccionarlo
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1">
                    PDF · DOCX · XLSX / ODS / CSV · PPTX · EPUB · HTML · MP3 / WAV / OGG / MP4 / WebM · Imágenes
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-slate-300">
                URL del recurso (artículo web, YouTube, GitHub, Reddit, X, Bluesky, Hacker News o Wikipedia)
              </label>
              <div className="relative">
                <Youtube className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !busy) void runConvert(false);
                  }}
                  placeholder="https://www.youtube.com/watch?v=... o https://github.com/..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#090b10] border border-[#252e40] focus:border-[#ff8c1a] text-xs font-mono text-white focus:outline-none"
                  autoFocus
                />
              </div>
            </div>
          )}

          {/* Destination & Options */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                Carpeta destino en el Vault
              </label>
              <input
                type="text"
                list="omnidoc-vault-folders"
                value={vaultFolder}
                onChange={(e) => setVaultFolder(e.target.value)}
                placeholder="Inbox/OmniDoc"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs font-mono text-white focus:outline-none"
              />
              <datalist id="omnidoc-vault-folders">
                <option value="Inbox/OmniDoc" />
                {folders.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                Título opcional (auto si vacío)
              </label>
              <input
                type="text"
                value={titleOverride}
                onChange={(e) => setTitleOverride(e.target.value)}
                placeholder="Se detecta del documento/URL"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                Idioma subtítulos / Whisper
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-xs text-white focus:outline-none"
              >
                <option value="es">Español (es)</option>
                <option value="en">English (en)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={describeImages}
                onChange={(e) => setDescribeImages(e.target.checked)}
                className="accent-[#00c8ff]"
              />
              Describir y extraer texto (OCR) en imágenes con el modelo multimodal activo
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-cyan-200 cursor-pointer">
              <input
                type="checkbox"
                checked={indexPageIndex}
                onChange={(e) => setIndexPageIndex(e.target.checked)}
                className="accent-[#ff8c1a]"
              />
              Indexar también en Biblioteca PageIndex (RAG sin vectores por árbol jerárquico)
            </label>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-950/60 border border-red-700/60 text-xs text-red-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Markdown Preview */}
          {preview && (
            <div className="rounded-xl border border-emerald-700/50 bg-[#090c12] overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[#1f293d] bg-[#0d131f] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {preview.metadata.title}
                </span>
                <div className="flex items-center gap-2 font-mono text-[10px] text-slate-400">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-950/70 text-cyan-200 uppercase">
                    {preview.metadata.format}
                  </span>
                  {preview.metadata.pageCount !== undefined && (
                    <span>{preview.metadata.pageCount} págs/secciones</span>
                  )}
                  <span>{preview.metadata.wordCount.toLocaleString()} palabras</span>
                  <span>~{preview.metadata.tokenEstimate.toLocaleString()} tokens</span>
                </div>
              </div>
              {preview.metadata.warnings.length > 0 && (
                <div className="px-3.5 py-1.5 bg-amber-950/40 border-b border-amber-700/40 text-[11px] text-amber-200">
                  {preview.metadata.warnings.join(" · ")}
                </div>
              )}
              <pre className="p-3.5 text-[11px] font-mono text-slate-200 whitespace-pre-wrap max-h-64 overflow-y-auto leading-relaxed">
                {preview.markdown.slice(0, 8000)}
                {preview.markdown.length > 8000 ? "\n\n… (vista previa truncada; al guardar se guarda completo)" : ""}
              </pre>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <footer className="px-5 py-3.5 border-t border-[#252e40] bg-[#0b0e15] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl bg-[#161c28] hover:bg-[#1f2738] text-xs text-slate-300 cursor-pointer"
          >
            Cancelar
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void runConvert(false)}
              className="px-3.5 py-2 rounded-xl bg-[#152033] hover:bg-[#1c2b44] border border-cyan-600/60 text-cyan-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              Previsualizar Markdown
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runConvert(true)}
              className="px-4 py-2 rounded-xl bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Convertir y Guardar en Vault
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

