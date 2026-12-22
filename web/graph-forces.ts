// What both graph views share: node and link types, colours, tuning, and the label and ring forces.
import type { SimulationLinkDatum, SimulationNodeDatum } from "d3-force";
import type { GLink, GNode } from "./graph-model.ts";

export type Node = GNode & SimulationNodeDatum & { side?: Side };
export type Link = Omit<GLink, "source" | "target"> & SimulationLinkDatum<Node> & { source: Node; target: Node };

export const LABELS_AT = 1.4; // zoom from which every label shows, not only the hubs'
export const LINE = "var(--color-chipline)";
export const BG = "var(--color-panel)";
export const fontOf = (d: Node) => (d.kind === "cluster" ? 13 : d.kind === "ns" || d.kind === "app" ? 10.5 : 9.5);

type Side = "r" | "l" | "t" | "b";
type Box = { x0: number; x1: number; y0: number; y1: number };
const SIDES: Side[] = ["r", "l", "t", "b"];
export type Layout = "compact" | "spread" | "radial";
export const LAYOUTS: { id: Layout; label: string; title: string }[] = [
  { id: "radial", label: "Radial", title: "Rings around each cluster: hubs, then their workloads" },
  { id: "compact", label: "Compact", title: "Short tethers, everything close to its hub" },
  { id: "spread", label: "Spread", title: "Longer tethers and more repulsion, so labels get room" },
];
// per-layout multipliers on tether length and repulsion, and how hard label boxes push apart
export const TUNE: Record<Layout, { dist: number; charge: number; push: number }> = {
  compact: { dist: 1, charge: 1, push: 0.6 },
  spread: { dist: 1.8, charge: 2.2, push: 0.8 },
  radial: { dist: 1, charge: 1.2, push: 0.7 },
};
export const RING = 90;
export const PICK_EVERY = 10; // ticks between side choices, so labels do not flutter

// the dot-plus-label box with the label on that side (the dot alone when there is no label)
function box(n: Node, side: Side): Box {
  const fs = n.label ? fontOf(n) : 0;
  const w = n.label ? n.label.length * fs * 0.55 : 0;
  const h = Math.max(n.r, fs * 0.6) + 2;
  const x = n.x!, y = n.y!;
  if (!n.label) return { x0: x - n.r - 2, x1: x + n.r + 2, y0: y - h, y1: y + h };
  if (side === "r") return { x0: x - n.r - 2, x1: x + n.r + 4 + w + 2, y0: y - h, y1: y + h };
  if (side === "l") return { x0: x - n.r - 4 - w - 2, x1: x + n.r + 2, y0: y - h, y1: y + h };
  const half = Math.max(n.r, w / 2) + 2;
  if (side === "t") return { x0: x - half, x1: x + half, y0: y - n.r - 4 - fs - 2, y1: y + n.r + 2 };
  return { x0: x - half, x1: x + half, y0: y - n.r - 2, y1: y + n.r + 4 + fs + 2 };
}

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

// keeps every box clear of the others, pushing along the smaller overlap; a label moves to whichever side
// overlaps least. Not scaled by alpha, like forceCollide, so it still wins once the tethers have cooled.
export function forceLabels(nodes: Node[], push: number) {
  let tick = 0;
  let x0 = new Float64Array(0), x1 = x0, y0 = x0, y1 = x0;
  let order: number[] = [];
  return () => {
    if (tick++ % PICK_EVERY === 0) {
      const current = nodes.map((n) => box(n, n.side ?? "r"));
      // by left edge: only the boxes starting less than the widest box before a candidate can overlap it
      const starts = current.map((_, i) => i).sort((a, b) => current[a].x0 - current[b].x0);
      const lefts = starts.map((i) => current[i].x0);
      const widest = current.reduce((w, b) => Math.max(w, b.x1 - b.x0), 0);
      nodes.forEach((n, i) => {
        if (!n.label) return;
        const cost = (side: Side) => {
          let sum = 0;
          const c = box(n, side);
          let lo = 0, hi = lefts.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (lefts[mid] < c.x0 - widest) lo = mid + 1;
            else hi = mid;
          }
          for (let k = lo; k < lefts.length && lefts[k] < c.x1; k++) if (starts[k] !== i) sum += overlap(c, current[starts[k]]);
          return sum;
        };
        const now = cost(n.side ?? "r");
        if (now === 0) return;
        let best: Side = n.side ?? "r", bestCost = now;
        for (const side of SIDES) {
          const c = cost(side);
          if (c < bestCost * 0.7) {
            best = side;
            bestCost = c;
          }
        }
        n.side = best;
      });
    }
    // boxes by left edge, kept sorted from the last tick (insertion sort: they barely move between ticks)
    const n = nodes.length;
    if (x0.length !== n) [x0, x1, y0, y1, order] = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n), nodes.map((_, i) => i)];
    for (let i = 0; i < n; i++) {
      const b = box(nodes[i], nodes[i].side ?? "r");
      x0[i] = b.x0;
      x1[i] = b.x1;
      y0[i] = b.y0;
      y1[i] = b.y1;
    }
    for (let k = 1; k < n; k++) {
      const i = order[k], at = x0[i];
      let m = k - 1;
      while (m >= 0 && x0[order[m]] > at) {
        order[m + 1] = order[m];
        m--;
      }
      order[m + 1] = i;
    }
    for (let k = 0; k < n; k++) {
      const i = order[k];
      for (let m = k + 1; m < n && x0[order[m]] < x1[i]; m++) {
        const j = order[m];
        const ox = Math.min(x1[i], x1[j]) - Math.max(x0[i], x0[j]);
        const oy = Math.min(y1[i], y1[j]) - Math.max(y0[i], y0[j]);
        if (ox <= 0 || oy <= 0) continue;
        const a = nodes[i], b = nodes[j];
        if (oy <= ox) {
          const s = oy * 0.5 * push, sign = a.y! < b.y! ? -1 : 1;
          a.vy! += sign * s;
          b.vy! -= sign * s;
        } else {
          const s = ox * 0.5 * push, sign = a.x! < b.x! ? -1 : 1;
          a.vx! += sign * s;
          b.vx! -= sign * s;
        }
      }
    }
  };
}

// each node's root (a node nothing points at) and its depth under it
export function roots(nodes: Node[], links: Link[]) {
  const parent = new Map<Node, Node>();
  for (const l of links) if (!parent.has(l.target)) parent.set(l.target, l.source);
  return nodes.map((n) => {
    let root = n, depth = 0;
    while (parent.has(root) && depth < 20) {
      root = parent.get(root)!;
      depth++;
    }
    return { root, depth };
  });
}

// rings around each root: its hubs at RING, their children at 2·RING, …
export function forceRings(nodes: Node[], links: Link[], ring: number) {
  const info = roots(nodes, links);
  return (alpha: number) => {
    nodes.forEach((n, i) => {
      const { root, depth } = info[i];
      if (!depth) return;
      const dx = n.x! - root.x!, dy = n.y! - root.y!, d = Math.hypot(dx, dy) || 1;
      const k = ((depth * ring - d) / d) * 0.5 * alpha;
      n.vx! += dx * k;
      n.vy! += dy * k;
    });
  };
}
