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
import {
  computePathLength,
  parsePath,
  polystarToCommands,
} from "@popkorn/player";
import {
  type Rule as BaseRule,
  emitColor,
  num,
  sanitizeIdent,
  serializeRule,
  warnOnce,
} from "./shared.js";

export { validate } from "./shared.js";

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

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
 * [r,g,b,a] in 0..1 (a optional) times an extra opacity 0..1 -> #rrggbb / rgba().
 * Some Lottie exports use 0..255 integer components instead of the standard
 * 0..1 floats; if any component exceeds 1, treat the whole array as 0..255.
 */
function lottieColor(c: number[], opacity = 1): string {
  const scale = c.some((v) => v > 1) ? 1 / 255 : 1;
  const to255 = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * scale * 255)));
  const a = (c.length > 3 ? c[3] * scale : 1) * opacity;
  return emitColor(to255(c[0]), to255(c[1]), to255(c[2]), a);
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
  if (p.s === true && (p.x !== undefined || p.y !== undefined))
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

  const times = [
    ...new Set([...(x.kfs ?? []), ...(y.kfs ?? [])].map((k) => k.t)),
  ].sort((a, b) => a - b);
  const kfs: Kf[] = times.map((t) => {
    // Carry easing/hold from whichever axis owns a native keyframe here (x wins).
    const src = x.kfs?.find((k) => k.t === t) ?? y.kfs?.find((k) => k.t === t);
    return { t, s: at(t), i: src?.i, o: src?.o, h: src?.h };
  });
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

/** Linear sample of a keyframe list at frame t (ignores easing; for cross-sampling). */
function sampleAt(kfs: Kf[], t: number): number[] {
  const n = kfs.length;
  if (t <= kfs[0].t) return asArr(kfs[0].s);
  if (t >= kfs[n - 1].t) return asArr(kfs[n - 1].s);
  for (let i = 0; i < n - 1; i++) {
    const a = kfs[i],
      b = kfs[i + 1];
    if (t >= a.t && t <= b.t) {
      const f = b.t - a.t > 0 ? (t - a.t) / (b.t - a.t) : 0;
      const sa = asArr(a.s),
        sb = asArr(b.s);
      return sa.map((v, idx) => v + ((sb[idx] ?? v) - v) * f);
    }
  }
  return asArr(kfs[n - 1].s);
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
  outerRadius: number;
  innerRadius: number;
  starRotation: number;
  sides: number;
  outerRoundness: number;
  innerRoundness: number;
  d: string;
  clipPath: string; // full clip-path list value, e.g. `path('…') path('…')`
}>;

/** A shape-level trim (Lottie 'tm'), static or per-property animated. */
type TrimInfo = {
  start: number;
  end: number;
  offset: number;
  startCh: { kfs: Kf[]; sample: (t: number) => Sample } | null;
  endCh: { kfs: Kf[]; sample: (t: number) => Sample } | null;
  offsetCh: { kfs: Kf[]; sample: (t: number) => Sample } | null;
  // m:2 "individually": one window over the shapes in order.
  sequential: boolean;
  // Rules carrying it; a sequential trim spanning several can't run across them.
  uses: number;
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
}

/** A keyframed style channel (its own @keyframes). */
type Track = { kfs: Kf[]; sample: (t: number) => Sample };
/** One `fl`/`gf` paint; `idx` is its position in the item list. */
interface FillStyle {
  idx: number;
  color: string;
  ch: Track | null;
  rule: number | null;
}
/** One `st`/`gs` paint and its outline parameters. */
interface StrokeStyle {
  idx: number;
  color: string;
  ch: Track | null;
  width: number | null;
  widthCh: Track | null;
  lineCap: string;
  lineJoin: string;
  miterLimit: number | null;
  dashArray: number[] | null;
  dashOffset: number;
}
/** Paint style inherited from an enclosing group down to descendant shapes. */
interface InheritedStyle {
  fill: FillStyle | null;
  stroke: StrokeStyle | null;
  trim: TrimInfo | null;
}
const EMPTY_STYLE: InheritedStyle = { fill: null, stroke: null, trim: null };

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
  const kfs = unionKfs([c, o]);
  const opAt = (t: number) => (o ? (o.at(t)[0] ?? 100) / 100 : 1);
  const colorAt = (t: number) => (c ? c.at(t) : [0, 0, 0]);
  const swatch = (t: number) => lottieColor(colorAt(t), opAt(t));
  const ch = (t: number): Sample =>
    key === "fill" ? { fill: swatch(t) } : { stroke: swatch(t) };
  return { base: swatch(kfs[0].t), ch, kfs };
}

/** Union of the animated props' keyframe times, each carrying the first source keyframe's easing. */
function unionKfs(props: (Prop | null)[]): Kf[] {
  const tracks = props.flatMap((p) => (p?.animated && p.kfs ? [p.kfs] : []));
  const times = [...new Set(tracks.flatMap((k) => k.map((kf) => kf.t)))].sort(
    (a, b) => a - b,
  );
  return times.map((t) => {
    const src = tracks.map((tk) => tk.find((kf) => kf.t === t)).find(Boolean);
    return { t, i: src?.i, o: src?.o, h: src?.h };
  });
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
    const dec = decompose2x2([
      (1 + k * c * sn) * sx,
      -k * sn * sn * sx,
      k * c * c * sy,
      (1 - k * c * sn) * sy,
    ]);
    return { ...dec, rot: (r?.at(t)[0] || 0) + dec.rot };
  };
  const kfs = unionKfs([r, s, sk, sa]);
  if (!kfs.length) return { fixed: at(0) };
  return {
    channel: {
      priority: 4,
      kfs,
      sample: (t) => {
        const d = at(t);
        return { rot: d.rot, sx: d.sx, sy: d.sy, skx: d.skew };
      },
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
  // One anim per animated channel, so each keeps its own keyframe times and
  // per-segment easing (emitted as a comma-separated `animation:` list). Distinct
  // transform components (translate/rotate/scale/opacity) never share a timeline.
  anims?: AnimSpec[];
}

// ---------------------------------------------------------------------------
// Converter
// ---------------------------------------------------------------------------

const BLOCKED_MODIFIERS: Record<string, string> = {
  rp: "repeater (rp)",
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

export class Converter {
  warnings: string[] = [];
  blocked = new Set<string>();
  private ids = new Set<string>();
  private synthId = 1;
  private assets = new Map<string, any>();
  // Font descriptors keyed by fName (referenced by a text document's `f`).
  private fonts = new Map<string, any>();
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

  /** Frame -> seconds floored to the ms, so a rounded boundary never lands past its frame. */
  frameSec(frame: number): string {
    return num(Math.floor((frame * 1000) / this.fr) / 1000, 3);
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

  convert(lottie: any): string {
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

    // Lottie expressions (`x` on an animatable property) are not evaluated — warn
    // once per file so the drop isn't silent, then convert the static/keyframe
    // values as usual.
    const exprCount = countExpressions(lottie);
    if (exprCount)
      this.warnOnce(`expressions dropped (${exprCount} properties)`);

    const layers: any[] = Array.isArray(lottie.layers) ? lottie.layers : [];
    const topRules = this.buildLayerList(layers, "", this.ip, op);

    // Hoist any data URI used by more than one node into a shared :root var.
    const rootVars = this.dedupeImages();

    // Serialize the body (keyframes + rules), then hoist repeated path geometry
    // into shared :root vars — a d-string reused at N sites is N-1 duplicate
    // copies of a large token. Runs on the assembled text so static geometry and
    // keyframe morph targets dedupe together (same spirit as image dedup above).
    const keyframeBlocks: string[] = [];
    // Ghost rules share their ancestor's AnimSpecs; emit each @keyframes once.
    const seenAnims = new Set<AnimSpec>();
    const collectKf = (r: Rule) => {
      if (r.anims)
        for (const a of r.anims)
          if (!seenAnims.has(a)) {
            seenAnims.add(a);
            keyframeBlocks.push(serializeKeyframes(a));
          }
      r.children.forEach(collectKf);
    };
    topRules.forEach(collectKf);
    const bodyParts: string[] = [];
    if (keyframeBlocks.length) bodyParts.push(keyframeBlocks.join("\n\n"));
    for (const r of topRules) bodyParts.push(serializeRule(r, 0, true));
    const { body: pathBody, vars: pathVars } = dedupePaths(
      bodyParts.join("\n\n"),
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
    out.push(...rootVars);
    out.push(...pathVars);
    out.push(...easingVars);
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
    const seen = new Set<string>();
    for (const u of this.imageUses) {
      if ((count.get(u.assetId) || 0) < 2) continue;
      const varName = `--img-${u.assetId.replace(/[^\w-]/g, "-")}`;
      const i = u.decls.findIndex((d) => d.startsWith("content:"));
      if (i >= 0) u.decls[i] = `content: var(${varName})`;
      if (!seen.has(u.assetId)) {
        seen.add(u.assetId);
        vars.push(`  ${varName}: url('${u.uri}');`);
      }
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
      else this.blocked.add(`layer type ${l.ty}`);
    }

    // Layer effects (`ef`): Gaussian Blur (ty 29) and Drop Shadow (ty 25) map to
    // CSS `filter` (see effectFilterDecl, emitted per layer in buildLayerRule).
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
   * Animated effect params are baked to their first value with a warning.
   */
  private effectFilterDecl(l: any): string | null {
    if (!Array.isArray(l.ef)) return null;
    const name = l.nm || l.ind;
    const parts: string[] = [];
    for (const e of l.ef) {
      if (!e || e.en === 0) continue;
      if (e.ty === 29) {
        const sub =
          (e.ef || []).find((s: any) => s && s.nm === "Blurriness") ||
          (e.ef || [])[0];
        const p = sub && prop(sub.v);
        if (!p) continue;
        if (p.animated)
          this.warnOnce(
            `animated Gaussian Blur on '${name}' baked to its first value`,
          );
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
        const px = (p.at(0)[0] ?? 0) * 0.3;
        if (px > 0) parts.push(`blur(${num(px)}px)`);
      } else if (e.ty === 25) {
        const sub = e.ef || [];
        const cp = prop(sub[0]?.v),
          op = prop(sub[1]?.v),
          dir = prop(sub[2]?.v),
          dist = prop(sub[3]?.v),
          soft = prop(sub[4]?.v);
        if ([cp, op, dir, dist, soft].some((x) => x && x.animated))
          this.warnOnce(
            `animated Drop Shadow on '${name}' baked to its first value`,
          );
        const col = cp ? cp.at(0) : [0, 0, 0];
        const alpha = op ? (op.at(0)[0] ?? 255) / 255 : 1;
        const ang = (((dir ? (dir.at(0)[0] ?? 0) : 0) - 90) * Math.PI) / 180;
        const distance = dist ? (dist.at(0)[0] ?? 0) : 0;
        const blur = (soft ? (soft.at(0)[0] ?? 0) : 0) / 4;
        const color = `rgba(${Math.round((col[0] ?? 0) * 255)}, ${Math.round((col[1] ?? 0) * 255)}, ${Math.round((col[2] ?? 0) * 255)}, ${num(alpha, 3)})`;
        parts.push(
          `drop-shadow(${num(distance * Math.cos(ang))}px ${num(distance * Math.sin(ang))}px ${num(blur)}px ${color})`,
        );
      }
    }
    return parts.length ? `filter: ${parts.join(" ")}` : null;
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
    // A hidden layer paints nothing but still parents; a matte source keeps its content.
    if (l.hd === true && !ctx.consumedSrc.has(l.ind))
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
      const filterDecl = this.effectFilterDecl(l);
      if (filterDecl) rule.decls.push(filterDecl);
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
      // NOTE: precomps are inline-expanded per use site — every reference
      // re-runs buildLayerList over the asset, duplicating its whole subtree AND
      // its @keyframes. Fine for the common case (few, shallow precomps), but a
      // heavily-nested composition blows up (Free Interactive Fish Game: 55
      // assets referenced 174×, 638 authored layers → 7,522 inlined ≈ 11.8×, a
      // 680KB JSON → 6.7MB CSS). OPTIMIZATION OPPORTUNITY, deferred as an edge
      // case: emit each multi-use refId ONCE as an `@define <asset>` symbol
      // (parser/builder already support use:/@define + global-by-name keyframes)
      // and make each use site a `use:` reference. The subtlety is the per-
      // instance window clamp below (aip/aop): build the symbol in native,
      // unclamped frame space and let the group's own visible-from/until gate it
      // (the time-remap branch already does exactly this). Only dedupe refIds
      // used ≥2× so single-use precomps stay byte-identical. ~10× smaller.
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
      // A layer mask is the tighter clip and shares the single `clip-path` slot,
      // so prefer it — never emit both (the second would clobber the first).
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
      if (mask) this.applyMask(content, mask);
      else if (cw && ch)
        content.decls.push(
          `clip-path: path('M0 0 H${num(cw)} V${num(ch)} H0 Z')`,
        );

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
        timeDecls.length &&
        (group.channels.length || content.channels.length || childRules.length)
          ? {
              id: this.uniqueId(`${id}-time`),
              type: "group",
              decls: timeDecls,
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
      timed.children.push(...assetRules);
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
        group.children.push(inner, ...childRules);
      } else {
        group.children.push(...childRules);
      }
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
      img.decls.push(`content: url('${uri}')`, `x: 0`, `y: 0`);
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
      rect.decls = rect.decls.filter((d) => !d.startsWith("transform"));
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
      text.decls = text.decls.filter((d) => !d.startsWith("transform"));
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
      } else group.children.push(...shapeChildren);
    }
    group.children.push(...childRules);
    this.finalizeAnim(group);
    return record(group);
  }

  /**
   * Static text layer (ty 5). Maps the first text document in `t.d.k` to a
   * `type: text` node: string, font-size (s.s), fill (s.fc), justification
   * (s.j → text-anchor), and best-effort font family (s.f → fonts.list fFamily).
   * The text is drawn at the origin; the layer transform (with the anchor as
   * transform-origin) positions it, same as every other layer type.
   *
   * NOTE: static only — animated text documents, text animators (t.a), tracking
   * and line-height are not mapped (each surfaces a warning). Multi-line strings
   * keep the first line plus a warning; that covers the common single-line case
   * without guessing at baseline/leading conventions.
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
    const docs = l.t?.d?.k;
    const doc = Array.isArray(docs) ? docs[0] : undefined;
    const s = doc?.s;
    if (!s) throw new Error(`text layer '${l.nm ?? l.ind}' has no document`);
    if (Array.isArray(docs) && docs.length > 1)
      this.warnOnce("animated text document; only the first document was used");
    if (Array.isArray(l.t?.a) && l.t.a.length)
      this.warnOnce("text animators are not supported and were ignored");

    const rule: Rule = {
      id,
      type: "text",
      decls: [],
      channels: [],
      children: [],
    };

    let str = typeof s.t === "string" ? s.t : "";
    if (/[\r\n]/.test(str)) {
      this.warnOnce("multi-line text collapsed to its first line");
      str = str.split(/[\r\n]/)[0];
    }
    // All caps stays baked into content: the exporter reads content, not text-transform.
    if (s.ca === 1) str = str.toUpperCase();
    else if (s.ca === 2)
      this.warnOnce("text small caps (ca) is not supported and was ignored");
    if (Array.isArray(s.sz) || Array.isArray(s.ps))
      this.warnOnce("text box (sz/ps) is not supported; drawn as point text");
    rule.decls.push(`content: ${this.cssString(str)}`, `x: 0`, `y: 0`);

    if (typeof s.s === "number") rule.decls.push(`font-size: ${num(s.s)}px`);

    const anchor = { 0: "start", 1: "end", 2: "middle" }[s.j as number];
    if (anchor && anchor !== "start") rule.decls.push(`text-anchor: ${anchor}`);
    if (typeof s.j === "number" && s.j >= 3 && s.j <= 6)
      this.warnOnce(
        "justified text (j 3-6) is not supported; drawn left-aligned",
      );

    // Fill (s.fc) and/or stroke (s.sc/s.sw). A stroke-only doc must NOT get a
    // synthesized fill, or it would paint solid where Lottie draws only outline.
    if (Array.isArray(s.fc)) rule.decls.push(`fill: ${lottieColor(s.fc)}`);
    if (Array.isArray(s.sc)) rule.decls.push(`stroke: ${lottieColor(s.sc)}`);
    if (typeof s.sw === "number" && s.sw > 0)
      rule.decls.push(`stroke-width: ${num(s.sw)}px`);

    const font = typeof s.f === "string" ? this.fonts.get(s.f) : undefined;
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

    if (s.tr) this.warnOnce("text tracking is not supported and was ignored");
    if (typeof s.lh === "number")
      this.warnOnce("text line-height is not supported and was ignored");

    return rule;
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
      !this.isConvertible(l) || l.ty === 3 || !!l.td || l.hd === true;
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
      for (const c of [...cs]) {
        const sub = subtree(c);
        const paints = sub.some((x) => !neutral(layers[idx.get(x)!]));
        const bad = sub.some((x) => {
          const i = idx.get(x)!;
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
   * tangents map onto per-segment easing. Null for absent/static/degenerate tm,
   * which then falls back to plain st/sr time scoping.
   */
  private timeRemapDecl(l: any): string | null {
    const tm = l.tm;
    if (!tm || !Array.isArray(tm.k) || typeof tm.k[0] !== "object") return null;
    const kfs = normalizeKfs(tm.k);
    if (kfs.length < 2) return null;
    const stops: string[] = [];
    for (let i = 0; i < kfs.length; i++) {
      const kf = kfs[i];
      const out = first(kf.s);
      if (out === undefined || isNaN(out)) continue;
      let stop = `${num((kf.t - this.origin) / this.fr, 3)}s ${num(out, 3)}s`;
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
    if (!cheap) {
      for (const m of active) this.warnExpansion(l, m);
      return { stack: active };
    }
    const samplers: ((t: number) => string)[] = [];
    const animKfs: Kf[] = [];
    for (const m of masks) {
      if (m.mode === "n") continue; // 'none': contributes nothing, blocks nothing
      const pt = m.pt;
      this.warnExpansion(l, m);
      if (isAnimatedShape(pt)) {
        const kfs = pathKfs({ ks: pt });
        animKfs.push(...kfs);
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

    if (animKfs.length === 0) {
      const base = unionAt(0);
      return base ? { base: `clip-path: ${base}`, channel: null } : null;
    }
    // Union of every animated mask's keyframe times drives the emitted @keyframes
    // (finalizeAnim dedupes); per-segment easing is read from the first mask with
    // a keyframe at that time (a single animated mask per layer is the norm).
    const t0 = Math.min(...animKfs.map((k) => k.t));
    const base = unionAt(t0);
    if (!base) return null;
    return {
      base: `clip-path: ${base}`,
      channel: {
        priority: 1,
        kfs: animKfs,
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
    if (x && Math.abs(x.at(0)[0] ?? 0) > 1e-6)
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

    if (a && a.animated)
      this.warnOnce(`animated anchor on '${rule.id}' baked to its first value`);
    const av = a ? a.at(0) : [0, 0, 0];
    const ax = av[0] || 0,
      ay = av[1] || 0;

    const hasSkew = this.nonZeroStatic(ks.sk) || (ks.sk && ks.sk.a === 1);
    if (hasSkew && is3d) this.warnOnce(`skew on 3D layer '${rule.id}' skipped`);
    const skewed =
      hasSkew && !is3d ? lottieSkew(r, s, prop(ks.sk)!, prop(ks.sa)) : null;

    if (ax !== 0 || ay !== 0)
      rule.decls.push(`transform-origin: ${num(ax)}px ${num(ay)}px`);

    // Split position whose axes carry their own keyframe times/easing: emit
    // translateX and translateY as independent channels so each axis follows its
    // true curve. Lottie stores separate bezier tangents per axis; the combined
    // translate() can only carry one, so one axis's easing would bleed onto the
    // other (visible as an off-time bounce). Only when the axes actually diverge.
    const px = ks.p?.s === true ? prop(ks.p.x) : null,
      py = ks.p?.s === true ? prop(ks.p.y) : null;
    const diverge = !!(px?.animated && py?.animated && axesDiverge(px, py));

    // Position: motion path when it carries spatial tangents or the layer auto-orients.
    let positionHandled = false;
    const spatial = !!p?.kfs && hasSpatialTangents(p.kfs);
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
    const dp = skewed ? 4 : 2;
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
            ? `scale(${num(sx, dp)})`
            : `scale(${num(sx, dp)}, ${num(sy, dp)})`,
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
    if (scaleKfs) {
      rule.channels.push({
        priority: 4,
        kfs: scaleKfs,
        sample: (t) => {
          const [sx, sy] = scaleAt(t);
          return { sx, sy };
        },
      });
    }
    if (o && o.animated && o.kfs) {
      rule.channels.push({
        priority: 2,
        kfs: o.kfs,
        sample: (t) => ({ opacity: (o.at(t)[0] ?? 100) / 100 }),
      });
    }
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
    const kfs3d = unionKfs([rx, ry, or]);
    const times = [0, ...kfs3d.map((k) => k.t)];
    const noZRot = !r || (!r.animated && near(r.at(0)[0] || 0, 0));

    const m0 = projAt(0);
    if (!kfs3d.length && isDiag(m0) && near(m0[0], 1) && near(m0[3], 1))
      return null;
    if (ks.a && (prop(ks.a)!.at(0)[2] || 0) !== 0)
      this.warnOnce(`3D anchor z on '${rule.id}' ignored`);

    // Axis-aligned projection with no Z rotation: pure extra scale, animatable.
    // NOTE: between keyframes scale lerps rather than following cos(angle).
    if (noZRot && times.every((t) => isDiag(projAt(t)))) {
      const kfs = unionKfs([s, rx, ry, or]);
      return {
        scaleAt: (t) => {
          const [sx, sy] = scaleAt(t),
            m = projAt(t);
          return [sx * m[0], sy * m[3]];
        },
        scaleKfs: kfs.length ? kfs : null,
      };
    }
    if (kfs3d.length)
      this.warnOnce(
        "3D layer rotation X/Y animation not supported; using first value",
      );
    // Static rotation + scale: exact rotate/scale/skewX decomposition.
    if (!r?.animated && !s?.animated) {
      const rz = ((r?.at(0)[0] || 0) * Math.PI) / 180;
      const [sx, sy] = scaleAt(0),
        c = Math.cos(rz),
        sn = Math.sin(rz);
      const [a, b, cc, d] = m0;
      // m0 · Rz · diag(sx, sy)
      const m = [
        (a * c + cc * sn) * sx,
        (b * c + d * sn) * sx,
        (-a * sn + cc * c) * sy,
        (-b * sn + d * c) * sy,
      ];
      const dec = decompose2x2(m);
      return {
        rot: dec.rot,
        skew: Math.abs(dec.skew) < 1e-6 ? 0 : dec.skew,
        scaleAt: () => [dec.sx, dec.sy],
        scaleKfs: null,
      };
    }
    // NOTE: animated Z rotation/scale under a non-axis-aligned projection would
    // need per-frame decomposition; approximate with the projected axis lengths.
    this.warnOnce(
      `3D rotation on '${rule.id}' approximated as scale (animated rotation/scale)`,
    );
    const ax = Math.hypot(m0[0], m0[1]),
      ay = Math.hypot(m0[2], m0[3]);
    return {
      scaleAt: (t) => {
        const [sx, sy] = scaleAt(t);
        return [sx * ax, sy * ay];
      },
      scaleKfs: s?.animated ? s.kfs : null,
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
  private fillStyle(it: any, idx: number): FillStyle | null {
    const c = prop(it.c);
    const o = prop(it.o);
    const rule = it.r === 1 || it.r === 2 ? it.r : null;
    // Color and/or opacity animate: sample the color on the union of both grids, opacity in alpha.
    if ((c && c.animated && c.kfs) || (o && o.animated && o.kfs)) {
      const built = colorOpacityChannel(c, o, "fill");
      return {
        idx,
        color: built.base,
        ch: { kfs: built.kfs, sample: built.ch },
        rule,
      };
    }
    if (!c) return null;
    const op = o ? (o.at(0)[0] ?? 100) / 100 : 1;
    return { idx, color: lottieColor(c.at(0), op), ch: null, rule };
  }

  /** A `gf` item as a fill paint; animated stops/geometry/opacity drive one gradient channel. */
  private gradientFillStyle(it: any, idx: number): FillStyle | null {
    const o = prop(it.o);
    const opAt = (t: number) => (o ? (o.at(t)[0] ?? 100) / 100 : 1);
    const stops: Prop | null =
      it.g?.k?.a === 1
        ? { animated: true, kfs: it.g.k.k as Kf[], at: () => [] }
        : null;
    const kfs = unionKfs([
      stops,
      prop(it.s),
      prop(it.e),
      prop(it.h),
      prop(it.a),
      o,
    ]);
    const color = this.buildGradient(it, opAt(kfs.length ? kfs[0].t : 0));
    if (!color) return null;
    return {
      idx,
      color,
      ch: kfs.length
        ? {
            kfs,
            sample: (t) => ({
              fill: this.gradientCssAt(it, t, opAt(t)) ?? color,
            }),
          }
        : null,
      rule: it.r === 1 || it.r === 2 ? it.r : null,
    };
  }

  /** A `st`/`gs` item as a stroke paint; caps/joins default to round (Lottie's 2). */
  private strokeStyle(it: any, idx: number): StrokeStyle | null {
    let color: string | null = null;
    let ch: Track | null = null;
    if (it.ty === "gs") {
      // Gradient stroke: `stroke: <gradient>`; static opacity folds into stop alpha.
      const gso = prop(it.o);
      color = this.buildGradient(it, gso ? (gso.at(0)[0] ?? 100) / 100 : 1);
      if (it.g && it.g.k && it.g.k.a === 1)
        this.warnOnce("animated gradient stroke stops baked to first value");
      if (gso && gso.animated)
        this.warnOnce("animated gradient stroke opacity baked to first value");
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
    // Dash pattern: `d` is a list of { n: 'd'|'g'|'o', v }; animated dashes bake to t0.
    let dashArray: number[] | null = null;
    let dashOffset = 0;
    if (Array.isArray(it.d)) {
      const dashes: number[] = [];
      for (const el of it.d) {
        const v = prop(el.v);
        const val = v ? (v.at(0)[0] ?? 0) : 0;
        if (el.n === "o") dashOffset = val;
        else dashes.push(val);
        if (v && v.animated)
          this.warnOnce("animated stroke dash baked to first value");
      }
      if (dashes.length) dashArray = dashes;
    }
    return {
      idx,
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
    items = items.filter((it) => !(it && it.hd === true));

    const fills: FillStyle[] = [];
    let strokes: StrokeStyle[] = [];
    let trim: TrimInfo | null = null;
    items.forEach((it, idx) => {
      switch (it.ty) {
        case "fl":
        case "gf": {
          const f =
            it.ty === "fl"
              ? this.fillStyle(it, idx)
              : this.gradientFillStyle(it, idx);
          if (f) fills.push(f);
          break;
        }
        case "st":
        case "gs": {
          const st = this.strokeStyle(it, idx);
          if (st) strokes.push(st);
          break;
        }
        case "tm": {
          let s = prop(it.s),
            e = prop(it.e);
          const o = prop(it.o);
          // Lottie's `s`/`e` are unordered — lottie-web swaps them so start<=end
          // before drawing (a window from 61% to 23% is the segment 23..61). The
          // player treats trim-start>=trim-end as an empty (invisible) stroke, so
          // when this trim runs "backwards" (start above end) swap the roles: each
          // prop keeps its own keyframes/easing, they just change which is start.
          const sVal0 = s ? (s.at(0)[0] ?? 0) : 0;
          const eVal0 = e ? (e.at(0)[0] ?? 100) : 100;
          if (sVal0 > eVal0) {
            const tmp = s;
            s = e;
            e = tmp;
          }
          trim = {
            start: s ? (s.at(0)[0] ?? 0) : 0,
            end: e ? (e.at(0)[0] ?? 100) : 100,
            offset: o ? (o.at(0)[0] ?? 0) / 360 : 0,
            startCh:
              s && s.animated && s.kfs
                ? {
                    kfs: s.kfs,
                    sample: (t: number) => ({ trimStart: s!.at(t)[0] ?? 0 }),
                  }
                : null,
            endCh:
              e && e.animated && e.kfs
                ? {
                    kfs: e.kfs,
                    sample: (t: number) => ({ trimEnd: e!.at(t)[0] ?? 100 }),
                  }
                : null,
            offsetCh:
              o && o.animated && o.kfs
                ? {
                    kfs: o.kfs,
                    sample: (t: number) => ({
                      trimOffset: (o.at(t)[0] ?? 0) / 360,
                    }),
                  }
                : null,

            sequential: it.m === 2,
            uses: 0,
          };
          break;
        }
        case "mm":
          break; // merge-paths: resolved in the drawable pass below.
        default:
          if (it.ty in BLOCKED_MODIFIERS)
            this.blocked.add(BLOCKED_MODIFIERS[it.ty]);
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
      if (s.dashOffset)
        rule.decls.push(`stroke-dashoffset: ${num(s.dashOffset)}px`);
    };

    // A single group-level stroke reaching into nested groups strokes their shapes
    // as ONE outline below every fill, so only the silhouette shows. When the
    // covered paths share this scope's space, hoist it into one stroke-only node
    // behind the fills (per-shape strokes on top would seam every boundary).
    let hoistStroke: Rule | null = null;
    if (
      strokes.length === 1 &&
      strokes[0].width != null &&
      items.some((it) => it.ty === "gr")
    ) {
      const st = strokes[0];
      const covered = collectStrokeableDraws(items, st.idx);
      if (covered && covered.length > 1) {
        const node = this.buildMergedPath(
          covered,
          this.uniqueId(prefix + "-stroke"),
          fills[0]?.rule ?? null,
        );
        if (node) {
          node.decls.push("fill: none");
          strokeDecls(node, st, false);
          if (st.ch) node.channels.push({ priority: 1, ...st.ch });
          if (st.widthCh) node.channels.push({ priority: 1, ...st.widthCh });
          this.finalizeAnim(node);
          hoistStroke = node;
          strokes = [];
        }
      }
    }

    // A trim applies to preceding shapes, possibly inside a sibling group: inherit it down.
    const effectiveTrim = trim ?? inherited.trim;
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
      copy: boolean,
    ) => {
      rule.decls.push(fill ? `fill: ${fill.color}` : `fill: none`);
      if (stroke) {
        // An outer stroke sits below this scope's fills; a local fill listed first paints over its stroke.
        const local = strokes.includes(stroke);
        const fillOver =
          !local || (!!fill && fills.includes(fill) && fill.idx < stroke.idx);
        strokeDecls(rule, stroke, fillOver);
      }
      if (fill?.rule === 2) rule.decls.push(`fill-rule: evenodd`);
      if (effectiveTrim) {
        if (!effectiveTrim.startCh)
          rule.decls.push(`trim-start: ${num(effectiveTrim.start)}%`);
        if (!effectiveTrim.endCh)
          rule.decls.push(`trim-end: ${num(effectiveTrim.end)}%`);
        if (effectiveTrim.offset && !effectiveTrim.offsetCh)
          rule.decls.push(
            `trim-offset: ${num(effectiveTrim.offset * 100, 3)}%`,
          );
        if (effectiveTrim.sequential) {
          rule.decls.push("trim-mode: sequential");
          if (!copy && ++effectiveTrim.uses === 2)
            this.warnOnce(
              "trim individually (m:2) across separate shapes trims each shape on its own",
            );
        }
        for (const tc of [
          effectiveTrim.startCh,
          effectiveTrim.endCh,
          effectiveTrim.offsetCh,
        ])
          if (tc) rule.channels.push({ priority: 1, ...tc });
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
      if (it.ty === "gr") {
        const gid = this.uniqueId(
          prefix + "-" + (it.nm ? it.nm : `g${dcount++}`),
        );
        const grp: Rule = {
          id: gid,
          type: "group",
          decls: [],
          channels: [],
          children: [],
        };
        const tr = (it.it || []).find((x: any) => x.ty === "tr");
        if (tr) this.applyTransform(trToKs(tr), grp, 0);
        const style: InheritedStyle = {
          fill: after(fills, idx) ?? outerFill,
          stroke: hoistStroke
            ? null
            : (after(strokes, idx) ?? inherited.stroke),
          trim: effectiveTrim,
        };
        grp.children.push(...this.processItems(it.it || [], gid, style));
        this.finalizeAnim(grp);
        placed.push({ pos: idx, rule: grp });
        const under = effectiveTrim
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
      shapes: any[];
    }[] = [];
    for (const s of styles) {
      const shapes = draws.filter((d) => d.idx < s.idx).map((d) => d.it);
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
    const trailing = draws.filter((d) => d.idx > lastStyle).map((d) => d.it);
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
      if (!n.shapes.length) continue;
      let node: Rule | null;
      if (n.shapes.length === 1) {
        const it = n.shapes[0];
        // A trim keys off the outline's start point, so el/rc keep Lottie's as a path.
        const asPath =
          effectiveTrim &&
          n.stroke &&
          (it.ty === "el" || it.ty === "rc" || (it.ty === "sr" && it.d === 3));
        node = asPath
          ? this.buildMergedPath(
              [it],
              this.uniqueId(nameOf(it)),
              n.fill?.rule ?? null,
            )
          : this.buildDrawable(it, nameOf(it));
      } else
        node = this.buildMergedPath(
          n.shapes,
          this.uniqueId(prefix + "-shapes"),
          n.fill?.rule ?? null,
        );
      if (!node) continue;
      applyStyle(node, n.fill, n.stroke, emitted++ > 0);
      this.finalizeAnim(node);
      placed.push({ pos: n.pos, rule: node });
    }
    // A hoisted group stroke paints beneath every fill.
    if (hoistStroke) placed.push({ pos: items.length, rule: hoistStroke });
    // Lottie paints shape items top-first; Popkorn paints first-behind -> reverse.
    return placed
      .sort((a, b) => a.pos - b.pos)
      .map((p) => p.rule)
      .reverse();
  }

  /** A local fill below a self-filled nested group, painted under its shapes at the fill's depth. */
  // NOTE: overlap with the fill's own node paints twice (one compound path in Lottie).
  private outerFillUnder(
    g: any,
    gid: string,
    fill: FillStyle | null,
    tr: any,
  ): { pos: number; rule: Rule } | null {
    const its: any[] = (g.it || []).filter((x: any) => x && x.hd !== true);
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
      const p = prop(it.p),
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
        const pk = p && p.animated ? p.kfs! : [];
        const sk = s && s.animated ? s.kfs! : [];
        rule.channels.push({
          priority: 5,
          kfs: pk.length ? pk : sk,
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
      const p = prop(it.p),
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
        if (hasSpatialTangents(p.kfs))
          this.warnOnce("spatial tangents on a shape position ignored");
        rule.channels.push({
          priority: 5,
          kfs: p.kfs,
          sample: (t) => {
            const v = p.at(t);
            return { cx: v[0], cy: v[1] };
          },
        });
      }
      if (s && s.animated && s.kfs) {
        rule.channels.push({
          priority: 4,
          kfs: s.kfs,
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
      const p = prop(it.p),
        pt = prop(it.pt),
        or = prop(it.or),
        ir = prop(it.ir),
        rot = prop(it.r),
        os = prop(it.os),
        is = prop(it.is);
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
          kfs: p.kfs,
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
      // Sample the combined `d` on the UNION of every animated input's keyframe
      // grid, so the merged geometry matches each contributing shape at every one
      // of its keyframes and the interpolation between them stays in tolerance.
      // (Driving the morph off only the longest track let the other inputs drift
      // between its keyframes — a union stroke would then poke past the fills it
      // wraps, the cat-tail spikes.) Easing at each union time follows whichever
      // track owns a native keyframe there; this mirrors splitProp's x/y merge.
      const tracks = animated.map(drawableKfs).filter((k) => k.length > 0);
      const times = [
        ...new Set(tracks.flatMap((k) => k.map((kf) => kf.t))),
      ].sort((a, b) => a - b);
      const kfs: Kf[] = times.map((t) => {
        const src = tracks
          .map((tk) => tk.find((kf) => kf.t === t))
          .find(Boolean);
        return { t, i: src?.i, o: src?.o, h: src?.h };
      });
      rule.decls.push(`d: '${dAt(times[0])}'`);
      rule.channels.push({ priority: 6, kfs, sample: (t) => ({ d: dAt(t) }) });
    }
    // Nonzero winding is what makes the concatenated subpaths read as a union.
    if (fillRule !== 2) rule.decls.push("fill-rule: nonzero");
    return rule;
  }

  private buildGradient(it: any, opacity = 1): string | null {
    const g = it.g;
    if (!g || !g.k) return null;
    // Animated stops: emit a fill channel of full gradient() strings per keyframe
    // (Popkorn interpolates them; see registry 'gradient'). Static: bake at t0.
    return this.gradientCssAt(it, g.k.a === 1 ? g.k.k[0].t : 0, opacity);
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
      return `${lottieColor([...rgb, a], opacity)} ${num(p * 100)}%`;
    });
  }

  /** Build the CSS gradient string for `it` at frame `t` (samples animated stops/geometry). */
  private gradientCssAt(it: any, t: number, opacity = 1): string | null {
    const g = it.g;
    if (!g || !g.k) return null;
    const flat: number[] = g.k.a === 1 ? sampleAt(g.k.k, t) : g.k.k;
    const count = g.p || Math.floor(flat.length / 4);
    const stops = this.gradientStops(flat, count, opacity);
    // Exact geometry in the shape's local space (same coords as the path `d`), so
    // the player draws point-to-point / circle-at rather than approximating off
    // the bbox. s = center/start, e = radius endpoint / linear end.
    const s = prop(it.s)?.at(t) ?? [0, 0];
    const e = prop(it.e)?.at(t) ?? [1, 0];
    if (it.t === 2) {
      const r = Math.hypot(e[0] - s[0], e[1] - s[1]);
      let geom = `circle ${num(r)}px at ${num(s[0])}px ${num(s[1])}px`;
      // Highlight: h (% of radius) along angle a offsets the focal (inner) circle
      // — the createRadialGradient(fx,fy,0, cx,cy,r) start point (lottie-web).
      const h = prop(it.h)?.at(t)[0] ?? 0;
      const ha = prop(it.a)?.at(t)[0] ?? 0;
      if (r > 1e-6 && Math.abs(h) > 1e-6) {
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

      const t0 = times[0],
        tN = times[times.length - 1],
        span = tN - t0;
      const blocks: AnimSpec["blocks"] = [];
      for (let i = 0; i < times.length; i++) {
        const t = times[i];
        const block: AnimSpec["blocks"][number] = {
          offset: (span > 0 ? (t - t0) / span : 0) * 100,
          decls: declsFromSample(ch.sample(t)),
        };
        if (i < times.length - 1) {
          const easing = this.segmentEasing(ch, t);
          if (easing) block.easing = easing;
        }
        blocks.push(block);
      }
      let durationSec = span / this.fr,
        delaySec = (t0 - this.origin) / this.fr;
      if (t0 < lo) {
        // Emitted times are ms-rounded; anchor the end so a negative delay keeps it exact.
        const ms = (v: number) => Math.round(v * 1000) / 1000;
        const endSec = ms((tN - this.origin) / this.fr);
        delaySec = ms(delaySec);
        durationSec = endSec - delaySec;
      }
      anims.push({
        name: this.uniqueId(rule.id + "-k"),
        blocks,
        durationSec,
        delaySec,
        defaultEasing: modalEasing(blocks),
      });
    }

    rule.channels = [];
    if (anims.length) rule.anims = anims;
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
    return `cubic-bezier(${num(ox, 3)}, ${num(oy, 3)}, ${num(ix, 3)}, ${num(iy, 3)})`;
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
  const dp = s.skx !== undefined ? 4 : 2;
  if (s.rot !== undefined) tf.push(`rotate(${num(s.rot, dp)}deg)`);
  if (s.sx !== undefined || s.sy !== undefined)
    tf.push(`scale(${num(s.sx ?? 1, dp)}, ${num(s.sy ?? 1, dp)})`);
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

/** Shape at frame t: hold the departing keyframe (Popkorn morphs between them). */
function shapeAt(kfs: Kf[], t: number): any {
  let kf = kfs[0];
  for (const k of kfs) {
    if (k.t <= t) kf = k;
    else break;
  }
  return shapeKf(kf);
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

/** Rounded rect: center `p`, size `s`, corner radius `r`. Always 4 cubic corners. */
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
    `M ${num(x0 + rr)} ${num(y0)}`,
    `L ${num(x1 - rr)} ${num(y0)}`,
    `C ${num(x1 - c)} ${num(y0)} ${num(x1)} ${num(y0 + c)} ${num(x1)} ${num(y0 + rr)}`,
    `L ${num(x1)} ${num(y1 - rr)}`,
    `C ${num(x1)} ${num(y1 - c)} ${num(x1 - c)} ${num(y1)} ${num(x1 - rr)} ${num(y1)}`,
    `L ${num(x0 + rr)} ${num(y1)}`,
    `C ${num(x0 + c)} ${num(y1)} ${num(x0)} ${num(y1 - c)} ${num(x0)} ${num(y1 - rr)}`,
    `L ${num(x0)} ${num(y0 + rr)}`,
    `C ${num(x0)} ${num(y0 + c)} ${num(x0 + c)} ${num(y0)} ${num(x0 + rr)} ${num(y0)}`,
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

/** Reuse the player's polystar math, then serialize, to `d` for a sr at frame t. */
function polystarToD(it: any, t: number): string {
  const p = prop(it.p),
    pt = prop(it.pt),
    or = prop(it.or),
    ir = prop(it.ir),
    rot = prop(it.r),
    os = prop(it.os),
    is = prop(it.is);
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

/** A drawable (sh/rc/el/sr) as an absolute-coordinate `d` subpath at frame t. */
function drawableToDAt(it: any, t: number): string {
  if (it.ty === "sh") {
    if (isAnimatedShape(it.ks)) return shapeToPath(shapeAt(pathKfs(it), t));
    return it.ks ? shapeToPath(it.ks.k) : "";
  }
  if (it.ty === "rc") {
    const p = prop(it.p),
      s = prop(it.s),
      rnd = prop(it.r);
    const d = rectToD(p!.at(t), s!.at(t), rnd ? rnd.at(t)[0] || 0 : 0);
    return it.d === 3 ? reverseD(d) : d;
  }
  if (it.ty === "el") {
    const p = prop(it.p),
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

/** True if a drawable's geometry animates (so a merge must sample per keyframe). */
function drawableAnimated(it: any): boolean {
  if (it.ty === "sh") return isAnimatedShape(it.ks);
  for (const key of ["p", "s", "r", "pt", "or", "ir", "os", "is"]) {
    const v = prop(it[key]);
    if (v && v.animated) return true;
  }
  return false;
}

/** The keyframe track driving a drawable's geometry (for the union grid + easing). */
function drawableKfs(it: any): Kf[] {
  if (it.ty === "sh") return isAnimatedShape(it.ks) ? pathKfs(it) : [];
  for (const key of ["p", "s", "r", "pt", "or", "ir", "os", "is"]) {
    const v = prop(it[key]);
    if (v && v.animated && v.kfs) return v.kfs;
  }
  return [];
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
      if (!it || it.hd === true) continue;
      if (it.ty === "gr") {
        const tr = (it.it || []).find((x: any) => x.ty === "tr");
        if (!isIdentityTr(tr)) {
          ok = false;
          return;
        }
        walk(it.it || []);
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
  const s = style.toLowerCase().replace(/[\s_-]/g, "");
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
/** A keyframe's departing cubic-bezier [x1, y1, x2, y2], or null for holds/missing tangents. */
function kfBezier(kf: Kf): number[] | null {
  if (kf.h === 1 || !kf.o || !kf.i) return null;
  const bz = [first(kf.o.x), first(kf.o.y), first(kf.i.x), first(kf.i.y)];
  return bz.some((v) => v === undefined || isNaN(v)) ? null : bz;
}

function modalEasing(blocks: AnimSpec["blocks"]): string {
  const votes = new Map<string, number>();
  for (let i = 0; i < blocks.length - 1; i++) {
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

function serializeKeyframes(anim: AnimSpec): string {
  const lines: string[] = [`@keyframes ${anim.name} {`];
  const last = anim.blocks.length - 1;
  for (let i = 0; i < anim.blocks.length; i++) {
    const b = anim.blocks[i];
    const inner = b.decls.map((d) => `${d};`);
    // Emit easing only when it differs from the shorthand default. The last
    // keyframe has no outgoing segment, so its easing never renders — drop it.
    if (i < last && (b.easing ?? "linear") !== anim.defaultEasing) {
      inner.push(`animation-timing-function: ${b.easing ?? "linear"};`);
    }
    lines.push(`  ${num(b.offset)}% { ${inner.join(" ")} }`);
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
export function convertLottie(lottie: any): {
  css: string;
  warnings: string[];
  blocked: string[];
} {
  const c = new Converter();
  const css = c.convert(lottie);
  return { css, warnings: c.warnings, blocked: [...c.blocked] };
}
