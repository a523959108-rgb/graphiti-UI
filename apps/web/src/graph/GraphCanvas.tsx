import { useEffect, useRef } from "react";
import type { GraphLink, GraphNode } from "@graphiti-ui/domain";
import type { SubgraphLineStyle } from "../temporal";
import { colorFor } from "./colors";

export interface CanvasLink extends GraphLink {
  lineStyle: SubgraphLineStyle;
}

export type FocusTarget = { kind: "node" | "link"; id: string };

interface ViewNode extends GraphNode {
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  highlighted?: boolean;
  secondaryHighlighted?: boolean;
}

interface ViewLink extends Omit<CanvasLink, "source" | "target"> {
  source: string | ViewNode;
  target: string | ViewNode;
  selected?: boolean;
}

interface GraphApi {
  graphData(data?: { nodes: ViewNode[]; links: ViewLink[] }): { nodes: ViewNode[]; links: ViewLink[] };
  width(value: number): void;
  height(value: number): void;
  centerAt?(x: number, y: number, durationMs?: number): void;
  zoom?(): number;
  zoom?(scale: number, durationMs?: number): void;
  zoomToFit?(durationMs?: number, padding?: number): void;
  cameraPosition?(): { x: number; y: number; z: number };
  cameraPosition?(
    position: { x: number; y: number; z: number },
    lookAt?: { x: number; y: number; z: number },
    durationMs?: number,
  ): void;
  _destructor(): void;
}

export function GraphCanvas({
  nodes,
  links,
  mode,
  selectedNodeId,
  selectedLinkId,
  highlightedNodeIds,
  onSelect,
  focusRef,
}: {
  nodes: GraphNode[];
  links: CanvasLink[];
  mode: "2d" | "3d";
  selectedNodeId: string | null;
  selectedLinkId: string | null;
  highlightedNodeIds?: Set<string>;
  onSelect: (selection: { kind: "node" | "link"; id: string } | null) => void;
  focusRef: { current: (target: FocusTarget) => void };
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<GraphApi | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const dataRef = useRef({ nodes, links, selectedNodeId, selectedLinkId, highlightedNodeIds });
  dataRef.current = { nodes, links, selectedNodeId, selectedLinkId, highlightedNodeIds };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let api: GraphApi | null = null;
    let observer: ResizeObserver | null = null;

    void (async () => {
      const rect = host.getBoundingClientRect();
      const width = Math.max(320, host.clientWidth || rect.width);
      const height = Math.max(480, host.clientHeight || rect.height);
      if (mode === "2d") {
        const { default: ForceGraph } = await import("force-graph");
        if (disposed) return;
        const graph = new ForceGraph(host)
          .width(width)
          .height(height)
          .backgroundColor("#f6f1e7")
          .nodeId("id")
          .nodeRelSize(5)
          .nodeLabel((node) => String((node as ViewNode).name))
          .nodeCanvasObject((rawNode, ctx, globalScale) => {
            const node = rawNode as ViewNode;
            if (node.x == null || node.y == null) return;
            const isSelected = Boolean(node.highlighted);
            const isSecondary = Boolean(node.secondaryHighlighted);
            const radius = isSelected ? 7.5 : isSecondary ? 6.2 : 5.2;
            const fill = isSelected ? "#1e6b43" : colorFor(node.labels);

            if (isSelected || isSecondary) {
              ctx.beginPath();
              ctx.arc(node.x, node.y, radius + 4.5 / Math.max(1, globalScale * 0.6), 0, 2 * Math.PI);
              ctx.fillStyle = isSelected ? "rgba(30, 107, 67, 0.22)" : "rgba(196, 98, 45, 0.2)";
              ctx.fill();
            }

            ctx.beginPath();
            ctx.arc(node.x, node.y, radius, 0, 2 * Math.PI);
            ctx.fillStyle = fill;
            ctx.fill();
            ctx.lineWidth = (isSelected ? 2.2 : 1.4) / Math.max(0.7, globalScale * 0.7);
            ctx.strokeStyle = isSelected ? "#fbf8f2" : "#fdfaf4";
            ctx.stroke();

            if (globalScale >= 0.75 || isSelected || isSecondary) {
              const label = node.name.length > 16 ? `${node.name.slice(0, 15)}…` : node.name;
              const fontSize = Math.max(10, Math.min(13, 12 / Math.max(0.85, globalScale * 0.75)));
              ctx.font = `${isSelected ? 600 : 500} ${fontSize}px "PingFang SC", "Noto Sans SC", sans-serif`;
              const textWidth = ctx.measureText(label).width;
              const padX = 5;
              const padY = 2.5;
              const boxW = textWidth + padX * 2;
              const boxH = fontSize + padY * 2;
              const boxX = node.x - boxW / 2;
              const boxY = node.y + radius + 4;

              ctx.fillStyle = isSelected ? "rgba(30, 107, 67, 0.92)" : "rgba(251, 248, 242, 0.9)";
              ctx.strokeStyle = isSelected ? "#1e6b43" : "rgba(209, 198, 180, 0.9)";
              ctx.lineWidth = 0.8;
              roundRect(ctx, boxX, boxY, boxW, boxH, 4);
              ctx.fill();
              ctx.stroke();

              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillStyle = isSelected ? "#ffffff" : "#221d18";
              ctx.fillText(label, node.x, boxY + boxH / 2);
            }
          })
          .nodePointerAreaPaint((rawNode, color, ctx) => {
            const node = rawNode as ViewNode;
            if (node.x == null || node.y == null) return;
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(node.x, node.y, 10, 0, 2 * Math.PI);
            ctx.fill();
          })
          .linkLabel((rawLink) => {
            const link = rawLink as ViewLink;
            return `${link.name} · ${link.fact}`;
          })
          .linkColor((rawLink) => {
            const link = rawLink as ViewLink;
            return link.selected ? "#c4622d" : linkColor(link.lineStyle);
          })
          .linkWidth((rawLink) => {
            const link = rawLink as ViewLink;
            if (link.selected) return 3;
            return link.lineStyle === "active" ? 1.85 : 1.35;
          })
          .linkLineDash((rawLink) => lineDash((rawLink as ViewLink).lineStyle))
          .linkDirectionalArrowLength(5)
          .linkDirectionalArrowRelPos(1)
          .onNodeClick((node) => onSelectRef.current({ kind: "node", id: String((node as ViewNode).id) }))
          .onLinkClick((link) => onSelectRef.current({ kind: "link", id: String((link as ViewLink).id) }))
          .onBackgroundClick(() => onSelectRef.current(null));
        api = graph as unknown as GraphApi;
      } else {
        const [{ default: ForceGraph3D }, THREE] = await Promise.all([import("3d-force-graph"), import("three")]);
        if (disposed) return;
        const materials = {
          active: new THREE.LineBasicMaterial({ color: "#2e5c42" }),
          pending: new THREE.LineBasicMaterial({ color: "#7d9984", transparent: true, opacity: 0.72 }),
          superseded: new THREE.LineDashedMaterial({ color: "#9a6b1f", dashSize: 3, gapSize: 1.5 }),
          retracted: new THREE.LineDashedMaterial({ color: "#9e3f35", dashSize: 0.45, gapSize: 1.2 }),
          selected: new THREE.LineBasicMaterial({ color: "#c4622d" }),
        };
        const graph = new ForceGraph3D(host)
          .width(width)
          .height(height)
          .backgroundColor("#f4efe6")
          .showNavInfo(false)
          .nodeId("id")
          .nodeRelSize(5)
          .nodeLabel((node) => String((node as ViewNode).name))
          .nodeColor((node) => {
            const view = node as ViewNode;
            if (view.highlighted) return "#1e6b43";
            if (view.secondaryHighlighted) return "#c4622d";
            return colorFor(view.labels);
          })
          .nodeVal((node) => ((node as ViewNode).highlighted ? 3 : (node as ViewNode).secondaryHighlighted ? 2 : 1))
          .linkThreeObject((rawLink) => {
            const link = rawLink as ViewLink;
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
            const mat = link.selected ? materials.selected : materials[link.lineStyle];
            const line = new THREE.Line(geometry, mat);
            line.computeLineDistances();
            return line;
          })
          .linkPositionUpdate((object, { start, end }) => {
            const line = object as InstanceType<typeof THREE.Line>;
            const position = line.geometry.getAttribute("position");
            position.setXYZ(0, start.x, start.y, start.z);
            position.setXYZ(1, end.x, end.y, end.z);
            position.needsUpdate = true;
            line.computeLineDistances();
            return true;
          })
          .onNodeClick((node) => onSelectRef.current({ kind: "node", id: String((node as ViewNode).id) }))
          .onLinkClick((link) => onSelectRef.current({ kind: "link", id: String((link as ViewLink).id) }))
          .onBackgroundClick(() => onSelectRef.current(null));
        api = graph as unknown as GraphApi;
      }
      if (disposed || !api) {
        api?._destructor();
        return;
      }
      apiRef.current = api;
      api.graphData(snapshot(dataRef.current));
      observer = new ResizeObserver(() => {
        const boxWidth = host.clientWidth;
        const boxHeight = host.clientHeight;
        if (boxWidth < 100 || boxHeight < 100) return;
        api?.width(boxWidth);
        api?.height(boxHeight);
      });
      observer.observe(host);
      window.setTimeout(() => api?.zoomToFit?.(400, 96), 850);
      focusRef.current = (target: FocusTarget) => {
        const liveData = api?.graphData();
        if (!liveData) return;
        let coords: { x: number; y: number; z: number } | null = null;
        if (target.kind === "node") {
          const live = liveData.nodes.find((node) => node.id === target.id);
          if (live && live.x != null && live.y != null) {
            coords = { x: live.x, y: live.y, z: live.z ?? 0 };
          }
        } else {
          const liveLink = liveData.links.find((link) => link.id === target.id);
          if (liveLink) {
            const byId = new Map(liveData.nodes.map((n) => [n.id, n]));
            const src = typeof liveLink.source === "string" ? byId.get(liveLink.source) : liveLink.source;
            const tgt = typeof liveLink.target === "string" ? byId.get(liveLink.target) : liveLink.target;
            if (src?.x != null && src.y != null && tgt?.x != null && tgt.y != null) {
              coords = {
                x: (src.x + tgt.x) / 2,
                y: (src.y + tgt.y) / 2,
                z: ((src.z ?? 0) + (tgt.z ?? 0)) / 2,
              };
            } else if (src?.x != null && src.y != null) {
              coords = { x: src.x, y: src.y, z: src.z ?? 0 };
            }
          }
        }
        if (!coords) return;
        if (mode === "2d") {
          api?.centerAt?.(coords.x, coords.y, 550);
          api?.zoom?.(target.kind === "link" ? 2.4 : 2.8, 550);
        } else {
          api?.cameraPosition?.(
            { x: coords.x + 40, y: coords.y + 30, z: coords.z + 90 },
            { x: coords.x, y: coords.y, z: coords.z },
            650,
          );
        }
      };
    })();

    return () => {
      disposed = true;
      observer?.disconnect();
      api?._destructor();
      apiRef.current = null;
      host.replaceChildren();
    };
  }, [mode, focusRef]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const previous = new Map(api.graphData().nodes.map((node) => [node.id, node]));
    api.graphData({
      nodes: nodes.map((node) => {
        const prior = previous.get(node.id);
        return {
          ...node,
          highlighted: node.id === selectedNodeId,
          secondaryHighlighted: Boolean(highlightedNodeIds?.has(node.id)) && node.id !== selectedNodeId,
          ...(prior?.x != null && prior.y != null
            ? { x: prior.x, y: prior.y, z: prior.z, vx: prior.vx, vy: prior.vy, vz: prior.vz }
            : {}),
        };
      }),
      links: links.map((link) => ({
        ...link,
        selected: link.id === selectedLinkId,
      })),
    });
  }, [nodes, links, selectedNodeId, selectedLinkId, highlightedNodeIds]);

  useEffect(() => {
    if (nodes.length === 0) return;
    const timer = window.setTimeout(() => apiRef.current?.zoomToFit?.(500, 96), 650);
    return () => window.clearTimeout(timer);
  }, [nodes, mode]);

  function zoomStep(factor: number) {
    const api = apiRef.current;
    if (!api) return;
    if (mode === "2d" && api.zoom) {
      const current = api.zoom();
      const next = Math.max(0.35, Math.min(8, (typeof current === "number" ? current : 1) * factor));
      api.zoom(next, 240);
    } else if (mode === "3d" && api.cameraPosition) {
      const pos = api.cameraPosition();
      if (pos) {
        api.cameraPosition(
          { x: pos.x / factor, y: pos.y / factor, z: pos.z / factor },
          undefined,
          260,
        );
      }
    }
  }

  return (
    <div className="graph-canvas-wrap">
      <div ref={hostRef} className="graph-canvas" />
      <div className="canvas-controls" aria-label="画布缩放控制">
        <button type="button" className="canvas-ctrl-btn" title="放大" onClick={() => zoomStep(1.3)}>
          +
        </button>
        <button type="button" className="canvas-ctrl-btn" title="缩小" onClick={() => zoomStep(0.77)}>
          −
        </button>
        <button
          type="button"
          className="canvas-ctrl-btn canvas-ctrl-fit"
          title="适配画布"
          onClick={() => apiRef.current?.zoomToFit?.(450, 96)}
        >
          适配
        </button>
      </div>
    </div>
  );
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function snapshot(data: {
  nodes: GraphNode[];
  links: CanvasLink[];
  selectedNodeId: string | null;
  selectedLinkId: string | null;
  highlightedNodeIds?: Set<string>;
}): {
  nodes: ViewNode[];
  links: ViewLink[];
} {
  return {
    nodes: data.nodes.map((node) => ({
      ...node,
      highlighted: node.id === data.selectedNodeId,
      secondaryHighlighted: Boolean(data.highlightedNodeIds?.has(node.id)) && node.id !== data.selectedNodeId,
    })),
    links: data.links.map((link) => ({
      ...link,
      selected: link.id === data.selectedLinkId,
    })),
  };
}

function linkColor(style: SubgraphLineStyle): string {
  if (style === "superseded") return "#9a6b1f";
  if (style === "retracted") return "#9e3f35";
  if (style === "pending") return "#7d9984";
  return "#2e5c42";
}

function lineDash(style: SubgraphLineStyle): number[] | null {
  if (style === "superseded") return [8, 5];
  if (style === "retracted") return [1.5, 4];
  return null;
}
