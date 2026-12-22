// Pure selection logic: click depth over node keys, set toggling, quad/rect intersection, union boxes, move deltas.

import { axisLock } from "@/components/edit/manipulate";
import { ancestorKeys, type Selection } from "@/components/edit/scene-keys";
import {
  type Box,
  type SnapGuide,
  snapMove,
  snapTargets,
} from "@/components/edit/snap";

type Pt = { x: number; y: number };

/** The same node: by key when both have one, else by id and rule. */
export const sameNode = (a: Selection, b: Selection): boolean =>
  a.key && b.key ? a.key === b.key : a.id === b.id && a.selector === b.selector;

/** `s` removed from the set when present, else appended (so it becomes the primary). */
export function toggleIn(list: Selection[], s: Selection): Selection[] {
  const rest = list.filter((x) => !sameNode(x, s));
  return rest.length < list.length ? rest : [...list, s];
}

/** Whether `key` is `anc` or inside its subtree. */
export const within = (key: string, anc: string): boolean =>
  ancestorKeys(key).includes(anc);

/** The ancestor of `key` (or `key` itself) that is a direct child of `scope`; null when `key` is not below `scope`. */
export function childOf(key: string, scope: string): string | null {
  const chain = ancestorKeys(key);
  const i = chain.indexOf(scope);
  return i >= 0 && i + 1 < chain.length ? chain[i + 1] : null;
}

/** Parent key ("@" for a top-level node). */
export const parentOf = (key: string): string => {
  const chain = ancestorKeys(key);
  return chain[chain.length - 2] ?? "@";
};

/** The scope a plain click, marquee or select-all works in: the primary's parent, or the top level. */
export const clickScope = (primary: string | null): string =>
  primary ? parentOf(primary) : "@";

/** Keys of the `count` children of `scope`. */
export const childKeys = (scope: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) =>
    scope === "@" ? `@${i}` : `${scope}.${i}`,
  );

/** What a click on `hit` selects: a selected node holding it, else its ancestor in the primary's parent scope, else its top-level ancestor; Cmd/Ctrl (`deep`) takes the hit. */
export function clickTarget(
  hit: string,
  primary: string | null,
  deep = false,
  selected: string[] = [],
): string {
  if (deep) return hit;
  let held: string | null = null;
  for (const k of selected)
    if (within(hit, k) && (!held || k.length > held.length)) held = k;
  if (held) return held;
  const scope = clickScope(primary);
  return childOf(hit, scope) ?? childOf(hit, "@") ?? hit;
}

/** Double-click: the child of the selection that holds `hit`; null when the hit is the selection or outside it. */
export const deeperTarget = (
  hit: string,
  primary: string | null,
): string | null => (primary ? childOf(hit, primary) : null);

/** Keys with any selected ancestor removed, first occurrence kept. */
export function topmost(keys: string[]): string[] {
  const set = new Set(keys);
  const out: string[] = [];
  for (const k of keys) {
    if (out.includes(k)) continue;
    if (
      ancestorKeys(k)
        .slice(0, -1)
        .some((a) => set.has(a))
    )
      continue;
    out.push(k);
  }
  return out;
}

/** Projection of a polygon onto an axis, as [min, max]. */
function project(q: Pt[], ax: number, ay: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of q) {
    const d = p.x * ax + p.y * ay;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

/** Whether two convex polygons (quads, possibly flat) touch: separating-axis test over both edge normals. */
export function quadsTouch(a: Pt[], b: Pt[]): boolean {
  if (!a.length || !b.length) return false;
  let axes = 0;
  for (const q of [a, b])
    for (let i = 0; i < q.length; i++) {
      const p = q[i];
      const n = q[(i + 1) % q.length];
      const ax = -(n.y - p.y);
      const ay = n.x - p.x;
      if (Math.abs(ax) < 1e-9 && Math.abs(ay) < 1e-9) continue;
      axes++;
      const [a0, a1] = project(a, ax, ay);
      const [b0, b1] = project(b, ax, ay);
      if (a1 < b0 || b1 < a0) return false;
    }
  // Both degenerate to points: touching only when they coincide.
  return axes > 0 || (a[0].x === b[0].x && a[0].y === b[0].y);
}

/** The rectangle spanned by two points, as a quad. */
export const rectQuad = (a: Pt, b: Pt): Pt[] => [
  { x: a.x, y: a.y },
  { x: b.x, y: a.y },
  { x: b.x, y: b.y },
  { x: a.x, y: b.y },
];

/** Axis-aligned box around every quad; null when none has finite points. */
export function unionBox(quads: Pt[][]): Box | null {
  const boxes = snapTargets(quads);
  if (!boxes.length) return null;
  return boxes.reduce((u, b) => ({
    minX: Math.min(u.minX, b.minX),
    minY: Math.min(u.minY, b.minY),
    maxX: Math.max(u.maxX, b.maxX),
    maxY: Math.max(u.maxY, b.maxY),
  }));
}

export const boxQuad = (b: Box): Pt[] =>
  rectQuad({ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY });

/** Marquee result: the hits, or with Shift each hit toggled against the set at drag start. */
export function marqueeSelection(
  base: Selection[],
  hits: Selection[],
  toggle: boolean,
): Selection[] {
  if (!toggle) return hits;
  let out = base;
  for (const h of hits) out = toggleIn(out, h);
  return out;
}

/** The client move a drag makes: Shift locks the dominant axis, then snapping adjusts it (Cmd/Ctrl suspends). */
export function moveDelta(
  d: {
    x0: number;
    y0: number;
    x: number;
    y: number;
    shift: boolean;
    mod: boolean;
    snap: { box: Box; targets: Box[] } | null;
  },
  tolerance: number,
): { dx: number; dy: number; guides: SnapGuide[] } {
  let dx = d.x - d.x0;
  let dy = d.y - d.y0;
  const lock = d.shift ? axisLock({ x: dx, y: dy }) : null;
  if (lock) ({ x: dx, y: dy } = lock);
  if (!d.snap || d.mod) return { dx, dy, guides: [] };
  const s = snapMove(d.snap.box, dx, dy, d.snap.targets, tolerance);
  return {
    dx: lock?.axis === "y" ? 0 : s.dx,
    dy: lock?.axis === "x" ? 0 : s.dy,
    guides: lock ? s.guides.filter((g) => g.axis === lock.axis) : s.guides,
  };
}

export type Alignment =
  | "left"
  | "center"
  | "right"
  | "top"
  | "middle"
  | "bottom"
  | "distribute-x"
  | "distribute-y";

/** How far each box moves (one axis) to line up on the union box, or to leave equal gaps between the outer two. */
export function alignDeltas(boxes: Box[], how: Alignment): number[] {
  const x = /^(?:left|center|right|distribute-x)$/.test(how);
  const span = boxes.map((b) => (x ? [b.minX, b.maxX] : [b.minY, b.maxY]));
  const lo = Math.min(...span.map((s) => s[0]));
  const hi = Math.max(...span.map((s) => s[1]));
  if (how === "left" || how === "top") return span.map((s) => lo - s[0]);
  if (how === "right" || how === "bottom") return span.map((s) => hi - s[1]);
  if (how === "center" || how === "middle")
    return span.map((s) => (lo + hi - s[0] - s[1]) / 2);
  const order = span
    .map((_, i) => i)
    .sort((a, b) => span[a][0] + span[a][1] - span[b][0] - span[b][1]);
  const first = span[order[0]];
  const last = span[order[order.length - 1]];
  const sizes = span.reduce((n, s) => n + s[1] - s[0], 0);
  const gap = (last[1] - first[0] - sizes) / (boxes.length - 1);
  const out = span.map(() => 0);
  let at = first[0];
  for (const i of order) {
    out[i] = at - span[i][0];
    at += span[i][1] - span[i][0] + gap;
  }
  return out;
}
