// Path point editing: SVG `d` ↔ anchors with bezier handles, and the reshaping operations on them.

import { parsePath } from "@popkorn/player";
import type { Pt } from "@/lib/source-edits";

/** An anchor; `in`/`out` are absolute handle positions, absent when the handle sits on the anchor. */
export interface Anchor extends Pt {
  in?: Pt;
  out?: Pt;
}

export interface Subpath {
  points: Anchor[];
  closed: boolean;
}

export type PathModel = Subpath[];

/** One segment's cubic: start, control 1, control 2, end. */
export type Cubic = [Pt, Pt, Pt, Pt];

const same = (a: Pt, b: Pt) =>
  Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
const lerp = (a: Pt, b: Pt, t: number): Pt => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
/** A handle, dropped when it sits on its anchor. */
const handle = (anchor: Pt, h: Pt) => (same(anchor, h) ? undefined : h);

/** The model for `d`; "arc" when it has arcs (not editable), null when it draws nothing. */
export function parseD(d: string): PathModel | "arc" | null {
  if (/[Aa]/.test(d)) return "arc";
  const model: PathModel = [];
  let sub: Subpath | null = null;
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = cur;
  // Last control point, for S/T reflection; reset by any other command.
  let lastC: Pt | null = null;
  let lastQ: Pt | null = null;
  const open = () => {
    if (!sub || sub.closed) {
      sub = { points: [{ ...cur }], closed: false };
      model.push(sub);
      start = cur;
    }
    return sub;
  };
  const curve = (c1: Pt, c2: Pt, to: Pt) => {
    const s = open();
    const prev = s.points[s.points.length - 1];
    prev.out = handle(prev, c1);
    s.points.push({ x: to.x, y: to.y, in: handle(to, c2) });
    cur = to;
  };
  for (const c of parsePath(d)) {
    let nextC: Pt | null = null;
    let nextQ: Pt | null = null;
    switch (c.type) {
      case "M":
        cur = { x: c.x, y: c.y };
        sub = { points: [{ ...cur }], closed: false };
        model.push(sub);
        start = cur;
        break;
      case "L":
      case "H":
      case "V":
      case "T": {
        const to = {
          x: c.type === "V" ? cur.x : c.x,
          y: c.type === "H" ? cur.y : c.y,
        };
        if (c.type === "T") {
          const q: Pt = lastQ ? lerp(lastQ, cur, 2) : cur;
          curve(lerp(cur, q, 2 / 3), lerp(to, q, 2 / 3), to);
          nextQ = q;
        } else {
          open().points.push(to);
          cur = to;
        }
        break;
      }
      case "C":
        curve({ x: c.x1, y: c.y1 }, { x: c.x2, y: c.y2 }, c);
        nextC = { x: c.x2, y: c.y2 };
        break;
      case "S": {
        const c1 = lastC ? lerp(lastC, cur, 2) : cur;
        curve(c1, { x: c.x2, y: c.y2 }, c);
        nextC = { x: c.x2, y: c.y2 };
        break;
      }
      case "Q": {
        const q = { x: c.x1, y: c.y1 };
        curve(lerp(cur, q, 2 / 3), lerp(c, q, 2 / 3), c);
        nextQ = q;
        break;
      }
      case "Z": {
        const s = sub as Subpath | null;
        if (s && !s.closed) {
          const pts = s.points;
          const last = pts[pts.length - 1];
          // A drawn closing segment back onto the start merges into the first anchor.
          if (pts.length > 1 && same(last, pts[0])) {
            pts[0].in = last.in;
            pts.pop();
          }
          s.closed = true;
        }
        cur = start;
        break;
      }
    }
    lastC = nextC;
    lastQ = nextQ;
  }
  const kept = model.filter((s) => s.points.length > 0);
  return kept.length ? kept : null;
}

const r2 = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
};
const fmt = (p: Pt) => `${r2(p.x)} ${r2(p.y)}`;

const seg = (a: Anchor, b: Anchor) =>
  a.out || b.in
    ? ` C${fmt(a.out ?? a)} ${fmt(b.in ?? b)} ${fmt(b)}`
    : ` L${fmt(b)}`;

/** `d` in the pen tool's format (absolute M/L/C/Z, two decimals). */
export function serializeD(model: PathModel): string {
  return model
    .map(({ points, closed }) => {
      let d = `M${fmt(points[0])}`;
      for (let i = 1; i < points.length; i++)
        d += seg(points[i - 1], points[i]);
      if (closed && points.length > 1) {
        const last = points[points.length - 1];
        if (last.out || points[0].in) d += seg(last, points[0]);
        d += " Z";
      } else if (closed) d += " Z";
      return d;
    })
    .join(" ");
}

/** Index of the segment ends: segment `i` runs from point `i` to point `i + 1` (wrapping when closed). */
export function segmentCount(s: Subpath): number {
  return s.closed ? s.points.length : s.points.length - 1;
}

export function segmentCubic(s: Subpath, i: number): Cubic {
  const a = s.points[i];
  const b = s.points[(i + 1) % s.points.length];
  // A line's controls sit at thirds so its `t` is linear, matching the straight insert.
  if (!a.out && !b.in) return [a, lerp(a, b, 1 / 3), lerp(a, b, 2 / 3), b];
  return [a, a.out ?? a, b.in ?? b, b];
}

const clone = (m: PathModel): PathModel =>
  m.map((s) => ({
    closed: s.closed,
    points: s.points.map((p) => ({
      x: p.x,
      y: p.y,
      in: p.in && { ...p.in },
      out: p.out && { ...p.out },
    })),
  }));

/** Anchor `i` of subpath `s` moved to `to`, its handles with it. */
export function moveAnchor(m: PathModel, s: number, i: number, to: Pt) {
  const next = clone(m);
  const p = next[s].points[i];
  const dx = to.x - p.x;
  const dy = to.y - p.y;
  p.x = to.x;
  p.y = to.y;
  if (p.in) p.in = { x: p.in.x + dx, y: p.in.y + dy };
  if (p.out) p.out = { x: p.out.x + dx, y: p.out.y + dy };
  return next;
}

/** Both handles present and pointing in opposite directions (within ~1°). */
export function isSmooth(p: Anchor): boolean {
  if (!p.in || !p.out) return false;
  const ax = p.in.x - p.x;
  const ay = p.in.y - p.y;
  const bx = p.out.x - p.x;
  const by = p.out.y - p.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  return Math.abs(ax * by - ay * bx) < 0.02 * la * lb && ax * bx + ay * by < 0;
}

/** Handle `which` of anchor `i` moved to `to`; a smooth anchor's opposite handle follows unless `breakMirror`. */
export function moveHandle(
  m: PathModel,
  s: number,
  i: number,
  which: "in" | "out",
  to: Pt,
  breakMirror = false,
): PathModel {
  const next = clone(m);
  const p = next[s].points[i];
  const other = which === "in" ? "out" : "in";
  const mirror = !breakMirror && isSmooth(m[s].points[i]);
  p[which] = handle(p, to);
  const o = p[other];
  if (mirror && o) {
    const len = Math.hypot(o.x - p.x, o.y - p.y);
    const dx = to.x - p.x;
    const dy = to.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d > 1e-9)
      p[other] = { x: p.x - (dx / d) * len, y: p.y - (dy / d) * len };
  }
  return next;
}

/** A point inserted on segment `seg` at `t`, split with de Casteljau so the outline doesn't change; returns its index. */
export function insertPoint(
  m: PathModel,
  s: number,
  segIndex: number,
  t: number,
): { model: PathModel; index: number } {
  const next = clone(m);
  const sub = next[s];
  const n = sub.points.length;
  const a = sub.points[segIndex];
  const b = sub.points[(segIndex + 1) % n];
  const [p0, p1, p2, p3] = segmentCubic(sub, segIndex);
  let point: Anchor;
  if (!a.out && !b.in) point = lerp(p0, p3, t);
  else {
    const p01 = lerp(p0, p1, t);
    const p12 = lerp(p1, p2, t);
    const p23 = lerp(p2, p3, t);
    const p012 = lerp(p01, p12, t);
    const p123 = lerp(p12, p23, t);
    const at = lerp(p012, p123, t);
    a.out = handle(a, p01);
    b.in = handle(b, p23);
    point = { ...at, in: handle(at, p012), out: handle(at, p123) };
  }
  sub.points.splice(segIndex + 1, 0, point);
  return { model: next, index: segIndex + 1 };
}

/** Anchor `i` removed, its neighbours joined; null when that would leave fewer than 2 points. */
// NOTE: neighbours keep their handles; refitting the joined curve to the old shape would be closer.
export function deletePoint(
  m: PathModel,
  s: number,
  i: number,
): PathModel | null {
  if (m[s].points.length <= 2) return null;
  const next = clone(m);
  next[s].points.splice(i, 1);
  return next;
}

/** Corner ↔ smooth: a handled anchor loses its handles; a corner gets handles along its neighbours' direction. */
export function toggleSmooth(m: PathModel, s: number, i: number): PathModel {
  const next = clone(m);
  const sub = next[s];
  const p = sub.points[i];
  if (p.in || p.out) {
    p.in = undefined;
    p.out = undefined;
    return next;
  }
  const n = sub.points.length;
  const prev = i > 0 || sub.closed ? sub.points[(i - 1 + n) % n] : null;
  const after = i < n - 1 || sub.closed ? sub.points[(i + 1) % n] : null;
  if ((!prev && !after) || n < 2) return next;
  const from = prev ?? p;
  const to = after ?? p;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) return next;
  const ux = dx / d;
  const uy = dy / d;
  const li = prev ? Math.hypot(p.x - prev.x, p.y - prev.y) / 3 : 0;
  const lo = after ? Math.hypot(after.x - p.x, after.y - p.y) / 3 : 0;
  p.in = handle(p, { x: p.x - ux * li, y: p.y - uy * li });
  p.out = handle(p, { x: p.x + ux * lo, y: p.y + uy * lo });
  return next;
}

export function cubicAt([p0, p1, p2, p3]: Cubic, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/** Closest point on a cubic to `p`: coarse samples, then a bisecting refine. */
export function nearestOnCubic(
  c: Cubic,
  p: Pt,
): { t: number; point: Pt; dist: number } {
  const d2 = (t: number) => {
    const q = cubicAt(c, t);
    return (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
  };
  const N = 32;
  let best = 0;
  for (let k = 1; k <= N; k++) if (d2(k / N) < d2(best / N)) best = k;
  let lo = Math.max(0, (best - 1) / N);
  let hi = Math.min(1, (best + 1) / N);
  for (let k = 0; k < 30; k++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;
    if (d2(a) < d2(b)) hi = b;
    else lo = a;
  }
  const t = (lo + hi) / 2;
  return { t, point: cubicAt(c, t), dist: Math.sqrt(d2(t)) };
}

/** The segment nearest `p` across the whole path. */
export function nearestSegment(
  m: PathModel,
  p: Pt,
): { s: number; seg: number; t: number; dist: number } | null {
  let best: { s: number; seg: number; t: number; dist: number } | null = null;
  m.forEach((sub, s) => {
    for (let i = 0; i < segmentCount(sub); i++) {
      const r = nearestOnCubic(segmentCubic(sub, i), p);
      if (!best || r.dist < best.dist)
        best = { s, seg: i, t: r.t, dist: r.dist };
    }
  });
  return best;
}
