/**
 * Lottie JSON -> Popkorn DSL converter core.
 *
 * Pure conversion logic — no Node builtins (fs/path/process), so this module
 * is importable from both the `cli.ts` CLI wrapper and browser
 * code (e.g. the demo's "Import Lottie" tool). The mapping is documented
 * inline where it earns comment; the high-level model: a Lottie comp becomes
 * a :root stage block plus one top-level rule per layer (emitted in REVERSE layer order
 * because Lottie paints last-to-first and Popkorn paints first-behind). Layer
 * transforms bake into transform/transform-origin/opacity; animated
 * properties become one @keyframes per node on the union of keyframe times;
 * spatial position keyframes become a CSS motion path.
 */
import { compactPath } from "@popkorn/parser";
import {
  computePathLength,
  parsePath,
  polystarToCommands,
} from "@popkorn/player";
import {
  type Rule as BaseRule,
  emitColor,
  num as fixed,
  imageUrl,
  sanitizeIdent,
  serializeRule,
  warnOnce,
} from "./shared.js";

export { validate } from "./shared.js";

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

// Decimals for emitted lengths; raised inside scaled-up scopes (see Converter.scoped).
let decimals = 2;
const num = (x: number, dec = decimals) => fixed(x, dec);

/** Round down to `dec` decimals, forgiving float noise just under a step. */
const floorTo = (x: number, dec: number) =>
  Math.floor(x * 10 ** dec + 1e-6) / 10 ** dec;

function asArr(s: unknown): number[] {
  return Array.isArray(s) ? (s as number[]) : [s as number];
}

/** first-of-axis: per-axis Lottie tangents store x/y as arrays; scalar as number. */
function first(v: unknown): number {
  return Array.isArray(v) ? (v as number[])[0] : (v as number);
}

/** cubic-bezier()/step-end easing from a keyframe's departing tangents (kf.o/kf.i),
 *  matching the per-segment convention used elsewhere. Null if none/degenerate. */
function tmEasing(kf: Kf): string | null {
  if (kf.h === 1) return "step-end";
  if (!kf.o || !kf.i) return null;
  const ox = first(kf.o.x),
    oy = first(kf.o.y),
    ix = first(kf.i.x),
    iy = first(kf.i.y);
  if ([ox, oy, ix, iy].some((v) => v === undefined || isNaN(v))) return null;
  return `cubic-bezier(${num(ox, 3)}, ${num(oy, 3)}, ${num(ix, 3)}, ${num(iy, 3)})`;
}

/**
 * [r,g,b] in 0..1 with an opacity 0..1 -> #rrggbb / rgba(). A 4th component is
 * ignored, as players do. Components well past 1 mean a 0..255 export; slightly
 * past 1 is an overshooting ease and just clamps.
 */
function lottieColor(c: number[], opacity = 1): string {
  const scale = c.slice(0, 3).some((v) => v >= 2) ? 1 : 255;
  const to255 = (v = 0) => Math.max(0, Math.min(255, Math.round(v * scale)));
  return emitColor(to255(c[0]), to255(c[1]), to255(c[2]), opacity);
}

/**
 * Count animatable properties carrying a Lottie expression. An expression is a
 * string `x` on a property object (which also carries `k`/`a`); a split-position
 * axis also uses `x`, but there it's an object/array, never a string — so the
 * string test alone distinguishes the two. We only count, never evaluate.
 */
function countExpressions(node: any): number {
  let n = 0;
  const walk = (v: any) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) walk(item);
      return;
    }
    if (typeof v.x === "string" && ("k" in v || "a" in v)) n++;
    for (const key in v) walk(v[key]);
  };
  walk(node);
  return n;
}

// ---------------------------------------------------------------------------
// Lottie property accessors
// ---------------------------------------------------------------------------

type Kf = {
  t: number;
  s?: number | number[];
  i?: any;
  o?: any;
  h?: number;
  to?: number[];
  ti?: number[];
};
interface Prop {
  animated: boolean;
  kfs: Kf[] | null;
  at: (t: number) => number[];
  curved?: boolean; // at() bends between keyframes, so a lerp needs extra stops
}

/**
 * Wrap a Lottie animatable property { a, k } into an accessor, absorbing the
 * real-world encoding quirks the rest of the converter should never see:
 *   - `k` may be a bare scalar, a value array, or a keyframe array;
 *   - `a` may be absent (animation is inferred from k being an array of {t,…});
 *   - split position `{ s: true, x, y }` is sampled onto a union keyframe grid;
 *   - legacy keyframes (`e` end-values, omitted final `s`, scalar `s`) are
 *     rewritten to the modern start-value-per-keyframe form (see normalizeKfs).
 */
export function prop(p: any): Prop | null {
  if (p == null) return null;

  // Split position/anchor: separately animated x/y (and rarely z) scalars.
  if ((p.s === true || p.s === 1) && (p.x !== undefined || p.y !== undefined))
    return splitProp(p);

  const kfs = keyframesOf(p);
  if (kfs) return { animated: true, kfs, at: (t) => sampleAt(kfs, t) };

  const v = asArr(p.k);
  return { animated: false, kfs: null, at: () => v };
}

/** True keyframe array? Inferred from shape (array of {t,…}) even when `a` lies. */
function keyframesOf(p: any): Kf[] | null {
  const k = p.k;
  if (
    Array.isArray(k) &&
    k.length > 0 &&
    k[0] &&
    typeof k[0] === "object" &&
    "t" in k[0]
  ) {
    return normalizeKfs(k);
  }
  // `a:1` with a degenerate/empty k still means "animated"; normalize what's there.
  if (p.a === 1 && Array.isArray(k)) return normalizeKfs(k);
  return null;
}

/**
 * Rewrite a raw keyframe list into the canonical form the sampler expects:
 * sorted by t, every keyframe carrying an array `s`. Legacy exports store the
 * segment end value as `e` on the departing keyframe and may omit the arriving
 * keyframe's `s` (including the final one) — fill each missing `s` from the
 * previous keyframe's `e` (else its `s`). Scalar `s`/`e` are wrapped. Null or
 * zero spatial tangents are left for hasSpatialTangents to treat as absent.
 */
// Frames between the two halves of a same-time keyframe pair.
const JUMP_EPS = 1e-3;

export function normalizeKfs(raw: any[]): Kf[] {
  const sorted = raw
    .filter((k) => k && typeof k === "object")
    .slice()
    .sort((a, b) => (a.t || 0) - (b.t || 0));
  const out: Kf[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const k = sorted[i];
    let s = k.s;
    if (s == null) {
      const prev = sorted[i - 1];
      s = prev ? (prev.e ?? prev.s) : undefined;
    }
    if (s == null) s = k.e ?? [0];
    out.push({
      t: k.t || 0,
      s: asArr(s),
      i: k.i,
      o: k.o,
      h: k.h,
      to: k.to ?? undefined,
      ti: k.ti ?? undefined,
    });
  }
  // Keyframes sharing a time are an instant jump: the earlier one becomes a hold a hair before.
  for (let i = out.length - 2; i >= 0; i--)
    if (out[i].t >= out[i + 1].t) {
      out[i].t = out[i + 1].t - JUMP_EPS;
      out[i].h = 1;
    }
  return out;
}

/**
 * Split position `{ s:true, x:{…}, y:{…} }`: build a normal Prop by sampling
 * both axis curves onto the union of their keyframe times. Reuses prop()/
 * sampleAt so each axis's own scalar-vs-keyframe encoding is handled uniformly.
 */
export function splitProp(p: any): Prop {
  const x = prop(p.x) ?? { animated: false, kfs: null, at: () => [0] };
  const y = prop(p.y) ?? { animated: false, kfs: null, at: () => [0] };
  const at = (t: number) => [x.at(t)[0] ?? 0, y.at(t)[0] ?? 0];

  if (!x.animated && !y.animated) {
    const v = at(0);
    return { animated: false, kfs: null, at: () => v };
  }

  const kfs = mergeTracks([x, y]).map((k) => ({ ...k, s: at(k.t) }));
  return { animated: true, kfs, at };
}

/**
 * Do the two axes of a split position/scale genuinely need per-axis timing?
 * True when their keyframe grids differ, or (same grid) any per-segment easing
 * or hold differs. When false the axes are interchangeable and the cleaner
 * combined translate()/scale() is exact — so we only split when they diverge.
 */
export function axesDiverge(x: Prop, y: Prop): boolean {
  const xk = x.kfs,
    yk = y.kfs;
  if (!xk || !yk) return false;
  if (xk.length !== yk.length || xk.some((k, i) => k.t !== yk[i].t))
    return true;
  const ez = (k: Kf) =>
    k.h === 1
      ? "h"
      : k.o && k.i
        ? `${first(k.o.x)},${first(k.o.y)},${first(k.i.x)},${first(k.i.y)}`
        : "";
  return xk.some((k, i) => ez(k) !== ez(yk[i]));
}

/** A keyframe's departing cubic-bezier [x1, y1, x2, y2] on one axis, or null for holds/missing tangents. */
function kfBezier(kf: Kf, axis = 0): number[] | null {
  if (kf.h === 1 || !kf.o || !kf.i) return null;
  const pick = (v: any) => (Array.isArray(v) ? (v[axis] ?? v[0]) : v);
  const bz = [pick(kf.o.x), pick(kf.o.y), pick(kf.i.x), pick(kf.i.y)];
  return bz.some((v) => typeof v !== "number" || isNaN(v)) ? null : bz;
}

/** Curve parameter where one coordinate (0 = x, 1 = y) of an easing bezier reaches `v`. */
function bezierParam(bz: number[], coord: 0 | 1, v: number): number {
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 40; i++) {
    const u = (lo + hi) / 2;
    if (bezierAt(bz[coord], bz[coord + 2], u) < v) lo = u;
    else hi = u;
  }
  return (lo + hi) / 2;
}
function bezierAt(p1: number, p2: number, u: number): number {
  const m = 1 - u;
  return 3 * m * m * u * p1 + 3 * m * u * u * p2 + u * u * u;
}

/** Eased progress of a segment at time fraction `f`. */
function easedAt(bz: number[] | null, f: number): number {
  if (!bz || f <= 0 || f >= 1) return Math.max(0, Math.min(1, f));
  return bezierAt(bz[1], bz[3], bezierParam(bz, 0, f));
}

/** The easing of the slice [f0, f1] of a segment, rescaled to its own unit square. */
function sliceBezier(bz: number[] | null, f0: number, f1: number) {
  if (!bz || (f0 <= 0 && f1 >= 1)) return bz;
  const u0 = f0 <= 0 ? 0 : bezierParam(bz, 0, f0),
    u1 = f1 >= 1 ? 1 : bezierParam(bz, 0, f1);
  const blossom = (p1: number, p2: number, a: number, b: number, c: number) =>
    p1 *
      (a * (1 - b) * (1 - c) + b * (1 - a) * (1 - c) + c * (1 - a) * (1 - b)) +
    p2 * (a * b * (1 - c) + a * c * (1 - b) + b * c * (1 - a)) +
    a * b * c;
  const axis = (p1: number, p2: number) => {
    const q0 = blossom(p1, p2, u0, u0, u0),
      span = blossom(p1, p2, u1, u1, u1) - q0;
    if (Math.abs(span) < 1e-9) return null;
    return [
      (blossom(p1, p2, u0, u0, u1) - q0) / span,
      (blossom(p1, p2, u0, u1, u1) - q0) / span,
    ];
  };
  const x = axis(bz[0], bz[2]),
    y = axis(bz[1], bz[3]);
  return x && y ? [x[0], y[0], x[1], y[1]] : null;
}
const easeOf = (bz: number[] | null) =>
  bz ? { o: { x: bz[0], y: bz[1] }, i: { x: bz[2], y: bz[3] } } : {};

/** Index of the segment holding t (its departing keyframe), or -1 outside the track. */
function segmentAt(kfs: Kf[], t: number): number {
  if (t < kfs[0].t || t >= kfs[kfs.length - 1].t) return -1;
  let i = 0;
  while (kfs[i + 1].t <= t) i++;
  return i;
}

/** Eased value of a keyframe list at frame t; each component follows its own axis easing. */
function sampleAt(kfs: Kf[], t: number): number[] {
  const i = segmentAt(kfs, t);
  if (i < 0) return asArr(kfs[t < kfs[0].t ? 0 : kfs.length - 1].s);
  const a = kfs[i],
    sa = asArr(a.s);
  if (a.h === 1) return sa;
  const sb = asArr(kfs[i + 1].s),
    f = (t - a.t) / (kfs[i + 1].t - a.t);
  return sa.map((v, k) => v + ((sb[k] ?? v) - v) * easedAt(kfBezier(a, k), f));
}

/** One vector component of an animated prop as its own scalar track. */
function axisProp(p: Prop, axis: number): Prop {
  const kfs = p.kfs!.map((k) => ({
    t: k.t,
    h: k.h,
    s: [asArr(k.s)[axis] ?? asArr(k.s)[0]],
    ...easeOf(kfBezier(k, axis)),
  }));
  return { animated: true, kfs, at: (t) => sampleAt(kfs, t) };
}

/** A position prop whose at() follows its spatial tangents by arc length. */
function spatialProp(p: Prop | null): Prop | null {
  if (!p?.kfs || !hasSpatialTangents(p.kfs)) return p;
  const kfs = p.kfs;
  const N = 48;
  const tables = new Map<number, { pts: number[][]; len: number[] }>();
  const table = (i: number) => {
    let tb = tables.get(i);
    if (tb) return tb;
    const a = asArr(kfs[i].s),
      b = asArr(kfs[i + 1].s),
      to = kfs[i].to ?? [],
      ti = kfs[i].ti ?? [];
    const pts: number[][] = [],
      len = [0];
    for (let n = 0; n <= N; n++) {
      const u = n / N,
        m = 1 - u;
      pts.push(
        [0, 1].map(
          (k) =>
            m * m * m * a[k] +
            3 * m * m * u * (a[k] + (to[k] || 0)) +
            3 * m * u * u * (b[k] + (ti[k] || 0)) +
            u * u * u * b[k],
        ),
      );
      if (n)
        len.push(
          len[n - 1] +
            Math.hypot(pts[n][0] - pts[n - 1][0], pts[n][1] - pts[n - 1][1]),
        );
    }
    tb = { pts, len };
    tables.set(i, tb);
    return tb;
  };
  const at = (t: number) => {
    const i = segmentAt(kfs, t);
    if (i < 0 || kfs[i].h === 1) return sampleAt(kfs, t);
    const { pts, len } = table(i);
    const f = (t - kfs[i].t) / (kfs[i + 1].t - kfs[i].t);
    const d = Math.max(0, Math.min(1, easedAt(kfBezier(kfs[i]), f))) * len[N];
    let n = 1;
    while (n < N && len[n] < d) n++;
    const g =
      len[n] > len[n - 1] ? (d - len[n - 1]) / (len[n] - len[n - 1]) : 0;
    return [0, 1].map((k) => pts[n - 1][k] + (pts[n][k] - pts[n - 1][k]) * g);
  };
  return { animated: true, kfs, at, curved: true };
}

/**
 * One keyframe grid for a value computed from several props. A segment where
 * every moving prop shares an easing keeps it (sliced when the grids differ);
 * otherwise, or when a prop is `curved`, it splits into short linear steps.
 */
function mergeTracks(props: (Prop | null | undefined)[], curved = false): Kf[] {
  const tracks = props.flatMap((p) =>
    p?.animated && p.kfs?.length ? [p] : [],
  );
  const times = [
    ...new Set(tracks.flatMap((p) => p.kfs!.map((k) => k.t))),
  ].sort((a, b) => a - b);
  const out: Kf[] = [];
  for (let n = 0; n < times.length; n++) {
    const t = times[n],
      next = times[n + 1];
    const native = tracks
      .map((p) => p.kfs!.find((k) => k.t === t))
      .find(Boolean);
    if (next === undefined) {
      out.push({ t, i: native?.i, o: native?.o, h: native?.h });
      break;
    }
    const eases = new Map<string, number[] | null>();
    let jumps = false,
      bends = curved;
    for (const p of tracks) {
      const kfs = p.kfs!,
        i = segmentAt(kfs, t);
      if (i < 0) continue;
      const a = kfs[i],
        b = kfs[i + 1];
      const moves = asArr(a.s).some((v, k) => v !== asArr(b.s)[k]);
      if (a.h === 1) {
        if (moves && b.t === next) jumps = true;
        continue;
      }
      if (!moves && !p.curved) continue;
      if (p.curved) bends = true;
      const span = b.t - a.t;
      asArr(a.s).forEach((v, k) => {
        if (v === asArr(b.s)[k]) return;
        const bz = sliceBezier(
          kfBezier(a, k),
          (t - a.t) / span,
          (next - a.t) / span,
        );
        eases.set(bz ? bz.map((x) => x.toFixed(3)).join() : "", bz);
      });
    }
    if (!eases.size) {
      out.push({ t, i: native?.i, o: native?.o, h: jumps ? 1 : native?.h });
      continue;
    }
    // A sibling's hold jumps at `next`; stop a hair short so its old value shows until then.
    const end = jumps ? next - JUMP_EPS : next;
    const steps =
      bends || eases.size > 1
        ? Math.max(1, Math.min(24, Math.ceil(next - t)))
        : 1;
    const ease = steps === 1 ? easeOf([...eases.values()][0]) : {};
    for (let k = 0; k < steps; k++)
      out.push({ t: t + ((end - t) * k) / steps, ...ease });
    if (jumps) out.push({ t: end, h: 1 });
  }
  return out;
}

/** Linear-sample a position-sorted stop list at `p` (clamped at both ends). */
function sampleStopScalar<T extends { pos: number }>(
  stops: T[],
  p: number,
  get: (s: T) => number,
): number {
  if (p <= stops[0].pos) return get(stops[0]);
  const last = stops[stops.length - 1];
  if (p >= last.pos) return get(last);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i],
      b = stops[i + 1];
    if (p >= a.pos && p <= b.pos) {
      const f = b.pos - a.pos > 0 ? (p - a.pos) / (b.pos - a.pos) : 0;
      return get(a) + (get(b) - get(a)) * f;
    }
  }
  return get(last);
}

function hasSpatialTangents(kfs: Kf[]): boolean {
  return kfs.some(
    (k) =>
      (Array.isArray(k.to) && k.to.some((v) => Math.abs(v) > 1e-6)) ||
      (Array.isArray(k.ti) && k.ti.some((v) => Math.abs(v) > 1e-6)),
  );
}

// ---------------------------------------------------------------------------
// Intermediate rule tree
// ---------------------------------------------------------------------------

interface Channel {
  priority: number; // easing/offset owner tie-break (higher wins)
  kfs: Kf[]; // driving keyframes (for union of times + per-segment easing)
  sample: (t: number) => Sample; // dsl values at a frame
}
type Sample = Partial<{
  tx: number;
  ty: number;
  txx: number;
  txy: number;
  rot: number;
  sx: number;
  sy: number;
  scx: number;
  scy: number;
  skx: number;
  opacity: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  offsetDistance: number;
  trimStart: number;
  trimEnd: number;
  trimOffset: number;
  dashOffset: number;
  filter: string;
  outerRadius: number;
  innerRadius: number;
  starRotation: number;
  sides: number;
  outerRoundness: number;
  innerRoundness: number;
  d: string;
  raw: string[]; // declarations already written out, for values that aren't plain numbers
  clipPath: string; // full clip-path list value, e.g. `path('…') path('…')`
}>;

/** One Lottie `tm` item. */
type RawTrim = {
  s: Prop | null;
  e: Prop | null;
  o: Prop | null;
  // m:2 "individually": one window over the shapes in order.
  sequential: boolean;
  // Rules carrying it; a sequential trim spanning several can't run across them.
  uses: number;
};
/** The trim window a node ends up with, static or per-property animated. */
type TrimInfo = {
  start: number;
  end: number;
  offset: number;
  startCh: Track | null;
  endCh: Track | null;
  offsetCh: Track | null;
};

/** Per-comp context threaded through layer conversion. */
interface LayerCtx {
  childrenOf: Map<number, any[]>;
  prefix: string;
  ruleByInd: Map<number, Rule>;
  compIp: number; // containing comp's in-point (frames)
  compOp: number; // containing comp's out-point (frames)
  byInd: Map<number, any>;
  indexByInd: Map<number, number>; // ind -> global stack index (array order)
  // Lifted layers: ind -> host ind (null = comp top level); see planHosting.
  hostOf: Map<number, number | null>;
  origParent: Map<number, number>; // ind -> Lottie parent ind (tree edges only)
  outerByInd: Map<number, Rule>; // ind -> the layer's outermost rule
  ghosts: { rule: Rule; of: number; for: number }[];
  consumedSrc: Set<number>; // inds used as a track-matte source
  scale: number; // scale the comp itself is drawn at
}

/** A keyframed style channel (its own @keyframes). */
type Track = { kfs: Kf[]; sample: (t: number) => Sample };
/** One `fl`/`gf` paint; `idx` is its position in the item list. */
interface FillStyle {
  idx: number;
  depth: number; // scope nesting; a deeper style paints over an outer one
  color: string;
  ch: Track | null;
  rule: number | null;
}
/** One `st`/`gs` paint and its outline parameters. */
interface StrokeStyle {
  idx: number;
  depth: number;
  color: string;
  ch: Track | null;
  width: number | null;
  widthCh: Track | null;
  lineCap: string;
  lineJoin: string;
  miterLimit: number | null;
  dashArray: number[] | null;
  dashOffset: number;
  dashOffsetCh: Track | null;
}
/** Paint style inherited from an enclosing group down to descendant shapes. */
interface InheritedStyle {
  fill: FillStyle | null;
  stroke: StrokeStyle | null;
  trims: RawTrim[]; // innermost first
  depth: number;
}
const EMPTY_STYLE: InheritedStyle = {
  fill: null,
  stroke: null,
  trims: [],
  depth: 0,
};

/**
 * A solid-color channel driven by the union of a color track and an opacity
 * track (Lottie keeps a fill/stroke's `c` and `o` on separate timelines). One
 * or both may animate; sample the color at each merged keyframe time, folding
 * opacity into its alpha via `lottieColor` (which emits rgba() for alpha<1).
 * `key` is the DSL property the channel writes ('fill' or 'stroke'). Mirrors
 * the `gf` grid-union pattern. Callers guarantee at least one track animates.
 */
function colorOpacityChannel(
  c: ReturnType<typeof prop>,
  o: ReturnType<typeof prop>,
  key: "fill" | "stroke",
): { base: string; ch: (t: number) => Sample; kfs: Kf[] } {
  const kfs = mergeTracks([c, o]);
  const opAt = (t: number) => (o ? (o.at(t)[0] ?? 100) / 100 : 1);
  const colorAt = (t: number) => (c ? c.at(t) : [0, 0, 0]);
  const swatch = (t: number) => lottieColor(colorAt(t), opAt(t));
  const ch = (t: number): Sample =>
    key === "fill" ? { fill: swatch(t) } : { stroke: swatch(t) };
  return { base: swatch(kfs[0].t), ch, kfs };
}

/**
 * A skewed layer's rotate/scale/skew as Popkorn's rotate·scale·skewX. lottie-web's
 * linear part is R(r)·R(−sa)·shearX(−tan sk)·R(sa)·S; R(r) stays out of the
 * decomposition so animated rotation never wraps. Static props give `fixed`,
 * animated ones one channel on the union of their keyframes.
 */
function lottieSkew(
  r: Prop | null,
  s: Prop | null,
  sk: Prop,
  sa: Prop | null,
): {
  fixed?: { rot: number; sx: number; sy: number; skew: number };
  channel?: Channel;
} {
  const rad = Math.PI / 180;
  const at = (t: number) => {
    const sv = s ? s.at(t) : [];
    const sx = (sv[0] ?? 100) / 100,
      sy = (sv[1] ?? 100) / 100;
    const k = -Math.tan((sk.at(t)[0] || 0) * rad);
    const c = Math.cos((sa?.at(t)[0] || 0) * rad),
      sn = Math.sin((sa?.at(t)[0] || 0) * rad);
    // R(−sa)·shearX(k)·R(sa) = I + k·[c·s, c²; −s², −c·s], then ·diag(sx, sy).
    return [
      (1 + k * c * sn) * sx,
      -k * sn * sn * sx,
      k * c * c * sy,
      (1 - k * c * sn) * sy,
    ];
  };
  const kfs = mergeTracks([r, s, sk, sa], sk.animated || !!sa?.animated);
  if (!kfs.length) {
    const d = decompose2x2(at(0));
    return { fixed: { ...d, rot: (r?.at(0)[0] || 0) + d.rot } };
  }
  return { channel: matrixChannel(kfs, at, (t) => r?.at(t)[0] || 0) };
}

/** An animated 2x2 as rotate/scale/skewX, picking the decomposition nearest the previous keyframe's. */
function matrixChannel(
  kfs: Kf[],
  matAt: (t: number) => number[],
  extraRot: (t: number) => number = () => 0,
): Channel {
  const poses = new Map<number, ReturnType<typeof decompose2x2>>();
  let prev = 0;
  const near = (t: number) => {
    const d = decompose2x2(matAt(t));
    // A collapsed axis has no angle of its own.
    if (!d.sx) d.rot = prev;
    const half = Math.round((prev - d.rot) / 180);
    return half % 2
      ? { rot: d.rot + half * 180, sx: -d.sx, sy: -d.sy, skew: d.skew }
      : { ...d, rot: d.rot + half * 180 };
  };
  for (const { t } of kfs) {
    const d = near(t);
    poses.set(t, d);
    prev = d.rot;
  }
  return {
    priority: 4,
    kfs,
    sample: (t) => {
      const d = poses.get(t) ?? near(t);
      return { rot: d.rot + extraRot(t), sx: d.sx, sy: d.sy, skx: d.skew };
    },
  };
}

/**
 * Orthographic 2x2 [a, b, c, d] (x' = a·x + c·y, y' = b·x + d·y) of a 3D layer's
 * X/Y rotation chain (degrees), mirroring lottie-web's TransformProperty order
 * rotateY(ry)·rotateX(rx)·rotateZ(-or.z)·rotateY(or.y)·rotateX(or.x) on z=0 points.
 */
function project3d(rx: number, ry: number, or: number[]): number[] {
  const rad = Math.PI / 180;
  const img = (x: number, y: number) => {
    let z = 0;
    const rotX = (deg: number) => {
      const c = Math.cos(deg * rad),
        s = Math.sin(deg * rad);
      [y, z] = [y * c + z * s, -y * s + z * c];
    };
    const rotY = (deg: number) => {
      const c = Math.cos(deg * rad),
        s = Math.sin(deg * rad);
      [x, z] = [x * c - z * s, x * s + z * c];
    };
    const c = Math.cos(-(or[2] || 0) * rad),
      s = Math.sin(-(or[2] || 0) * rad);
    rotY(ry);
    rotX(rx);
    [x, y] = [x * c + y * s, -x * s + y * c];
    rotY(or[1] || 0);
    rotX(or[0] || 0);
    return [x, y];
  };
  return [...img(1, 0), ...img(0, 1)];
}

/**
 * Decompose a 2x2 [a, b, c, d] into Popkorn's rotate(θ)·scale(sx, sy)·skewX(k)
 * (degrees). NOTE: a collapsed x axis (sx = 0) keeps θ = k = 0.
 */
function decompose2x2(m: number[]): {
  rot: number;
  sx: number;
  sy: number;
  skew: number;
} {
  const [a, b, c, d] = m;
  const sx = Math.hypot(a, b);
  if (sx < 1e-9) return { rot: 0, sx: 0, sy: d, skew: 0 };
  const th = Math.atan2(b, a),
    cos = Math.cos(th),
    sin = Math.sin(th);
  const sy = -c * sin + d * cos;
  const skew = Math.atan((c * cos + d * sin) / sx);
  return { rot: th * (180 / Math.PI), sx, sy, skew: skew * (180 / Math.PI) };
}

/** One emitted @keyframes + its animation-shorthand timing, for a single channel. */
interface AnimSpec {
  name: string;
  blocks: { offset: number; decls: string[]; easing?: string }[];
  durationSec: number;
  delaySec: number;
  // Modal per-segment easing, hoisted into the `animation:` shorthand's timing
  // slot so matching keyframes can drop their own `animation-timing-function`.
  // The player resolves `prev.easing || defaultEasing`, so this is loss-free.
  defaultEasing: string;
}

interface Rule extends BaseRule {
  channels: Channel[];
  children: Rule[];
  /** Copies its `repeat:` makes; each adds `-1`…`-n` to every id below. */
  copies?: number;
  // One anim per animated channel, so each keeps its own keyframe times and
  // per-segment easing (emitted as a comma-separated `animation:` list). Distinct
  // transform components (translate/rotate/scale/opacity) never share a timeline.
  anims?: AnimSpec[];
}

// ---------------------------------------------------------------------------
// Converter
// ---------------------------------------------------------------------------

// The player refuses more copies than this from one `repeat:`.
const MAX_COPIES = 10000;

const BLOCKED_MODIFIERS: Record<string, string> = {
  rd: "round-corners (rd)",
  op: "offset-path modifier (op)",
  zz: "zig-zag (zz)",
  pb: "pucker-bloat (pb)",
};

/**
 * Doc-level normalization run once before conversion: give every layer a stable
 * `ind` (synthetic negative ids for the ones production exports omit, so parent
 * resolution and id derivation always have something to key on). Property- and
 * item-level quirks are absorbed at their point of use (prop(), processItems).
 */
export function normalizeDoc(lottie: any): void {
  resolveSlots(lottie, lottie.slots ?? {});
  liftClosedFlags(lottie);
  const fixInds = (layers: any[]) => {
    const used = new Set<number>();
    for (const l of layers) if (l && typeof l.ind === "number") used.add(l.ind);
    let synth = -1;
    for (const l of layers) {
      if (!l || typeof l.ind === "number") continue;
      while (used.has(synth)) synth--;
      l.ind = synth;
      used.add(synth);
    }
  };
  if (Array.isArray(lottie.layers)) fixInds(lottie.layers);
  if (Array.isArray(lottie.assets))
    for (const a of lottie.assets)
      if (a && Array.isArray(a.layers)) fixInds(a.layers);
}

/** Before 4.4.18 the closed flag sat beside a path instead of in its value. */
function liftClosedFlags(lottie: any) {
  const [major = 0, minor = 0, patch = 0] = String(lottie.v ?? "9")
    .split(".")
    .map(Number);
  if ((major - 4 || minor - 4 || patch - 18) >= 0) return;
  const close = (ks: any, c: unknown) => {
    if (c === undefined || !ks?.k) return;
    const values = Array.isArray(ks.k)
      ? ks.k.flatMap((k: any) => [k?.s?.[0], k?.e?.[0]])
      : [ks.k];
    for (const v of values) if (v) v.c = c;
  };
  const walk = (items: any) => {
    if (!Array.isArray(items)) return;
    for (const it of items) {
      if (it?.ty === "sh") close(it.ks, it.closed);
      else if (it?.ty === "gr") walk(it.it);
    }
  };
  for (const scope of [lottie, ...(lottie.assets ?? [])])
    for (const l of scope?.layers ?? []) {
      walk(l?.shapes);
      for (const m of l?.masksProperties ?? []) close(m?.pt, m?.cl);
    }
}

/** Signed vertex area of a mask path at each keyframe; the sign is its winding. */
function maskWindings(pt: any): number[] {
  const shapes = isAnimatedShape(pt)
    ? normalizeKfs(pt.k).map(shapeKf)
    : [pt?.k];
  return shapes.map((sh) => {
    const v: number[][] = sh?.v ?? [];
    return v.reduce((sum, [x, y], i) => {
      const [nx, ny] = v[(i + 1) % v.length];
      return sum + x * ny - nx * y;
    }, 0);
  });
}

/** Point every `sid` property at its slot's value; one with neither value reads as 0. */
function resolveSlots(node: any, slots: Record<string, any>) {
  if (!node || typeof node !== "object") return;
  if (typeof node.sid === "string") {
    const p = slots[node.sid]?.p;
    if (p) {
      delete node.a;
      delete node.k;
      Object.assign(node, p);
    } else if (node.k === undefined && node.p === undefined) node.k = 0;
  }
  for (const key in node) if (key !== "slots") resolveSlots(node[key], slots);
}

export interface LottieOptions {
  /** Write large repeated parts once, as `@define` symbols: smaller, but edits then reach every copy. */
  symbols?: boolean;
}

export class Converter {
  warnings: string[] = [];
  blocked = new Set<string>();
  private ids = new Set<string>();
  private synthId = 1;
  private assets = new Map<string, any>();
  // Font descriptors keyed by fName (referenced by a text document's `f`).
  private fonts = new Map<string, any>();
  // Embedded glyphs; only their advances are used, to wrap box text.
  private chars: any[] = [];
  // Each emitted image node's content decl list + its asset id/data URI, so a data
  // URI referenced by more than one node can be hoisted into a single :root
  // custom property instead of being inlined (and duplicated) at every use.
  private imageUses: { decls: string[]; assetId: string; uri: string }[] = [];
  // refIds of precomps currently being expanded, for cycle detection.
  private compStack = new Set<string>();
  fr = 60;
  ip = 0;
  // Frame (in the current comp's frames) at which this scope's local clock reads 0.
  private origin = 0;
  // Playback window [ip, op] (frames) of the comp currently being built, used to
  // clamp animation windows to what lottie-web actually renders. Set per comp in
  // buildLayerList (save/restore around precomp recursion).
  private clampIp = -Infinity;
  private clampOp = Infinity;
  // Largest scale the scope being built is drawn at.
  private scale = 1;

  /** Frame -> seconds floored to the ms, so a rounded boundary never lands past its frame. */
  frameSec(frame: number): string {
    return num(floorTo(frame / this.fr, 3), 3);
  }

  warnOnce(msg: string) {
    warnOnce(this.warnings, msg);
  }

  private uniqueId(raw: string): string {
    // Sanitize to a valid DSL ident: ascii word chars only, no leading digit,
    // no leading/trailing dashes. Unicode/emoji names collapse away, so fall
    // back to a synthetic base; collisions get deterministic -2/-3 suffixes.
    let base = sanitizeIdent(raw);
    if (!base || !/^[a-zA-Z_]/.test(base))
      base = ("l-" + base).replace(/-+$/g, "");
    if (base === "l-" || base === "l") base = "l-" + this.synthId++;
    let id = base;
    let n = 2;
    while (this.ids.has(id)) id = `${base}-${n++}`;
    this.ids.add(id);
    return id;
  }

  convert(lottie: any, { symbols = false }: LottieOptions = {}): string {
    if (!Array.isArray(lottie?.layers))
      throw new Error("not a Lottie animation (no layers list)");
    normalizeDoc(lottie);
    this.fr = lottie.fr || 60;
    this.ip = lottie.ip || 0;
    this.origin = this.ip;
    const op = lottie.op || 0;
    const w = lottie.w || 800;
    const h = lottie.h || 600;
    const durSec = (op - this.ip) / this.fr;

    // Index assets by id for image (ty 2) layers.
    if (Array.isArray(lottie.assets))
      for (const a of lottie.assets) {
        if (!a || a.id == null) continue;
        if (this.assets.has(a.id))
          this.warnOnce(`duplicate asset id '${a.id}'; last one wins`);
        this.assets.set(a.id, a);
      }

    // Index fonts by fName for text (ty 5) layers.
    if (lottie.fonts && Array.isArray(lottie.fonts.list))
      for (const f of lottie.fonts.list)
        if (f && f.fName != null) this.fonts.set(f.fName, f);
    if (Array.isArray(lottie.chars) && lottie.chars.length) {
      this.chars = lottie.chars;
      this.warnOnce(
        "embedded glyph outlines (chars) not used; text needs its font installed",
      );
    }

    // Lottie expressions (`x` on an animatable property) are not evaluated — warn
    // once per file so the drop isn't silent, then convert the static/keyframe
    // values as usual.
    const exprCount = countExpressions(lottie);
    if (exprCount)
      this.warnOnce(`expressions dropped (${exprCount} properties)`);

    const topRules = this.buildLayerList(lottie.layers, "", this.ip, op);

    shortenIds(topRules);

    // Hoist any data URI used by more than one node into a shared :root var.
    const rootVars = this.dedupeImages();

    // Serialize the body (keyframes + rules), then hoist repeated path geometry
    // into shared :root vars — a d-string reused at N sites is N-1 duplicate
    // copies of a large token. Runs on the assembled text so static geometry and
    // keyframe morph targets dedupe together (same spirit as image dedup above).
    const keyframeBlocks: string[] = [];
    // Tracks with the same body share one @keyframes, named after the first.
    const nameByBody = new Map<string, string>();
    const collectKf = (r: Rule) => {
      for (const a of r.anims ?? []) {
        const body = keyframesBody(a);
        const shared = nameByBody.get(body);
        if (shared) a.name = shared;
        else {
          nameByBody.set(body, a.name);
          keyframeBlocks.push(`@keyframes ${a.name} ${body}`);
        }
      }
      r.children.forEach(collectKf);
    };
    topRules.forEach(collectKf);
    const bodyParts: string[] = [];
    if (keyframeBlocks.length) bodyParts.push(keyframeBlocks.join("\n\n"));
    if (symbols) for (const s of extractSymbols(topRules)) bodyParts.push(s);
    for (const r of topRules) bodyParts.push(serializeRule(r, 0, true));
    const { body: pathBody, vars: pathVars } = dedupePaths(
      compactPathData(bodyParts.join("\n\n")),
    );
    // Then hoist repeated easings (runs after path dedup so the two passes
    // operate on disjoint tokens; a cubic-bezier never sits inside a path()).
    const { body, vars: easingVars } = dedupeEasings(pathBody);

    // Serialize.
    const out: string[] = [];
    out.push(`/* Generated from Lottie by @popkorn/converters */`);
    out.push(`/* comp ${w}x${h} @ ${this.fr}fps, duration ${num(durSec)}s */`);
    out.push("");
    // Stage config and hoisted image/path custom properties share one `:root`.
    out.push(`:root {`);
    out.push(`  width: ${num(w)}px;`);
    out.push(`  height: ${num(h)}px;`);
    // Comp length, so a static tail or window-only comp loops at op like Lottie.
    if (op > this.ip) out.push(`  duration: ${this.frameSec(op - this.ip)}s;`);
    for (const v of [...rootVars, ...pathVars, ...easingVars]) out.push(v);
    out.push(`}`);
    out.push("");
    out.push(body);

    return (
      out
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trimEnd() + "\n"
    );
  }

  // --- layer list -> rules ------------------------------------------------

  /**
   * A data URI inlined at N>1 use sites is N-1 copies of dead weight (the FIFA
   * preloader is 5x101KB = 51% of its output). Rewrite each such `content: url(…)`
   * to `content: var(--img-<id>)` and return the `:root` declarations that define
   * each URI once.
   * Single-use assets stay inlined, so image-free / single-image files are
   * byte-identical to before.
   */
  private dedupeImages(): string[] {
    const count = new Map<string, number>();
    for (const u of this.imageUses)
      count.set(u.assetId, (count.get(u.assetId) || 0) + 1);
    const vars: string[] = [];
    // Ids that differ only in punctuation still get a variable each.
    const names = new Map<string, string>();
    const taken = new Set<string>();
    for (const u of this.imageUses) {
      if ((count.get(u.assetId) || 0) < 2) continue;
      let varName = names.get(u.assetId);
      if (!varName) {
        const base = `--img-${u.assetId.replace(/[^\w-]/g, "-")}`;
        varName = base;
        for (let n = 2; taken.has(varName); n++) varName = `${base}-${n}`;
        taken.add(varName);
        names.set(u.assetId, varName);
        vars.push(`  ${varName}: ${imageUrl(u.uri)};`);
      }
      const i = u.decls.findIndex((d) => d.startsWith("content:"));
      if (i >= 0) u.decls[i] = `content: var(${varName})`;
    }
    return vars;
  }

  private isConvertible(l: any): boolean {
    return (
      l &&
      (l.ty === 0 ||
        l.ty === 1 ||
        l.ty === 2 ||
        l.ty === 3 ||
        l.ty === 4 ||
        l.ty === 5)
    );
  }

  /**
   * Convert one composition's layer list (the root comp, or a precomp asset's
   * layers) into top-level rules. Parenting, reverse paint order, and track
   * masks are all resolved locally within the list. `prefix` namespaces ids so
   * multiple instances of the same precomp never collide.
   */
  private buildLayerList(
    layers: any[],
    prefix: string,
    compIp: number,
    compOp: number,
  ): Rule[] {
    // Scope the animation-clamp window to this comp (restored after, so a nested
    // precomp's window doesn't leak back into its parent).
    const prevClampIp = this.clampIp,
      prevClampOp = this.clampOp;
    this.clampIp = compIp;
    this.clampOp = compOp;

    const byInd = new Map<number, any>();
    // Global paint-stack index of each layer (array order; earlier = on top).
    // Used to assign z-index so nested parented layers reproduce Lottie's stack
    // order within the parent's slot (Lottie parenting is transform-only).
    const indexByInd = new Map<number, number>();
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      if (typeof l.ind === "number") {
        byInd.set(l.ind, l);
        indexByInd.set(l.ind, i);
      }
    }

    // Record blocked non-convertible layer types.
    for (const l of layers) {
      if (this.isConvertible(l)) continue;
      if (l?.ty === 13)
        this.warnOnce(
          "camera layer ignored; 3D layers rendered orthographically",
        );
      else if (l)
        this.warnOnce(`layer type ${l.ty} paints nothing here; ignored`);
    }

    // Layer effects (`ef`): Gaussian Blur (ty 29) and Drop Shadow (ty 25) map to
    // CSS `filter` (see effectFilter, emitted per layer in buildLayerRule).
    // Every OTHER effect is still unsupported — surface each so the drop isn't
    // silent (matching shipping canvas players, which skip effects too). It's a
    // warning, not a hard block, so the layer still converts — just without it.
    for (const l of layers) {
      if (!this.isConvertible(l) || !Array.isArray(l.ef)) continue;
      for (const e of l.ef) {
        if (!e || e.en === 0) continue;
        if (e.ty === 29 || e.ty === 25) continue; // converted to filter:
        const name =
          typeof e.nm === "string" && e.nm.trim()
            ? e.nm.trim()
            : `type ${e.ty}`;
        this.warnOnce(
          `layer effect '${name}' is not supported and was ignored`,
        );
      }
    }

    // A `td` layer is a track-matte source: never painted on its own, only
    // consumed as the matte for its `tt` partner. The linking loop below marks
    // consumed sources (the player then skips painting them). An *orphan* td
    // source with no tt consumer (a degenerate/minified export where a matte
    // sits over a non-matte layer) contributes nothing visible — shipping
    // players drop it; painting it floods the frame with the matte shape. So
    // collect the consumed source inds and drop the orphaned td layers.
    const consumedSrc = new Set<number>();
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      if (!hasMatte(l)) continue;
      const srcInd = typeof l.tp === "number" ? l.tp : layers[i - 1]?.ind;
      if (typeof srcInd === "number") consumedSrc.add(srcInd);
    }
    const isOrphanMatte = (l: any) =>
      !!l && !!l.td && typeof l.ind === "number" && !consumedSrc.has(l.ind);

    // children[parentInd] = convertible child layers, array order preserved.
    const childrenOf = new Map<number, any[]>();
    const roots: any[] = [];
    for (const l of layers) {
      if (!this.isConvertible(l)) continue;
      if (isOrphanMatte(l)) {
        this.warnOnce(
          `orphan track-matte source '${l.nm ?? l.ind}' dropped (no tt consumer)`,
        );
        continue;
      }
      const parent = l.parent;
      if (
        typeof parent === "number" &&
        this.isConvertible(byInd.get(parent)) &&
        !isOrphanMatte(byInd.get(parent))
      ) {
        (
          childrenOf.get(parent) ?? childrenOf.set(parent, []).get(parent)!
        ).push(l);
      } else {
        if (typeof parent === "number")
          this.warnOnce(
            `layer ${l.ind} references missing parent ${parent}; treated as unparented`,
          );
        roots.push(l);
      }
    }

    const origParent = new Map<number, number>();
    for (const [p, cs] of childrenOf)
      for (const c of cs) origParent.set(c.ind, p);
    const hostOf = this.planHosting(layers, childrenOf, roots, compIp, compOp);
    for (const [ind, host] of hostOf) {
      const l = byInd.get(ind);
      const sib = childrenOf.get(origParent.get(ind)!)!;
      sib.splice(sib.indexOf(l), 1);
      const dest =
        host === null
          ? roots
          : (childrenOf.get(host) ?? childrenOf.set(host, []).get(host)!);
      dest.push(l);
      dest.sort((a, b) => indexByInd.get(a.ind)! - indexByInd.get(b.ind)!);
    }

    const ruleByInd = new Map<number, Rule>();
    const ctx: LayerCtx = {
      childrenOf,
      prefix,
      ruleByInd,
      compIp,
      compOp,
      byInd,
      indexByInd,
      hostOf,
      origParent,
      outerByInd: new Map(),
      ghosts: [],
      consumedSrc,
      scale: this.scale,
    };
    const buildLayer = (l: any): Rule | null => {
      try {
        return this.buildLayerRule(l, ctx);
      } catch (e: any) {
        this.warnOnce(`layer ${l.ind} skipped: ${e.message}`);
        return null;
      }
    };

    // Lottie paints last-to-first; Popkorn paints first-behind -> reverse.
    const topRules: Rule[] = [];
    for (const l of [...roots].reverse()) {
      const r = buildLayer(l);
      if (r) topRules.push(hostOf.has(l.ind) ? this.ghostWrap(l, r, ctx) : r);
    }

    // Track masks: a layer with `tt` is masked by its mask source (the layer
    // referenced by `tp`, else the one directly above). Emit `mask: #id <mode>`
    // on the content rule; the source rule is marked maskSource at build time.
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      if (!hasMatte(l)) continue;
      const mode = MASK_MODE[l.tt];
      if (!mode) {
        this.blocked.add(`track mask mode tt:${l.tt}`);
        continue;
      }
      const content = ruleByInd.get(l.ind);
      const srcInd = typeof l.tp === "number" ? l.tp : layers[i - 1]?.ind;
      const source = srcInd !== undefined ? ruleByInd.get(srcInd) : undefined;
      if (!content || !source) {
        this.blocked.add("track mask (unresolved source)");
        continue;
      }
      content.decls.push(`mask: #${source.id} ${mode}`);
    }
    this.fillGhosts(ctx);

    this.clampIp = prevClampIp;
    this.clampOp = prevClampOp;
    return topRules;
  }

  // --- layer -> rule ------------------------------------------------------

  /**
   * Map a layer's supported effects to a CSS `filter` declaration, or null.
   * Calibration mirrors lottie-web's SVG renderer:
   *   - Gaussian Blur (ty 29): `blur(Blurriness × 0.3 px)` (kBlurrinessToSigma).
   *   - Drop Shadow (ty 25, SVGDropShadowEffect): sub-effects in fixed order
   *     [0]=color (0..1 rgb), [1]=opacity (0..255), [2]=direction (deg),
   *     [3]=distance, [4]=softness. Offset dx = distance·cos((dir−90)°),
   *     dy = distance·sin((dir−90)°); blur = softness / 4; alpha = opacity / 255.
   */
  private effectFilter(l: any): { css: string; ch: Track | null } | null {
    if (!Array.isArray(l.ef)) return null;
    const name = l.nm || l.ind;
    const parts: ((t: number) => string)[] = [];
    const props: (Prop | null)[] = [];
    let turns = false;
    for (const e of l.ef) {
      if (!e || e.en === 0) continue;
      if (e.ty === 29) {
        const sub =
          (e.ef || []).find((s: any) => s && s.nm === "Blurriness") ||
          (e.ef || [])[0];
        const p = sub && prop(sub.v);
        if (!p) continue;
        // Blur Dimensions: 1 = both axes; horizontal/vertical-only has no CSS blur().
        const dims = prop(
          (
            (e.ef || []).find((s: any) => s && s.nm === "Blur Dimensions") ||
            (e.ef || [])[1]
          )?.v,
        );
        const dv = dims?.at(0)[0] ?? 1;
        if (dims?.animated || (dv !== 1 && dv !== 0))
          this.warnOnce(
            `one-axis Gaussian Blur on '${name}' blurred in both dimensions`,
          );
        const px = (t: number) => Math.max(0, (p.at(t)[0] ?? 0) * 0.3);
        if (!p.animated && !px(0)) continue;
        props.push(p);
        parts.push((t) => `blur(${num(px(t))}px)`);
      } else if (e.ty === 25) {
        const sub = e.ef || [];
        const cp = prop(sub[0]?.v),
          op = prop(sub[1]?.v),
          dir = prop(sub[2]?.v),
          dist = prop(sub[3]?.v),
          soft = prop(sub[4]?.v);
        if (prop(sub[5]?.v)?.at(0)[0])
          this.warnOnce(
            `'Shadow Only' on '${name}' ignored; the layer still paints`,
          );
        props.push(cp, op, dir, dist, soft);
        if (dir?.animated) turns = true;
        parts.push((t) => {
          const [r = 0, g = 0, b = 0] = (cp?.at(t) ?? []).map((v) =>
            Math.round(Math.max(0, Math.min(1, v)) * 255),
          );
          const alpha = (op?.at(t)[0] ?? 255) / 255;
          const ang = (((dir?.at(t)[0] ?? 0) - 90) * Math.PI) / 180;
          const distance = dist?.at(t)[0] ?? 0,
            blur = (soft?.at(t)[0] ?? 0) / 4;
          return `drop-shadow(${num(distance * Math.cos(ang))}px ${num(distance * Math.sin(ang))}px ${num(blur)}px rgba(${r}, ${g}, ${b}, ${num(alpha, 3)}))`;
        });
      }
    }
    if (!parts.length) return null;
    const at = (t: number) => parts.map((f) => f(t)).join(" ");
    const kfs = mergeTracks(props, turns);
    return {
      css: at(kfs[0]?.t ?? 0),
      ch: kfs.length ? { kfs, sample: (t) => ({ filter: at(t) }) } : null,
    };
  }

  /** Layer blend mode `bm` -> `mix-blend-mode`, or null for normal/unmappable. */
  private blendDecl(l: any): string | null {
    const bm = l.bm;
    if (!bm) return null;
    const mode = BLEND_MODES[bm];
    if (mode) return `mix-blend-mode: ${mode}`;
    this.warnOnce(`blend mode bm:${bm} is not supported; drawn as normal`);
    return null;
  }

  private buildLayerRule(l: any, ctx: LayerCtx): Rule {
    // Parents scale their children too, so the whole chain counts.
    let k = 1;
    const seen = new Set<any>();
    for (let a = l; a && !seen.has(a); a = ctx.byInd.get(a.parent)) {
      seen.add(a);
      k *= maxScale(a.ks?.s);
    }
    return this.scoped((k * ctx.scale) / this.scale, () =>
      this.buildScopedLayer(l, ctx),
    );
  }

  private buildScopedLayer(l: any, ctx: LayerCtx): Rule {
    // A hidden layer paints nothing but still parents; a matte source keeps its content.
    if (l.hd && !ctx.consumedSrc.has(l.ind))
      return this.buildLayerRule(
        {
          ...l,
          ty: 3,
          hd: false,
          tm: undefined,
          masksProperties: undefined,
          ef: undefined,
          bm: undefined,
        },
        ctx,
      );
    const {
      childrenOf,
      prefix,
      ruleByInd,
      compIp,
      compOp,
      indexByInd,
      hostOf,
    } = ctx;
    const id = this.uniqueId(
      prefix
        ? `${prefix}-${l.nm || `layer-${l.ind}`}`
        : l.nm || `layer-${l.ind}`,
    );
    const st = l.st || 0;

    this.scanBlocked(l);
    const lm = this.maskClip(l);
    const filter = this.effectFilter(l);
    const mask = lm && "base" in lm ? lm : null;
    const stack = lm && "stack" in lm ? lm.stack : null;
    if (Array.isArray(l.sy) && l.sy.length)
      this.warnOnce("layer styles (sy) are not supported and were ignored");

    // Layer visibility window narrower than the comp -> emit visible-from/until
    // (scene-local seconds) so the player skips the node outside it. Sticker
    // exports swap a different layer in per time slice; rendering them all
    // full-time is what left frozen duplicate copies on screen.
    // A null draws nothing, so its window could only wrongly hide its children.
    const windowed = l.ty !== 3;
    const visFrom =
      windowed && typeof l.ip === "number" && l.ip > compIp ? l.ip : null;
    const visUntil =
      windowed && typeof l.op === "number" && l.op < compOp ? l.op : null;
    // `maskTarget` is the rule a post-hoc track matte (buildLayerList :576-580)
    // and clip must land on. It is the outer `rule` unless the layer isolates its
    // clip/mask scope from transform-parented children in an inner wrapper, in
    // which case the matte must follow the clip onto that inner content rule.
    // `own` takes the window so a wrapper's window never hides parented children.
    const record = (
      rule: Rule,
      maskTarget: Rule = rule,
      own: Rule = rule,
    ): Rule => {
      if (visFrom != null)
        own.decls.push(
          `visible-from: ${this.frameSec(visFrom - this.origin)}s`,
        );
      if (visUntil != null)
        own.decls.push(
          `visible-until: ${this.frameSec(visUntil - this.origin)}s`,
        );
      if (filter) rule.decls.push(`filter: ${filter.css}`);
      if (filter?.ch) {
        rule.channels.push({ priority: 1, ...filter.ch });
        this.finalizeAnim(rule);
      }
      const blend = this.blendDecl(l);
      if (blend) own.decls.push(blend);
      if (typeof l.ind === "number") {
        ruleByInd.set(l.ind, maskTarget);
        ctx.outerByInd.set(l.ind, rule);
      }
      return rule;
    };

    const childLayers = (childrenOf.get(l.ind) ?? []).slice().reverse();
    const childRules: Rule[] = [];
    const parentIdx = indexByInd.get(l.ind) ?? 0;
    for (const cl of childLayers) {
      try {
        const built = this.buildLayerRule(cl, ctx);
        const cr = hostOf.has(cl.ind) ? this.ghostWrap(cl, built, ctx) : built;
        // Lottie parenting is transform-only: the child keeps its own global
        // stack slot. Nesting it under the parent would force it above the
        // parent's siblings, so restore the original order with a z-index
        // relative to the parent's own slot (0). Higher stack index = further
        // back => negative z (paints behind the parent's own shapes).
        const z = parentIdx - (indexByInd.get(cl.ind) ?? 0);
        if (z !== 0) cr.decls.push(`z-index: ${z}`);
        childRules.push(cr);
      } catch (e: any) {
        this.warnOnce(`child layer ${cl.ind} skipped: ${e.message}`);
      }
    }

    if (l.ty === 0) {
      // Precomp layer: a group carrying the layer transform, with the referenced
      // comp's layers expanded as nested children (mirrors symbol expansion).
      //
      // NOTE: a reused precomp is expanded at every use, so a nested composition can grow ~10x;
      // extractSymbols folds the identical copies back, a build-once symbol would fold clamped ones too.
      const asset = this.assets.get(l.refId);
      if (!asset || !Array.isArray(asset.layers)) {
        this.blocked.add("precomp layer missing asset");
        throw new Error(`missing precomp asset '${l.refId}'`);
      }
      if (this.compStack.has(l.refId)) {
        this.blocked.add("precomp cycle");
        throw new Error(`precomp cycle at '${l.refId}'`);
      }
      const group: Rule = {
        id,
        type: "group",
        decls: [],
        channels: [],
        children: [],
      };
      // st is applied as time-offset (below), which scopes the whole subtree, so
      // pass 0 here to avoid also folding it into the group's own delay.
      this.applyTransform(l.ks, group, 0, { ao: l.ao === 1 });
      // Precomps clip to their comp box (per spec; harmless when content fits).
      // A layer mask shares the single `clip-path` slot, so the box then moves inside.
      const cw = l.w ?? asset.w,
        ch = l.h ?? asset.h;
      // Lottie parenting is transform-ONLY: the clip box and any track matte must
      // scope the precomp's own content but NEVER its transform-parented children.
      // When both a clip/mask and such children are present, hold the clip/mask +
      // the expanded comp content in an inner wrapper and keep the children as
      // plain transform siblings of it (record() points the post-hoc matte here).
      const emitsClip = !!mask || !!(cw && ch);
      const isolate = (childRules.length > 0 && emitsClip) || !!stack;
      const content: Rule = isolate
        ? {
            id: this.uniqueId(`${id}-content`),
            type: "group",
            decls: [],
            channels: [],
            children: [],
          }
        : group;
      const box =
        cw && ch
          ? [`clip-path: path('M0 0 H${num(cw)} V${num(ch)} H0 Z')`]
          : [];
      const inBox = mask ? box : [];
      if (mask) this.applyMask(content, mask);
      else content.decls.push(...box);

      // Time scoping. A keyframed time remap (tm) fully defines the local
      // timeline, so it subsumes st/sr; otherwise st -> time-offset and sr
      // stretch -> time-scale (1/sr, since Lottie sr=2 plays at half speed).
      const remapDecl = this.timeRemapDecl(l);
      const timeDecls: string[] = [];
      if (remapDecl) {
        timeDecls.push(remapDecl);
      } else {
        if (st) timeDecls.push(`time-offset: ${this.frameSec(st)}s`);
        if (typeof l.sr === "number" && l.sr !== 1 && l.sr > 0) {
          timeDecls.push(`time-scale: ${num(1 / l.sr, 4)}`);
        }
      }
      // Time scoping wraps only the comp content; own keyframes, mask and children keep the parent clock.
      const timed: Rule =
        inBox.length ||
        (timeDecls.length &&
          (group.channels.length ||
            content.channels.length ||
            childRules.length ||
            filter?.ch))
          ? {
              id: this.uniqueId(`${id}-${timeDecls.length ? "time" : "box"}`),
              type: "group",
              decls: [...inBox, ...timeDecls],
              channels: [],
              children: [],
            }
          : content;
      if (timed === content) content.decls.push(...timeDecls);

      // Asset layers time in the asset's own frame space; map the precomp's
      // visible window [ip, op] (parent frames) through st/sr into that space so
      // inner visibility windows are measured against the right comp bounds. The
      // window is first intersected with the parent's playback range [compIp,
      // compOp]: a precomp only renders while it is on-screen, so this carries the
      // root comp's op down through nested precomps (a child animation can't
      // outlast the ancestor comp that stopped rendering it). Under a time remap
      // the parent->source mapping is nonlinear, so the linear window clamp no
      // longer applies; the group's own visible-from/until (parent time) already
      // gates the subtree, so pass the asset's native frame space unclamped.
      const sr = typeof l.sr === "number" && l.sr > 0 ? l.sr : 1;
      const lip = Math.max(typeof l.ip === "number" ? l.ip : compIp, compIp);
      const lop = Math.min(typeof l.op === "number" ? l.op : compOp, compOp);
      const aip = remapDecl ? 0 : (lip - st) / sr;
      const aop = remapDecl ? Number.POSITIVE_INFINITY : (lop - st) / sr;
      // Content clock: (parent clock − st)/sr reads 0 at asset frame origin/sr; a remap outputs asset seconds.
      const parentOrigin = this.origin;
      this.origin = remapDecl ? 0 : parentOrigin / sr;
      this.compStack.add(l.refId);
      const assetRules = this.buildLayerList(asset.layers, id, aip, aop);
      this.compStack.delete(l.refId);
      this.origin = parentOrigin;
      for (const r of assetRules) timed.children.push(r);
      if (timed !== content) content.children.push(timed);
      let inner = content;
      if (content !== group) {
        this.finalizeAnim(content);
        if (stack) {
          // Layer masks wrap the clip/matte scope; children stay outside both.
          inner = this.maskedGroup(group, id, [content]);
          this.attachMaskStack(group, inner, stack, id);
          this.finalizeAnim(inner);
        }
        group.children.push(inner);
      }
      for (const r of childRules) group.children.push(r);
      this.finalizeAnim(group);
      // A matte consumer must see the layer masks; this layer's own matte stays inside them.
      return record(group, stack && !hasMatte(l) ? inner : content);
    }

    if (l.ty === 2) {
      // Image layer: draw the referenced asset in its natural-size box; the
      // layer transform (with the anchor as transform-origin) positions it.
      const asset = this.assets.get(l.refId);
      if (!asset) {
        this.blocked.add("image layer missing asset");
        throw new Error(`missing asset '${l.refId}'`);
      }
      const img: Rule = {
        id,
        type: "image",
        decls: [],
        channels: [],
        children: [],
      };
      const uri = assetSrc(asset);
      img.decls.push(`content: ${imageUrl(uri)}`, `x: 0`, `y: 0`);
      this.imageUses.push({ decls: img.decls, assetId: l.refId, uri });
      if (asset.w) img.decls.push(`width: ${num(asset.w)}px`);
      if (asset.h) img.decls.push(`height: ${num(asset.h)}px`);
      if (childRules.length === 0 && !stack) {
        this.applyTransform(l.ks, img, st, { ao: l.ao === 1 });
        if (mask) this.applyMask(img, mask);
        this.finalizeAnim(img);
        return record(img);
      }
      // Image as parent: a group carries the transform (a node paints before its children).
      const group: Rule = {
        id,
        type: "group",
        decls: [],
        channels: [],
        children: [],
      };
      this.applyTransform(l.ks, group, st, {
        skipOpacity: true,
        ao: l.ao === 1,
      });
      if (mask) this.applyMask(group, mask);
      // The image keeps only its own opacity (parenting never inherits it).
      const own: Rule = {
        id,
        type: "image",
        decls: [],
        channels: [],
        children: [],
      };
      this.applyTransform(l.ks, own, st, { ao: l.ao === 1 });
      img.decls.push(...own.decls.filter((d) => d.startsWith("opacity:")));
      img.channels = own.channels.filter((c) => c.priority === 2);
      img.id = this.uniqueId(id + "-image");
      if (stack) this.attachMaskStack(group, img, stack, id);
      this.finalizeAnim(img);
      group.children.push(img, ...childRules);
      this.finalizeAnim(group);
      return record(group, group, img);
    }

    if (l.ty === 1) {
      // Solid: a rect of sw x sh filled with sc, plus the layer transform.
      const rect: Rule = {
        id,
        type: "rect",
        decls: [],
        channels: [],
        children: [],
      };
      rect.decls.push(
        `x: 0`,
        `y: 0`,
        `width: ${num(l.sw)}px`,
        `height: ${num(l.sh)}px`,
      );
      if (l.sc) rect.decls.push(`fill: ${l.sc}`);
      this.applyTransform(l.ks, rect, st, { ao: l.ao === 1 });
      if (childRules.length === 0 && !stack) {
        if (mask) this.applyMask(rect, mask);
        this.finalizeAnim(rect);
        return record(rect);
      }
      // Solid used as a parent: wrap the rect in a group carrying the transform.
      // Lottie parenting inherits transform only (never opacity), so the solid's
      // own opacity stays on its rect and the wrapper must not carry it, or a
      // 0/dimmed control solid would wrongly dim every parented child.
      const group: Rule = {
        id,
        type: "group",
        decls: [],
        channels: [],
        children: [],
      };
      this.applyTransform(l.ks, group, st, {
        skipOpacity: true,
        ao: l.ao === 1,
      });
      if (mask) this.applyMask(group, mask);
      rect.id = this.uniqueId(id + "-rect");
      rect.decls = rect.decls.filter((d) => !/^(transform|offset)/.test(d));
      rect.channels = rect.channels.filter((c) => c.priority === 2);
      if (stack) this.attachMaskStack(group, rect, stack, id);
      this.finalizeAnim(rect);
      group.children.push(rect, ...childRules);
      this.finalizeAnim(group);
      return record(group, group, rect);
    }

    if (l.ty === 5) {
      const text = this.buildTextRule(l, id);
      this.applyTransform(l.ks, text, st, { ao: l.ao === 1 });
      if (childRules.length === 0 && !stack) {
        if (mask) this.applyMask(text, mask);
        this.finalizeAnim(text);
        return record(text);
      }
      // Text used as a transform parent: wrap it in a group carrying the
      // transform (mirrors the solid case), so the text's own opacity stays on
      // the text node and doesn't inherit onto parented children.
      const wrap: Rule = {
        id,
        type: "group",
        decls: [],
        channels: [],
        children: [],
      };
      this.applyTransform(l.ks, wrap, st, {
        skipOpacity: true,
        ao: l.ao === 1,
      });
      if (mask) this.applyMask(wrap, mask);
      text.id = this.uniqueId(id + "-text");
      text.decls = text.decls.filter((d) => !/^(transform|offset)/.test(d));
      text.channels = text.channels.filter((c) => c.priority === 2);
      if (stack) this.attachMaskStack(wrap, text, stack, id);
      this.finalizeAnim(text);
      wrap.children.push(text, ...childRules);
      this.finalizeAnim(wrap);
      return record(wrap, wrap, text);
    }

    // Null (ty 3) and shape (ty 4) are both groups.
    const group: Rule = {
      id,
      type: "group",
      decls: [],
      channels: [],
      children: [],
    };
    // A null draws nothing and Lottie parenting inherits transform only (never
    // opacity), so a null's opacity affects nothing — dropping it stops a
    // 0/animated control null from wrongly dimming its parented children.
    this.applyTransform(l.ks, group, st, {
      skipOpacity: l.ty === 3,
      ao: l.ao === 1,
    });
    if (mask) this.applyMask(group, mask);

    if (l.ty === 4 && Array.isArray(l.shapes)) {
      const shapeChildren = this.processItems(l.shapes, id, EMPTY_STYLE);
      if (stack) {
        // Own shapes are masked; parented children and the sources are not.
        const masked = this.maskedGroup(group, id, shapeChildren);
        this.attachMaskStack(group, masked, stack, id);
        this.finalizeAnim(masked);
        group.children.push(masked);
      } else for (const r of shapeChildren) group.children.push(r);
    }
    for (const r of childRules) group.children.push(r);
    this.finalizeAnim(group);
    return record(group);
  }

  /**
   * Text layer (ty 5) -> a `type: text` node drawn at the origin and placed by
   * the layer transform; an animated document becomes one node per keyframe.
   */
  /**
   * Serialize a string as a Popkorn string literal. The parser's readString does
   * NO escape processing — it copies raw chars up to the next quote char — so a
   * literal is just the text wrapped in whichever quote it doesn't contain
   * (backslashes pass through raw). When the text contains BOTH quote kinds one
   * can't be represented, so substitute the double quotes with single and warn.
   */
  private cssString(str: string): string {
    // The player's string parser now unescapes CSS backslash escapes, so a
    // literal backslash must be doubled and real line breaks emit `\n`/`\r`
    // (which also lets Lottie multi-line text round-trip as `\n`-split lines).
    const s = str
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r");
    if (!s.includes('"')) return `"${s}"`;
    if (!s.includes("'")) return `'${s}'`;
    this.warnOnce(
      "text contains both quote characters; double quotes replaced with single",
    );
    return `"${s.replace(/"/g, "'")}"`;
  }

  private buildTextRule(l: any, id: string): Rule {
    const docs: any[] = (Array.isArray(l.t?.d?.k) ? l.t.d.k : []).filter(
      (d: any) => d?.s,
    );
    if (!docs.length)
      throw new Error(`text layer '${l.nm ?? l.ind}' has no document`);
    if (Array.isArray(l.t?.a) && l.t.a.length)
      this.warnOnce("text animators are not supported and were ignored");
    if (l.t?.p && Object.keys(l.t.p).length)
      this.warnOnce(
        "text on a path is not supported; drawn on a straight line",
      );
    if (docs.length === 1) return this.textDocRule(docs[0].s, id);

    const children = docs.map((d, i) => {
      const rule = this.textDocRule(d.s, this.uniqueId(`${id}-doc-${i + 1}`));
      // The first document also shows before its own keyframe.
      if (i > 0)
        rule.decls.push(`visible-from: ${this.frameSec(d.t - this.origin)}s`);
      if (docs[i + 1])
        rule.decls.push(
          `visible-until: ${this.frameSec(docs[i + 1].t - this.origin)}s`,
        );
      return rule;
    });
    return { id, type: "group", decls: [], channels: [], children };
  }

  /** One text document (`s` of a `t.d.k` keyframe). */
  private textDocRule(s: any, id: string): Rule {
    const rule: Rule = {
      id,
      type: "text",
      decls: [],
      channels: [],
      children: [],
    };
    const size = typeof s.s === "number" ? s.s : 16;
    const font = typeof s.f === "string" ? this.fonts.get(s.f) : undefined;

    // \r is a paragraph break and \x03 a line break inside one.
    let str = typeof s.t === "string" ? s.t : "";
    str = str.replace(/\r\n?/g, "\n").replaceAll("\x03", "\n");
    // All caps stays baked into content: the exporter reads content, not text-transform.
    if (s.ca === 1) str = str.toUpperCase();
    else if (s.ca === 2)
      this.warnOnce("text small caps (ca) is not supported and was ignored");

    let x = 0,
      y = -(s.ls || 0);
    if (Array.isArray(s.sz)) {
      const [bx = 0, by = 0] = Array.isArray(s.ps) ? s.ps : [];
      x = bx + (s.j === 1 ? s.sz[0] : s.j === 2 ? s.sz[0] / 2 : 0);
      y += by + ((Number(font?.ascent) || 75) * size) / 100;
      str = this.wrapText(str, s, size, font);
    }
    rule.decls.push(
      `content: ${this.cssString(str)}`,
      `x: ${x ? `${num(x)}px` : 0}`,
      `y: ${y ? `${num(y)}px` : 0}`,
    );
    if (typeof s.s === "number") rule.decls.push(`font-size: ${num(s.s)}px`);
    if (s.tr)
      rule.decls.push(`letter-spacing: ${num((s.tr / 1000) * size, 3)}px`);
    if (s.lh > 0 && str.includes("\n"))
      rule.decls.push(`line-height: ${num(s.lh)}px`);

    const anchor = { 0: "start", 1: "end", 2: "middle" }[s.j as number];
    if (anchor && anchor !== "start") rule.decls.push(`text-anchor: ${anchor}`);
    if (typeof s.j === "number" && s.j >= 3 && s.j <= 6)
      this.warnOnce(
        "justified text (j 3-6) is not supported; drawn left-aligned",
      );

    // A stroke-only document must not get a synthesized fill.
    if (Array.isArray(s.fc)) rule.decls.push(`fill: ${lottieColor(s.fc)}`);
    if (Array.isArray(s.sc) && s.sw > 0) {
      rule.decls.push(
        `stroke: ${lottieColor(s.sc)}`,
        `stroke-width: ${num(s.sw)}px`,
        "stroke-linejoin: round",
      );
      if (s.of === false) rule.decls.push("paint-order: stroke");
    }

    const family =
      (font && (font.fFamily || font.fName)) ||
      (typeof s.f === "string" ? s.f : "");
    if (family) {
      // Bare generic keyword stays unquoted; anything else is a family name.
      const generic = /^(sans-serif|serif|monospace|cursive|fantasy)$/i.test(
        family,
      );
      rule.decls.push(
        `font-family: ${generic ? family.toLowerCase() : this.cssString(family)}`,
      );
    }
    const style = typeof font?.fStyle === "string" ? font.fStyle : "";
    const weight = fontWeight(font?.fWeight, style);
    if (weight && weight !== 400) rule.decls.push(`font-weight: ${weight}`);
    if (/italic|oblique/i.test(style)) rule.decls.push("font-style: italic");
    return rule;
  }

  /** Break box text to its width using the file's glyph advances. */
  private wrapText(str: string, s: any, size: number, font: any): string {
    const widths = new Map<string, number>();
    for (const c of this.chars)
      if (!font || (c.fFamily === font.fFamily && c.style === font.fStyle))
        widths.set(c.ch, ((Number(c.w) || 0) * size) / 100);
    if (!widths.size) {
      this.warnOnce(
        "text box has no glyph widths to wrap with; only its own line breaks were kept",
      );
      return str;
    }
    const gap = ((s.tr || 0) / 1000) * size;
    const measure = (t: string) =>
      [...t].reduce((w, ch) => w + (widths.get(ch) ?? size / 2) + gap, 0);
    const lines: string[] = [];
    for (const para of str.split("\n")) {
      let line = "";
      for (const ch of para) {
        if (ch !== " " && line && measure(line + ch) > s.sz[0]) {
          const at = line.lastIndexOf(" ");
          lines.push(at < 0 ? line : line.slice(0, at));
          line = at < 0 ? "" : line.slice(at + 1);
        }
        line += ch;
      }
      lines.push(line);
    }
    return lines.join("\n");
  }

  /** Lifted layers (ind -> host ind, null = top): children nesting can't stack or window exactly. */
  private planHosting(
    layers: any[],
    childrenOf: Map<number, any[]>,
    roots: any[],
    compIp: number,
    compOp: number,
  ): Map<number, number | null> {
    const idx = new Map<number, number>();
    for (let i = 0; i < layers.length; i++) idx.set(layers[i].ind, i);
    const host = new Map<number, number>();
    const kids = new Map<number, number[]>();
    for (const [p, cs] of childrenOf) {
      kids.set(
        p,
        cs.map((c) => c.ind),
      );
      for (const c of cs) host.set(c.ind, p);
    }
    const moved = new Map<number, number | null>();
    // Paints nothing at its own slot: null, non-drawable, or a track-matte source.
    const neutral = (l: any) =>
      !this.isConvertible(l) || l.ty === 3 || !!l.td || !!l.hd;
    const win = (l: any): [number, number] => [
      Math.max(typeof l.ip === "number" ? l.ip : compIp, compIp),
      Math.min(typeof l.op === "number" ? l.op : compOp, compOp),
    ];
    const subtree = (ind: number, out: number[] = []): number[] => {
      out.push(ind);
      for (const k of kids.get(ind) ?? []) subtree(k, out);
      return out;
    };
    const visit = (ind: number): boolean => {
      let changed = false;
      for (const k of [...(kids.get(ind) ?? [])]) changed = visit(k) || changed;
      const cs = kids.get(ind);
      if (!cs?.length) return changed;
      const p = idx.get(ind)!;
      const members = new Set(subtree(ind));
      const ok = (i: number) =>
        members.has(layers[i].ind) || neutral(layers[i]);
      let lo = p,
        hi = p;
      while (lo > 0 && ok(lo - 1)) lo--;
      while (hi < layers.length - 1 && ok(hi + 1)) hi++;
      // Solid/image/text parents window only their own content; nulls carry none.
      const pl = layers[p];
      const pWin = pl.ty === 0 || pl.ty === 4 ? win(pl) : null;
      const scoped = scopesChildren(pl);
      for (const c of [...cs]) {
        const sub = subtree(c);
        const paints = sub.some((x) => !neutral(layers[idx.get(x)!]));
        const bad = sub.some((x) => {
          const i = idx.get(x)!;
          if (scoped && layers[i].ty !== 3) return true;
          // A neutral layer's slot matters only as its block's sort key.
          if (
            (i < lo || i > hi) &&
            (!neutral(layers[i]) || (x === c && paints))
          )
            return true;
          if (!pWin || layers[i].ty === 3) return false;
          const [f, u] = win(layers[i]);
          return f < pWin[0] || u > pWin[1];
        });
        if (!bad) continue;
        cs.splice(cs.indexOf(c), 1);
        const h = host.get(ind);
        if (h === undefined) host.delete(c);
        else {
          host.set(c, h);
          kids.get(h)!.push(c);
        }
        moved.set(c, h ?? null);
        changed = true;
      }
      return changed;
    };
    const tops = () => [
      ...roots.map((r) => r.ind),
      ...[...moved].filter(([, h]) => h === null).map(([c]) => c),
    ];
    for (let pass = 0; pass <= layers.length; pass++) {
      let changed = false;
      for (const t of tops()) changed = visit(t) || changed;
      if (!changed) break;
    }
    return moved;
  }

  /** Wrap a lifted layer's rule in placeholder ghosts of its skipped ancestors. */
  private ghostWrap(l: any, rule: Rule, ctx: LayerCtx): Rule {
    const host = ctx.hostOf.get(l.ind);
    let node = rule;
    for (
      let a = ctx.origParent.get(l.ind);
      a !== undefined && a !== host;
      a = ctx.origParent.get(a)
    ) {
      const g: Rule = {
        id: "",
        type: "group",
        decls: [],
        channels: [],
        children: [node],
      };
      ctx.ghosts.push({ rule: g, of: a, for: l.ind });
      node = g;
    }
    return node;
  }

  /** Ghosts copy their ancestor's transform decls and share its transform anims; time scoping stays on its content. */
  private fillGhosts(ctx: LayerCtx) {
    const isXf = (d: string) =>
      /^(transform|transform-origin|offset-[a-z]+):/.test(d);
    for (const { rule, of, for: forInd } of ctx.ghosts) {
      const real = ctx.outerByInd.get(of);
      const target = ctx.outerByInd.get(forInd);
      rule.id = this.uniqueId(
        `${real?.id ?? `layer-${of}`}--xf-${target?.id ?? `layer-${forInd}`}`,
      );
      if (!real) continue;
      rule.decls = [...real.decls.filter(isXf), ...rule.decls];
      const anims = real.anims?.filter((a) =>
        a.blocks.every((b) => b.decls.every(isXf)),
      );
      if (anims?.length) rule.anims = anims;
    }
  }

  private scanBlocked(l: any) {
    // tm on a precomp (ty 0) becomes a time-remap curve (below); on any other
    // layer type there is no source timeline to remap, so it is ignored.
    if (l.tm !== undefined && l.ty !== 0) {
      this.warnOnce("time remap (tm) ignored on non-precomp layer");
    }
  }

  /**
   * Layer time remap (Lottie 'tm') -> a `time-remap` curve: `<in>s <out>s
   * [easing]` stops where input is parent-comp seconds (keyframe time / fr) and
   * output is the source time the tm keyframe holds (already seconds). Departing
   * tangents map onto per-segment easing; a single value freezes that source
   * time. Null when absent.
   */
  private timeRemapDecl(l: any): string | null {
    // A negative stretch plays backwards, which time-scale can't say.
    const reversed = (t: number) => ({
      t,
      s: [(t - (l.st || 0)) / l.sr / this.fr],
    });
    const tm =
      l.tm ?? (l.sr < 0 ? { a: 1, k: [reversed(l.ip), reversed(l.op)] } : null);
    if (tm == null) return null;
    const p = prop(typeof tm === "number" ? { k: tm } : tm);
    if (!p?.kfs || p.kfs.length < 2) {
      const at = p?.at(0)[0];
      return Number.isFinite(at) ? `time-remap: ${num(at!, 3)}s` : null;
    }
    const kfs = p.kfs;
    const stops: string[] = [];
    for (let i = 0; i < kfs.length; i++) {
      const kf = kfs[i];
      const out = first(kf.s);
      if (out === undefined || isNaN(out)) continue;
      // Rounded down, so a jump never lands past its frame.
      let stop = `${this.frameSec(kf.t - this.origin)}s ${num(out, 3)}s`;
      // Departing-keyframe easing governs the segment to the next stop.
      if (i < kfs.length - 1) {
        const e = tmEasing(kf);
        if (e) stop += ` ${e}`;
      }
      stops.push(stop);
    }
    return stops.length >= 2 ? `time-remap: ${stops.join(", ")}` : null;
  }

  /**
   * Layer masks (masksProperties) whose active masks are all plain add -> a
   * `clip-path` with one path() per mask, unioned (nonzero). An animated mask
   * shape drives a keyframed clip-path: each frame the union is re-sampled, so
   * the clip morphs with the mask (Popkorn animates the path() command list,
   * exactly as it morphs a shape's `d`). Mask expansion (x != 0) is ignored
   * with a warning.
   *
   * Returns the static `clip-path` base decl plus, when any mask animates, a
   * channel whose sample re-unions every mask at frame t (static masks stay
   * constant). The base is sampled at the earliest animated keyframe, matching
   * how an animated shape's `d` base is its first keyframe.
   *
   * Any subtract/intersect/difference, inverted or semi-opaque mask instead
   * returns a stack for maskLayers (`mask` + `mask-composite` over sources).
   */
  private maskClip(l: any): LayerMask | null {
    const masks = l.masksProperties;
    if (!Array.isArray(masks) || masks.length === 0) return null;
    const active = masks.filter((m: any) => m && m.mode !== "n");
    for (const m of active) {
      if (!m.pt) {
        this.blocked.add("mask missing shape");
        return null;
      }
      if (m.mode === "l" || m.mode === "d" || m.mode === "f")
        this.warnOnce(
          `mask mode '${m.mode}' approximated as ${MASK_OP[m.mode]} (exact for hard-edged masks)`,
        );
    }
    // A missing mode draws as add in lottie-web (schema says "i"; thorvg leaves it unset).
    const cheap = active.every((m: any) => {
      const o = prop(m.o);
      return (
        (m.mode === "a" || m.mode === undefined) &&
        !m.inv &&
        !(o && (o.animated || (o.at(0)[0] ?? 100) < 100))
      );
    });
    // One nonzero clip only unions outlines wound the same way.
    const winds = active.flatMap((m: any) => maskWindings(m.pt));
    if (!cheap || (winds.some((w) => w > 0) && winds.some((w) => w < 0))) {
      for (const m of active) this.warnExpansion(l, m);
      return { stack: active };
    }
    const samplers: ((t: number) => string)[] = [];
    const animated: Prop[] = [];
    for (const m of masks) {
      if (m.mode === "n") continue; // 'none': contributes nothing, blocks nothing
      const pt = m.pt;
      this.warnExpansion(l, m);
      if (isAnimatedShape(pt)) {
        const kfs = pathKfs({ ks: pt });
        animated.push({ animated: true, kfs, at: () => [] });
        samplers.push((t) => {
          const d = shapeToPath(shapeAt(kfs, t));
          return d ? `path('${d}')` : "";
        });
      } else {
        const d = shapeToPath(pt.k);
        const s = d ? `path('${d}')` : "";
        samplers.push(() => s);
      }
    }
    if (samplers.length === 0) return null;
    const unionAt = (t: number) =>
      samplers
        .map((f) => f(t))
        .filter(Boolean)
        .join(" ");

    if (animated.length === 0) {
      const base = unionAt(0);
      return base ? { base: `clip-path: ${base}`, channel: null } : null;
    }
    const kfs = mergeTracks(animated);
    const t0 = kfs[0].t;
    const base = unionAt(t0);
    if (!base) return null;
    return {
      base: `clip-path: ${base}`,
      channel: {
        priority: 1,
        kfs,
        sample: (t) => ({ clipPath: unionAt(t) }),
      },
    };
  }

  /** Attach a mask's static clip base decl and, if animated, its clip channel. */
  private applyMask(
    rule: Rule,
    mask: { base: string; channel: Channel | null },
  ) {
    rule.decls.push(mask.base);
    if (mask.channel) rule.channels.push(mask.channel);
  }

  private warnExpansion(l: any, m: any) {
    const x = prop(m.x);
    if (
      x &&
      [x.at(0), ...(x.kfs ?? []).map((k) => asArr(k.s))].some(
        (v) => Math.abs(v[0] ?? 0) > 1e-6,
      )
    )
      this.warnOnce(`mask expansion on '${l.nm || l.ind}' ignored`);
  }

  /**
   * Lottie mask stack -> hidden path sources + `mask`/`mask-composite` decls.
   * Lottie folds in array order (C = op(C, c)), CSS top-first, so the list is
   * reversed. Subtract C·(1−c) is an inverted layer intersected; the bottom
   * layer stands alone, so a leading subtract is just its inverse and a leading
   * intersect is the mask itself (no full-coverage base needed). `inv` flips the
   * mode at full opacity; below it the source paints the complement so opacity
   * scales (1 − p), as Lottie's coverage (1 − p)·o requires.
   */
  private maskLayers(
    stack: any[],
    id: string,
  ): { sources: Rule[]; decls: string[] } {
    const sources: Rule[] = [];
    const layers: string[] = [];
    const ops: string[] = [];
    for (let k = 0; k < stack.length; k++) {
      const m = stack[k];
      const src: Rule = {
        id: this.uniqueId(`${id}-mask-${k + 1}`),
        type: "path",
        decls: [],
        channels: [],
        children: [],
      };
      const o = prop(m.o);
      const full = !o || (!o.animated && (o.at(0)[0] ?? 100) >= 100);
      const complement = !!m.inv && !full;
      // NOTE: the complement is evenodd, so a self-overlapping inverted mask path loses its nonzero fill.
      const dOf = (shp: any) =>
        complement ? `${HUGE_RECT} ${shapeToPath(shp)}` : shapeToPath(shp);
      if (isAnimatedShape(m.pt)) {
        const kfs = pathKfs({ ks: m.pt });
        src.decls.push(`d: '${dOf(shapeAt(kfs, kfs[0].t))}'`);
        src.channels.push({
          priority: 6,
          kfs,
          sample: (t) => ({ d: dOf(shapeAt(kfs, t)) }),
        });
      } else src.decls.push(`d: '${dOf(m.pt.k)}'`);
      src.decls.push("fill: #ffffff");
      if (complement) src.decls.push("fill-rule: evenodd");
      if (o && !full) {
        const t0 = o.animated && o.kfs ? o.kfs[0].t : 0;
        src.decls.push(`opacity: ${num((o.at(t0)[0] ?? 100) / 100, 3)}`);
        if (o.animated && o.kfs)
          src.channels.push({
            priority: 2,
            kfs: o.kfs,
            sample: (t) => ({ opacity: (o.at(t)[0] ?? 100) / 100 }),
          });
      }
      this.finalizeAnim(src);
      sources.push(src);
      const op = MASK_OP[m.mode] ?? "add";
      const invert = (!!m.inv && full) !== (op === "subtract");
      layers.push(`#${src.id}${invert ? " alpha-invert" : ""}`);
      ops.push(op === "subtract" ? "intersect" : op);
    }
    const decls = [`mask: ${layers.reverse().join(", ")}`];
    // One op per layer over the layers below it; the bottom (first) mask's op is unused.
    if (ops.length > 1)
      decls.push(`mask-composite: ${ops.slice(1).reverse().join(", ")}`);
    return { sources, decls };
  }

  /** Sources go under the transform-only node `xf`; the stack masks `target`. */
  private attachMaskStack(xf: Rule, target: Rule, stack: any[], id: string) {
    const { sources, decls } = this.maskLayers(stack, id);
    target.decls.push(...decls);
    xf.children.unshift(...sources);
  }

  /** A group holding `children` that takes `from`'s own opacity, so sources under `from` see none of it. */
  private maskedGroup(from: Rule, id: string, children: Rule[]): Rule {
    const g: Rule = {
      id: this.uniqueId(`${id}-masked`),
      type: "group",
      decls: from.decls.filter((d) => d.startsWith("opacity:")),
      channels: from.channels.filter((c) => c.priority === 2),
      children,
    };
    from.decls = from.decls.filter((d) => !d.startsWith("opacity:"));
    from.channels = from.channels.filter((c) => c.priority !== 2);
    return g;
  }

  // --- transform (ks / tr) -> decls + channels ----------------------------

  private applyTransform(
    ks: any,
    rule: Rule,
    _st: number,
    opts: { skipOpacity?: boolean; ao?: boolean } = {},
  ) {
    if (!ks) return;
    const o = opts.skipOpacity ? null : prop(ks.o);
    // lottie-web keys 3D on `rx`: Z rotation then lives in `rz` and `r` is ignored.
    const is3d = ks.rx !== undefined;
    const r = prop(is3d ? ks.rz : ks.r);
    const p = prop(ks.p);
    const a = prop(ks.a);
    const s = prop(ks.s);
    const flat = is3d ? this.flatten3d(ks, rule, r, s) : null;

    const simple2d = !flat && !(ks.sk && (ks.sk.a === 1 || first(ks.sk.k)));
    if (a?.animated && simple2d && !opts.ao) {
      this.animatedAnchor(rule, o, r, spatialProp(p), a, s);
      return;
    }
    if (a && a.animated)
      this.warnOnce(`animated anchor on '${rule.id}' baked to its first value`);
    const av = a ? a.at(0) : [0, 0, 0];
    const ax = av[0] || 0,
      ay = av[1] || 0;

    const hasSkew = this.nonZeroStatic(ks.sk) || (ks.sk && ks.sk.a === 1);
    if (hasSkew && is3d) this.warnOnce(`skew on 3D layer '${rule.id}' skipped`);
    const skewed =
      hasSkew && !is3d
        ? lottieSkew(r, s, prop(ks.sk)!, prop(ks.sa))
        : flat?.channel
          ? { fixed: undefined, channel: flat.channel }
          : null;

    if (ax !== 0 || ay !== 0)
      rule.decls.push(`transform-origin: ${num(ax)}px ${num(ay)}px`);

    // Split position whose axes carry their own keyframe times/easing: emit
    // translateX and translateY as independent channels so each axis follows its
    // true curve. Lottie stores separate bezier tangents per axis; the combined
    // translate() can only carry one, so one axis's easing would bleed onto the
    // other (visible as an off-time bounce). Only when the axes actually diverge.
    const spatial = !!p?.kfs && hasSpatialTangents(p.kfs);
    const split = ks.p?.s === true || ks.p?.s === 1;
    const px = split
        ? prop(ks.p.x)
        : p?.kfs && !spatial
          ? axisProp(p, 0)
          : null,
      py = split ? prop(ks.p.y) : p?.kfs && !spatial ? axisProp(p, 1) : null;
    const diverge = !!(px?.animated && py?.animated && axesDiverge(px, py));

    // Position: motion path when it carries spatial tangents or the layer auto-orients.
    let positionHandled = false;
    // A path can't overshoot past a vertex the way a straight lerp does.
    const overshoots = p?.kfs?.some((k) =>
      kfBezier(k)?.some((v, i) => i % 2 === 1 && (v < 0 || v > 1)),
    );
    const orient =
      !!opts.ao && !!p?.animated && !diverge && (spatial || !overshoots);
    if (opts.ao && p?.animated && !orient)
      this.warnOnce(
        "auto-orient (ao) without a usable motion path (per-axis timing or overshooting easing); orientation stays fixed",
      );
    if (p && p.animated && p.kfs && (orient || spatial)) {
      this.applyMotionPath(p.kfs, rule, ax, ay, orient);
      positionHandled = true;
    }

    if (!positionHandled && px && py && diverge) {
      rule.channels.push({
        priority: 5,
        kfs: px.kfs!,
        sample: (t) => ({ txx: (px.at(t)[0] || 0) - ax }),
      });
      rule.channels.push({
        priority: 5,
        kfs: py.kfs!,
        sample: (t) => ({ txy: (py.at(t)[0] || 0) - ay }),
      });
      positionHandled = true;
    }

    // Static transform pieces.
    const tf: string[] = [];
    if (!positionHandled && p && !p.animated) {
      const pv = p.at(0);
      const tx = (pv[0] || 0) - ax,
        ty = (pv[1] || 0) - ay;
      if (tx !== 0 || ty !== 0)
        tf.push(`translate(${num(tx)}px, ${num(ty)}px)`);
    }
    const rot = skewed
      ? (skewed.fixed?.rot ?? 0)
      : (flat?.rot ?? (r && !r.animated ? r.at(0)[0] || 0 : 0));
    // Skew decompositions need more precision than plain rotate/scale.
    const dp = skewed ? 4 : decimals,
      sdp = Math.max(4, decimals);
    if (rot !== 0) tf.push(`rotate(${num(rot, dp)}deg)`);
    const scaleAt =
      flat?.scaleAt ??
      ((t: number) => {
        const v = s ? s.at(t) : [];
        return [(v[0] ?? 100) / 100, (v[1] ?? 100) / 100];
      });
    const scaleKfs = skewed
      ? null
      : flat
        ? flat.scaleKfs
        : s?.animated
          ? s.kfs
          : null;
    if (!scaleKfs && !skewed?.channel) {
      const [sx, sy] = skewed?.fixed
        ? [skewed.fixed.sx, skewed.fixed.sy]
        : scaleAt(0);
      if (sx !== 1 || sy !== 1)
        tf.push(
          sx === sy
            ? `scale(${num(sx, sdp)})`
            : `scale(${num(sx, sdp)}, ${num(sy, sdp)})`,
        );
    }
    const skx = skewed?.fixed?.skew ?? flat?.skew;
    if (skx) tf.push(`skewX(${num(skx, dp)}deg)`);
    if (tf.length) rule.decls.push(`transform: ${tf.join(" ")}`);

    if (o && !o.animated) {
      const ov = (o.at(0)[0] ?? 100) / 100;
      if (ov !== 1) rule.decls.push(`opacity: ${num(ov, 3)}`);
    }

    // Animated channels.
    if (!positionHandled && p && p.animated && p.kfs) {
      rule.channels.push({
        priority: 5,
        kfs: p.kfs,
        sample: (t) => {
          const v = p.at(t);
          return { tx: (v[0] || 0) - ax, ty: (v[1] || 0) - ay };
        },
      });
    }
    if (skewed?.channel) rule.channels.push(skewed.channel);
    if (r && r.animated && r.kfs && flat?.rot === undefined && !skewed) {
      rule.channels.push({
        priority: 3,
        kfs: r.kfs,
        sample: (t) => ({ rot: r.at(t)[0] || 0 }),
      });
    }
    // Scale axes with their own easing get a channel each.
    const axes =
      scaleKfs && !flat ? ([axisProp(s!, 0), axisProp(s!, 1)] as const) : null;
    if (axes && axesDiverge(...axes)) {
      rule.channels.push(
        {
          priority: 4,
          kfs: axes[0].kfs!,
          sample: (t) => ({ scx: axes[0].at(t)[0] / 100 }),
        },
        {
          priority: 4,
          kfs: axes[1].kfs!,
          sample: (t) => ({ scy: axes[1].at(t)[0] / 100 }),
        },
      );
    } else if (scaleKfs) {
      rule.channels.push({
        priority: 4,
        kfs: scaleKfs,
        sample: (t) => {
          const [sx, sy] = scaleAt(t);
          return { sx, sy };
        },
      });
    }
    this.opacityChannel(rule, o);
  }

  private opacityChannel(rule: Rule, o: Prop | null) {
    if (o?.animated && o.kfs)
      rule.channels.push({
        priority: 2,
        kfs: o.kfs,
        sample: (t) => ({ opacity: (o.at(t)[0] ?? 100) / 100 }),
      });
  }

  /** An animated anchor folds into the translation: p − R·S·a, about the origin. */
  private animatedAnchor(
    rule: Rule,
    o: Prop | null,
    r: Prop | null,
    p: Prop | null,
    a: Prop,
    s: Prop | null,
  ) {
    const poseAt = (t: number) => {
      const rot = r?.at(t)[0] || 0,
        sv = s?.at(t) ?? [],
        sx = (sv[0] ?? 100) / 100,
        sy = (sv[1] ?? 100) / 100,
        c = Math.cos((rot * Math.PI) / 180),
        n = Math.sin((rot * Math.PI) / 180),
        [ax = 0, ay = 0] = a.at(t),
        [x = 0, y = 0] = p?.at(t) ?? [];
      return {
        rot,
        sx,
        sy,
        tx: x - (c * ax * sx - n * ay * sy),
        ty: y - (n * ax * sx + c * ay * sy),
      };
    };
    rule.channels.push({
      priority: 5,
      kfs: mergeTracks([a, p, r, s], !!(r?.animated || s?.animated)),
      sample: poseAt,
    });
    const ov = o && !o.animated ? (o.at(0)[0] ?? 100) / 100 : 1;
    if (ov !== 1) rule.decls.push(`opacity: ${num(ov, 3)}`);
    this.opacityChannel(rule, o);
  }

  /**
   * Fold a 3D layer's X/Y rotation + orientation into its 2D transform the way
   * camera-less Lottie players render it: orthographically (z dropped). Returns
   * null when the projection is the identity, so the plain 2D path applies.
   * NOTE: projected per layer, so a child's z never feeds a 3D parent's X/Y rotation.
   */
  private flatten3d(
    ks: any,
    rule: Rule,
    r: Prop | null,
    s: Prop | null,
  ): {
    rot?: number;
    skew?: number;
    scaleAt: (t: number) => number[];
    scaleKfs: Kf[] | null;
    channel?: Channel;
  } | null {
    const rx = prop(ks.rx),
      ry = prop(ks.ry),
      or = prop(ks.or);
    const projAt = (t: number) =>
      project3d(
        rx?.at(t)[0] || 0,
        ry?.at(t)[0] || 0,
        or ? or.at(t) : [0, 0, 0],
      );
    const scaleAt = (t: number) => {
      const v = s ? s.at(t) : [];
      return [(v[0] ?? 100) / 100, (v[1] ?? 100) / 100];
    };
    const near = (v: number, w: number) => Math.abs(v - w) < 1e-9;
    const isDiag = (m: number[]) => near(m[1], 0) && near(m[2], 0);
    const kfs3d = mergeTracks([rx, ry, or]);
    const times = [0, ...kfs3d.map((k) => k.t)];
    const noZRot = !r || (!r.animated && near(r.at(0)[0] || 0, 0));

    const m0 = projAt(0);
    if (!kfs3d.length && isDiag(m0) && near(m0[0], 1) && near(m0[3], 1))
      return null;
    if (ks.a && (prop(ks.a)!.at(0)[2] || 0) !== 0)
      this.warnOnce(`3D anchor z on '${rule.id}' ignored`);

    // Axis-aligned projection with no Z rotation: pure extra scale, animatable.
    if (noZRot && times.every((t) => isDiag(projAt(t)))) {
      const kfs = mergeTracks([s, rx, ry, or], kfs3d.length > 0);
      return {
        scaleAt: (t) => {
          const [sx, sy] = scaleAt(t),
            m = projAt(t);
          return [sx * m[0], sy * m[3]];
        },
        scaleKfs: kfs.length ? kfs : null,
      };
    }
    // Otherwise rotate/scale/skewX of m0 · Rz · diag(sx, sy).
    const matAt = (t: number) => {
      const rz = ((r?.at(t)[0] || 0) * Math.PI) / 180;
      const [sx, sy] = scaleAt(t),
        c = Math.cos(rz),
        sn = Math.sin(rz);
      const [a, b, cc, d] = projAt(t);
      return [
        (a * c + cc * sn) * sx,
        (b * c + d * sn) * sx,
        (-a * sn + cc * c) * sy,
        (-b * sn + d * c) * sy,
      ];
    };
    const kfs = mergeTracks([s, rx, ry, or, r], true);
    if (kfs.length)
      return { scaleAt, scaleKfs: null, channel: matrixChannel(kfs, matAt) };
    const dec = decompose2x2(matAt(0));
    return {
      rot: dec.rot,
      skew: Math.abs(dec.skew) < 1e-6 ? 0 : dec.skew,
      scaleAt: () => [dec.sx, dec.sy],
      scaleKfs: null,
    };
  }

  private nonZeroStatic(p: any): boolean {
    return p && p.a !== 1 && Math.abs(asArr(p.k)[0] || 0) > 1e-6;
  }

  private applyMotionPath(
    kfs: Kf[],
    rule: Rule,
    ax: number,
    ay: number,
    autoOrient: boolean,
  ) {
    const verts = kfs.map((k) => asArr(k.s));
    // Build the offset path: tangents are RELATIVE to each keyframe's point.
    const d: string[] = [`M ${num(verts[0][0])} ${num(verts[0][1])}`];
    const segLen: number[] = [];
    for (let k = 0; k < verts.length - 1; k++) {
      // Lottie stores BOTH tangents on the departing keyframe: `to` is relative
      // to this point, `ti` is relative to the NEXT point (verified against the
      // matching static `sh` reference path in position-path-*.json).
      const to = kfs[k].to || [0, 0];
      const ti = kfs[k].ti || [0, 0];
      const c1x = verts[k][0] + (to[0] || 0),
        c1y = verts[k][1] + (to[1] || 0);
      const c2x = verts[k + 1][0] + (ti[0] || 0),
        c2y = verts[k + 1][1] + (ti[1] || 0);
      d.push(
        `C ${num(c1x)} ${num(c1y)} ${num(c2x)} ${num(c2y)} ${num(verts[k + 1][0])} ${num(verts[k + 1][1])}`,
      );
      const sub = `M ${verts[k][0]} ${verts[k][1]} C ${c1x} ${c1y} ${c2x} ${c2y} ${verts[k + 1][0]} ${verts[k + 1][1]}`;
      segLen.push(computePathLength(parsePath(sub)));
    }
    const dStr = d.join(" ");

    // Cumulative arc-length fraction at each vertex.
    const total = segLen.reduce((a, b) => a + b, 0) || 1;
    const frac: number[] = [0];
    let run = 0;
    for (const len of segLen) {
      run += len;
      frac.push(run / total);
    }

    rule.decls.push(`offset-path: path('${dStr}')`);
    // Lottie only auto-orients along the path when ao:1; otherwise fix orientation.
    // NOTE: lottie-web's heading drops to 0 where position stalls; the path tangent holds here.
    rule.decls.push(`offset-rotate: ${autoOrient ? "auto" : "0deg"}`);
    // offset-path coords are absolute comp coords; keep only anchor compensation.
    if (ax !== 0 || ay !== 0)
      rule.decls.push(`transform: translate(${num(-ax)}px, ${num(-ay)}px)`);

    // Arc-length fraction at a keyframe time; the last of same-time keyframes wins.
    const fracAt = (t: number) => {
      if (t <= kfs[0].t) return frac[0];
      if (t >= kfs[kfs.length - 1].t) return frac[frac.length - 1];
      let i = 0;
      for (let k = 0; k < kfs.length - 1; k++) if (kfs[k].t <= t) i = k;
      const span = kfs[i + 1].t - kfs[i].t || 1;
      const u = (t - kfs[i].t) / span;
      return frac[i] + u * (frac[i + 1] - frac[i]);
    };
    rule.channels.push({
      priority: 6,
      kfs,
      sample: (t) => ({ offsetDistance: fracAt(t) }),
    });
  }

  // --- shape items --------------------------------------------------------

  /** A `fl` item as a fill paint; color and/or opacity may animate. */
  private fillStyle(it: any, idx: number, depth: number): FillStyle | null {
    const c = prop(it.c);
    const o = prop(it.o);
    const rule = it.r === 1 || it.r === 2 ? it.r : null;
    // Color and/or opacity animate: sample the color on the union of both grids, opacity in alpha.
    if ((c && c.animated && c.kfs) || (o && o.animated && o.kfs)) {
      const built = colorOpacityChannel(c, o, "fill");
      return {
        idx,
        depth,
        color: built.base,
        ch: { kfs: built.kfs, sample: built.ch },
        rule,
      };
    }
    if (!c) return null;
    const op = o ? (o.at(0)[0] ?? 100) / 100 : 1;
    return { idx, depth, color: lottieColor(c.at(0), op), ch: null, rule };
  }

  /** A `gf` item as a fill paint. */
  private gradientFillStyle(
    it: any,
    idx: number,
    depth: number,
  ): FillStyle | null {
    const g = this.gradientPaint(it, "fill");
    return (
      g && { idx, depth, ...g, rule: it.r === 1 || it.r === 2 ? it.r : null }
    );
  }

  /** A `gf`/`gs` gradient; animated stops/geometry/opacity drive one gradient channel. */
  private gradientPaint(
    it: any,
    key: "fill" | "stroke",
  ): { color: string; ch: Track | null } | null {
    if (it.t === 3)
      this.warnOnce(
        "conic gradient (t:3) drawn as radial, as Lottie players do",
      );
    const o = prop(it.o);
    const opAt = (t: number) => (o ? (o.at(t)[0] ?? 100) / 100 : 1);
    const geometry = [it.s, it.e, it.h, it.a].map((p) => prop(p));
    // A radial's radius and highlight swing round its centre as s, e or a moves.
    const swings = it.t !== 1 && [0, 1, 3].some((i) => geometry[i]?.animated);
    const kfs = mergeTracks([prop(it.g?.k), ...geometry, o], swings);
    const color = this.gradientCssAt(it, kfs[0]?.t ?? 0, opAt(kfs[0]?.t ?? 0));
    if (!color) return null;
    const sample = (t: number): Sample => ({
      [key]: this.gradientCssAt(it, t, opAt(t)) ?? color,
    });
    return { color, ch: kfs.length ? { kfs, sample } : null };
  }

  /** A `st`/`gs` item as a stroke paint; caps/joins default to round (Lottie's 2). */
  private strokeStyle(it: any, idx: number, depth: number): StrokeStyle | null {
    let color: string | null = null;
    let ch: Track | null = null;
    if (it.ty === "gs") {
      const g = this.gradientPaint(it, "stroke");
      if (g) ({ color, ch } = g);
    } else {
      const c = prop(it.c);
      const o = prop(it.o);
      if ((c && c.animated && c.kfs) || (o && o.animated && o.kfs)) {
        const built = colorOpacityChannel(c, o, "stroke");
        color = built.base;
        ch = { kfs: built.kfs, sample: built.ch };
      } else if (c) {
        color = lottieColor(c.at(0), o ? (o.at(0)[0] ?? 100) / 100 : 1);
      }
    }
    if (!color) return null;
    const w = prop(it.w);
    // Dash pattern: `d` is a list of { n: 'd'|'g'|'o', v }; animated dashes lengths bake to t0.
    let dashArray: number[] | null = null;
    let dashOffset = 0;
    let dashOffsetCh: Track | null = null;
    if (Array.isArray(it.d)) {
      const dashes: number[] = [];
      for (const el of it.d) {
        const v = prop(el.v);
        const val = v ? (v.at(0)[0] ?? 0) : 0;
        if (el.n === "o") {
          dashOffset = val;
          if (v?.animated && v.kfs)
            dashOffsetCh = {
              kfs: v.kfs,
              sample: (t) => ({ dashOffset: v.at(t)[0] ?? 0 }),
            };
          continue;
        }
        dashes.push(val);
        if (v?.animated)
          this.warnOnce("animated stroke dash lengths baked to first value");
      }
      if (dashes.length) dashArray = dashes;
    }
    return {
      idx,
      depth,
      color,
      ch,
      width: w ? (w.at(0)[0] ?? 0) : null,
      widthCh:
        w?.animated && w.kfs
          ? { kfs: w.kfs, sample: (t) => ({ strokeWidth: w.at(t)[0] ?? 0 }) }
          : null,
      lineCap: it.lc === 1 ? "butt" : it.lc === 3 ? "square" : "round",
      lineJoin: it.lj === 1 ? "miter" : it.lj === 3 ? "bevel" : "round",
      miterLimit: typeof it.ml === "number" ? it.ml : null,
      dashArray,
      dashOffset,
      dashOffsetCh,
    };
  }

  /** One shape scope: each style paints the shapes before it, index 0 on top; adjacent styles share a node. */
  // NOTE: shapes a nested group leaves unfilled take outer styles in the group's own node, not at the outer style's depth.
  private processItems(
    items: any[],
    prefix: string,
    inherited: InheritedStyle,
  ): Rule[] {
    // Hidden items (hd:true) contribute neither geometry nor paint style.
    items = items.filter((it) => !(it && it.hd));

    // A repeater copies everything above it, so those items become one group.
    const at = items.map((it) => it?.ty).lastIndexOf("rp");
    if (at >= 0) {
      const rp = items[at];
      if (prop(rp.c)?.animated) {
        this.blocked.add("repeater with an animated copy count (rp)");
        const rest = items.filter((it) => it !== rp);
        return this.processItems(rest, prefix, inherited);
      }
      const nm = rp.nm || "repeater";
      items = [
        { ty: "gr", nm, it: items.slice(0, at), rp },
        ...items.slice(at + 1),
      ];
    }

    const fills: FillStyle[] = [];
    let strokes: StrokeStyle[] = [];
    const depth = inherited.depth + 1;
    const trims: { idx: number; raw: RawTrim }[] = [];
    items.forEach((it, idx) => {
      switch (it.ty) {
        case "fl":
        case "gf": {
          const f =
            it.ty === "fl"
              ? this.fillStyle(it, idx, depth)
              : this.gradientFillStyle(it, idx, depth);
          if (f) fills.push(f);
          if (it.bm)
            this.warnOnce("blend mode on a single fill or stroke ignored");
          break;
        }
        case "st":
        case "gs": {
          const st = this.strokeStyle(it, idx, depth);
          if (st) strokes.push(st);
          if (it.bm)
            this.warnOnce("blend mode on a single fill or stroke ignored");
          break;
        }
        case "tm":
          trims.push({
            idx,
            raw: {
              s: prop(it.s),
              e: prop(it.e),
              o: prop(it.o),
              sequential: it.m === 2,
              uses: 0,
            },
          });
          break;
        case "mm":
          break; // merge-paths: resolved in the drawable pass below.
        default:
          if (it.ty in BLOCKED_MODIFIERS)
            this.blocked.add(BLOCKED_MODIFIERS[it.ty]);
          else if (!isDrawable(it) && it.ty !== "gr" && it.ty !== "tr")
            this.warnOnce(
              `shape item '${it.ty}' is not supported and was ignored`,
            );
      }
    });

    const strokeDecls = (rule: Rule, s: StrokeStyle, paintOrder: boolean) => {
      rule.decls.push(`stroke: ${s.color}`);
      if (paintOrder) rule.decls.push(`paint-order: stroke`);
      if (s.width != null) rule.decls.push(`stroke-width: ${num(s.width)}px`);
      if (s.lineCap !== "butt") rule.decls.push(`stroke-linecap: ${s.lineCap}`);
      if (s.lineJoin !== "miter")
        rule.decls.push(`stroke-linejoin: ${s.lineJoin}`);
      if (s.miterLimit != null && s.miterLimit !== 4)
        rule.decls.push(`stroke-miterlimit: ${num(s.miterLimit)}`);
      if (s.dashArray)
        rule.decls.push(
          `stroke-dasharray: ${s.dashArray.map((d) => `${num(d)}px`).join(" ")}`,
        );
      if (s.dashOffsetCh)
        rule.channels.push({ priority: 1, ...s.dashOffsetCh });
      else if (s.dashOffset)
        rule.decls.push(`stroke-dashoffset: ${num(s.dashOffset)}px`);
    };

    // A trim applies to the shapes before it, inside sibling groups too.
    const trimsAt = (pos: number): RawTrim[] => [
      ...trims.filter((t) => t.idx > pos).map((t) => t.raw),
      ...inherited.trims,
    ];
    const applyTrims = (rule: Rule, list: RawTrim[], copy: boolean) => {
      const trim = this.composeTrims(list);
      if (!trim) return;
      if (!trim.startCh) rule.decls.push(`trim-start: ${num(trim.start)}%`);
      if (!trim.endCh) rule.decls.push(`trim-end: ${num(trim.end)}%`);
      if (trim.offset && !trim.offsetCh)
        rule.decls.push(`trim-offset: ${num(trim.offset * 100, 3)}%`);
      const seq = list.find((t) => t.sequential);
      if (seq) {
        rule.decls.push("trim-mode: sequential");
        if (!copy && ++seq.uses === 2)
          this.warnOnce(
            "trim individually (m:2) across separate shapes trims each shape on its own",
          );
      }
      for (const tc of [trim.startCh, trim.endCh, trim.offsetCh])
        if (tc) rule.channels.push({ priority: 1, ...tc });
    };

    // A single group-level stroke reaching into nested groups strokes their shapes
    // as ONE outline below every fill, so only the silhouette shows. When the
    // covered paths share this scope's space, hoist it into one stroke-only node
    // at the stroke's depth (per-shape strokes on top would seam every boundary).
    let hoistStroke: Rule | null = null;
    let hoistPos = 0;
    if (
      strokes.length === 1 &&
      strokes[0].width != null &&
      items.some((it) => it.ty === "gr")
    ) {
      const st = strokes[0];
      const covered = collectStrokeableDraws(items, st.idx);
      const scope = items.slice(0, st.idx);
      const under =
        fills.some((f) => f.idx > st.idx) ||
        (!fills.length && !!inherited.fill);
      const lone = trims.filter((t) => t.idx > 0 && t.idx < lastDrawn(scope));
      if (
        covered &&
        covered.length > 1 &&
        !lone.length &&
        !hasNested(scope, ["tm"]) &&
        !(under && hasNested(scope, ["fl", "gf"]))
      ) {
        hoistPos = under ? -1 : st.idx;
        const node = this.buildMergedPath(
          covered,
          this.uniqueId(prefix + "-stroke"),
          fills[0]?.rule ?? null,
        );
        if (node) {
          node.decls.push("fill: none");
          strokeDecls(node, st, false);
          applyTrims(node, trimsAt(lastDrawn(scope)), false);
          if (st.ch) node.channels.push({ priority: 1, ...st.ch });
          if (st.widthCh) node.channels.push({ priority: 1, ...st.widthCh });
          this.finalizeAnim(node);
          hoistStroke = node;
          strokes = [];
        }
      }
    }

    // Outer styles reach this scope only where it has no style of that kind (nearest wins).
    const outerFill = fills.length ? null : inherited.fill;
    const outerStroke = strokes.length || hoistStroke ? null : inherited.stroke;
    const after = <T extends { idx: number }>(list: T[], pos: number) =>
      list.find((s) => s.idx > pos) ?? null;

    // `copy` marks an extra node over the same shapes, so trim bookkeeping counts it once.
    const applyStyle = (
      rule: Rule,
      fill: FillStyle | null,
      stroke: StrokeStyle | null,
      trimList: RawTrim[],
      copy: boolean,
    ) => {
      rule.decls.push(fill ? `fill: ${fill.color}` : `fill: none`);
      if (stroke) {
        const fillOver =
          !!fill &&
          (fill.depth === stroke.depth
            ? fill.idx < stroke.idx
            : fill.depth > stroke.depth);
        strokeDecls(rule, stroke, fillOver);
      }
      if (fill?.rule === 2) rule.decls.push(`fill-rule: evenodd`);
      if (trimList.length) {
        applyTrims(rule, trimList, copy);
        if (fill)
          this.warnOnce(
            "trim on a filled shape trims its stroke only, not the fill",
          );
      }
      if (fill?.ch) rule.channels.push({ priority: 1, ...fill.ch });
      if (stroke?.ch) rule.channels.push({ priority: 1, ...stroke.ch });
      if (stroke?.widthCh)
        rule.channels.push({ priority: 1, ...stroke.widthCh });
    };

    // Paint-order sort keys: Lottie item index, top first.
    const placed: { pos: number; rule: Rule }[] = [];
    let dcount = 0;

    // Merge-paths (mm) unions the drawables before it; nonzero fill of one
    // compound path is that union, so they join the sibling compound path below.
    // Multi-input modes 3/4/5 stay blocked. Strokes still show interior seams.
    const mmIdx = items.findIndex((it) => it.ty === "mm");
    let merged = false;
    if (mmIdx >= 0) {
      const mode = items[mmIdx].mm;
      const n = items.slice(0, mmIdx).filter(isDrawable).length;
      if (n > 1) {
        if (mode === 1 || mode === 2) merged = true;
        else this.blocked.add(`merge mode ${mode} (mm)`);
      }
    }

    // Sibling drawables under one style are ONE nonzero region (an opposite-wound
    // inner contour cuts a hole), so >1 drawable merges into one path.
    const draws: { it: any; idx: number }[] = [];
    items.forEach((it, idx) => {
      if (
        it.ty === "gr" &&
        bakesInto(
          it,
          after(fills, idx) ?? outerFill,
          after(strokes, idx) ?? (hoistStroke ? null : inherited.stroke),
        )
      ) {
        draws.push({ it, idx });
      } else if (it.ty === "gr") {
        const gid = this.uniqueId(
          prefix + "-" + (it.nm ? it.nm : `g${dcount++}`),
        );
        const style: InheritedStyle = {
          fill: after(fills, idx) ?? outerFill,
          stroke: hoistStroke
            ? null
            : (after(strokes, idx) ?? inherited.stroke),
          trims: trimsAt(idx),
          depth,
        };
        if (it.rp) {
          const rule = this.buildRepeater(it, gid, style, after(fills, idx));
          if (rule) placed.push({ pos: idx, rule });
          return;
        }
        const grp: Rule = {
          id: gid,
          type: "group",
          decls: [],
          channels: [],
          children: [],
        };
        const tr = (it.it || []).find((x: any) => x.ty === "tr");
        if (tr) this.applyTransform(trToKs(tr), grp, 0);
        if (
          tr &&
          (style.stroke || style.fill?.color.includes("gradient(")) &&
          !isRigidTr(tr)
        )
          this.warnOnce(
            "a stroke or gradient outside a scaled group scales with that group",
          );
        grp.children.push(
          ...this.scoped(tr ? maxScale(tr.s) : 1, () =>
            this.processItems(it.it || [], gid, style),
          ),
        );
        this.finalizeAnim(grp);
        placed.push({ pos: idx, rule: grp });
        const under = trimsAt(idx).length
          ? null
          : this.outerFillUnder(it, gid, after(fills, idx), tr);
        if (under) placed.push(under);
      } else if (isDrawable(it)) draws.push({ it, idx });
    });
    const baseName = new Map<any, string>();
    const nameOf = (it: any) => {
      if (!baseName.has(it))
        baseName.set(it, prefix + "-" + (it.nm ? it.nm : `s${dcount++}`));
      return baseName.get(it)!;
    };

    // Group consecutive local styles that cover the same shapes into one node.
    const styles = [...fills, ...strokes].sort((a, b) => a.idx - b.idx);
    const nodes: {
      pos: number;
      fill: FillStyle | null;
      stroke: StrokeStyle | null;
      shapes: { it: any; idx: number }[];
    }[] = [];
    for (const s of styles) {
      const shapes = draws.filter((d) => d.idx < s.idx);
      const isFill = fills.includes(s as FillStyle);
      const last = nodes[nodes.length - 1];
      if (
        last &&
        last.shapes.length === shapes.length &&
        (isFill ? !last.fill : !last.stroke)
      ) {
        if (isFill) last.fill = s as FillStyle;
        else last.stroke = s as StrokeStyle;
      } else
        nodes.push({
          pos: s.idx,
          fill: isFill ? (s as FillStyle) : null,
          stroke: isFill ? null : (s as StrokeStyle),
          shapes,
        });
    }
    // Outer styles cover every shape here: the bottom local node, plus any trailing shapes.
    const lastStyle = styles.length ? styles[styles.length - 1].idx : -1;
    const bottom = nodes[nodes.length - 1];
    if (bottom) {
      bottom.fill ??= outerFill;
      bottom.stroke ??= outerStroke;
    }
    const trailing = draws.filter((d) => d.idx > lastStyle);
    const tFill = inherited.fill,
      tStroke = hoistStroke ? null : inherited.stroke;
    // Unstyled trailing shapes still emit (as fill: none), so they paint nothing.
    if (trailing.length)
      nodes.push({
        pos: items.length + 1,
        fill: tFill,
        stroke: tStroke,
        shapes: trailing,
      });

    if (merged && nodes.some((n) => n.stroke))
      this.warnOnce(
        "stroke on a merged path shows interior seams (fills are unioned, strokes are not)",
      );
    let emitted = 0;
    for (const n of nodes) {
      // Shapes a trim skips can't share a node with the ones it covers.
      const byTrim = new Map<number, any[]>();
      for (const { it, idx } of n.shapes) {
        const key = trimsAt(idx).length;
        byTrim.set(key, [...(byTrim.get(key) ?? []), it]);
      }
      for (const shapes of byTrim.values()) {
        const trimList = trimsAt(n.shapes.find((d) => d.it === shapes[0])!.idx);
        let node: Rule | null;
        if (shapes.length === 1) {
          const it = shapes[0];
          // Trims and dashes key off the outline's start point, so el/rc keep Lottie's as a path.
          const asPath =
            it.ty === "gr" ||
            (n.stroke &&
              (trimList.length || n.stroke.dashArray) &&
              (it.ty === "el" ||
                it.ty === "rc" ||
                (it.ty === "sr" && it.d === 3)));
          node = asPath
            ? this.buildMergedPath(
                [it],
                this.uniqueId(nameOf(it)),
                n.fill?.rule ?? null,
              )
            : this.buildDrawable(it, nameOf(it));
        } else
          node = this.buildMergedPath(
            shapes,
            this.uniqueId(prefix + "-shapes"),
            n.fill?.rule ?? null,
          );
        if (!node) continue;
        applyStyle(node, n.fill, n.stroke, trimList, emitted++ > 0);
        this.finalizeAnim(node);
        placed.push({ pos: n.pos, rule: node });
      }
    }
    // Beneath every covered fill, or above them when the fill is listed after the stroke.
    if (hoistStroke) placed.push({ pos: hoistPos, rule: hoistStroke });
    // Lottie paints shape items top-first; Popkorn paints first-behind -> reverse.
    return placed
      .sort((a, b) => a.pos - b.pos)
      .map((p) => p.rule)
      .reverse();
  }

  /**
   * A repeater and the items it copies, as a `repeat:` node. `--i` counts the steps from the
   * original; lottie-web moves copy i by p·i, then scales by s^i and turns by r·i about the anchor.
   */
  private buildRepeater(
    { rp, it: items }: { rp: any; it: any[] },
    id: string,
    style: InheritedStyle,
    fillBelow: FillStyle | null,
  ): Rule | null {
    let n = Math.ceil(prop(rp.c)?.at(0)[0] ?? 0);
    if (!(n >= 1)) return null;
    if (n > MAX_COPIES) {
      this.warnOnce(`repeater of ${n} copies cut to ${MAX_COPIES}`);
      n = MAX_COPIES;
    }
    const tr = rp.tr ?? {};
    const [o, p, r, s, a] = [
      prop(rp.o),
      spatialProp(prop(tr.p)),
      prop(tr.r),
      prop(tr.s),
      prop(tr.a),
    ];
    if (a?.animated)
      this.warnOnce(`animated anchor on '${id}' baked to its first value`);

    const node = (id: string, children: Rule[] = []): Rule => ({
      id,
      type: "group",
      decls: [],
      channels: [],
      children,
    });
    const copy = node(this.uniqueId(`${id}-copy`));
    copy.copies = n;
    // Composite 1 stacks the original on top; Popkorn paints the last copy on top.
    copy.decls.push(
      `repeat: ${n}`,
      rp.m === 1
        ? "--i: calc(sibling-count() - sibling-index())"
        : "--i: calc(sibling-index() - 1)",
    );

    const offsetAt = (t: number) => o?.at(t)[0] ?? 0;
    const times = (v: number, unit: string, t: number) => {
      const off = offsetAt(t);
      const i = off
        ? `(var(--i) ${off < 0 ? "-" : "+"} ${num(Math.abs(off), 4)})`
        : "var(--i)";
      return v ? `calc(${i} * ${num(v, 4)}${unit})` : `0${unit}`;
    };
    const scaleAt = (t: number) => {
      const v = s?.at(t) ?? [];
      return [(v[0] ?? 100) / 100, (v[1] ?? v[0] ?? 100) / 100];
    };
    const power = (k: number, t: number) => {
      const off = offsetAt(t),
        whole = Math.trunc(off),
        part = 1 + (k - 1) * Math.abs(off - whole);
      // What the offset alone scales by; a fractional step is linear in lottie-web.
      const base = k ** whole * (off < 0 ? 1 / part : part);
      if (k === 1) return "1";
      const grow = `pow(${num(k, 4)}, var(--i))`;
      return base === 1 ? grow : `calc(${num(base, 4)} * ${grow})`;
    };
    const scales =
      !!s && (s.animated || scaleAt(0).some((k) => Math.abs(k - 1) > 1e-6));
    const turns = !!r && (r.animated || !!r.at(0)[0]);
    const evenly = (s?.kfs ?? [{ t: 0 }]).every(({ t }) => {
      const [x, y] = scaleAt(t);
      return Math.abs(x - y) < 1e-6;
    });
    // Popkorn turns after scaling, so an uneven scale keeps its turn in an inner group.
    const inner =
      scales && turns && !evenly ? node(this.uniqueId(`${id}-turn`)) : copy;
    if (inner !== copy) copy.children.push(inner);

    const statics = new Map<Rule, string[]>();
    const put = (
      rule: Rule,
      priority: number,
      props: (Prop | null)[],
      curved: boolean,
      text: (t: number) => string,
    ) => {
      if (props.some((x) => x?.animated))
        rule.channels.push({
          priority,
          kfs: mergeTracks(props, curved),
          sample: (t) => ({ raw: [`transform: ${text(t)}`] }),
        });
      else statics.set(rule, [...(statics.get(rule) ?? []), text(0)]);
    };
    if (p && (p.animated || p.at(0).slice(0, 2).some(Boolean)))
      put(copy, 5, [p, o], p.animated && !!o?.animated, (t) => {
        const [x = 0, y = 0] = p.at(t);
        return `translate(${times(x, "px", t)}, ${times(y, "px", t)})`;
      });
    if (turns)
      put(
        inner,
        3,
        [r, o],
        r!.animated && !!o?.animated,
        (t) => `rotate(${times(r!.at(t)[0] || 0, "deg", t)})`,
      );
    if (scales)
      put(copy, 4, [s, o], true, (t) => {
        const [x, y] = scaleAt(t);
        return x === y
          ? `scale(${power(x, t)})`
          : `scale(${power(x, t)}, ${power(y, t)})`;
      });
    const [ax = 0, ay = 0] = a?.at(0) ?? [];
    for (const rule of new Set([copy, inner])) {
      if ((ax || ay) && (scales || turns))
        rule.decls.push(`transform-origin: ${num(ax)}px ${num(ay)}px`);
      const tf = statics.get(rule);
      if (tf) rule.decls.push(`transform: ${tf.join(" ")}`);
    }

    // A style outside the repeater ignores the copies' fade.
    const paints = ["fl", "gf", "st", "gs"];
    if (items.some((x) => paints.includes(x?.ty)) || hasNested(items, paints)) {
      // lottie-web fades from the top copy down, whichever end the original is at.
      const [from, to] = (rp.m === 1 ? ["so", "eo"] : ["eo", "so"]).map((k) =>
        prop(tr[n === 1 ? "so" : k]),
      );
      const fade = (t: number) => {
        const [x, y] = [from, to].map((v) => (v?.at(t)[0] ?? 100) / 100);
        if (x === y) return num(x, 3);
        const sign = y < x ? "-" : "+";
        return `calc(${num(x, 3)} ${sign} ${num(Math.abs(y - x), 3)} * var(--i) / (sibling-count() - 1))`;
      };
      if (from?.animated || to?.animated)
        copy.channels.push({
          priority: 2,
          kfs: mergeTracks([from, to]),
          sample: (t) => ({ raw: [`opacity: ${fade(t)}`] }),
        });
      else if (fade(0) !== "1") copy.decls.push(`opacity: ${fade(0)}`);
    }

    if (scales && (style.stroke || style.fill?.color.includes("gradient(")))
      this.warnOnce(
        "a stroke or gradient outside a scaled group scales with that group",
      );
    const grown = Math.max(1, maxScale(tr.s)) ** (n - 1);
    inner.children.push(
      ...this.scoped(Math.min(grown, 1e6), () =>
        this.processItems(items, copy.id, style),
      ),
    );
    if (!inner.children.length) return null;
    const under = style.trims.length
      ? null
      : this.outerFillUnder({ it: items }, copy.id, fillBelow, null);
    if (under) inner.children.unshift(under.rule);
    this.finalizeAnim(copy);
    if (inner !== copy) this.finalizeAnim(inner);
    return node(id, [copy]);
  }

  /** Run `fn` with enough decimals for content drawn `k` times larger. */
  private scoped<T>(k: number, fn: () => T): T {
    const prevScale = this.scale,
      prevDecimals = decimals;
    this.scale *= k;
    // 2 decimals hold up to 10x; one more per further power of ten.
    decimals =
      2 +
      Math.min(4, Math.max(0, Math.ceil(Math.log10(this.scale) - 1 - 1e-9)));
    try {
      return fn();
    } finally {
      this.scale = prevScale;
      decimals = prevDecimals;
    }
  }

  /** Lottie's trims on one shape, innermost first, folded into a single window. */
  private composeTrims(list: RawTrim[]): TrimInfo | null {
    if (!list.length) return null;
    const sv = (p: Prop | null, t: number, d: number) => p?.at(t)[0] ?? d;
    const all = list.flatMap((r) => [r.s, r.e, r.o]);
    const track = (p: Prop | null, key: "trimStart" | "trimEnd", d: number) =>
      p?.animated && p.kfs
        ? { kfs: p.kfs, sample: (t: number) => ({ [key]: sv(p, t, d) }) }
        : null;
    if (list.length === 1) {
      const { s, e, o } = list[0];
      // Lottie's start/end are unordered; the player reads start >= end as empty.
      const order = mergeTracks([s, e], true).map((k) =>
        Math.sign(sv(e, k.t, 100) - sv(s, k.t, 0)),
      );
      if (!order.length) order.push(sv(e, 0, 100) - sv(s, 0, 0));
      const flips = order.some((v) => v < 0);
      if (!flips || !order.some((v) => v > 0)) {
        const [a, b] = flips ? [e, s] : [s, e];
        const off = o ? sv(o, 0, 0) / 360 : 0;
        return {
          start: sv(a, 0, flips ? 100 : 0),
          end: sv(b, 0, flips ? 0 : 100),
          offset: off - Math.floor(off),
          startCh: track(a, "trimStart", 0),
          endCh: track(b, "trimEnd", 100),
          offsetCh: o?.animated && o.kfs ? wrapTurns(o) : null,
        };
      }
    }
    const windowAt = (t: number) => {
      let [start, end, offset] = [0, 1, 0];
      list.forEach((r, i) => {
        const a = sv(r.s, t, 0) / 100,
          b = sv(r.e, t, 100) / 100;
        let lo = Math.max(0, Math.min(a, b)),
          hi = Math.min(1, Math.max(a, b));
        const turn = sv(r.o, t, 0) / 360,
          by = turn - Math.floor(turn);
        if (i === 0) offset = by;
        else if (by > 1e-9) {
          if (hi + by > 1 + 1e-9)
            this.warnOnce(
              "offset on a second trim that wraps past its end is clipped",
            );
          lo = Math.min(1, lo + by);
          hi = Math.min(1, hi + by);
        }
        [start, end] = [start + (end - start) * lo, start + (end - start) * hi];
      });
      return { start: start * 100, end: end * 100, offset };
    };
    const kfs = mergeTracks(all, true);
    const ch = (sample: (t: number) => Sample) =>
      kfs.length ? { kfs, sample } : null;
    const o = list[0].o;
    return {
      ...windowAt(0),
      startCh: ch((t) => ({ trimStart: windowAt(t).start })),
      endCh: ch((t) => ({ trimEnd: windowAt(t).end })),
      offsetCh: o?.animated && o.kfs ? wrapTurns(o) : null,
    };
  }

  /** A local fill below a self-filled nested group, painted under its shapes at the fill's depth. */
  // NOTE: overlap with the fill's own node paints twice (one compound path in Lottie).
  private outerFillUnder(
    g: any,
    gid: string,
    fill: FillStyle | null,
    tr: any,
  ): { pos: number; rule: Rule } | null {
    const its: any[] = (g.it || []).filter((x: any) => x && !x.hd);
    let lastFill = its.length - 1;
    while (
      lastFill >= 0 &&
      its[lastFill].ty !== "fl" &&
      its[lastFill].ty !== "gf"
    )
      lastFill--;
    // Gradient points live in the outer space, so a transformed group can't carry them.
    if (
      !fill ||
      lastFill < 0 ||
      (fill.color.includes("gradient(") && !isIdentityTr(tr))
    )
      return null;
    const covered = collectStrokeableDraws(its, lastFill);
    if (!covered?.length) return null;
    const node = this.buildMergedPath(
      covered,
      this.uniqueId(`${gid}-under`),
      fill.rule,
    );
    if (!node) return null;
    node.decls.push(`fill: ${fill.color}`);
    if (fill.rule === 2) node.decls.push("fill-rule: evenodd");
    if (fill.ch) node.channels.push({ priority: 1, ...fill.ch });
    this.finalizeAnim(node);
    if (isIdentityTr(tr)) return { pos: fill.idx + 0.5, rule: node };
    const wrap: Rule = {
      id: this.uniqueId(`${gid}-under-xf`),
      type: "group",
      decls: [],
      channels: [],
      children: [node],
    };
    this.applyTransform(trToKs(tr), wrap, 0, { skipOpacity: true });
    this.finalizeAnim(wrap);
    return { pos: fill.idx + 0.5, rule: wrap };
  }

  private buildDrawable(it: any, rawId: string): Rule | null {
    const id = this.uniqueId(rawId);
    if (it.ty === "rc") {
      const rule: Rule = {
        id,
        type: "rect",
        decls: [],
        channels: [],
        children: [],
      };
      const p = spatialProp(prop(it.p)),
        s = prop(it.s),
        rnd = prop(it.r);
      const pv = p!.at(0),
        sv = s!.at(0);
      rule.decls.push(
        `x: ${num(pv[0] - sv[0] / 2)}px`,
        `y: ${num(pv[1] - sv[1] / 2)}px`,
        `width: ${num(sv[0])}px`,
        `height: ${num(sv[1])}px`,
      );
      const r = rnd ? rnd.at(0)[0] || 0 : 0;
      if (r) rule.decls.push(`rx: ${num(r)}px`, `ry: ${num(r)}px`);
      if (rnd?.animated && rnd.kfs)
        rule.channels.push({
          priority: 3,
          kfs: rnd.kfs,
          sample: (t) => {
            const ss = s!.at(t);
            const v = Math.max(
              0,
              Math.min(rnd.at(t)[0] || 0, ss[0] / 2, ss[1] / 2),
            );
            return { rx: v, ry: v };
          },
        });
      if ((p && p.animated) || (s && s.animated)) {
        rule.channels.push({
          priority: 5,
          kfs: mergeTracks([p, s]),
          sample: (t) => {
            const pp = p!.at(t),
              ss = s!.at(t);
            const out: Sample = { x: pp[0] - ss[0] / 2, y: pp[1] - ss[1] / 2 };
            if (s && s.animated) {
              out.width = ss[0];
              out.height = ss[1];
            }
            return out;
          },
        });
      }
      return rule;
    }
    if (it.ty === "el") {
      const rule: Rule = {
        id,
        type: "ellipse",
        decls: [],
        channels: [],
        children: [],
      };
      const p = spatialProp(prop(it.p)),
        s = prop(it.s);
      const pv = p!.at(0),
        sv = s!.at(0);
      rule.decls.push(
        `cx: ${num(pv[0])}px`,
        `cy: ${num(pv[1])}px`,
        `rx: ${num(sv[0] / 2)}px`,
        `ry: ${num(sv[1] / 2)}px`,
      );
      if (p && p.animated && p.kfs) {
        rule.channels.push({
          priority: 5,
          kfs: mergeTracks([p]),
          sample: (t) => {
            const v = p.at(t);
            return { cx: v[0], cy: v[1] };
          },
        });
      }
      if (s && s.animated && s.kfs) {
        rule.channels.push({
          priority: 4,
          kfs: mergeTracks([s]),
          sample: (t) => {
            const v = s.at(t);
            return { rx: v[0] / 2, ry: v[1] / 2 };
          },
        });
      }
      return rule;
    }
    if (it.ty === "sr") {
      // Polystar: sy 1 = star, 2 = polygon. pt=sides, or/ir=radii, r=rotation
      // (deg), os/is=roundness (%), p=center; all animate. Geometry is
      // synthesized into a path downstream.
      const star = it.sy !== 2;
      const rule: Rule = {
        id,
        type: star ? "star" : "polygon",
        decls: [],
        channels: [],
        children: [],
      };
      const { p, pt, or, ir, rot, os, is } = polystarProps(it);
      const pv = p ? p.at(0) : [0, 0];
      rule.decls.push(`sides: ${num(pt ? pt.at(0)[0] : 5)}`);
      rule.decls.push(`outer-radius: ${num(or ? or.at(0)[0] : 0)}px`);
      if (star) rule.decls.push(`inner-radius: ${num(ir ? ir.at(0)[0] : 0)}px`);
      rule.decls.push(`cx: ${num(pv[0])}px`, `cy: ${num(pv[1])}px`);
      const rv = rot ? rot.at(0)[0] : 0;
      if (rv) rule.decls.push(`rotation: ${num(rv)}deg`);
      const osv = os ? os.at(0)[0] : 0,
        isv = is ? is.at(0)[0] : 0;
      if (osv) rule.decls.push(`outer-roundness: ${num(osv)}%`);
      if (star && isv) rule.decls.push(`inner-roundness: ${num(isv)}%`);
      // Polygons ignore inner radius/roundness (AE); the player floors fractional sides.
      for (const [v, key, pri] of [
        [pt, "sides", 2],
        [os, "outerRoundness", 1],
        [star ? is : null, "innerRoundness", 1],
      ] as const)
        if (v?.animated && v.kfs)
          rule.channels.push({
            priority: pri,
            kfs: v.kfs,
            sample: (t) => ({ [key]: v.at(t)[0] ?? 0 }),
          });
      if (or && or.animated && or.kfs)
        rule.channels.push({
          priority: 5,
          kfs: or.kfs,
          sample: (t) => ({ outerRadius: or.at(t)[0] }),
        });
      if (star && ir && ir.animated && ir.kfs)
        rule.channels.push({
          priority: 4,
          kfs: ir.kfs,
          sample: (t) => ({ innerRadius: ir.at(t)[0] }),
        });
      if (rot && rot.animated && rot.kfs)
        rule.channels.push({
          priority: 3,
          kfs: rot.kfs,
          sample: (t) => ({ starRotation: rot.at(t)[0] }),
        });
      if (p && p.animated && p.kfs)
        rule.channels.push({
          priority: 6,
          kfs: mergeTracks([p]),
          sample: (t) => {
            const v = p.at(t);
            return { cx: v[0], cy: v[1] };
          },
        });
      return rule;
    }
    // sh: bezier path (static or morphing). Animated shapes (a:1) become a `d`
    // channel — one path string per keyframe; Popkorn morphs between compatible
    // command sequences (Lottie guarantees matching vertex counts per track).
    const rule: Rule = {
      id,
      type: "path",
      decls: [],
      channels: [],
      children: [],
    };
    if (isAnimatedShape(it.ks)) {
      const kfs = pathKfs(it);
      rule.decls.push(`d: '${shapeToPath(shapeKf(kfs[0]))}'`);
      rule.channels.push({
        priority: 6,
        kfs,
        sample: (t) => ({ d: shapeToPath(shapeAt(kfs, t)) }),
      });
      return rule;
    }
    const shp = it.ks ? it.ks.k : null;
    if (!shp) return null;
    rule.decls.push(`d: '${shapeToPath(shp)}'`);
    return rule;
  }

  /**
   * Union `drawables` into one path node (each drawable is one subpath in a
   * single `d`, filled nonzero). Static geometry bakes to a `d` declaration;
   * animated geometry samples every drawable on a shared keyframe grid so the
   * player morphs the combined path (the shape set is fixed and each drawable's
   * command sequence is count-stable, so vertices line up across frames).
   */
  private buildMergedPath(
    drawables: any[],
    id: string,
    fillRule: number | null,
  ): Rule | null {
    const rule: Rule = {
      id,
      type: "path",
      decls: [],
      channels: [],
      children: [],
    };
    const dAt = (t: number) =>
      drawables
        .map((it) => drawableToDAt(it, t))
        .filter(Boolean)
        .join(" ");
    const animated = drawables.filter(drawableAnimated);
    if (animated.length === 0) {
      const d = dAt(0);
      if (!d) return null;
      rule.decls.push(`d: '${d}'`);
    } else {
      // One grid over every animated input, so each keeps its own keyframes and easing.
      const kfs = mergeTracks(drawables.flatMap(drawableProps));
      rule.decls.push(`d: '${dAt(kfs[0].t)}'`);
      rule.channels.push({ priority: 6, kfs, sample: (t) => ({ d: dAt(t) }) });
    }
    // Nonzero winding is what makes the concatenated subpaths read as a union.
    if (fillRule !== 2) rule.decls.push("fill-rule: nonzero");
    return rule;
  }

  /**
   * Gradient color stops as CSS, merging Lottie's separate opacity (alpha) stops
   * into the color stops. Lottie stores `p` color stops [pos,r,g,b] followed by
   * an optional alpha tail [pos,a]. CSS has no alpha channel, so we sample color
   * and alpha on the union of both position sets and emit rgba() stops (dropping
   * the tail lost the fade-to-transparent that soft glows depend on).
   */
  private gradientStops(flat: number[], count: number, opacity = 1): string[] {
    const colors: { pos: number; rgb: number[] }[] = [];
    for (let i = 0; i < count; i++) {
      colors.push({
        pos: flat[i * 4],
        rgb: [flat[i * 4 + 1], flat[i * 4 + 2], flat[i * 4 + 3]],
      });
    }
    const alphas: { pos: number; a: number }[] = [];
    for (let i = count * 4; i + 1 < flat.length; i += 2)
      alphas.push({ pos: flat[i], a: flat[i + 1] });
    if (alphas.length === 0)
      return colors.map(
        (c) => `${lottieColor(c.rgb, opacity)} ${num(c.pos * 100)}%`,
      );
    const positions = [
      ...new Set([...colors.map((c) => c.pos), ...alphas.map((a) => a.pos)]),
    ].sort((x, y) => x - y);
    return positions.map((p) => {
      const rgb = [0, 1, 2].map((k) =>
        sampleStopScalar(colors, p, (c) => c.rgb[k]),
      );
      const a = sampleStopScalar(alphas, p, (s) => s.a);
      return `${lottieColor(rgb, a * opacity)} ${num(p * 100)}%`;
    });
  }

  /** Build the CSS gradient string for `it` at frame `t` (samples animated stops/geometry). */
  private gradientCssAt(it: any, t: number, opacity = 1): string | null {
    const g = it.g;
    if (!g || !g.k) return null;
    const flat = prop(g.k)!.at(t);
    const count = g.p || Math.floor(flat.length / 4);
    const stops = this.gradientStops(flat, count, opacity);
    // Exact geometry in the shape's local space (same coords as the path `d`), so
    // the player draws point-to-point / circle-at rather than approximating off
    // the bbox. s = center/start, e = radius endpoint / linear end.
    const s = prop(it.s)?.at(t) ?? [0, 0];
    const e = prop(it.e)?.at(t) ?? [1, 0];
    if (it.t !== 1 && it.t !== undefined) {
      const r = Math.hypot(e[0] - s[0], e[1] - s[1]);
      let geom = `circle ${num(r)}px at ${num(s[0])}px ${num(s[1])}px`;
      // Highlight: h (% of radius) along angle a offsets the focal (inner) circle
      // — the createRadialGradient(fx,fy,0, cx,cy,r) start point (lottie-web).
      const h = prop(it.h)?.at(t)[0] ?? 0;
      const ha = prop(it.a)?.at(t)[0] ?? 0;
      // An animated highlight states its focal even at 0, or its keyframes can't blend.
      if (r > 1e-6 && (Math.abs(h) > 1e-6 || prop(it.h)?.animated)) {
        const base = Math.atan2(e[1] - s[1], e[0] - s[0]);
        const pct = Math.max(-0.99, Math.min(0.99, h / 100));
        const ang = base + (ha * Math.PI) / 180;
        const fx = s[0] + Math.cos(ang) * r * pct;
        const fy = s[1] + Math.sin(ang) * r * pct;
        geom += ` from ${num(fx)}px ${num(fy)}px`;
      }
      return `radial-gradient(${geom}, ${stops.join(", ")})`;
    }
    return `linear-gradient(from ${num(s[0])}px ${num(s[1])}px to ${num(e[0])}px ${num(e[1])}px, ${stops.join(", ")})`;
  }

  // --- animation assembly -------------------------------------------------

  private finalizeAnim(rule: Rule) {
    if (rule.channels.length === 0) return;

    // A layer's transform keyframe times are stored in comp-global frames, and
    // lottie-web samples them at the comp frame directly — it does NOT subtract
    // the layer's own `st` (verified against lottie-web: a keyframe at stored
    // time t renders at comp frame t). A precomp instance's `st` shifts its whole
    // subtree and is emitted as `time-offset` on the group, never folded in here.
    // Clamp each channel to the comp's [ip, op] window; AE often leaves keyframes
    // outside the work area that never play. A segment crossing ip is kept whole
    // and started part-way via a negative delay; one crossing op is kept whole too
    // (playback ends at :root duration). A track entirely outside collapses to a static pose.
    const lo = this.clampIp,
      hi = this.clampOp;
    const anims: AnimSpec[] = [];

    // Each animated channel becomes its OWN @keyframes on its OWN keyframe times
    // and per-segment easing — never resampled onto a sibling channel's grid — so
    // translate/rotate/scale/opacity follow their true curves. They compose in the
    // player because each writes a distinct property (invariant 2 animation step).
    for (const ch of rule.channels) {
      let times = [...new Set(ch.kfs.map((k) => k.t))].sort((a, b) => a - b);

      if (
        Number.isFinite(lo) &&
        Number.isFinite(hi) &&
        (times[0] < lo || times[times.length - 1] > hi)
      ) {
        // Keep from the last keyframe at or before ip: its segment is live at ip.
        let k = 0;
        while (k + 1 < times.length && times[k + 1] <= lo) k++;
        // Keep through the first keyframe at or after op: :root duration ends playback there.
        let m = k;
        while (m < times.length - 1 && times[m] < hi) m++;
        const inRange = times.slice(k, m + 1);
        times =
          inRange.length && inRange[inRange.length - 1] <= lo ? [lo] : inRange;
      }

      // A single (or fully clamped-away) time = degenerate; bake it static. Its
      // decl(s) merge with any sibling channel's transform in the player.
      if (times.length < 2) {
        rule.decls.push(...declsFromSample(ch.sample(times[0] ?? lo)));
        continue;
      }

      // A jump on the first keyframe needs room for its old value to show until then.
      const jump = times[0] > lo && times[1] - times[0] <= 2 * JUMP_EPS;
      const t0 = jump ? times[1] - 0.002 * this.fr : times[0],
        tN = times[times.length - 1],
        span = tN - t0;
      const blocks: AnimSpec["blocks"] = [];
      for (let i = 0; i < times.length; i++) {
        const t = times[i];
        const block: AnimSpec["blocks"][number] = {
          offset: +num((i > 0 && span > 0 ? (t - t0) / span : 0) * 100, 2),
          decls: declsFromSample(ch.sample(t)),
        };
        if (i < times.length - 1) {
          const easing = this.segmentEasing(ch, t);
          if (easing) block.easing = easing;
        }
        blocks.push(block);
      }
      const secAt = (t: number) => (t - this.origin) / this.fr;
      let durationSec = span / this.fr,
        delaySec = secAt(t0);
      const jumps = blocks.map(
        (b, i) =>
          blocks[i - 1]?.easing === "step-end" && !sameDecls(blocks[i - 1], b),
      );
      if (t0 < lo || jumps.includes(true)) {
        // Emitted times are ms-rounded; anchor the end so a negative delay keeps it exact.
        const ms = (v: number) => Math.round(v * 1000) / 1000;
        const last = blocks.length - 1;
        const endSec = jumps[last] ? floorTo(secAt(tN), 3) : ms(secAt(tN));
        delaySec = ms(delaySec);
        durationSec = endSec - delaySec;
        // A jump rounds down, so it never lands past its frame; stops before it stay before it.
        for (let i = last - 1; i > 0 && durationSec > 0; i--) {
          const at = ((secAt(times[i]) - delaySec) / durationSec) * 100;
          if (jumps[i]) blocks[i].offset = Math.max(0, floorTo(at, 3));
          blocks[i].offset = Math.min(blocks[i].offset, blocks[i + 1].offset);
        }
      }
      const kept = dropHeldStops(blocks);
      anims.push({
        name: this.uniqueId(rule.id + "-k"),
        blocks: kept,
        durationSec,
        delaySec,
        defaultEasing: modalEasing(kept),
      });
    }

    rule.channels = [];
    if (anims.length) rule.anims = [...(rule.anims ?? []), ...anims];
  }

  /** Per-segment easing from a channel's departing keyframe at time t. */
  private segmentEasing(ch: Channel, t: number): string | null {
    const kfs = ch.kfs;
    const idx = kfs.findIndex((k) => k.t === t);
    if (idx < 0 || idx >= kfs.length - 1) return null;
    const kf = kfs[idx];
    if (kf.h === 1) return "step-end";
    if (!kf.o || !kf.i) return null;
    const ox = first(kf.o.x),
      oy = first(kf.o.y),
      ix = first(kf.i.x),
      iy = first(kf.i.y);
    if ([ox, oy, ix, iy].some((v) => v === undefined || isNaN(v))) return null;
    if (Array.isArray(kf.o.x) && kf.o.x.some((v: number) => v !== kf.o.x[0]))
      this.warnOnce("per-axis easing differs between axes; using first axis");
    const [x1, y1, x2, y2] = [ox, oy, ix, iy].map((v) => num(v, 3));
    if (x1 === y1 && x2 === y2) return "linear";
    return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
  }
}

// ---------------------------------------------------------------------------
// Sample -> declarations
// ---------------------------------------------------------------------------

function declsFromSample(s: Sample): string[] {
  const out: string[] = [];
  const tf: string[] = [];
  if (s.tx !== undefined || s.ty !== undefined)
    tf.push(`translate(${num(s.tx ?? 0)}px, ${num(s.ty ?? 0)}px)`);
  // Split position: each axis is its own channel (own times + easing), so emit
  // the single-axis longhand rather than folding both onto one translate().
  if (s.txx !== undefined) tf.push(`translateX(${num(s.txx)}px)`);
  if (s.txy !== undefined) tf.push(`translateY(${num(s.txy)}px)`);
  const dp = s.skx !== undefined ? 4 : decimals;
  // 2 decimals would shift a wide layer's edge by whole pixels.
  const sdp = Math.max(4, decimals);
  if (s.rot !== undefined) tf.push(`rotate(${num(s.rot, dp)}deg)`);
  if (s.sx !== undefined || s.sy !== undefined)
    tf.push(`scale(${num(s.sx ?? 1, sdp)}, ${num(s.sy ?? 1, sdp)})`);
  if (s.scx !== undefined) tf.push(`scaleX(${num(s.scx, sdp)})`);
  if (s.scy !== undefined) tf.push(`scaleY(${num(s.scy, sdp)})`);
  if (s.skx !== undefined) tf.push(`skewX(${num(s.skx, dp)}deg)`);
  if (tf.length) out.push(`transform: ${tf.join(" ")}`);
  if (s.opacity !== undefined) out.push(`opacity: ${num(s.opacity, 3)}`);
  if (s.cx !== undefined) out.push(`cx: ${num(s.cx)}px`);
  if (s.cy !== undefined) out.push(`cy: ${num(s.cy)}px`);
  if (s.rx !== undefined) out.push(`rx: ${num(s.rx)}px`);
  if (s.ry !== undefined) out.push(`ry: ${num(s.ry)}px`);
  if (s.x !== undefined) out.push(`x: ${num(s.x)}px`);
  if (s.y !== undefined) out.push(`y: ${num(s.y)}px`);
  if (s.width !== undefined) out.push(`width: ${num(s.width)}px`);
  if (s.height !== undefined) out.push(`height: ${num(s.height)}px`);
  if (s.fill !== undefined) out.push(`fill: ${s.fill}`);
  if (s.stroke !== undefined) out.push(`stroke: ${s.stroke}`);
  if (s.strokeWidth !== undefined)
    out.push(`stroke-width: ${num(s.strokeWidth)}px`);
  if (s.offsetDistance !== undefined)
    out.push(`offset-distance: ${num(s.offsetDistance * 100)}%`);
  if (s.trimStart !== undefined) out.push(`trim-start: ${num(s.trimStart)}%`);
  if (s.trimEnd !== undefined) out.push(`trim-end: ${num(s.trimEnd)}%`);
  if (s.trimOffset !== undefined)
    out.push(`trim-offset: ${num(s.trimOffset * 100, 3)}%`);
  if (s.dashOffset !== undefined)
    out.push(`stroke-dashoffset: ${num(s.dashOffset)}px`);
  if (s.filter !== undefined) out.push(`filter: ${s.filter}`);
  if (s.outerRadius !== undefined)
    out.push(`outer-radius: ${num(s.outerRadius)}px`);
  if (s.innerRadius !== undefined)
    out.push(`inner-radius: ${num(s.innerRadius)}px`);
  if (s.starRotation !== undefined)
    out.push(`rotation: ${num(s.starRotation)}deg`);
  if (s.sides !== undefined) out.push(`sides: ${num(s.sides)}`);
  if (s.outerRoundness !== undefined)
    out.push(`outer-roundness: ${num(s.outerRoundness)}%`);
  if (s.innerRoundness !== undefined)
    out.push(`inner-roundness: ${num(s.innerRoundness)}%`);
  if (s.d !== undefined) out.push(`d: '${s.d}'`);
  if (s.clipPath !== undefined) out.push(`clip-path: ${s.clipPath}`);
  if (s.raw) out.push(...s.raw);
  return out;
}

// ---------------------------------------------------------------------------
// Lottie bezier -> SVG path
// ---------------------------------------------------------------------------

/**
 * Animated bezier-path track? Like keyframesOf, infer animation from `k` being a
 * keyframe array even when the `a` flag lies or is absent (legacy v4 exports omit
 * it on `sh` items), so wiggling shapes aren't frozen to an empty static path.
 */
function isAnimatedShape(ks: any): boolean {
  if (!ks) return false;
  if (ks.a === 1) return true;
  const k = ks.k;
  return (
    Array.isArray(k) &&
    k.length > 0 &&
    k[0] &&
    typeof k[0] === "object" &&
    "t" in k[0]
  );
}

/** The bezier shape object carried by an animated-path keyframe (s is [shape]). */
function shapeKf(kf: Kf): any {
  const s = kf.s as unknown;
  return Array.isArray(s) ? s[0] : s;
}

/**
 * Animated shape (`sh`) keyframes, canonicalized like numeric props: a legacy
 * `s`-less final keyframe (only `t`, value held on the previous keyframe's `e`)
 * gets its `s` filled in, so shapeKf/shapeAt never hit an undefined vertex list.
 */
function pathKfs(it: any): Kf[] {
  return normalizeKfs(it.ks.k as any[]);
}

/** Shape at frame t, eased between keyframes; mismatched vertex counts hold the departing one. */
function shapeAt(kfs: Kf[], t: number): any {
  const i = segmentAt(kfs, t);
  if (i < 0) return shapeKf(kfs[t < kfs[0].t ? 0 : kfs.length - 1]);
  const a = shapeKf(kfs[i]),
    b = shapeKf(kfs[i + 1]);
  const f = easedAt(
    kfBezier(kfs[i]),
    (t - kfs[i].t) / (kfs[i + 1].t - kfs[i].t),
  );
  if (kfs[i].h === 1 || !f || a?.v?.length !== b?.v?.length) return a;
  const mix = (key: "v" | "i" | "o") =>
    a.v.map((_: unknown, n: number) =>
      [0, 1].map((k) => {
        const from = a[key]?.[n]?.[k] ?? 0;
        return from + ((b[key]?.[n]?.[k] ?? 0) - from) * f;
      }),
    );
  return { c: a.c, v: mix("v"), i: mix("i"), o: mix("o") };
}

function shapeToPath(shp: any): string {
  const v: number[][] = shp.v || [];
  const inT: number[][] = shp.i || [];
  const outT: number[][] = shp.o || [];
  if (v.length === 0) return "";
  const parts: string[] = [`M ${num(v[0][0])} ${num(v[0][1])}`];
  const n = v.length;
  const last = shp.c ? n : n - 1;
  for (let k = 0; k < last; k++) {
    const cur = v[k],
      nxt = v[(k + 1) % n];
    const o = outT[k] || [0, 0],
      iN = inT[(k + 1) % n] || [0, 0];
    parts.push(
      `C ${num(cur[0] + o[0])} ${num(cur[1] + o[1])} ${num(nxt[0] + iN[0])} ${num(nxt[1] + iN[1])} ${num(nxt[0])} ${num(nxt[1])}`,
    );
  }
  if (shp.c) parts.push("Z");
  return parts.join(" ");
}

// --- geometry -> `d` synthesis (for merge-paths; bakes local placement) ------
// Each drawable in a merge becomes one closed subpath in absolute coordinates.
// Structures are command-count-stable across frames (rc always 4 line+corner
// pairs, el always 4 cubics, sr fixed by point count) so animated merges morph.

const KAPPA = 0.5522847498307936;

/** Rounded rect: center `p`, size `s`, corner radius `r`; clockwise from the top right, Lottie's start. */
function rectToD(p: number[], s: number[], r: number): string {
  const w = s[0],
    h = s[1];
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const x0 = p[0] - w / 2,
    y0 = p[1] - h / 2,
    x1 = p[0] + w / 2,
    y1 = p[1] + h / 2;
  const c = rr * (1 - KAPPA);
  return [
    `M ${num(x1)} ${num(y0 + rr)}`,
    `L ${num(x1)} ${num(y1 - rr)}`,
    `C ${num(x1)} ${num(y1 - c)} ${num(x1 - c)} ${num(y1)} ${num(x1 - rr)} ${num(y1)}`,
    `L ${num(x0 + rr)} ${num(y1)}`,
    `C ${num(x0 + c)} ${num(y1)} ${num(x0)} ${num(y1 - c)} ${num(x0)} ${num(y1 - rr)}`,
    `L ${num(x0)} ${num(y0 + rr)}`,
    `C ${num(x0)} ${num(y0 + c)} ${num(x0 + c)} ${num(y0)} ${num(x0 + rr)} ${num(y0)}`,
    `L ${num(x1 - rr)} ${num(y0)}`,
    `C ${num(x1 - c)} ${num(y0)} ${num(x1)} ${num(y0 + c)} ${num(x1)} ${num(y0 + rr)}`,
    "Z",
  ].join(" ");
}

/** Ellipse as four kappa cubics, starting at the top. */
// From the top, clockwise; Lottie `d: 3` mirrors it to run counter-clockwise.
function ellipseToD(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  reversed = false,
): string {
  if (reversed) rx = -rx;
  const ox = rx * KAPPA,
    oy = ry * KAPPA;
  return [
    `M ${num(cx)} ${num(cy - ry)}`,
    `C ${num(cx + ox)} ${num(cy - ry)} ${num(cx + rx)} ${num(cy - oy)} ${num(cx + rx)} ${num(cy)}`,
    `C ${num(cx + rx)} ${num(cy + oy)} ${num(cx + ox)} ${num(cy + ry)} ${num(cx)} ${num(cy + ry)}`,
    `C ${num(cx - ox)} ${num(cy + ry)} ${num(cx - rx)} ${num(cy + oy)} ${num(cx - rx)} ${num(cy)}`,
    `C ${num(cx - rx)} ${num(cy - oy)} ${num(cx - ox)} ${num(cy - ry)} ${num(cx)} ${num(cy - ry)}`,
    "Z",
  ].join(" ");
}

/** Serialize PathCommand[] (as emitted by the player's polystar) to a `d` string. */
function commandsToD(cmds: any[]): string {
  return cmds
    .map((c) => {
      switch (c.type) {
        case "M":
        case "L":
          return `${c.type} ${num(c.x)} ${num(c.y)}`;
        case "C":
          return `C ${num(c.x1)} ${num(c.y1)} ${num(c.x2)} ${num(c.y2)} ${num(c.x)} ${num(c.y)}`;
        case "Q":
          return `Q ${num(c.x1)} ${num(c.y1)} ${num(c.x)} ${num(c.y)}`;
        case "Z":
          return "Z";
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join(" ");
}

function polystarProps(it: any) {
  return {
    p: spatialProp(prop(it.p)),
    pt: prop(it.pt),
    or: prop(it.or),
    ir: prop(it.ir),
    rot: prop(it.r),
    os: prop(it.os),
    is: prop(it.is),
  };
}

/** Reuse the player's polystar math, then serialize, to `d` for a sr at frame t. */
function polystarToD(it: any, t: number): string {
  const { p, pt, or, ir, rot, os, is } = polystarProps(it);
  const pv = p ? p.at(t) : [0, 0];
  const sd: any = {
    type: it.sy !== 2 ? "star" : "polygon",
    sides: pt ? pt.at(t)[0] : 5,
    outerRadius: or ? or.at(t)[0] : 0,
    innerRadius: ir ? ir.at(t)[0] : 0,
    outerRoundness: os ? os.at(t)[0] : 0,
    innerRoundness: is ? is.at(t)[0] : 0,
    rotation: rot ? rot.at(t)[0] : 0,
    cx: pv[0],
    cy: pv[1],
  };
  return commandsToD(polystarToCommands(sd));
}

/** A drawable (sh/rc/el/sr, or a style-free group) as an absolute-coordinate `d` at frame t. */
function drawableToDAt(it: any, t: number): string {
  if (it.ty === "gr") {
    const its = (it.it ?? []).filter((x: any) => x && !x.hd);
    const d = its
      .map((x: any) => drawableToDAt(x, t))
      .filter(Boolean)
      .join(" ");
    const tr = its.find((x: any) => x.ty === "tr");
    return tr && d ? transformD(d, groupMatrix(tr, t)) : d;
  }
  if (it.ty === "sh") {
    if (isAnimatedShape(it.ks)) return shapeToPath(shapeAt(pathKfs(it), t));
    return it.ks ? shapeToPath(it.ks.k) : "";
  }
  if (it.ty === "rc") {
    const p = spatialProp(prop(it.p)),
      s = prop(it.s),
      rnd = prop(it.r);
    const d = rectToD(p!.at(t), s!.at(t), rnd ? rnd.at(t)[0] || 0 : 0);
    return it.d === 3 ? reverseD(d) : d;
  }
  if (it.ty === "el") {
    const p = spatialProp(prop(it.p)),
      s = prop(it.s);
    const pv = p!.at(t),
      sv = s!.at(t);
    return ellipseToD(pv[0], pv[1], sv[0] / 2, sv[1] / 2, it.d === 3);
  }
  if (it.ty === "sr") {
    const d = polystarToD(it, t);
    return it.d === 3 ? reverseD(d) : d;
  }
  return "";
}

/** The same closed outline traversed the other way, from the same start point. */
function reverseD(d: string): string {
  const cmds = parsePath(d) as any[];
  if (!cmds.length || cmds[0].type !== "M") return d;
  const p0 = { x: cmds[0].x, y: cmds[0].y };
  const segs = cmds.slice(1).filter((c) => c.type !== "Z");
  let prev = p0;
  const pts = segs.map((c) => {
    const from = prev;
    prev = { x: c.x, y: c.y };
    return { c, from };
  });
  if (prev.x !== p0.x || prev.y !== p0.y)
    pts.push({ c: { type: "L", x: p0.x, y: p0.y }, from: prev });
  const out: any[] = [{ type: "M", x: p0.x, y: p0.y }];
  for (let i = pts.length - 1; i >= 0; i--) {
    const { c, from } = pts[i];
    if (c.type === "C")
      out.push({ type: "C", x1: c.x2, y1: c.y2, x2: c.x1, y2: c.y1, ...from });
    else if (c.type === "Q")
      out.push({ type: "Q", x1: c.x1, y1: c.y1, ...from });
    else out.push({ type: "L", ...from });
  }
  out.push({ type: "Z" });
  return commandsToD(out);
}

/** Every prop driving a drawable's geometry. */
function drawableProps(it: any): (Prop | null)[] {
  if (it.ty === "sh")
    return isAnimatedShape(it.ks)
      ? [{ animated: true, kfs: pathKfs(it), at: () => [] }]
      : [];
  if (it.ty === "gr")
    return (it.it ?? []).filter((x: any) => x && !x.hd).flatMap(drawableProps);
  const bend = (p: Prop | null) => p && { ...p, curved: true };
  if (it.ty === "tr")
    return [
      spatialProp(prop(it.p)),
      prop(it.a),
      prop(it.s),
      bend(prop(it.r)),
      bend(prop(it.sk)),
      bend(prop(it.sa)),
    ];
  return ["p", "s", "r", "pt", "or", "ir", "os", "is"].map((key) =>
    key === "p"
      ? spatialProp(prop(it.p))
      : key === "r" && it.ty === "sr"
        ? bend(prop(it.r))
        : prop(it[key]),
  );
}
function drawableAnimated(it: any): boolean {
  return drawableProps(it).some((p) => p?.animated);
}

/** A trim offset in degrees as 0..1 turns, jumping back to 0 at each whole turn. */
function wrapTurns(o: Prop): Track {
  const kfs = o.kfs!,
    v = kfs.map((k) => (first(k.s) || 0) / 360);
  const base = Math.floor(v.reduce((a, b) => Math.min(a, b)) + 1e-6);
  if (v.reduce((a, b) => Math.max(a, b)) - base <= 1 + 1e-6)
    return {
      kfs,
      sample: (t) => ({ trimOffset: (o.at(t)[0] || 0) / 360 - base }),
    };
  const out: Kf[] = [];
  const turn = (x: number) => x - Math.floor(x + 1e-9);
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = v[i],
      b = v[i + 1],
      bz = kfBezier(kfs[i]),
      span = kfs[i + 1].t - kfs[i].t;
    if (kfs[i].h === 1 || a === b) {
      out.push({ t: kfs[i].t, s: [turn(a)], h: 1 });
      continue;
    }
    // Split where the eased value crosses a whole turn.
    const cuts: { f: number; v: number }[] = [{ f: 0, v: a }];
    for (let n = Math.floor(Math.min(a, b)) + 1; n < Math.max(a, b); n++) {
      const y = (n - a) / (b - a);
      cuts.push({
        f: bz ? bezierAt(bz[0], bz[2], bezierParam(bz, 1, y)) : y,
        v: n,
      });
    }
    cuts.push({ f: 1, v: b });
    cuts.sort((x, y) => x.f - y.f);
    for (let c = 0; c < cuts.length - 1; c++) {
      const from = cuts[c],
        to = cuts[c + 1],
        lap = Math.floor(Math.min(from.v, to.v) + 1e-9);
      out.push({
        t: kfs[i].t + span * from.f,
        s: [from.v - lap],
        ...easeOf(sliceBezier(bz, from.f, to.f)),
      });
      out.push({
        t: kfs[i].t + span * to.f - JUMP_EPS,
        s: [to.v - lap],
        h: 1,
      });
    }
  }
  out.push({ t: kfs[kfs.length - 1].t, s: [turn(v[v.length - 1])] });
  return { kfs: out, sample: (t) => ({ trimOffset: sampleAt(out, t)[0] }) };
}

/** Largest scale factor a scale prop reaches (1 = unscaled). */
function maxScale(sp: any): number {
  const p = prop(sp);
  if (!p) return 1;
  const vals = p.kfs ? p.kfs.map((k) => asArr(k.s)) : [p.at(0)];
  let k = 0;
  for (const v of vals)
    for (const x of v.slice(0, 2)) k = Math.max(k, Math.abs(x) / 100);
  return Number.isFinite(k) && k > 0 ? k : 1;
}

/** A group transform at frame t as [a, b, c, d, e, f]. */
function groupMatrix(tr: any, t: number): number[] {
  const at = (p: any, d: number) => prop(p)?.at(t)[0] ?? d;
  const rad = Math.PI / 180;
  const sv = prop(tr.s)?.at(t) ?? [],
    sx = (sv[0] ?? 100) / 100,
    sy = (sv[1] ?? 100) / 100;
  const k = -Math.tan(at(tr.sk, 0) * rad),
    c = Math.cos(at(tr.sa, 0) * rad),
    n = Math.sin(at(tr.sa, 0) * rad);
  // Same linear part as lottieSkew: R(r)·R(−sa)·shearX(k)·R(sa)·S.
  const m = [
    (1 + k * c * n) * sx,
    -k * n * n * sx,
    k * c * c * sy,
    (1 - k * c * n) * sy,
  ];
  const rc = Math.cos(at(tr.r, 0) * rad),
    rs = Math.sin(at(tr.r, 0) * rad);
  const [a, b, cc, d] = [
    rc * m[0] - rs * m[1],
    rs * m[0] + rc * m[1],
    rc * m[2] - rs * m[3],
    rs * m[2] + rc * m[3],
  ];
  const [px = 0, py = 0] = spatialProp(prop(tr.p))?.at(t) ?? [],
    [ax = 0, ay = 0] = prop(tr.a)?.at(t) ?? [];
  return [a, b, cc, d, px - a * ax - cc * ay, py - b * ax - d * ay];
}

function transformD(d: string, [a, b, c, e, tx, ty]: number[]): string {
  const cmds = (parsePath(d) as any[]).map((cmd) => {
    const out = { ...cmd };
    for (const n of ["", "1", "2"])
      if (cmd[`x${n}`] !== undefined) {
        const x = cmd[`x${n}`],
          y = cmd[`y${n}`];
        out[`x${n}`] = a * x + c * y + tx;
        out[`y${n}`] = b * x + e * y + ty;
      }
    return out;
  });
  return commandsToD(cmds);
}

/** Static or animated, does the transform keep sizes and full opacity (move/rotate only)? */
function isRigidTr(tr: any): boolean {
  const flat = (p: any, d: number) => {
    const v = prop(p);
    return (
      !v ||
      (!v.animated &&
        v
          .at(0)
          .slice(0, 2)
          .every((x) => Math.abs(x - d) < 1e-6))
    );
  };
  return flat(tr.s, 100) && flat(tr.sk, 0) && flat(tr.o, 100);
}

/**
 * Should a style-free group join its parent's shapes as baked geometry? Styles
 * outside a group ignore its scale and opacity, which a nested node would inherit.
 */
function bakesInto(
  g: any,
  fill: FillStyle | null,
  stroke: StrokeStyle | null,
): boolean {
  if (!fill && !stroke) return false;
  let rigid = true,
    fades = false,
    shapes = 0;
  const walk = (its: any[]): boolean =>
    its.every((x) => {
      if (!x || x.hd) return true;
      if (x.ty === "gr") return walk(x.it ?? []);
      if (x.ty === "tr") {
        if (!isRigidTr(x)) rigid = false;
        if (!isRigidTr({ o: x.o })) fades = true;
        return true;
      }
      shapes++;
      return isDrawable(x);
    });
  if (!walk(g.it ?? []) || !shapes || rigid) return false;
  return fades || !!stroke || !!fill?.color.includes("gradient(");
}

/** Index of the last visible geometry or group in an item list. */
function lastDrawn(items: any[]): number {
  let last = -1;
  items.forEach((x, i) => {
    if (x && !x.hd && (isDrawable(x) || x.ty === "gr")) last = i;
  });
  return last;
}
/** Does any nested group hold a visible item of these types? */
function hasNested(items: any[], types: string[]): boolean {
  const walk = (its: any[]): boolean =>
    its.some(
      (x) =>
        x &&
        !x.hd &&
        (types.includes(x.ty) || (x.ty === "gr" && walk(x.it ?? []))),
    );
  return items.some((x) => x?.ty === "gr" && walk(x.it ?? []));
}

/** A group `tr` item has the same shape as a layer `ks`. */
function trToKs(tr: any): any {
  return { o: tr.o, r: tr.r, p: tr.p, a: tr.a, s: tr.s, sk: tr.sk, sa: tr.sa };
}

/** A geometry item (rect, ellipse, path, polystar). */
function isDrawable(it: any): boolean {
  return it.ty === "rc" || it.ty === "el" || it.ty === "sh" || it.ty === "sr";
}

/** A group transform that neither moves, rotates, scales nor skews its contents. */
function isIdentityTr(tr: any): boolean {
  if (!tr) return true;
  const stat = (p: any, def: number[]): boolean => {
    if (p == null) return true;
    if (p.a === 1) return false; // animated -> not a static identity
    const k = Array.isArray(p.k) ? p.k : [p.k];
    return def.every((d, i) => Math.abs((k[i] ?? d) - d) < 1e-6);
  };
  return (
    stat(tr.p, [0, 0]) &&
    stat(tr.a, [0, 0]) &&
    stat(tr.s, [100, 100]) &&
    stat(tr.r, [0]) &&
    stat(tr.sk, [0]) &&
    stat(tr.sa, [0])
  );
}

/**
 * Flatten the drawable paths a group-level stroke covers (everything preceding
 * the stroke in the item list, recursing into nested groups). Returns null if
 * any intervening group transform is non-identity — then the paths don't share
 * one coordinate space and can't be unioned into a single stroke node here.
 */
function collectStrokeableDraws(items: any[], stIdx: number): any[] | null {
  const scope = items.slice(0, stIdx);
  const out: any[] = [];
  let ok = true;
  const walk = (its: any[]) => {
    for (const it of its) {
      if (!it || it.hd) continue;
      if (it.ty === "gr") {
        const tr = (it.it || []).find((x: any) => x.ty === "tr");
        if (it.rp || !isIdentityTr(tr)) {
          ok = false;
          return;
        }
        walk(it.it || []);
      } else if (it.ty === "rp") {
        ok = false;
      } else if (
        it.ty === "rc" ||
        it.ty === "el" ||
        it.ty === "sh" ||
        it.ty === "sr"
      ) {
        out.push(it);
      }
    }
  };
  walk(scope);
  return ok ? out : null;
}

/** Numeric font weight from a Lottie font's `fWeight`, else its `fStyle` words. */
function fontWeight(fWeight: unknown, style: string): number | null {
  const n = Number(fWeight);
  if (fWeight !== "" && fWeight != null && Number.isFinite(n) && n > 0)
    return n;
  const s = `${fWeight ?? ""}${style}`.toLowerCase().replace(/[\s_-]/g, "");
  const words: [RegExp, number][] = [
    [/thin|hairline/, 100],
    [/(extra|ultra)light/, 200],
    [/light/, 300],
    [/medium/, 500],
    [/(semi|demi)bold/, 600],
    [/(extra|ultra)bold/, 800],
    [/black|heavy/, 900],
    [/bold/, 700],
  ];
  for (const [re, w] of words) if (re.test(s)) return w;
  return null;
}

/** Lottie blend mode (bm) -> CSS mix-blend-mode; 17 Hard Mix has no player equivalent. */
const BLEND_MODES: Record<number, string> = {
  1: "multiply",
  2: "screen",
  3: "overlay",
  4: "darken",
  5: "lighten",
  6: "color-dodge",
  7: "color-burn",
  8: "hard-light",
  9: "soft-light",
  10: "difference",
  11: "exclusion",
  12: "hue",
  13: "saturation",
  14: "color",
  15: "luminosity",
  16: "plus-lighter",
};

/** Would nesting children under this layer's rule pass on more than its transform? */
function scopesChildren(l: any): boolean {
  if (l.ty === 3 || (l.hd && !l.td)) return false;
  const o = prop(l.ks?.o);
  const fades = !!o && (o.animated || (o.at(0)[0] ?? 100) !== 100);
  const effects =
    Array.isArray(l.ef) &&
    l.ef.some((e: any) => e && e.en !== 0 && (e.ty === 29 || e.ty === 25));
  // Precomps keep mask, matte and clip on their own content wrapper.
  if (l.ty === 0) return fades || effects || !!l.bm;
  const masked = (l.masksProperties ?? []).some(
    (m: any) => m && m.mode !== "n",
  );
  return (
    (l.ty === 4 && (fades || !!l.bm)) ||
    effects ||
    masked ||
    hasMatte(l) ||
    !!l.td
  );
}

/** A layer matted by another; `tt: 0` means no matte. */
function hasMatte(l: any): boolean {
  return l.tt !== undefined && l.tt !== null && l.tt !== 0;
}

/** Lottie layer-mask mode -> CSS mask-composite (l/d/f per thorvg's max/min/|a−b| at hard edges). */
const MASK_OP: Record<string, string> = {
  a: "add",
  s: "subtract",
  i: "intersect",
  l: "add",
  d: "intersect",
  f: "exclude",
};

/** Covers any layer-space extent; the complement of an inverted mask is cut from it. */
const HUGE_RECT = "M -100000 -100000 H 100000 V 100000 H -100000 Z";

type LayerMask = { base: string; channel: Channel | null } | { stack: any[] };

/** Lottie track-mask type (tt) -> Popkorn mask mode. */
const MASK_MODE: Record<number, string> = {
  1: "alpha",
  2: "alpha-invert",
  3: "luminance",
  4: "luminance-invert",
};

/** Resolve an image asset to a URL: embedded data URI if present, else u + p. */
function assetSrc(asset: any): string {
  const p = asset.p || "";
  if (typeof p === "string" && p.startsWith("data:")) return p;
  return `${asset.u || ""}${p}`;
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/** The most common per-segment easing across a track's non-last keyframes. A
 * segment with no explicit easing renders linear, so absent easing votes as
 * 'linear'. First-seen wins on ties (deterministic given block order). This
 * value goes in the `animation:` shorthand; keyframes matching it drop their
 * own `animation-timing-function` (player: `prev.easing || defaultEasing`). */
function modalEasing(blocks: AnimSpec["blocks"]): string {
  const votes = new Map<string, number>();
  for (let i = 0; i < blocks.length - 1; i++) {
    if (sameDecls(blocks[i], blocks[i + 1])) continue;
    const e = blocks[i].easing ?? "linear";
    votes.set(e, (votes.get(e) || 0) + 1);
  }
  let modal = "linear",
    best = 0;
  for (const [e, c] of votes)
    if (c > best) {
      best = c;
      modal = e;
    }
  return modal;
}

const sameDecls = (
  a: AnimSpec["blocks"][number],
  b: AnimSpec["blocks"][number],
): boolean => a.decls.join(";") === b.decls.join(";");

/** Without the stops inside a hold: both neighbours already have their value. */
function dropHeldStops(blocks: AnimSpec["blocks"]): AnimSpec["blocks"] {
  return blocks.filter(
    (b, i) =>
      i === 0 ||
      i === blocks.length - 1 ||
      !sameDecls(blocks[i - 1], b) ||
      !sameDecls(b, blocks[i + 1]),
  );
}

/** Cut the parent's name off each nested id, qualifying it again only where two would collide. */
function shortenIds(top: Rule[]): void {
  const taken = new Set<string>();
  const renamed = new Map<string, string>();
  // What the repeats around a rule add to its id, one entry per copy.
  let suffixes = [""];
  const unique = (...names: string[]): string => {
    const base = names[names.length - 1];
    const free = (x: string) =>
      !taken.has(x) && suffixes.every((s) => !taken.has(x + s));
    let name = names.find(free);
    for (let n = 2; !name; n++) if (free(`${base}-${n}`)) name = `${base}-${n}`;
    taken.add(name);
    for (const s of suffixes) taken.add(name + s);
    return name;
  };
  const visit = (r: Rule, parentOld: string, parentNew: string): void => {
    const outer = suffixes;
    if (r.copies)
      suffixes = outer.flatMap((s) =>
        Array.from({ length: r.copies! }, (_, i) => `${s}-${i + 1}`),
      );
    const old = r.id;
    const local = old.startsWith(`${parentOld}-`)
      ? old.slice(parentOld.length + 1)
      : old;
    r.id =
      local !== old && /^[a-zA-Z_]/.test(local)
        ? unique(local, `${parentNew}-${local}`)
        : unique(old);
    renamed.set(old, r.id);
    for (const c of r.children) visit(c, old, r.id);
    suffixes = outer;
  };
  // Layer names are claimed first, so a nested shape never takes one.
  for (const r of top) taken.add(r.id);
  for (const r of top) for (const c of r.children) visit(c, r.id, r.id);

  // Ghost rules share their ancestor's AnimSpecs, so name each spec once.
  const named = new Set<AnimSpec>();
  const refs = (r: Rule): void => {
    // In place: dedupeImages holds on to these arrays.
    r.decls.forEach((d, i) => {
      if (d.startsWith("mask:"))
        r.decls[i] = d.replace(
          /#([\w-]+)/g,
          (m, id) => `#${renamed.get(id) ?? m.slice(1)}`,
        );
    });
    for (const a of r.anims ?? [])
      if (!named.has(a)) {
        named.add(a);
        const owner = a.name.replace(/-k(-\d+)?$/, "");
        a.name = unique(`${renamed.get(owner) ?? owner}-k`);
      }
    r.children.forEach(refs);
  };
  top.forEach(refs);
}

// Source characters a symbol must save to be worth the indirection.
const SYMBOL_MIN_SAVING = 500;

/** Move groups with identical children into `@define` blocks, largest first, leaving `use:` behind. */
function extractSymbols(top: Rule[]): string[] {
  // Where each rule sits, as `/2/0`, and which ids each one's masks name.
  const paths = new Map<string, string>();
  const refs: { from: string; to: string }[] = [];
  const locate = (r: Rule, path: string): void => {
    paths.set(r.id, path);
    for (const d of r.decls)
      if (d.startsWith("mask:"))
        for (const m of d.matchAll(/#([\w-]+)/g))
          refs.push({ from: path, to: m[1] });
    r.children.forEach((c, i) => {
      locate(c, `${path}/${i}`);
    });
  };
  top.forEach((r, i) => {
    locate(r, `/${i}`);
  });
  const ownText = (r: Rule): string =>
    serializeRule({ ...r, id: "", children: [] }, 0, true).replace(
      /^\s*mask:.*$/m,
      (d) => d.replace(/#[\w-]+/g, "#"),
    );
  /** What the masks inside a part name, comparable between copies; null when it can't be a symbol. */
  const maskKey = (r: Rule): string | null => {
    const root = `${paths.get(r.id)}/`;
    const names: string[] = [];
    for (const { from, to } of refs) {
      const target = paths.get(to) ?? "";
      const local = target.startsWith(root);
      if (from.startsWith(root)) {
        // Inside another symbol, only that symbol's own rules can name its parts.
        if (!local && inSymbol.has(r)) return null;
        names.push(local ? target.slice(root.length) : `#${to}`);
      } else if (local) return null;
    }
    return names.join();
  };
  // Equal numbers mean equal subtrees, ids aside.
  const numbers = new Map<string, number>();
  const keyOf = (text: string): number => {
    const known = numbers.get(text);
    if (known !== undefined) return known;
    numbers.set(text, numbers.size);
    return numbers.size - 1;
  };
  interface Group {
    size: number;
    rules: Rule[];
  }
  const groups = new Map<string, Group>();
  const scan = (r: Rule): { key: number; size: number } => {
    const kids = r.children.map(scan);
    const size = kids.reduce((n, k) => n + k.size, 0);
    const inner = kids.map((k) => k.key).join();
    if (kids.length) {
      const g = groups.get(`${r.type}:${inner}`);
      if (g) g.rules.push(r);
      else groups.set(`${r.type}:${inner}`, { size, rules: [r] });
    }
    const own = ownText(r);
    return { key: keyOf(`${own}[${inner}]`), size: size + own.length };
  };
  top.forEach(scan);

  const dropped = new Set<Rule>();
  const inSymbol = new Set<Rule>();
  const mark = (r: Rule, set: Set<Rule>): void => {
    for (const c of r.children) {
      set.add(c);
      mark(c, set);
    }
  };

  const defs: Rule[] = [];
  for (const g of [...groups.values()].sort((a, b) => b.size - a.size)) {
    if ((g.rules.length - 1) * g.size < SYMBOL_MIN_SAVING) continue;
    const alike = new Map<string, Rule[]>();
    for (const r of g.rules) {
      const key = dropped.has(r) ? null : maskKey(r);
      if (key !== null) alike.set(key, [...(alike.get(key) ?? []), r]);
    }
    for (const rules of alike.values()) {
      if ((rules.length - 1) * g.size < SYMBOL_MIN_SAVING) continue;
      const { id, type, children } = rules[0];
      defs.push({ id, type, children, decls: [], channels: [] });
      mark(rules[0], inSymbol);
      for (const r of rules.slice(1)) mark(r, dropped);
      for (const r of rules) {
        r.use = id;
        r.children = [];
      }
    }
  }
  // Written last, so a symbol holding another one shows its `use:`.
  return defs.map((d) => `@define ${serializeRule(d, 0, true).slice(1)}`);
}

/** Re-encode every path string compactly, at the precision it was written with. */
function compactPathData(body: string): string {
  return body.replace(
    /(path\(|\bd:\s*)(["'])((?:(?!\2).)*)\2/g,
    (_, head, quote, d) => {
      let decimals = 0;
      for (const f of d.match(/\.\d+/g) ?? [])
        decimals = Math.max(decimals, f.length - 1);
      return head + quote + compactPath(d, decimals) + quote;
    },
  );
}

/** The `{ … }` of an anim's @keyframes. */
function keyframesBody(anim: AnimSpec): string {
  const lines: string[] = ["{"];
  const last = anim.blocks.length - 1;
  for (let i = 0; i < anim.blocks.length; i++) {
    const b = anim.blocks[i];
    const inner = b.decls.map((d) => `${d};`);
    // Emit easing only when it differs from the shorthand default. The last
    // keyframe has no outgoing segment, so its easing never renders — drop it,
    // like the easing of a hold.
    if (
      i < last &&
      !sameDecls(b, anim.blocks[i + 1]) &&
      (b.easing ?? "linear") !== anim.defaultEasing
    ) {
      inner.push(`animation-timing-function: ${b.easing ?? "linear"};`);
    }
    lines.push(`  ${num(b.offset, 3)}% { ${inner.join(" ")} }`);
  }
  lines.push(`}`);
  return lines.join("\n");
}

/**
 * Hoist repeated path geometry into shared `:root` custom properties. A path
 * d-string emitted at N>1 sites — bare `d: '…'`, or wrapped in `path('…')` for
 * offset-path / clip-path, across both rules and @keyframes — is N-1 duplicate
 * copies of a large token. Replace each net-positive one with `var(--pN)` and
 * return the `:root` decls that define it once. `--pN` names can't collide with
 * the image-dedup `--img-*` convention. Shortest names go to the most-frequent
 * tokens; ordering is deterministic so output stays diffable. Beats gzip on
 * real files (the d-strings are long and highly repetitive).
 */
function dedupePaths(body: string): { body: string; vars: string[] } {
  interface M {
    start: number;
    end: number;
    token: string;
  }
  const matches: M[] = [];
  // path('…') / path("…") wherever it appears (offset-path, clip-path, compound
  // clips) — token is the whole function call.
  for (const m of body.matchAll(/path\((["'])(?:(?!\1).)*\1\)/g)) {
    const start = m.index!;
    matches.push({ start, end: start + m[0].length, token: m[0] });
  }
  // bare `d: '…'` — token is the quoted string only, so the `d:` prefix stays.
  for (const m of body.matchAll(/\bd:\s*((["'])(?:(?!\2).)*\2)/g)) {
    const start = m.index! + m[0].indexOf(m[1]);
    matches.push({ start, end: start + m[1].length, token: m[1] });
  }
  if (matches.length === 0) return { body, vars: [] };

  const freq = new Map<string, number>();
  for (const m of matches) freq.set(m.token, (freq.get(m.token) || 0) + 1);
  // Deterministic: most frequent first, then longest, then lexical.
  const cands = [...freq.entries()]
    .filter(([, occ]) => occ >= 2)
    .sort(
      (a, b) =>
        b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1),
    );

  // Net bytes saved hoisting `occ` uses of a token of length L under a name of
  // length nl:  occ*(L − len("var(--name)")) − len("--name: token;")
  //           = occ*(L − (7 + nl)) − (nl + L + 5)   ["-- : ;" = 5 incl. one space]
  const nameOf = new Map<string, string>();
  const vars: string[] = [];
  let idx = 0;
  for (const [token, occ] of cands) {
    const name = `p${idx}`;
    const nl = name.length;
    const net = occ * (token.length - (7 + nl)) - (nl + token.length + 5);
    if (net <= 0) continue;
    nameOf.set(token, name);
    vars.push(`  --${name}: ${token};`);
    idx++;
  }
  if (nameOf.size === 0) return { body, vars: [] };

  // Substitute in one left-to-right pass over the (disjoint) match spans.
  const sel = matches
    .filter((m) => nameOf.has(m.token))
    .sort((a, b) => a.start - b.start);
  let out = "";
  let pos = 0;
  for (const m of sel) {
    out += body.slice(pos, m.start) + `var(--${nameOf.get(m.token)})`;
    pos = m.end;
  }
  out += body.slice(pos);
  return { body: out, vars };
}

/**
 * Hoist repeated easing functions into shared `:root` custom properties. A
 * `cubic-bezier(…)` emitted at ≥3 sites (across @keyframes per-keyframe easing
 * and `animation:` shorthands) is duplicated boilerplate; replace each with
 * `var(--eN)` and define it once. The player resolves a `var()` easing to its
 * static `:root` definition, so playback is identical. `--eN` names can't
 * collide with the `--p*` / `--img-*` conventions. Deterministic ordering
 * (most-frequent, then longest, then lexical) keeps output diffable.
 */
function dedupeEasings(body: string): { body: string; vars: string[] } {
  interface M {
    start: number;
    end: number;
    token: string;
  }
  const matches: M[] = [];
  for (const m of body.matchAll(/cubic-bezier\([^)]*\)/g)) {
    const start = m.index!;
    matches.push({ start, end: start + m[0].length, token: m[0] });
  }
  if (matches.length === 0) return { body, vars: [] };

  const freq = new Map<string, number>();
  for (const m of matches) freq.set(m.token, (freq.get(m.token) || 0) + 1);
  // Threshold ≥3: two copies rarely beat the `:root` definition's overhead.
  const cands = [...freq.entries()]
    .filter(([, occ]) => occ >= 3)
    .sort(
      (a, b) =>
        b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1),
    );

  const nameOf = new Map<string, string>();
  const vars: string[] = [];
  let idx = 0;
  for (const [token] of cands) {
    const name = `e${idx}`;
    nameOf.set(token, name);
    vars.push(`  --${name}: ${token};`);
    idx++;
  }
  if (nameOf.size === 0) return { body, vars: [] };

  const sel = matches
    .filter((m) => nameOf.has(m.token))
    .sort((a, b) => a.start - b.start);
  let out = "";
  let pos = 0;
  for (const m of sel) {
    out += body.slice(pos, m.start) + `var(--${nameOf.get(m.token)})`;
    pos = m.end;
  }
  out += body.slice(pos);
  return { body: out, vars };
}

/** Convert an already-parsed Lottie JSON object to Popkorn CSS. No file I/O — safe for browser use. */
export function convertLottie(
  lottie: any,
  options?: LottieOptions,
): {
  css: string;
  warnings: string[];
  blocked: string[];
} {
  const c = new Converter();
  const css = c.convert(lottie, options);
  return { css, warnings: c.warnings, blocked: [...c.blocked] };
}
