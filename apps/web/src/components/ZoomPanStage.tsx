import { useEffect, useMemo, useRef, useState } from "react";
import mermaid from "mermaid";
import { Loader2, Move, Scan, ZoomIn, ZoomOut } from "lucide-react";

let mermaidInitialized = false;
function ensureMermaidInit() {
  if (mermaidInitialized) return;
  mermaid.initialize({
    startOnLoad: false,
    theme: "dark",
    securityLevel: "strict",
    themeVariables: {
      primaryColor: "#182234",
      primaryTextColor: "#e2e8f0",
      primaryBorderColor: "#00c8ff",
      lineColor: "#ff8c1a",
      secondaryColor: "#141a26",
      tertiaryColor: "#0e121a",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
  });
  mermaidInitialized = true;
}

export function ZoomPanStage({
  svgHtml,
  compact = false,
}: {
  svgHtml: string;
  compact?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  // Strip Mermaid's restrictive inline max-width so SVG scales cleanly at 100%..450%
  const normalizedSvg = useMemo(
    () =>
      svgHtml.replace(
        /(<svg\b[^>]*?style="[^"]*?)max-width\s*:\s*[^;"]+;?/i,
        "$1"
      ),
    [svgHtml]
  );

  const fitToViewport = () => {
    const vp = viewportRef.current;
    const content = contentRef.current;
    if (!vp || !content) return;
    const svgEl = content.querySelector("svg");
    if (!svgEl) return;

    const vb = svgEl.viewBox?.baseVal;
    const natW =
      vb && vb.width > 0 ? vb.width : svgEl.getBoundingClientRect().width / Math.max(scale, 0.1);
    const natH =
      vb && vb.height > 0 ? vb.height : svgEl.getBoundingClientRect().height / Math.max(scale, 0.1);
    if (!natW || !natH) return;

    const pad = compact ? 24 : 36;
    const fitScale = Math.min(
      (vp.clientWidth - pad) / natW,
      (vp.clientHeight - pad) / natH,
      1.35
    );
    const nextScale = Math.max(0.25, Math.min(4.5, Number(fitScale.toFixed(2))));
    setScale(nextScale);
    setOffset({ x: 0, y: 0 });
  };

  useEffect(() => {
    const t = setTimeout(fitToViewport, 35);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedSvg, compact]);

  const zoomBy = (factor: number) => {
    setScale((prev) => Math.max(0.25, Math.min(4.5, Number((prev * factor).toFixed(2)))));
  };

  const reset1to1 = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  return (
    <div
      ref={viewportRef}
      onWheel={(e) => {
        // In compact inline markdown mode, require Ctrl+wheel (or use +/- buttons) so page scroll stays smooth
        if (compact && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        zoomBy(factor);
      }}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        setDragging(true);
        dragOriginRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
      }}
      onMouseMove={(e) => {
        if (!dragging || !dragOriginRef.current) return;
        const dx = e.clientX - dragOriginRef.current.x;
        const dy = e.clientY - dragOriginRef.current.y;
        setOffset({
          x: dragOriginRef.current.ox + dx,
          y: dragOriginRef.current.oy + dy,
        });
      }}
      onMouseUp={() => {
        setDragging(false);
        dragOriginRef.current = null;
      }}
      onMouseLeave={() => {
        setDragging(false);
        dragOriginRef.current = null;
      }}
      onDoubleClick={fitToViewport}
      className={`relative h-full w-full overflow-hidden bg-[#0a0d14] select-none flex items-center justify-center ${
        dragging ? "cursor-grabbing" : "cursor-grab"
      }`}
      style={{
        backgroundImage: "radial-gradient(rgba(148,163,184,0.12) 1px, transparent 1px)",
        backgroundSize: "20px 20px",
      }}
    >
      <div
        ref={contentRef}
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          transformOrigin: "center center",
        }}
        className="transition-transform duration-75 ease-out [&_svg]:max-w-none [&_svg]:h-auto"
        dangerouslySetInnerHTML={{ __html: normalizedSvg }}
      />

      {/* Floating Pan/Zoom HUD Controls */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="absolute bottom-2.5 right-2.5 z-20 flex items-center gap-1 px-2 py-1 rounded-xl bg-[#111724]/95 border border-[#2a3650] shadow-xl backdrop-blur-md text-[11px] text-slate-200"
      >
        <span className="hidden sm:flex items-center gap-1 pr-1.5 mr-1 border-r border-[#253047] text-[10px] text-slate-400">
          <Move className="w-3 h-3 text-[#00c8ff]" />
          {compact ? "Arrastra · Ctrl+Rueda" : "Arrastra · Rueda"}
        </span>
        <button
          type="button"
          onClick={() => zoomBy(0.8)}
          className="p-1 rounded-md hover:bg-[#1e2940] text-slate-300 hover:text-white cursor-pointer"
          title="Alejar (-)"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={reset1to1}
          className="px-1.5 py-0.5 rounded-md hover:bg-[#1e2940] font-mono text-[11px] text-cyan-200 cursor-pointer min-w-11 text-center"
          title="Restablecer al 100% (tamaño real)"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={() => zoomBy(1.25)}
          className="p-1 rounded-md hover:bg-[#1e2940] text-slate-300 hover:text-white cursor-pointer"
          title="Acercar (+)"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={fitToViewport}
          className="px-1.5 py-0.5 ml-0.5 rounded-md bg-[#182236] hover:bg-[#23314d] border border-cyan-800/50 text-[10px] text-cyan-200 flex items-center gap-1 cursor-pointer"
          title="Ajustar diagrama a la vista (doble clic)"
        >
          <Scan className="w-3 h-3" />
          Ajustar
        </button>
      </div>
    </div>
  );
}

export function MermaidDiagram({
  code,
  compact = false,
}: {
  code: string;
  compact?: boolean;
}) {
  const [svg, setSvg] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);
  const renderCounterRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    ensureMermaidInit();
    renderCounterRef.current += 1;
    const id = `glados-mmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${renderCounterRef.current}`;
    setErr(null);

    void mermaid
      .render(id, code)
      .then(({ svg: rendered }) => {
        if (!cancelled) setSvg(rendered);
      })
      .catch((e) => {
        if (!cancelled) {
          setSvg("");
          setErr(e instanceof Error ? e.message : String(e));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code]);

  if (err) {
    return (
      <div className="p-3 space-y-2">
        <div className="p-2.5 rounded-lg bg-red-950/50 border border-red-700/60 text-xs text-red-200">
          <strong>Error renderizando Mermaid:</strong> {err}
        </div>
        <pre className="p-3 rounded-lg bg-[#090b10] border border-[#252e40] text-xs font-mono text-slate-300 overflow-auto">
          {code}
        </pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="h-full min-h-24 flex items-center justify-center text-xs text-slate-400">
        <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" />
        Renderizando diagrama Mermaid…
      </div>
    );
  }

  return <ZoomPanStage svgHtml={svg} compact={compact} />;
}

