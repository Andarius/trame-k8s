// The same drawing for Trame's desktop app: no SVG DOM for d3-selection, d3-zoom and d3-drag there, so the
// simulation draws on the host's canvas element with its own zoom, pan and drag.
import { type ComponentProps, type ReactElement, useEffect, useRef, useState } from "react";
import * as d3 from "d3-force";
import { BG, fontOf, forceLabels, forceRings, LABELS_AT, type Layout, LINE, type Link, type Node, PICK_EVERY, RING, roots, TUNE } from "./graph-forces.ts";
import { filterTerm, type GraphData, type Ref } from "./graph-model.ts";

// the host's native d3 ticks (Trame's src/force.rs) when it has them: Hermes runs these forces too slowly
type LabelGeometry = { label: boolean; r: number; w: number; fs: number; h: number; half: number };
type NativeForces = typeof d3 & {
  forceLabelBoxes: (geometry: LabelGeometry[], push: number, pickEvery: number) => d3.Force<Node, Link>;
  forceRingsTo: (info: [number, number][], ring: number) => d3.Force<Node, Link>;
};
const nativeForces = () => (globalThis as { __trameGpuiForce?: NativeForces }).__trameGpuiForce;

// box()'s sizes, for the native label force
function labelGeometry(n: Node): LabelGeometry {
  const fs = n.label ? fontOf(n) : 0;
  const w = n.label ? n.label.length * fs * 0.55 : 0;
  return { label: !!n.label, r: n.r, w, fs, h: Math.max(n.r, fs * 0.6) + 2, half: Math.max(n.r, w / 2) + 2 };
}

// roots() as [root index or -1, depth], for the native ring force
function ringInfo(nodes: Node[], links: Link[]): [number, number][] {
  const index = new Map(nodes.map((n, i) => [n, i]));
  return roots(nodes, links).map(({ root, depth }) => [depth ? index.get(root)! : -1, depth]);
}

// positions survive polls and view switches, so a refresh doesn't reshuffle the graph
const placed = new Map<string, { x: number; y: number }>();
const views = new Map<string, View>();

type View = { k: number; x: number; y: number };
type Point = [number, number];
type Shape = { color: string; opacity?: number } & (
  | { kind: "circle"; x: number; y: number; radius: number }
  | { kind: "path"; points: Point[]; stroke?: number }
  | { kind: "text"; x: number; y: number; text: string; size: number; align?: "start" | "center" | "end"; weight?: number }
);
// the desktop app's <canvas>: it draws `draw` and reports its size
const HostCanvas = "canvas" as unknown as (
  props: Omit<ComponentProps<"canvas">, `on${string}`> & { draw: Shape[]; onLayout: (size: { width: number; height: number }) => void } & {
    [E in "onWheel" | "onMouseDown" | "onMouseMove" | "onMouseUp" | "onMouseLeave" | "onClick" | "onDoubleClick"]?: (e: never) => void;
  },
) => ReactElement;
type Pointer = { clientX: number; clientY: number; button?: number; currentTarget: unknown };
const pointOf = (e: Pointer) => {
  const box = (e.currentTarget as { getBoundingClientRect(): { left: number; top: number } }).getBoundingClientRect();
  return { x: e.clientX - box.left, y: e.clientY - box.top };
};

export function GraphCanvas({ graph, viewKey, layout, onSelect, onFilter }: {
  graph: GraphData;
  viewKey: string;
  layout: Layout;
  onSelect: (ref: Ref) => void;
  onFilter: (term: string) => void;
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<View>(() => views.get(viewKey) ?? { k: 1, x: 0, y: 0 });
  const [hover, setHover] = useState<Node | null>(null);
  const [tip, setTip] = useState<{ lines: string[]; x: number; y: number } | null>(null);
  const [, setTick] = useState(0);
  const sim = useRef<{ nodes: Node[]; links: Link[]; restart: (target: number) => void } | null>(null);
  const press = useRef<{ x: number; y: number; node: Node | null; moved: boolean } | null>(null);
  const clicked = useRef<Node | null>(null);

  // rebuild only when what is drawn changes, not on every poll
  const shape = JSON.stringify([
    viewKey,
    layout,
    // not the tips: a workload's says how long ago it rolled out, which would lay the graph out again every poll
    graph.nodes.map((n) => [n.id, n.label, n.color, n.hollow, n.pulse, n.logo]),
    graph.links.map((l) => [l.source, l.target, l.color, l.label]),
  ]);
  const setViewOf = (next: View) => {
    views.set(viewKey, next);
    setView(next);
  };

  useEffect(() => {
    if (!size) return;
    const { width, height } = size;
    const pos = (id: string) => placed.get(`${viewKey}|${id}`);
    const nodes: Node[] = graph.nodes.map((n) => ({ ...n, ...pos(n.id) }));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links: Link[] = graph.links
      .filter((l) => byId.has(l.source) && byId.has(l.target))
      .map((l) => ({ ...l, source: byId.get(l.source)!, target: byId.get(l.target)! }));
    const fresh = nodes.some((n) => n.x === undefined);
    const tune = TUNE[layout];
    const fast = nativeForces();
    const { forceSimulation, forceLink, forceManyBody, forceX, forceY, forceCollide } = fast ?? d3;
    const simulation = forceSimulation(nodes)
      .force("link", forceLink<Node, Link>(links).distance((d) => d.dist * tune.dist).strength((d) => d.strength ?? 0.7))
      .force("charge", forceManyBody<Node>().strength((d) => d.charge * tune.charge))
      .force("x", forceX<Node>((d) => d.column ?? 0).strength((d) => (d.column !== undefined ? 0.25 : 0.04)))
      .force("y", forceY(0).strength(0.06))
      // lane nodes stack vertically, so they need room for their label line
      .force("collide", forceCollide<Node>((d) => (d.kind === "cluster" ? 50 : d.column !== undefined ? d.r + 8 : d.r + 3)))
      .force("labels", fast ? fast.forceLabelBoxes(nodes.map(labelGeometry), tune.push, PICK_EVERY) : forceLabels(nodes, tune.push))
      .force("rings", layout === "radial" ? (fast ? fast.forceRingsTo(ringInfo(nodes, links), RING) : forceRings(nodes, links, RING)) : null);
    simulation.on("tick", () => {
      for (const n of nodes) placed.set(`${viewKey}|${n.id}`, { x: n.x!, y: n.y! });
      setTick((t) => t + 1);
    });
    const ready = () => {
      sim.current = { nodes, links, restart: (target) => void simulation.alphaTarget(target).restart() };
      setTick((t) => t + 1);
    };
    let slice: ReturnType<typeof setTimeout> | undefined;
    if (fresh) {
      // settle off-screen, then frame everything once; in slices, as Hermes runs d3 several times slower
      // than a browser's JIT and the whole app would wait (native ticks go 10 to a call)
      simulation.stop();
      sim.current = null;
      setTick((t) => t + 1);
      let done = 0;
      const settle = () => {
        const until = Date.now() + 40;
        while (done < 300 && Date.now() < until) {
          const batch = fast ? Math.min(10, 300 - done) : 1;
          simulation.tick(batch);
          done += batch;
        }
        if (done < 300) {
          slice = setTimeout(settle, 0);
          return;
        }
        simulation.alpha(0.05).restart();
        const xs = nodes.map((n) => n.x!), ys = nodes.map((n) => n.y!);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const k = Math.min(1.6, 0.9 * Math.min(width / (x1 - x0 + 160 || 1), height / (y1 - y0 + 60 || 1)));
        setViewOf({ k, x: width / 2 - k * (x0 + x1) / 2, y: height / 2 - k * (y0 + y1) / 2 });
        ready();
      };
      settle();
    } else {
      simulation.alpha(0.15);
      if (!views.has(viewKey)) setViewOf({ k: 1, x: width / 2, y: height / 2 });
      ready();
    }
    return () => {
      clearTimeout(slice);
      simulation.stop();
    };
    // `shape` stands for graph + viewKey
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, size !== null]);

  const nodes = sim.current?.nodes ?? [];
  const links = sim.current?.links ?? [];
  const { k } = view;
  const screen = (x: number, y: number): Point => [x * k + view.x, y * k + view.y];
  const hit = (p: { x: number; y: number }) => {
    let best: Node | null = null;
    let distance = Infinity;
    for (const n of nodes) {
      const [x, y] = screen(n.x ?? 0, n.y ?? 0);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= Math.max(n.r * k, 6) + 2 && d < distance) [best, distance] = [n, d];
    }
    return best;
  };
  const focus = hover ? new Set<Node>([hover]) : null;
  if (hover) for (const l of links) {
    if (l.hidden) continue;
    if (l.source === hover) focus!.add(l.target);
    if (l.target === hover) focus!.add(l.source);
  }

  const shapes: Shape[] = [];
  for (const l of links) {
    if (l.hidden || l.source.x === undefined || l.target.x === undefined) continue;
    const color = l.color ?? LINE;
    const opacity = hover ? (l.source === hover || l.target === hover ? 1 : 0.12) : 1;
    const a = screen(l.source.x, l.source.y!);
    let b = screen(l.target.x, l.target.y!);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    if (l.arrow) b = [b[0] - ux * (l.target.r + 2) * k, b[1] - uy * (l.target.r + 2) * k];
    shapes.push({ kind: "path", points: [a, b], stroke: l.width ?? 0.9, color, opacity });
    if (l.arrow) {
      const [px, py] = [-uy * 3, ux * 3];
      shapes.push({ kind: "path", points: [[b[0] - ux * 6 + px, b[1] - uy * 6 + py], b, [b[0] - ux * 6 - px, b[1] - uy * 6 - py]], stroke: 1.2, color, opacity });
    }
    if (l.label && k >= 1.1) {
      const [mx, my] = screen((l.source.x + l.target.x) / 2, (l.source.y! + l.target.y!) / 2);
      shapes.push({ kind: "text", x: mx, y: my - 3 * k - 8.5 * k, text: l.label, size: 8.5 * k, align: "center", color: l.color ?? "var(--color-ink-muted)", opacity });
    }
  }
  const logos: { id: string; src: string; x: number; y: number; size: number; opacity: number }[] = [];
  for (const n of nodes) {
    if (n.x === undefined) continue;
    const [x, y] = screen(n.x, n.y!);
    const r = n.r * k;
    const opacity = focus && !focus.has(n) ? 0.25 : 1;
    const ring = n.hollow || n.logo || n.ringColor;
    const stroke = ring ? n.ringColor ?? n.color : BG;
    const width = (n.ringColor ? 2 : n.hollow || n.logo ? 1.6 : 1) * k;
    if (n.pulse) shapes.push({ kind: "circle", x, y, radius: r + 4 * k, color: n.color, opacity: opacity * 0.25 });
    shapes.push({ kind: "circle", x, y, radius: r + width / 2, color: stroke, opacity });
    const inner = Math.max(0, r - width / 2);
    if (n.ringColor && !n.hollow) {
      shapes.push({ kind: "circle", x, y, radius: inner, color: BG, opacity });
      shapes.push({ kind: "circle", x, y, radius: inner, color: n.color, opacity: opacity * 0.18 });
    } else {
      shapes.push({ kind: "circle", x, y, radius: inner, color: n.hollow ? BG : n.logo ? "var(--color-canvas)" : n.color, opacity });
    }
    if (n.logo) logos.push({ id: n.id, src: n.logo, x: x - r * 0.6, y: y - r * 0.6, size: r * 1.2, opacity });
    else if (n.kind === "cluster" || n.kind === "internet") {
      shapes.push({ kind: "text", x, y: y - r * 0.62, text: n.kind === "cluster" ? "⎈" : "◎", size: r, align: "center", color: n.ringColor ?? n.color, opacity });
    }
  }
  for (const n of nodes) {
    if (n.x === undefined || !n.label || !(n.labelAlways || k >= LABELS_AT || focus?.has(n))) continue;
    const size = fontOf(n) * k;
    const [x, y] = screen(n.x, n.y!);
    const r = n.r * k;
    const side = n.side ?? "r";
    const color = n.kind === "ns" || n.kind === "app" ? n.color : n.kind === "cluster" ? "var(--color-ink)" : "var(--color-ink-soft)";
    const opacity = focus && !focus.has(n) ? 0.25 : 1;
    const at = side === "l" ? { x: x - r - 4 * k, y: y - size * 0.6, align: "end" as const }
      : side === "t" ? { x, y: y - r - 4 * k - size * 1.1, align: "center" as const }
      : side === "b" ? { x, y: y + r + 4 * k - size * 0.2, align: "center" as const }
      : { x: x + r + 4 * k, y: y - size * 0.6, align: "start" as const };
    shapes.push({ kind: "text", ...at, text: n.label, size, color, opacity, weight: n.kind === "cluster" ? 600 : 400 });
  }

  const zoomAt = (factor: number, p: { x: number; y: number }) => {
    const next = Math.max(0.2, Math.min(5, k * factor));
    const ratio = next / k;
    setViewOf({ k: next, x: p.x - (p.x - view.x) * ratio, y: p.y - (p.y - view.y) * ratio });
  };

  return (
    <div className="relative h-full min-h-0 w-full">
      <HostCanvas
        className="absolute inset-0 size-full select-none"
        draw={shapes}
        onLayout={({ width, height }: { width: number; height: number }) => {
          if (width > 0 && height > 0) setSize({ width, height });
        }}
        onWheel={(e: Pointer & { deltaY: number }) => zoomAt(Math.exp(-e.deltaY * 0.002), pointOf(e))}
        onMouseDown={(e: Pointer) => {
          if (e.button) return;
          const p = pointOf(e);
          const node = hit(p);
          press.current = { ...p, node, moved: false };
          if (node) {
            node.fx = node.x;
            node.fy = node.y;
            sim.current?.restart(0.2);
          }
        }}
        onMouseMove={(e: Pointer) => {
          const p = pointOf(e);
          const down = press.current;
          if (down && e.button === 0) {
            if (!down.moved && Math.hypot(p.x - down.x, p.y - down.y) < 3) return;
            down.moved = true;
            setTip(null);
            if (down.node) {
              down.node.fx = (p.x - view.x) / k;
              down.node.fy = (p.y - view.y) / k;
            } else {
              setViewOf({ k, x: view.x + p.x - down.x, y: view.y + p.y - down.y });
              press.current = { ...down, x: p.x, y: p.y };
            }
            return;
          }
          const node = hit(p);
          setHover(node);
          setTip(node ? { lines: graph.nodes.find((g) => g.id === node.id)?.tip ?? node.tip, x: p.x, y: p.y } : null);
        }}
        onMouseUp={() => {
          const node = press.current?.node;
          if (node) {
            node.fx = null;
            node.fy = null;
            sim.current?.restart(0);
          }
        }}
        onMouseLeave={() => {
          setHover(null);
          setTip(null);
          press.current = null;
        }}
        onClick={() => {
          const down = press.current;
          press.current = null;
          clicked.current = down?.node ?? null;
          if (down && !down.moved && down.node?.ref) onSelect(down.node.ref);
        }}
        onDoubleClick={() => {
          const term = clicked.current && filterTerm(clicked.current);
          if (term) onFilter(term);
        }}
      />
      {logos.map((l) => (
        <img key={l.id} src={l.src} alt="" className="pointer-events-none absolute rounded-full"
          style={{ left: l.x, top: l.y, width: l.size, height: l.size, opacity: l.opacity }} />
      ))}
      {tip && (
        <div
          className="pointer-events-none absolute z-10 max-w-[280px] rounded-lg border border-overlay-border bg-panel-modal px-2.5 py-1.5 text-[11.5px]"
          style={{ left: tip.x + 12, top: tip.y + 12 }}
        >
          <div className="font-medium text-ink">{tip.lines[0]}</div>
          {tip.lines.slice(1).map((l, i) => <div key={i} className="text-[10.5px] text-ink-muted">{l}</div>)}
        </div>
      )}
      {!graph.nodes.length && (
        <div className="absolute inset-0 grid place-items-center text-[12px] text-ink-muted">Nothing to draw for this filter.</div>
      )}
      {!!graph.nodes.length && !sim.current && (
        <div id="k8s-graph-settling" className="absolute inset-0 grid place-items-center text-[12px] text-ink-muted">
          Laying out {graph.nodes.length} nodes…
        </div>
      )}
    </div>
  );
}
