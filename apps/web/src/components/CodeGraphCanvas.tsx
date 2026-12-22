import { useEffect, useMemo, useRef, useState } from "react";
import {
  Code2,
  ExternalLink,
  Loader2,
  LocateFixed,
  Network,
  RefreshCw,
  Search,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  CodeEdgeKind,
  CodeGraphEdge,
  CodeGraphSnapshot,
  CodeSymbolNode,
} from "@glados/shared";

interface SimNode extends CodeSymbolNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
}

const COMMUNITY_PALETTE = [
  "#00c8ff", // Aperture cyan
  "#ff8c1a", // Aperture amber
  "#34d399", // Emerald
  "#a78bfa", // Violet
  "#f472b6", // Pink
  "#fbbf24", // Gold
  "#38bdf8", // Sky
  "#fb7185", // Rose
  "#2dd4bf", // Teal
];

const EDGE_COLORS: Record<CodeEdgeKind, string> = {
  imports: "rgba(0, 200, 255, 0.45)",
  calls: "rgba(255, 140, 26, 0.55)",
  extends: "rgba(167, 139, 250, 0.65)",
  implements: "rgba(192, 132, 252, 0.65)",
  defines: "rgba(100, 116, 139, 0.25)",
  references_table: "rgba(52, 211, 153, 0.65)",
  documents: "rgba(244, 114, 182, 0.55)",
};

function colorForCommunity(community: string): string {
  if (community === "(raíz)") return "#ff8c1a";
  let hash = 0;
  for (let i = 0; i < community.length; i++) {
    hash = (hash * 31 + community.charCodeAt(i)) >>> 0;
  }
  return COMMUNITY_PALETTE[hash % COMMUNITY_PALETTE.length]!;
}

interface CodeGraphCanvasProps {
  graph: CodeGraphSnapshot;
  loading: boolean;
  viewMode: "files" | "symbols";
  onChangeViewMode: (view: "files" | "symbols") => void;
  onRefresh: (force?: boolean) => void;
  onOpenFile: (filePath: string) => void;
  onAskImpact: (target: string) => void;
  onClose: () => void;
}

export function CodeGraphCanvas({
  graph,
  loading,
  viewMode,
  onChangeViewMode,
  onRefresh,
  onOpenFile,
  onAskImpact,
  onClose,
}: CodeGraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [communityFilter, setCommunityFilter] = useState<string>("all");
  const [langFilter, setLangFilter] = useState<string>("all");
  const [edgeFilter, setEdgeFilter] = useState<CodeEdgeKind | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedNode, setSelectedNode] = useState<CodeSymbolNode | null>(null);
  const [hoveredNode, setHoveredNode] = useState<CodeSymbolNode | null>(null);

  const transformRef = useRef({ x: 0, y: 0, scale: 1 });
  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<CodeGraphEdge[]>([]);
  const draggingNodeRef = useRef<SimNode | null>(null);
  const panningRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedNode?.id ?? null;
  }, [selectedNode]);

  const availableLanguages = useMemo(
    () =>
      Object.entries(graph.overview.languages).sort((a, b) => b[1] - a[1]),
    [graph.overview.languages]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    // Cap symbol view to top 260 most-connected nodes so canvas stays silky 60fps
    let nodes = graph.nodes.filter((n) => {
      if (communityFilter !== "all" && n.community !== communityFilter) return false;
      if (langFilter !== "all" && n.language !== langFilter) return false;
      if (q && !n.name.toLowerCase().includes(q) && !n.filePath.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    if (nodes.length > 260) {
      nodes = [...nodes].sort((a, b) => b.degree - a.degree).slice(0, 260);
    }

    const nodeSet = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => {
      if (edgeFilter !== "all" && e.kind !== edgeFilter) return false;
      return nodeSet.has(e.source) && nodeSet.has(e.target);
    });

    return { nodes, edges };
  }, [graph, communityFilter, langFilter, edgeFilter, searchQuery]);

  // Selected node's explained connections
  const selectedConnections = useMemo(() => {
    if (!selectedNode) return { incoming: [] as Array<{ edge: CodeGraphEdge; other: CodeSymbolNode }>, outgoing: [] as Array<{ edge: CodeGraphEdge; other: CodeSymbolNode }> };
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const incoming: Array<{ edge: CodeGraphEdge; other: CodeSymbolNode }> = [];
    const outgoing: Array<{ edge: CodeGraphEdge; other: CodeSymbolNode }> = [];
    for (const edge of graph.edges) {
      if (edge.kind === "defines") continue;
      if (edge.target === selectedNode.id) {
        const other = byId.get(edge.source);
        if (other) incoming.push({ edge, other });
      } else if (edge.source === selectedNode.id) {
        const other = byId.get(edge.target);
        if (other) outgoing.push({ edge, other });
      }
    }
    return { incoming: incoming.slice(0, 14), outgoing: outgoing.slice(0, 14) };
  }, [graph, selectedNode]);

  // Initialize force layout positions whenever filtered graph changes
  useEffect(() => {
    const communities = [...new Set(filtered.nodes.map((n) => n.community))];
    const commAngles = new Map<string, number>();
    communities.forEach((c, idx) => {
      commAngles.set(c, (idx / Math.max(1, communities.length)) * Math.PI * 2);
    });

    const clusterRadius = Math.min(260, 70 + communities.length * 16);
    const simNodes: SimNode[] = filtered.nodes.map((n, idx) => {
      const ang = (commAngles.get(n.community) ?? 0) + ((idx % 13) - 6) * 0.14;
      const dist = clusterRadius + ((idx * 37) % 90) - 45;
      return {
        ...n,
        x: Math.cos(ang) * dist,
        y: Math.sin(ang) * dist,
        vx: 0,
        vy: 0,
        radius: Math.max(
          n.kind === "file" ? 5.5 : 4,
          Math.min(16, (n.kind === "file" ? 5.5 : 4) + Math.sqrt(n.degree) * 1.9)
        ),
        color: colorForCommunity(n.community),
      };
    });

    simNodesRef.current = simNodes;
    simEdgesRef.current = filtered.edges;
    transformRef.current = { x: 0, y: 0, scale: 1 };
  }, [filtered]);

  // Animation + Force Simulation loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;
    let tick = 0;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = container.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const stepAndRender = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const width = canvas.width / dpr;
      const height = canvas.height / dpr;
      const nodes = simNodesRef.current;
      const edges = simEdgesRef.current;
      const nodeMap = new Map(nodes.map((n) => [n.id, n]));

      // Gentle force simulation for the first 180 frames (or while dragging)
      if (tick < 180 || draggingNodeRef.current) {
        const repulsion = nodes.length > 120 ? 520 : 950;
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i]!;
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j]!;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distSq = dx * dx + dy * dy + 25;
            if (distSq > 90_000) continue;
            const force = repulsion / distSq;
            const dist = Math.sqrt(distSq);
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          }
        }

        for (const e of edges) {
          const s = nodeMap.get(e.source);
          const t = nodeMap.get(e.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const ideal = e.kind === "defines" ? 38 : 85;
          const pull = (dist - ideal) * 0.014;
          const fx = (dx / dist) * pull;
          const fy = (dy / dist) * pull;
          s.vx += fx;
          s.vy += fy;
          t.vx -= fx;
          t.vy -= fy;
        }

        for (const n of nodes) {
          if (draggingNodeRef.current?.id === n.id) {
            n.vx = 0;
            n.vy = 0;
            continue;
          }
          n.vx -= n.x * 0.0025;
          n.vy -= n.y * 0.0025;
          n.vx *= 0.84;
          n.vy *= 0.84;
          n.x += n.vx;
          n.y += n.vy;
        }
        tick += 1;
      }

      // Draw
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#080b11";
      ctx.fillRect(0, 0, width, height);

      const { x: tx, y: ty, scale } = transformRef.current;
      ctx.translate(width / 2 + tx, height / 2 + ty);
      ctx.scale(scale, scale);

      const focusId = hoveredIdRef.current ?? selectedIdRef.current;
      const focusNeighbors = new Set<string>();
      if (focusId) {
        focusNeighbors.add(focusId);
        for (const e of edges) {
          if (e.source === focusId) focusNeighbors.add(e.target);
          else if (e.target === focusId) focusNeighbors.add(e.source);
        }
      }

      // Draw edges
      for (const e of edges) {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) continue;
        const isHighlighted = focusId !== null && (e.source === focusId || e.target === focusId);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.strokeStyle = focusId
          ? isHighlighted
            ? EDGE_COLORS[e.kind]
            : "rgba(51, 65, 85, 0.14)"
          : EDGE_COLORS[e.kind];
        ctx.lineWidth = isHighlighted ? 1.8 / scale : 0.9 / scale;
        ctx.stroke();

        // Small directional arrow tip on highlighted or large zoom edges
        if (isHighlighted && e.kind !== "defines") {
          const angle = Math.atan2(t.y - s.y, t.x - s.x);
          const tipX = t.x - Math.cos(angle) * (t.radius + 3);
          const tipY = t.y - Math.sin(angle) * (t.radius + 3);
          const arrowLen = 6 / Math.sqrt(scale);
          ctx.beginPath();
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(
            tipX - arrowLen * Math.cos(angle - Math.PI / 6),
            tipY - arrowLen * Math.sin(angle - Math.PI / 6)
          );
          ctx.lineTo(
            tipX - arrowLen * Math.cos(angle + Math.PI / 6),
            tipY - arrowLen * Math.sin(angle + Math.PI / 6)
          );
          ctx.closePath();
          ctx.fillStyle = EDGE_COLORS[e.kind];
          ctx.fill();
        }
      }

      // Draw nodes
      for (const n of nodes) {
        const dimmed = focusId !== null && !focusNeighbors.has(n.id);
        const isSelected = selectedIdRef.current === n.id;
        const isHovered = hoveredIdRef.current === n.id;

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = dimmed ? "rgba(71, 85, 105, 0.25)" : n.color;
        ctx.fill();

        if (isSelected || isHovered) {
          ctx.lineWidth = 2 / scale;
          ctx.strokeStyle = "#ffffff";
          ctx.stroke();
        }

        const showLabel =
          isSelected ||
          isHovered ||
          (focusId !== null && focusNeighbors.has(n.id)) ||
          scale >= 1.15 ||
          n.degree >= 4 ||
          nodes.length <= 35;

        if (showLabel && !dimmed) {
          ctx.font = `${Math.max(9, Math.min(12, 10.5 / Math.sqrt(scale)))}px ui-monospace, SFMono-Regular, monospace`;
          ctx.fillStyle = isSelected || isHovered ? "#ffffff" : "rgba(226, 232, 240, 0.85)";
          ctx.fillText(n.name, n.x + n.radius + 4, n.y + 3.5);
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(stepAndRender);
    };

    rafId = requestAnimationFrame(stepAndRender);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [filtered]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { wx: 0, wy: 0 };
    const rect = canvas.getBoundingClientRect();
    const { x: tx, y: ty, scale } = transformRef.current;
    return {
      wx: (clientX - rect.left - rect.width / 2 - tx) / scale,
      wy: (clientY - rect.top - rect.height / 2 - ty) / scale,
    };
  };

  const findNodeAt = (clientX: number, clientY: number): SimNode | null => {
    const { wx, wy } = screenToWorld(clientX, clientY);
    for (let i = simNodesRef.current.length - 1; i >= 0; i--) {
      const n = simNodesRef.current[i]!;
      const dx = n.x - wx;
      const dy = n.y - wy;
      const hitR = Math.max(8, n.radius + 3);
      if (dx * dx + dy * dy <= hitR * hitR) return n;
    }
    return null;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = findNodeAt(e.clientX, e.clientY);
    if (hit) {
      draggingNodeRef.current = hit;
      setSelectedNode(hit);
    } else {
      panningRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: transformRef.current.x,
        origY: transformRef.current.y,
      };
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (draggingNodeRef.current) {
      const { wx, wy } = screenToWorld(e.clientX, e.clientY);
      draggingNodeRef.current.x = wx;
      draggingNodeRef.current.y = wy;
      return;
    }
    if (panningRef.current) {
      transformRef.current.x = panningRef.current.origX + (e.clientX - panningRef.current.startX);
      transformRef.current.y = panningRef.current.origY + (e.clientY - panningRef.current.startY);
      return;
    }
    const hit = findNodeAt(e.clientX, e.clientY);
    hoveredIdRef.current = hit?.id ?? null;
    setHoveredNode(hit);
  };

  const handleMouseUp = () => {
    draggingNodeRef.current = null;
    panningRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    transformRef.current.scale = Math.max(
      0.2,
      Math.min(4.5, transformRef.current.scale * factor)
    );
  };

  return (
    <div className="h-full flex flex-col bg-[#080b11] min-h-0">
      {/* Header Toolbar */}
      <div className="px-3.5 py-2.5 border-b border-[#252e40] bg-[#0d1119] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Network className="w-4 h-4 text-[#00c8ff] shrink-0" />
            <span className="text-xs font-semibold text-white truncate">
              Grafo de Código
            </span>
            <span className="text-[10px] font-mono text-slate-400">
              {graph.overview.fileCount} arch · {graph.overview.symbolCount} símb ·{" "}
              {filtered.edges.length} aristas
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <div className="flex items-center p-0.5 rounded-lg bg-[#090b10] border border-[#222b3e] text-[10px]">
              <button
                type="button"
                onClick={() => onChangeViewMode("files")}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === "files"
                    ? "bg-[#1a2335] text-cyan-200 font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Archivos
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode("symbols")}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === "symbols"
                    ? "bg-[#1a2335] text-amber-200 font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Símbolos
              </button>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => onRefresh(true)}
              title="Re-indexar grafo completo desde disco"
              className="p-1.5 rounded-lg bg-[#151c29] hover:bg-[#1e283b] border border-[#252e40] text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Cerrar Grafo de Código"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1a2232] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter Row */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="relative flex-1 min-w-[130px]">
            <Search className="w-3 h-3 text-slate-500 absolute left-2 top-2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar archivo o símbolo…"
              className="w-full pl-6 pr-2 py-1 rounded-md bg-[#090b10] border border-[#252e40] focus:border-[#00c8ff] text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none"
            />
          </div>
          <select
            value={communityFilter}
            onChange={(e) => setCommunityFilter(e.target.value)}
            className="px-2 py-1 rounded-md bg-[#090b10] border border-[#252e40] text-[11px] text-slate-300 focus:outline-none focus:border-[#00c8ff] max-w-40"
          >
            <option value="all">Todos los módulos</option>
            {graph.overview.communities.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} ({c.fileCount})
              </option>
            ))}
          </select>
          <select
            value={langFilter}
            onChange={(e) => setLangFilter(e.target.value)}
            className="px-2 py-1 rounded-md bg-[#090b10] border border-[#252e40] text-[11px] text-slate-300 focus:outline-none focus:border-[#00c8ff]"
          >
            <option value="all">Lenguajes</option>
            {availableLanguages.map(([lang, count]) => (
              <option key={lang} value={lang}>
                {lang} ({count})
              </option>
            ))}
          </select>
          <select
            value={edgeFilter}
            onChange={(e) => setEdgeFilter(e.target.value as CodeEdgeKind | "all")}
            className="px-2 py-1 rounded-md bg-[#090b10] border border-[#252e40] text-[11px] text-slate-300 focus:outline-none focus:border-[#00c8ff]"
          >
            <option value="all">Todas las aristas</option>
            <option value="imports">imports</option>
            <option value="calls">calls</option>
            <option value="extends">extends</option>
            <option value="implements">implements</option>
            <option value="references_table">references_table</option>
            <option value="documents">documents</option>
          </select>
        </div>
      </div>

      {/* Interactive Canvas Area */}
      <div ref={containerRef} className="relative flex-1 min-h-0 overflow-hidden">
        {loading && filtered.nodes.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#00c8ff]" />
            Construyendo grafo AST del repositorio…
          </div>
        ) : filtered.nodes.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500 p-6 text-center">
            No se encontraron nodos de código con estos filtros.
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onWheel={handleWheel}
            className="block w-full h-full cursor-grab active:cursor-grabbing"
          />
        )}

        {/* Zoom Controls */}
        <div className="absolute right-3 top-3 flex flex-col gap-1">
          <button
            type="button"
            onClick={() => {
              transformRef.current.scale = Math.min(4.5, transformRef.current.scale * 1.25);
            }}
            title="Acercar"
            className="p-1.5 rounded-lg bg-[#111622]/90 hover:bg-[#1a2234] border border-[#273248] text-slate-300 hover:text-white cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              transformRef.current.scale = Math.max(0.2, transformRef.current.scale * 0.8);
            }}
            title="Alejar"
            className="p-1.5 rounded-lg bg-[#111622]/90 hover:bg-[#1a2234] border border-[#273248] text-slate-300 hover:text-white cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              transformRef.current = { x: 0, y: 0, scale: 1 };
            }}
            title="Centrar grafo"
            className="p-1.5 rounded-lg bg-[#111622]/90 hover:bg-[#1a2234] border border-[#273248] text-slate-300 hover:text-white cursor-pointer"
          >
            <LocateFixed className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Hover Pill */}
        {hoveredNode && !selectedNode && (
          <div className="absolute left-3 bottom-3 max-w-sm px-3 py-1.5 rounded-lg bg-[#111622]/95 border border-[#2a3650] text-[11px] pointer-events-none">
            <div className="font-mono text-white font-semibold truncate">
              {hoveredNode.name}{" "}
              <span className="text-cyan-300 font-normal">({hoveredNode.kind})</span>
            </div>
            <div className="font-mono text-[10px] text-slate-400 truncate">
              {hoveredNode.filePath}:{hoveredNode.line} · in:{hoveredNode.inDegree} out:
              {hoveredNode.outDegree}
            </div>
          </div>
        )}
      </div>

      {/* Selected Node Inspector */}
      {selectedNode && (
        <div className="border-t border-[#252e40] bg-[#0d111a] p-3 space-y-2.5 max-h-60 overflow-y-auto shrink-0 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Code2 className="w-3.5 h-3.5 text-[#ff8c1a] shrink-0" />
                <span className="font-mono font-semibold text-white truncate">
                  {selectedNode.name}
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#182132] border border-[#28354e] text-cyan-200 font-mono">
                  {selectedNode.kind}
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  in:{selectedNode.inDegree} · out:{selectedNode.outDegree}
                </span>
              </div>
              <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                {selectedNode.filePath}:{selectedNode.line} · módulo {selectedNode.community}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onOpenFile(selectedNode.filePath)}
                className="px-2 py-1 rounded-md bg-[#ff8c1a] hover:bg-[#ff9c38] text-[#0b0d11] text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
                Abrir editor
              </button>
              <button
                type="button"
                onClick={() => onAskImpact(selectedNode.kind === "file" ? selectedNode.filePath : selectedNode.name)}
                className="px-2 py-1 rounded-md bg-[#162235] hover:bg-[#1f2f48] border border-cyan-700/50 text-cyan-200 text-[10px] flex items-center gap-1 cursor-pointer"
                title="Analizar blast radius e impacto con GLaDOS"
              >
                <Sparkles className="w-3 h-3" />
                Impacto
              </button>
              <button
                type="button"
                onClick={() => setSelectedNode(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {(selectedConnections.incoming.length > 0 || selectedConnections.outgoing.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-amber-300/90">
                  Dependientes ({selectedConnections.incoming.length})
                </div>
                {selectedConnections.incoming.length === 0 ? (
                  <div className="text-slate-500 italic text-[10px]">Ninguno</div>
                ) : (
                  selectedConnections.incoming.map(({ edge, other }, i) => (
                    <button
                      key={`in-${i}`}
                      type="button"
                      onClick={() => onOpenFile(other.filePath)}
                      className="w-full text-left px-2 py-1 rounded bg-[#121824] hover:bg-[#1a2335] border border-[#1f293c] cursor-pointer"
                    >
                      <div className="font-mono text-cyan-200 truncate">{other.filePath}</div>
                      <div className="text-[10px] text-slate-400 truncate">{edge.explanation}</div>
                    </button>
                  ))
                )}
              </div>

              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-cyan-300/90">
                  Depende de ({selectedConnections.outgoing.length})
                </div>
                {selectedConnections.outgoing.length === 0 ? (
                  <div className="text-slate-500 italic text-[10px]">Ninguno</div>
                ) : (
                  selectedConnections.outgoing.map(({ edge, other }, i) => (
                    <button
                      key={`out-${i}`}
                      type="button"
                      onClick={() => onOpenFile(other.filePath)}
                      className="w-full text-left px-2 py-1 rounded bg-[#121824] hover:bg-[#1a2335] border border-[#1f293c] cursor-pointer"
                    >
                      <div className="font-mono text-slate-200 truncate">{other.filePath}</div>
                      <div className="text-[10px] text-slate-400 truncate">{edge.explanation}</div>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

