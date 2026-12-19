// Canvas-side geometry for move/resize/rotate: affine maps between client, parent and local space.

import {
  computeLocalMatrix,
  type Matrix3x3,
  resolveTransformOrigin,
  type SceneNode,
} from "@popkorn/player";
import type { Box, Frame, Pt } from "@/lib/source-edits";

/** 2D affine [a, b, c, d, e, f]: x' = a·x + b·y + e, y' = c·x + d·y + f. */
export type Affine = [number, number, number, number, number, number];

export const apply = (m: Affine, p: Pt): Pt => ({
  x: m[0] * p.x + m[1] * p.y + m[4],
  y: m[2] * p.x + m[3] * p.y + m[5],
});

/** Linear part only, for deltas. */
export const applyLinear = (m: Affine, p: Pt): Pt => ({
  x: m[0] * p.x + m[1] * p.y,
  y: m[2] * p.x + m[3] * p.y,
});

export function invert(m: Affine): Affine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + b * m[5]), -(c * m[4] + d * m[5])];
}

/** The affine taking the triangle (s0, s1, s2) onto (d0, d1, d2); null when the source is degenerate. */
export function affineFrom3(s: [Pt, Pt, Pt], d: [Pt, Pt, Pt]): Affine | null {
  const src: Affine = [
    s[1].x - s[0].x,
    s[2].x - s[0].x,
    s[1].y - s[0].y,
    s[2].y - s[0].y,
    s[0].x,
    s[0].y,
  ];
  const inv = invert(src);
  if (!inv) return null;
  const dst: Affine = [
    d[1].x - d[0].x,
    d[2].x - d[0].x,
    d[1].y - d[0].y,
    d[2].y - d[0].y,
    d[0].x,
    d[0].y,
  ];
  return compose(dst, inv);
}

/** a ∘ b: apply b first. */
export function compose(a: Affine, b: Affine): Affine {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[0] * b[4] + a[1] * b[5] + a[4],
    a[2] * b[4] + a[3] * b[5] + a[5],
  ];
}

export const fromMatrix = (m: Matrix3x3): Affine => [
  m[0],
  m[1],
  m[3],
  m[4],
  m[2],
  m[5],
];

export const rotation = (deg: number, about: Pt): Affine => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [
    c,
    -s,
    s,
    c,
    about.x - c * about.x + s * about.y,
    about.y - s * about.x - c * about.y,
  ];
};

/** The static-transform snapshot the source edits need, from the live node. */
export function frameOf(node: SceneNode, box: Box): Frame {
  const t = node.transform;
  const m = computeLocalMatrix(node);
  return {
    t: { x: t.translateX, y: t.translateY },
    o: resolveTransformOrigin(node),
    m: [m[0], m[1], m[3], m[4]],
    rotate: t.rotate,
    scaleX: t.scaleX,
    scaleY: t.scaleY,
    originSpec: t.transformOrigin,
    box,
  };
}

/** A resize handle: -1/0/1 per axis (left/centre/right, top/middle/bottom). */
export interface Handle {
  hx: -1 | 0 | 1;
  hy: -1 | 0 | 1;
}

/** Local point of a handle on the box. */
export const handlePoint = (b: Box, h: Handle): Pt => ({
  x: b.x + ((h.hx + 1) / 2) * b.width,
  y: b.y + ((h.hy + 1) / 2) * b.height,
});

const flat = (size: number) => Math.abs(size) < 1e-9;

/** Scale factors for dragging handle `h` to local `p`, about the opposite handle (or the centre); never flips; a flat axis keeps factor 1. */
export function resizeFactors(
  b: Box,
  h: Handle,
  p: Pt,
  uniform: boolean,
  fromCentre = false,
): { fx: number; fy: number; anchor: Pt } {
  const anchor = handlePoint(
    b,
    fromCentre
      ? { hx: 0, hy: 0 }
      : { hx: (-h.hx as Handle["hx"]) || 0, hy: (-h.hy as Handle["hy"]) || 0 },
  );
  const at = handlePoint(b, h);
  const f = (axis: "x" | "y", size: number, on: number) =>
    on === 0 || flat(size)
      ? null
      : Math.max(
          1 / size,
          (p[axis] - anchor[axis]) / (at[axis] - anchor[axis]),
        );
  let fx = f("x", b.width, h.hx);
  let fy = f("y", b.height, h.hy);
  if (uniform) {
    const s = fx === null ? fy : fy === null ? fx : Math.max(fx, fy);
    if (!flat(b.width)) fx = s;
    if (!flat(b.height)) fy = s;
  }
  return { fx: fx ?? 1, fy: fy ?? 1, anchor };
}

/** The four local corners of a box (TL, TR, BR, BL), the quad's order. */
export const corners = (b: Box): Pt[] => [
  { x: b.x, y: b.y },
  { x: b.x + b.width, y: b.y },
  { x: b.x + b.width, y: b.y + b.height },
  { x: b.x, y: b.y + b.height },
];

/** The node's local box and the maps between local and client space. */
export interface Measure {
  box: Box;
  /** Local → parent: the node's local matrix. */
  local: Affine;
  toClient: Affine;
  toLocal: Affine;
}

/** From the client quad, the same corners in parent space and the local matrix; null when degenerate. */
// `parentToClient`: the parent-to-client map, which a flat box (a straight line) can't give.
export function measureQuad(
  quad: Pt[],
  parentQuad: Pt[],
  local: Affine,
  parentToClient?: Affine,
): Measure | null {
  const inv = invert(local);
  if (!inv) return null;
  const loc = parentQuad.map((c) => apply(inv, c));
  const box = {
    x: loc[0].x,
    y: loc[0].y,
    width: loc[1].x - loc[0].x,
    height: loc[3].y - loc[0].y,
  };
  const toClient = parentToClient
    ? compose(parentToClient, local)
    : affineFrom3([loc[0], loc[1], loc[3]], [quad[0], quad[1], quad[3]]);
  const toLocal = toClient && invert(toClient);
  return toClient && toLocal ? { box, local, toClient, toLocal } : null;
}

/** DOMMatrix order `[a, b, c, d, e, f]` (x' = a·x + c·y + e), what `setPreviewTransform` takes. */
export const toDOMMatrix = (m: Affine): number[] => [
  m[0],
  m[2],
  m[1],
  m[3],
  m[4],
  m[5],
];

/** A resize drag of `handle` by a client delta: the factors to write, the ghost (client) and the same change as a parent-space preview. */
export function resizeDrag(
  m: Measure,
  handle: Handle,
  delta: Pt,
  uniform: boolean,
  fromCentre = false,
): { fx: number; fy: number; anchor: Pt; ghost: Pt[]; preview: Affine } {
  const at = handlePoint(m.box, handle);
  const d = applyLinear(m.toLocal, delta);
  const f = resizeFactors(
    m.box,
    handle,
    { x: at.x + d.x, y: at.y + d.y },
    uniform,
    fromCentre,
  );
  const q = f.anchor;
  const ghost = corners(m.box).map((c) =>
    apply(m.toClient, {
      x: q.x + (c.x - q.x) * f.fx,
      y: q.y + (c.y - q.y) * f.fy,
    }),
  );
  const scale: Affine = [f.fx, 0, 0, f.fy, q.x - f.fx * q.x, q.y - f.fy * q.y];
  // invert(m.local) is non-null: measureQuad already inverted it.
  const preview = compose(m.local, compose(scale, invert(m.local)!));
  return { ...f, ghost, preview };
}

/** A rotate drag from `a` to `b` (parent space) about a local pivot: new rotate value, ghost and parent-space preview. */
export function rotateDrag(
  m: Measure,
  pivotLocal: Pt,
  a: Pt,
  b: Pt,
  rotate: number,
  snap: boolean,
): { target: number; ghost: Pt[]; preview: Affine } | null {
  const inv = invert(m.local);
  if (!inv) return null;
  const pivot = apply(m.local, pivotLocal);
  const turn =
    ((Math.atan2(b.y - pivot.y, b.x - pivot.x) -
      Math.atan2(a.y - pivot.y, a.x - pivot.x)) *
      180) /
    Math.PI;
  let target = rotate + turn;
  if (snap) target = Math.round(target / 15) * 15;
  const preview = rotation(target - rotate, pivot);
  const toClient = compose(compose(m.toClient, inv), preview);
  return {
    target,
    ghost: corners(m.box).map((c) => apply(toClient, apply(m.local, c))),
    preview,
  };
}

/** A drag delta locked to its dominant axis (Shift-move); `axis` is the one kept. */
export function axisLock(d: Pt): Pt & { axis: "x" | "y" } {
  return Math.abs(d.x) >= Math.abs(d.y)
    ? { x: d.x, y: 0, axis: "x" }
    : { x: 0, y: d.y, axis: "y" };
}

const CURSORS = ["ew", "nwse", "ns", "nesw"];

/** The standard resize cursor nearest a client direction (y down). */
export function resizeCursor(dx: number, dy: number): string {
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 180) % 180;
  return `${CURSORS[Math.round(deg / 45) % 4]}-resize`;
}
