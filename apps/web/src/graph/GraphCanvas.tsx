import { useEffect, useRef } from "react";
import type { GraphLink, GraphNode } from "@graphiti-ui/domain";
import { colorFor } from "./colors";

interface ViewNode extends GraphNode {
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  highlighted?: boolean;
}

interface ViewLink extends Omit<GraphLink, "source" | "target"> {
  source: string;
  target: string;
}

interface GraphApi {
  graphData(data?: { nodes: ViewNode[]; links: ViewLink[] }): { nodes: ViewNode[]; links: ViewLink[] };
  width(value: number): void;
  height(value: number): void;
  centerAt?(x: number, y: number, durationMs?: number): void;
  zoom?(scale: number, durationMs?: number): void;
  zoomToFit?(durationMs?: number, padding?: number): void;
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
  selectedId,
  onSelect,
  focusRef,
}: {
  nodes: GraphNode[];
  links: GraphLink[];
  mode: "2d" | "3d";
  selectedId: string | null;
  onSelect: (selection: { kind: "node" | "link"; id: string } | null) => void;
  focusRef: { current: (id: string) => void };
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<GraphApi | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const dataRef = useRef({ nodes, links, selectedId });
  dataRef.current = { nodes, links, selectedId };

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
          .backgroundColor("#f7f3ec")
          .nodeId("id")
          .nodeRelSize(5)
          .nodeLabel((node) => String((node as ViewNode).name))
          .nodeColor((node) => ((node as ViewNode).highlighted ? "#1e6b43" : colorFor((node as ViewNode).labels)))
          .nodeVal((node) => ((node as ViewNode).highlighted ? 3 : 1))
          .linkColor((link) => linkColor((link as ViewLink).state))
          .linkWidth((link) => ((link as ViewLink).state === "active" ? 1.6 : 1.15))
          .linkLineDash((link) => lineDash((link as ViewLink).state))
          .linkDirectionalArrowLength(4)
          .linkDirectionalArrowRelPos(1)
          .onNodeClick((node) => onSelectRef.current({ kind: "node", id: String((node as ViewNode).id) }))
          .onLinkClick((link) => onSelectRef.current({ kind: "link", id: String((link as ViewLink).id) }))
          .onBackgroundClick(() => onSelectRef.current(null));
        api = graph as unknown as GraphApi;
      } else {
        const [{ default: ForceGraph3D }, THREE] = await Promise.all([import("3d-force-graph"), import("three")]);
        if (disposed) return;
        const materials = {
          active: new THREE.LineBasicMaterial({ color: "#3d5344" }),
          superseded: new THREE.LineDashedMaterial({ color: "#8a6a32", dashSize: 3, gapSize: 1.5 }),
          retracted: new THREE.LineDashedMaterial({ color: "#8d3a32", dashSize: 0.45, gapSize: 1.2 }),
        };
        const graph = new ForceGraph3D(host)
          .width(width)
          .height(height)
          .backgroundColor("#f4efe6")
          .showNavInfo(false)
          .nodeId("id")
          .nodeRelSize(5)
          .nodeLabel((node) => String((node as ViewNode).name))
          .nodeColor((node) => ((node as ViewNode).highlighted ? "#1e6b43" : colorFor((node as ViewNode).labels)))
          .nodeVal((node) => ((node as ViewNode).highlighted ? 3 : 1))
          .linkThreeObject((link) => {
            const state = (link as ViewLink).state;
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
            const line = new THREE.Line(geometry, materials[state]);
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
      window.setTimeout(() => api?.zoomToFit?.(400, 48), 900);
      focusRef.current = (id: string) => {
        const live = api?.graphData().nodes.find((node) => node.id === id);
        if (!live || live.x == null || live.y == null) return;
        if (mode === "2d") {
          api?.centerAt?.(live.x, live.y, 600);
          api?.zoom?.(3.2, 600);
        } else {
          api?.cameraPosition?.(
            { x: live.x + 40, y: live.y + 30, z: (live.z ?? 0) + 90 },
            { x: live.x, y: live.y, z: live.z ?? 0 },
            700,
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
          highlighted: node.id === selectedId,
          ...(prior?.x != null && prior.y != null
            ? { x: prior.x, y: prior.y, z: prior.z, vx: prior.vx, vy: prior.vy, vz: prior.vz }
            : {}),
        };
      }),
      links: links.map((link) => ({ ...link })),
    });
  }, [nodes, links, selectedId]);

  useEffect(() => {
    if (nodes.length === 0) return;
    const timer = window.setTimeout(() => apiRef.current?.zoomToFit?.(500, 70), 650);
    return () => window.clearTimeout(timer);
  }, [nodes, mode]);

  return <div ref={hostRef} className="graph-canvas" />;
}

function snapshot(data: { nodes: GraphNode[]; links: GraphLink[]; selectedId: string | null }): {
  nodes: ViewNode[];
  links: ViewLink[];
} {
  return {
    nodes: data.nodes.map((node) => ({ ...node, highlighted: node.id === data.selectedId })),
    links: data.links.map((link) => ({ ...link })),
  };
}

function linkColor(state: GraphLink["state"] | undefined): string {
  if (state === "superseded") return "#8a6a32";
  if (state === "retracted") return "#8d3a32";
  return "#3d5344";
}

function lineDash(state: GraphLink["state"] | undefined): number[] | null {
  if (state === "superseded") return [8, 5];
  if (state === "retracted") return [1.5, 4];
  return null;
}
