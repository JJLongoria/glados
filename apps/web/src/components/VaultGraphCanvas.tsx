import { useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed, Sparkles, Tag, ZoomIn, ZoomOut } from "lucide-react";
import type { VaultGraph, VaultGraphNode } from "@glados/shared";

interface SimNode extends VaultGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
}

const DOMAIN_PALETTE = [
  "#ff8c1a", // Aperture amber
  "#00c8ff", // Aperture cyan
  "#34d399", // Emerald
  "#a78bfa", // Violet
  "#f472b6", // Pink
  "#fbbf24", // Gold
  "#38bdf8", // Sky
  "#fb7185", // Rose
];

function colorForFolder(topFolder: string): string {
  if (topFolder === "(Sin crear)") return "#64748b";
  if (topFolder === "(Raíz)") return "#ff8c1a";
  let hash = 0;
  for (let i = 0; i < topFolder.length; i++) {
    hash = (hash * 31 + topFolder.charCodeAt(i)) >>> 0;
  }
  return DOMAIN_PALETTE[hash % DOMAIN_PALETTE.length]!;
}

interface VaultGraphCanvasProps {
  graph: VaultGraph;
  activeNotePath: string | null;
  includeTagEdges: boolean;
  includePhantoms: boolean;
  onToggleTagEdges: () => void;
  onTogglePhantoms: () => void;
  onSelectNode: (node: VaultGraphNode) => void;
}

export function VaultGraphCanvas({
  graph,
  activeNotePath,
  includeTagEdges,
  includePhantoms,
  onToggleTagEdges,
  onTogglePhantoms,
  onSelectNode,
}: VaultGraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [hoveredInfo, setHoveredInfo] = useState<VaultGraphNode | null>(null);

  const topFolders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of graph.nodes) {
      counts.set(n.topFolder, (counts.get(n.topFolder) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [graph.nodes]);

  const filteredGraph = useMemo(() => {
    if (!folderFilter) return graph;
    const keepIds = new Set(
      graph.nodes.filter((n) => n.topFolder === folderFilter).map((n) => n.id)
    );
    // Keep 1-hop neighbors too so connections aren't silently severed
    for (const e of graph.edges) {
      if (keepIds.has(e.source)) keepIds.add(e.target);
      else if (keepIds.has(e.target)) keepIds.add(e.source);
    }
    return {
      nodes: graph.nodes.filter((n) => keepIds.has(n.id)),
      edges: graph.edges.filter((e) => keepIds.has(e.source) && keepIds.has(e.target)),
      folders: graph.folders,
    };
  }, [graph, folderFilter]);

  const cameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  const simNodesRef = useRef<SimNode[]>([]);
  const hoveredIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const isPanningRef = useRef(false);
  const dragMovedRef = useRef(false);
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const energyRef = useRef(1);

  const resetCamera = () => {
    cameraRef.current = { x: 0, y: 0, zoom: 1 };
  };

  const zoomBy = (factor: number) => {
    const next = Math.max(0.35, Math.min(3.2, cameraRef.current.zoom * factor));
    cameraRef.current.zoom = next;
  };

  // Initialize or update simulation nodes preserving existing positions when possible
  useEffect(() => {
    const prevById = new Map(simNodesRef.current.map((n) => [n.id, n]));
    const count = Math.max(1, filteredGraph.nodes.length);
    const spread = Math.min(260, 75 + count * 12);

    // Group angles by topFolder so related folders cluster naturally at startup
    const folderOrder = [...new Set(filteredGraph.nodes.map((n) => n.topFolder))];

    simNodesRef.current = filteredGraph.nodes.map((node, idx) => {
      const prev = prevById.get(node.id);
      const folderIdx = Math.max(0, folderOrder.indexOf(node.topFolder));
      const baseAngle = (folderIdx / Math.max(1, folderOrder.length)) * Math.PI * 2;
      const jitterAngle = baseAngle + ((idx % 7) - 3) * 0.28 + (idx * 0.13);
      const dist = node.topFolder === "(Raíz)" ? 45 + (idx % 3) * 28 : spread * (0.55 + ((idx * 37) % 100) / 180);

      return {
        ...node,
        x: prev ? prev.x : Math.cos(jitterAngle) * dist,
        y: prev ? prev.y : Math.sin(jitterAngle) * dist,
        vx: prev ? prev.vx * 0.3 : 0,
        vy: prev ? prev.vy * 0.3 : 0,
        radius: node.phantom ? 6 : Math.min(18, 7 + Math.sqrt(node.degree + 1) * 2.7),
        color: colorForFolder(node.topFolder),
      };
    });
    energyRef.current = 1;
  }, [filteredGraph]);

  // Animation & force-directed physics loop
  useEffect(() => {
    let rafId = 0;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const screenToWorld = (sx: number, sy: number) => {
      const rect = canvas.getBoundingClientRect();
      const cam = cameraRef.current;
      return {
        x: (sx - rect.width / 2 - cam.x) / cam.zoom,
        y: (sy - rect.height / 2 - cam.y) / cam.zoom,
      };
    };

    const findNodeAt = (sx: number, sy: number): SimNode | null => {
      const w = screenToWorld(sx, sy);
      const nodes = simNodesRef.current;
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]!;
        const dx = w.x - n.x;
        const dy = w.y - n.y;
        const hitR = n.radius + 6 / cameraRef.current.zoom;
        if (dx * dx + dy * dy <= hitR * hitR) return n;
      }
      return null;
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      dragMovedRef.current = false;

      const hit = findNodeAt(sx, sy);
      if (hit) {
        dragNodeRef.current = hit;
        energyRef.current = Math.max(energyRef.current, 0.5);
      } else {
        isPanningRef.current = true;
      }
      canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const dx = e.clientX - lastPointerRef.current.x;
      const dy = e.clientY - lastPointerRef.current.y;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };

      if (Math.hypot(dx, dy) > 2) {
        dragMovedRef.current = true;
      }

      if (dragNodeRef.current) {
        const w = screenToWorld(sx, sy);
        dragNodeRef.current.x = w.x;
        dragNodeRef.current.y = w.y;
        dragNodeRef.current.vx = 0;
        dragNodeRef.current.vy = 0;
        energyRef.current = Math.max(energyRef.current, 0.35);
        return;
      }

      if (isPanningRef.current) {
        cameraRef.current.x += dx;
        cameraRef.current.y += dy;
        return;
      }

      const hit = findNodeAt(sx, sy);
      const nextId = hit?.id ?? null;
      if (nextId !== hoveredIdRef.current) {
        hoveredIdRef.current = nextId;
        setHoveredInfo(hit);
        canvas.style.cursor = hit ? "pointer" : "grab";
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const clickedNode = dragNodeRef.current;
      dragNodeRef.current = null;
      isPanningRef.current = false;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (clickedNode && !dragMovedRef.current) {
        onSelectNode(clickedNode);
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomBy(factor);
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    const tick = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = container.clientWidth || 600;
      const height = container.clientHeight || 420;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      const nodes = simNodesRef.current;
      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const edges = filteredGraph.edges;

      // Physics step (smooth settling)
      if (energyRef.current > 0.008 && nodes.length > 0) {
        const repulsion = 2800;
        const linkDist = 110;
        const centerPull = 0.012;

        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i]!;
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j]!;
            let dx = a.x - b.x;
            let dy = a.y - b.y;
            let distSq = dx * dx + dy * dy;
            if (distSq < 1) {
              dx = (Math.random() - 0.5) * 2;
              dy = (Math.random() - 0.5) * 2;
              distSq = 4;
            }
            const dist = Math.sqrt(distSq);
            const force = repulsion / distSq;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx += fx;
            a.vy += fy;
            b.vx -= fx;
            b.vy -= fy;
          }
        }

        for (const edge of edges) {
          const s = nodeById.get(edge.source);
          const t = nodeById.get(edge.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          const targetLen = edge.kind === "tag" ? linkDist * 1.45 : linkDist;
          const strength = edge.kind === "tag" ? 0.012 : 0.045;
          const diff = (dist - targetLen) * strength;
          const fx = (dx / dist) * diff;
          const fy = (dy / dist) * diff;
          s.vx += fx;
          s.vy += fy;
          t.vx -= fx;
          t.vy -= fy;
        }

        for (const n of nodes) {
          if (dragNodeRef.current === n) continue;
          n.vx += -n.x * centerPull;
          n.vy += -n.y * centerPull;
          n.vx *= 0.84;
          n.vy *= 0.84;
          const maxSpeed = 14;
          const speed = Math.hypot(n.vx, n.vy);
          if (speed > maxSpeed) {
            n.vx = (n.vx / speed) * maxSpeed;
            n.vy = (n.vy / speed) * maxSpeed;
          }
          n.x += n.vx;
          n.y += n.vy;
        }

        energyRef.current *= 0.992;
      }

      // Render
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, width, height);

        // Subtle Aperture neural background
        ctx.fillStyle = "#080a0f";
        ctx.fillRect(0, 0, width, height);

        const cam = cameraRef.current;
        ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
        ctx.scale(cam.zoom, cam.zoom);

        const focusId = hoveredIdRef.current ?? activeNotePath;
        const connectedToFocus = new Set<string>();
        if (focusId) {
          connectedToFocus.add(focusId);
          for (const e of edges) {
            if (e.source === focusId) connectedToFocus.add(e.target);
            if (e.target === focusId) connectedToFocus.add(e.source);
          }
        }

        // Draw edges (neural pathways)
        for (const edge of edges) {
          const s = nodeById.get(edge.source);
          const t = nodeById.get(edge.target);
          if (!s || !t) continue;

          const isHighlighted =
            focusId !== null && (edge.source === focusId || edge.target === focusId);
          const dimmed = focusId !== null && !isHighlighted;

          ctx.save();
          ctx.beginPath();
          if (edge.kind === "tag") {
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = isHighlighted
              ? "rgba(0, 200, 255, 0.72)"
              : dimmed
                ? "rgba(56, 189, 248, 0.08)"
                : "rgba(0, 200, 255, 0.22)";
            ctx.lineWidth = isHighlighted ? 1.4 : 0.9;
          } else {
            ctx.strokeStyle = isHighlighted
              ? "rgba(255, 140, 26, 0.9)"
              : dimmed
                ? "rgba(148, 163, 184, 0.1)"
                : "rgba(148, 163, 184, 0.35)";
            ctx.lineWidth = isHighlighted ? 2.1 : 1.15;
          }

          ctx.moveTo(s.x, s.y);
          ctx.lineTo(t.x, t.y);
          ctx.stroke();

          // Directed arrow for wikilinks
          if (edge.kind === "wikilink" && !dimmed) {
            const angle = Math.atan2(t.y - s.y, t.x - s.x);
            const tipX = t.x - Math.cos(angle) * (t.radius + 4);
            const tipY = t.y - Math.sin(angle) * (t.radius + 4);
            const headLen = isHighlighted ? 7 : 5;
            ctx.beginPath();
            ctx.fillStyle = isHighlighted ? "#ff8c1a" : "rgba(148, 163, 184, 0.5)";
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(
              tipX - headLen * Math.cos(angle - Math.PI / 6),
              tipY - headLen * Math.sin(angle - Math.PI / 6)
            );
            ctx.lineTo(
              tipX - headLen * Math.cos(angle + Math.PI / 6),
              tipY - headLen * Math.sin(angle + Math.PI / 6)
            );
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }

        // Draw nodes
        for (const n of nodes) {
          const isFocus = n.id === focusId;
          const isActive = n.id === activeNotePath;
          const isRelated = focusId !== null && connectedToFocus.has(n.id);
          const alpha = focusId !== null && !isRelated ? 0.22 : 1;

          ctx.save();
          ctx.globalAlpha = alpha;

          if (isFocus || isActive) {
            ctx.shadowColor = n.color;
            ctx.shadowBlur = 16;
          }

          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
          if (n.phantom) {
            ctx.fillStyle = "#0f172a";
            ctx.fill();
            ctx.setLineDash([3, 2]);
            ctx.strokeStyle = "#94a3b8";
            ctx.lineWidth = 1.4;
            ctx.stroke();
          } else {
            ctx.fillStyle = n.color;
            ctx.fill();
            ctx.strokeStyle = isActive || isFocus ? "#ffffff" : "#0b0d11";
            ctx.lineWidth = isActive || isFocus ? 2 : 1.2;
            ctx.stroke();
          }

          // Label
          ctx.shadowBlur = 0;
          if (cam.zoom >= 0.65 || isFocus || isActive || n.degree >= 2) {
            ctx.font = `${isFocus || isActive ? "600 11.5px" : "500 10px"} ui-sans-serif, system-ui, sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.fillStyle = isFocus || isActive ? "#ffffff" : n.phantom ? "#94a3b8" : "#cbd5e1";
            const label = n.title.length > 26 ? `${n.title.slice(0, 25)}…` : n.title;
            ctx.fillText(label, n.x, n.y + n.radius + 4);
          }

          ctx.restore();
        }

        ctx.restore();
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [activeNotePath, filteredGraph, onSelectNode]);

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden bg-[#080a0f]">
      <canvas ref={canvasRef} className="w-full h-full block" />

      {/* Top-left Legend & Folder Filter */}
      <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5 max-w-[70%] pointer-events-auto">
        <button
          type="button"
          onClick={() => setFolderFilter(null)}
          className={`text-[10px] px-2 py-1 rounded-full border cursor-pointer ${
            folderFilter === null
              ? "bg-[#1a2232] border-[#ff8c1a] text-white"
              : "bg-[#0d1118]/90 border-[#252e40] text-slate-400 hover:text-white"
          }`}
        >
          Todo ({graph.nodes.length})
        </button>
        {topFolders.map(([folder, count]) => (
          <button
            key={folder}
            type="button"
            onClick={() => setFolderFilter((prev) => (prev === folder ? null : folder))}
            className={`text-[10px] px-2 py-1 rounded-full border flex items-center gap-1.5 cursor-pointer ${
              folderFilter === folder
                ? "bg-[#1a2232] border-[#00c8ff] text-white"
                : "bg-[#0d1118]/90 border-[#252e40] text-slate-300 hover:border-slate-500"
            }`}
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: colorForFolder(folder) }}
            />
            <span>{folder}</span>
            <span className="text-slate-500">{count}</span>
          </button>
        ))}
      </div>

      {/* Top-right Controls */}
      <div className="absolute top-3 right-3 flex items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleTagEdges}
          className={`text-[10px] px-2 py-1.5 rounded-lg border flex items-center gap-1 cursor-pointer ${
            includeTagEdges
              ? "bg-cyan-950/70 border-[#00c8ff] text-cyan-200"
              : "bg-[#0d1118]/90 border-[#252e40] text-slate-400 hover:text-slate-200"
          }`}
          title="Mostrar conexiones semánticas por #tags compartidos"
        >
          <Tag className="w-3 h-3" />
          Tags
        </button>
        <button
          type="button"
          onClick={onTogglePhantoms}
          className={`text-[10px] px-2 py-1.5 rounded-lg border flex items-center gap-1 cursor-pointer ${
            includePhantoms
              ? "bg-amber-950/60 border-[#ff8c1a]/70 text-amber-200"
              : "bg-[#0d1118]/90 border-[#252e40] text-slate-400 hover:text-slate-200"
          }`}
          title="Mostrar enlaces [[wikilinks]] a notas todavía sin crear"
        >
          <Sparkles className="w-3 h-3" />
          Sin crear
        </button>
        <button
          type="button"
          onClick={() => zoomBy(1.2)}
          className="p-1.5 rounded-lg bg-[#0d1118]/90 border border-[#252e40] hover:border-slate-500 text-slate-300 cursor-pointer"
          title="Acercar"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomBy(0.82)}
          className="p-1.5 rounded-lg bg-[#0d1118]/90 border border-[#252e40] hover:border-slate-500 text-slate-300 cursor-pointer"
          title="Alejar"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={resetCamera}
          className="p-1.5 rounded-lg bg-[#0d1118]/90 border border-[#252e40] hover:border-slate-500 text-slate-300 cursor-pointer"
          title="Centrar cerebro"
        >
          <LocateFixed className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Bottom Hover Inspector / Stats */}
      <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none">
        <div className="px-3 py-1.5 rounded-xl bg-[#0d1118]/90 border border-[#252e40] text-[11px] text-slate-300">
          {hoveredInfo ? (
            <span className="flex items-center gap-2">
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: colorForFolder(hoveredInfo.topFolder) }}
              />
              <strong className="text-white">{hoveredInfo.title}</strong>
              <span className="font-mono text-[10px] text-slate-400">{hoveredInfo.path}</span>
              <span className="text-cyan-300">
                {hoveredInfo.degree} conexión{hoveredInfo.degree === 1 ? "" : "es"}
              </span>
              {hoveredInfo.phantom && (
                <span className="text-amber-300">(clic para crear nota)</span>
              )}
            </span>
          ) : (
            <span className="text-slate-400">
              Arrastra nodos · Rueda para zoom · Clic en un nodo para abrir su nota
            </span>
          )}
        </div>

        <div className="px-2.5 py-1.5 rounded-xl bg-[#0d1118]/90 border border-[#252e40] text-[10px] font-mono text-slate-400">
          {filteredGraph.nodes.length} nodos · {filteredGraph.edges.length} sinapsis
        </div>
      </div>
    </div>
  );
}

