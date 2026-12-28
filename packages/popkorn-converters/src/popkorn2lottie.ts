// Popkorn -> Lottie by sampling the live runtime per frame (no CSS re-mapping). Browser-safe.
import { parse, type Value, type VariableDefinition } from "@popkorn/parser";
import {
  AnimationScheduler,
  anchorX,
  applyCommandsToPath,
  applyTextTransform,
  buildSceneGraph,
  Canvas2DRenderer,
  computeLocalMatrix,
  computePathBounds,
  computeSceneDuration,
  computeWorldMatrix,
  effectiveFilterOps,
  type GradientData,
  gradientRamp,
  isGeometricShadow,
  isIdentityOp,
  type MaskMode,
  type Matrix3x3,
  matrixScale,
  newCanvas,
  type ParticleField,
  type PathCommand,
  type PathSink,
  parseColor,
  polystarToCommands,
  type Renderer,
  RenderLoop,
  type ResolvedClip,
  readsInput,
  resolveClip,
  resolveGradient,
  resolveTransformOrigin,
  roundedRectPath,
  type SceneNode,
  type ShapeData,
} from "@popkorn/player";
import { canOutlineText, mapPoints, outlineLine } from "./text-outline.js";

export type LottieJson = Record<string, unknown>;

type Vec = number[];
type Item = Record<string, unknown>;

interface Contour {
  c: boolean;
  v: Vec[];
  i: Vec[];
  o: Vec[];
}

interface Snap {
  m: Matrix3x3;
  world: Matrix3x3;
  clip: Contour[] | null; // scene-space clip-path outline
  anchor: Vec;
  alpha: number;
  opacity: number; // node opacity, ignoring hidden/display
  fill: string | null;
  stroke: string | null;
  fillG: GradientData | null;
  strokeG: GradientData | null;
  strokeWidth: number;
  trim: Vec; // [start, end, offset] fractions
  dashOffset: number;
  shape: ShapeData;
  box?: ReturnType<typeof paintBox>; // gradient box, when it isn't the shape's own
  fx: Fx | null; // null when the filter has no AE effect equivalent
  grains?: Float32Array | null; // x, y, size, opacity, fill position of each; null when the field is not drawn
}

/** Scene-space filter: Gaussian std-dev, then an optional shadow [r, g, b, a, dx, dy, blur]. */
interface Fx {
  blur: number;
  shadow: Vec | null;
}

interface Rec {
  node: SceneNode;
  snaps: Snap[];
  mids: Snap[]; // half a frame before each frame; mids[0] is snaps[0]
  order: SceneNode[]; // exported children in frame-0 paint order
  blend: SceneNode["mixBlendMode"]; // frame-0 mode
  blurred?: boolean; // its layer carries a Gaussian Blur effect
  shadowed?: boolean; // its layer carries a Drop Shadow effect
}

const BLEND: Record<SceneNode["mixBlendMode"], number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  darken: 4,
  lighten: 5,
  "color-dodge": 6,
  "color-burn": 7,
  "hard-light": 8,
  "soft-light": 9,
  difference: 10,
  exclusion: 11,
  hue: 12,
  saturation: 13,
  color: 14,
  luminosity: 15,
  // NOTE: thorvg reads 16 as Add; lottie-web has no 16 and draws it normal.
  "plus-lighter": 16,
};

/** A run of paint under one chain of clipping/masked ancestors; becomes one layer. Items topmost first. */
interface Segment {
  ctx: SceneNode[];
  items: Item[];
  comp?: Segment[]; // content composited together before ctx applies
}

const TRACK_MATTE: Record<MaskMode, number> = {
  alpha: 1,
  "alpha-invert": 2,
  luminance: 3,
  "luminance-invert": 4,
};

const maskItem = (
  mode: string,
  inv: boolean,
  pt: Item,
  o: Item,
  nm: string,
) => ({
  inv,
  mode,
  pt,
  o,
  x: { a: 0, k: 0 },
  nm,
});

/** A static closed rect path covering the canvas. */
const fullRect = (w: number, h: number): Item => ({
  a: 0,
  k: {
    c: true,
    v: [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ],
    i: [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ],
    o: [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ],
  },
});

const layer = (nm: string, shapes: Item[], op: number, extra: Item = {}) => ({
  ddd: 0,
  ind: 0,
  ty: 4,
  nm,
  sr: 1,
  ks: {
    o: { a: 0, k: 100 },
    r: { a: 0, k: 0 },
    p: { a: 0, k: [0, 0, 0] },
    a: { a: 0, k: [0, 0, 0] },
    s: { a: 0, k: [100, 100, 100] },
  },
  ao: 0,
  bm: 0,
  ...extra,
  shapes,
  ip: 0,
  op,
  st: 0,
});

/** Runs split under one blend, matte or effect go in a precomp, so it applies to them once, as a whole. */
function nest(segs: Segment[], recs: Map<SceneNode, Rec>, from = 0): Segment[] {
  const out: Segment[] = [];
  for (let i = 0, j = 0; i < segs.length; i = j) {
    const { ctx } = segs[i];
    j = i + 1;
    while (j < segs.length && ctx[from] && segs[j].ctx[from] === ctx[from]) j++;
    const run = segs.slice(i, j);
    if (run.length === 1) {
      out.push(run[0]);
      continue;
    }
    let to = from + 1;
    while (ctx[to] && run.every((s) => s.ctx[to] === ctx[to])) to++;
    const whole = ctx.slice(from, to).some((n) => {
      const rec = recs.get(n)!;
      return n.mask || rec.blurred || rec.shadowed || rec.blend !== "normal";
    });
    if (whole) {
      const inner = run.map((s) => ({ ...s, ctx: s.ctx.slice(to) }));
      out.push({ ctx: ctx.slice(0, to), items: [], comp: nest(inner, recs) });
    } else out.push(...nest(run, recs, to));
  }
  return out;
}

/** AE effects for a node's filter and box-shadow: leading blurs, then at most one drop shadow; null otherwise. */
function effectsOf(n: SceneNode, scale: number): Fx | null {
  if (
    n.boxShadow?.some((s) => isGeometricShadow(n, s) && !isIdentityOp(s, scale))
  )
    return null;
  const ops = effectiveFilterOps(n) ?? [];
  // A lone transparent shadow stays, so one fading in keeps its offset and blur.
  const lone = ops.filter((o) => o.type === "drop-shadow").length === 1;
  const list = ops.filter(
    (o) =>
      o.type === "blur" ||
      (lone && o.type === "drop-shadow") ||
      !isIdentityOp(o, scale),
  );
  const at = list.findIndex((o) => o.type !== "blur");
  const rest = at < 0 ? [] : list.slice(at);
  const sh = rest[0];
  if (rest.length > 1 || (sh && sh.type !== "drop-shadow")) return null;
  let shadow: Vec | null = null;
  if (sh?.type === "drop-shadow") {
    const c = parseColor(sh.color);
    shadow = [
      c.r / 255,
      c.g / 255,
      c.b / 255,
      c.a,
      sh.dx * scale,
      sh.dy * scale,
      sh.blur * scale,
    ];
  }
  // Stacked Gaussians add in quadrature, as the player merges them.
  const blur = Math.hypot(
    ...list.map((o) => (o.type === "blur" ? o.radius * scale : 0)),
  );
  return { blur, shadow };
}

/** A channel's per-frame and mid-frame samples. */
type Chan = [Vec[], Vec[]];
const chan = (rec: Rec, fn: (s: Snap) => Vec): Chan => [
  rec.snaps.map(fn),
  rec.mids.map(fn),
];

/** AE Gaussian Blur; lottie-web (SVG) and thorvg both read sigma = Blurriness × 0.3. */
const gaussianBlur = (rec: Rec, ix: number): Item => ({
  ty: 29,
  nm: "Gaussian Blur",
  np: 5,
  mn: "ADBE Gaussian Blur 2",
  ix,
  en: 1,
  ef: [
    {
      ty: 0,
      nm: "Blurriness",
      mn: "ADBE Gaussian Blur 2-0001",
      ix: 1,
      v: prop(
        chan(rec, (s) => [(s.fx?.blur ?? 0) / 0.3]),
        EPS,
        true,
      ),
    },
    {
      ty: 7,
      nm: "Blur Dimensions",
      mn: "ADBE Gaussian Blur 2-0002",
      ix: 2,
      v: { a: 0, k: 1 },
    },
    {
      ty: 7,
      nm: "Repeat Edge Pixels",
      mn: "ADBE Gaussian Blur 2-0003",
      ix: 3,
      v: { a: 0, k: 0 },
    },
  ],
});

/** AE Drop Shadow, the inverse of the importer's lottie-web calibration (dir 0 = up, blur = softness / 4). */
function dropShadow(rec: Rec, ix: number): Item {
  const NONE = [0, 0, 0, 0, 0, 0, 0];
  // Direction unwraps frame to frame and holds while the distance is ~0.
  const dirs: number[] = [];
  const dir = (sh: Vec, prev: number) => {
    if (Math.hypot(sh[4], sh[5]) < 1e-9) return prev;
    let d = (Math.atan2(sh[5], sh[4]) * 180) / Math.PI + 90;
    while (d - prev > 180) d -= 360;
    while (d - prev < -180) d += 360;
    return d;
  };
  rec.snaps.forEach((s, f) => {
    dirs.push(dir(s.fx?.shadow ?? NONE, f ? dirs[f - 1] : 90));
  });
  const midDirs = rec.mids.map((s, f) =>
    f ? dir(s.fx?.shadow ?? NONE, dirs[f - 1]) : dirs[0],
  );
  const ch = (fn: (sh: Vec) => Vec): Chan => [
    rec.snaps.map((s) => fn(s.fx?.shadow ?? NONE)),
    rec.mids.map((s) => fn(s.fx?.shadow ?? NONE)),
  ];
  const v = (i: number, ty: number, nm: string, value: Item): Item => ({
    ty,
    nm,
    mn: `ADBE Drop Shadow-000${i + 1}`,
    ix: i + 1,
    v: value,
  });
  return {
    ty: 25,
    nm: "Drop Shadow",
    np: 8,
    mn: "ADBE Drop Shadow",
    ix,
    en: 1,
    // lottie-web clips the shadow to the layer's own box without a filter region.
    fs: { x: "-100%", y: "-100%", width: "300%", height: "300%" },
    ef: [
      v(
        0,
        2,
        "Shadow Color",
        prop(
          ch((sh) => [sh[0], sh[1], sh[2], 1]),
          EPS_COLOR,
        ),
      ),
      v(
        1,
        0,
        "Opacity",
        prop(
          ch((sh) => [sh[3] * 255]),
          EPS_OPACITY,
          true,
        ),
      ),
      v(
        2,
        1,
        "Direction",
        prop([dirs.map((d) => [d]), midDirs.map((d) => [d])], EPS, true),
      ),
      v(
        3,
        0,
        "Distance",
        prop(
          ch((sh) => [Math.hypot(sh[4], sh[5])]),
          EPS,
          true,
        ),
      ),
      v(
        4,
        0,
        "Softness",
        prop(
          ch((sh) => [sh[6] * 4]),
          EPS,
          true,
        ),
      ),
      v(5, 7, "Shadow Only", { a: 0, k: 0 }),
    ],
  };
}

const MAX_FRAMES = 3600;
/** Node samples a check may hold (about 1 KB each); past this it can exhaust a browser tab. */
const MAX_CHECK_SAMPLES = 1_000_000;
/** What a check says of a scene over its limit. */
export const TOO_LARGE_TO_CHECK = "scene too large to check for Lottie";
/** Every exported grain is a shape with keyframes of its own, so a file can only hold so many. */
const MAX_GRAINS = 1000;
// Grains are small and many: looser fits, which a dot hides.
const EPS_GRAIN: Tol = { eps: 0.25, bounds: [] };
const EPS_GRAIN_SIZE: Tol = { eps: 0.1, bounds: [0] };
const EPS_GRAIN_OPACITY: Tol = { eps: 1, bounds: [0] };
const EPS_GRAIN_COLOR = 0.01;
// Keyframe-reduction tolerances: px/deg/% channels, opacity (0-100), colors (0-1).
const EPS = 0.05;
const EPS_COLOR = 0.002;
/** A tolerance whose bounds are hard: samples exactly on one are reproduced exactly. */
interface Tol {
  eps: number;
  bounds: number[];
}
const EPS_OPACITY: Tol = { eps: 0.25, bounds: [0, 100] };
const EPS_TRIM: Tol = { eps: EPS, bounds: [0, 100] };
const EPS_SCALE: Tol = { eps: EPS, bounds: [0] };
const EPS_WIDTH: Tol = { eps: EPS, bounds: [0] };
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const r3 = (x: number) => {
  const v = Math.round(x * 1000) / 1000;
  return Object.is(v, -0) || !Number.isFinite(v) ? 0 : v;
};

/** Headless renderer: the walk only needs to resolve state, not paint. */
function nullRenderer(w: number, h: number, own: Partial<Renderer>): Renderer {
  const noop = () => {};
  return new Proxy(own as Renderer, {
    get: (own, k) =>
      k in own
        ? own[k as keyof Renderer]
        : k === "getWidth"
          ? () => w
          : k === "getHeight"
            ? () => h
            : k === "supportsFilter"
              ? () => true
              : noop,
  });
}

// Geometry: PathCommand[] -> Lottie contours (cubic vertices + tangents)

class ContourSink implements PathSink {
  contours: Contour[] = [];
  private cur: Contour | null = null;
  private x = 0;
  private y = 0;

  private start(x: number, y: number) {
    this.cur = { c: false, v: [[x, y]], i: [[0, 0]], o: [[0, 0]] };
    this.contours.push(this.cur);
    this.x = x;
    this.y = y;
  }
  private ensure(): Contour {
    if (!this.cur) this.start(this.x, this.y);
    return this.cur!;
  }
  moveTo(x: number, y: number) {
    this.start(x, y);
  }
  lineTo(x: number, y: number) {
    const c = this.ensure();
    c.v.push([x, y]);
    c.i.push([0, 0]);
    c.o.push([0, 0]);
    this.x = x;
    this.y = y;
  }
  bezierCurveTo(
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
    x: number,
    y: number,
  ) {
    const c = this.ensure();
    const n = c.v.length - 1;
    c.o[n] = [c1x - c.v[n][0], c1y - c.v[n][1]];
    c.v.push([x, y]);
    c.i.push([c2x - x, c2y - y]);
    c.o.push([0, 0]);
    this.x = x;
    this.y = y;
  }
  quadraticCurveTo(qx: number, qy: number, x: number, y: number) {
    const x0 = this.x;
    const y0 = this.y;
    this.bezierCurveTo(
      x0 + (2 / 3) * (qx - x0),
      y0 + (2 / 3) * (qy - y0),
      x + (2 / 3) * (qx - x),
      y + (2 / 3) * (qy - y),
      x,
      y,
    );
  }
  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rot: number,
    a0: number,
    a1: number,
    ccw = false,
  ) {
    const TAU = Math.PI * 2;
    let sweep = a1 - a0;
    if (!ccw && sweep >= TAU) sweep = TAU;
    else if (ccw && sweep <= -TAU) sweep = -TAU;
    else if (!ccw) sweep = ((sweep % TAU) + TAU) % TAU;
    else sweep = -((((a0 - a1) % TAU) + TAU) % TAU);
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const pt = (t: number) => [
      cx + rx * Math.cos(t) * cr - ry * Math.sin(t) * sr,
      cy + rx * Math.cos(t) * sr + ry * Math.sin(t) * cr,
    ];
    const dt = (t: number) => [
      -rx * Math.sin(t) * cr - ry * Math.cos(t) * sr,
      -rx * Math.sin(t) * sr + ry * Math.cos(t) * cr,
    ];
    const [sx, sy] = pt(a0);
    if (!this.cur) this.start(sx, sy);
    else if (Math.hypot(sx - this.x, sy - this.y) > 1e-6) this.lineTo(sx, sy);
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
    const d = sweep / n;
    const k = (4 / 3) * Math.tan(d / 4);
    for (let s = 0; s < n; s++) {
      const t1 = a0 + s * d;
      const t2 = t1 + d;
      const [p1x, p1y] = pt(t1);
      const [d1x, d1y] = dt(t1);
      const [p2x, p2y] = pt(t2);
      const [d2x, d2y] = dt(t2);
      this.bezierCurveTo(
        p1x + k * d1x,
        p1y + k * d1y,
        p2x - k * d2x,
        p2y - k * d2y,
        p2x,
        p2y,
      );
    }
  }
  closePath() {
    const c = this.cur;
    if (!c) return;
    c.c = true;
    const n = c.v.length - 1;
    if (
      n > 0 &&
      Math.hypot(c.v[n][0] - c.v[0][0], c.v[n][1] - c.v[0][1]) < 1e-6
    ) {
      c.i[0] = c.i[n];
      c.v.pop();
      c.i.pop();
      c.o.pop();
    }
    this.x = c.v[0][0];
    this.y = c.v[0][1];
    this.cur = null;
  }
}

function toContours(cmds: PathCommand[]): Contour[] {
  const sink = new ContourSink();
  applyCommandsToPath(sink, cmds);
  // A closed one-vertex contour is a single-curve loop, not a stray point.
  return sink.contours.filter(
    (c) => c.v.length > 1 || (c.c && [...c.i[0], ...c.o[0]].some((v) => v)),
  );
}

function clipContours(c: ResolvedClip, m: Matrix3x3): Contour[] {
  const cmds =
    c.type === "path"
      ? c.commands
      : shapeCommands(
          (c.type === "rect"
            ? { ...c, type: "rect", rx: 0, ry: 0 }
            : c) as unknown as ShapeData,
        )!;
  return placeContours(toContours(cmds), m);
}

/** Contours mapped through an affine matrix. */
function placeContours(cs: Contour[], m: Matrix3x3): Contour[] {
  const [a, cc, e, b, d, f] = m;
  const pt = (p: Vec) => [a * p[0] + cc * p[1] + e, b * p[0] + d * p[1] + f];
  const vec = (p: Vec) => [a * p[0] + cc * p[1], b * p[0] + d * p[1]];
  return cs.map((k) => ({
    c: k.c,
    v: k.v.map(pt),
    i: k.i.map(vec),
    o: k.o.map(vec),
  }));
}

/** Signed area of the control polygon; its sign is the contour's direction. */
function winding(c: Contour): number {
  const pts = c.v.flatMap((v, j) => {
    const e = (j + 1) % c.v.length;
    const [n, i] = [c.v[e], c.i[e]];
    return [
      v,
      [v[0] + c.o[j][0], v[1] + c.o[j][1]],
      [n[0] + i[0], n[1] + i[1]],
    ];
  });
  return pts.reduce((a, p, j) => {
    const q = pts[(j + 1) % pts.length];
    return a + p[0] * q[1] - q[0] * p[1];
  }, 0);
}

/** Whether `node` is `a` or inside it; the opacity of such a group already fades the masked content. */
const holds = (a: SceneNode, node: SceneNode): boolean => {
  for (let n: SceneNode | null = node; n; n = n.parent)
    if (n === a) return true;
  return false;
};

/** Whether a state block declares anything. */
const styled = (s: SceneNode["hoverStyles"]) =>
  !!s && Object.keys(s).length > 0;

const GRAIN = 5;

function packGrains(field: ParticleField): Float32Array {
  const { x, y, size } = field.out;
  const cols = [
    x,
    y,
    size,
    field.out["grain-opacity"],
    field.out["fill-position"],
  ];
  const out = new Float32Array(field.count * GRAIN);
  cols.forEach((col, k) => {
    for (let i = 0; i < field.count; i++)
      out[i * GRAIN + k] = Number.isFinite(col[i]) ? col[i] : 0;
  });
  return out;
}

const hasImage = (n: SceneNode): boolean =>
  (n.shapeData.type === "image" && !!n.shapeData.src) ||
  n.children.some(hasImage);

/** Whether a text or image node ever puts anything on screen. */
function draws(n: SceneNode): boolean {
  const sd = n.shapeData;
  if (sd.type === "image" && sd.src) return true;
  const painted = n.fill || n.fillGradient || n.stroke || n.strokeGradient;
  if (sd.type === "text" && sd.content.trim() && painted) return true;
  // Any of these can fill it in later.
  return (
    [n.children, n.bindings, n.animations, n.stateStyles].some(
      (l) => l.length,
    ) || styled(n.hoverStyles)
  );
}

/** Commands for a shape, matching the outline the Canvas2D backend traces. */
function shapeCommands(sd: ShapeData): PathCommand[] | null {
  switch (sd.type) {
    case "path":
      return sd.commands;
    case "star":
    case "polygon":
      return polystarToCommands(sd);
    case "rect": {
      const { x, y, width: w, height: h } = sd;
      if (sd.cornerRadii) return roundedRectPath(x, y, w, h, sd.cornerRadii);
      const [rx, ry] = cornerRadius(sd);
      // Oval corners are round ones in a space squashed by k.
      const k = rx > 0 && ry > 0 ? ry / rx : 1;
      if (rx > 0 && ry > 0)
        return roundedRectPath(x, y / k, w, h / k, [rx, rx, rx, rx]).map((c) =>
          c.type === "A"
            ? { ...c, ry: c.ry * k, y: c.y * k }
            : c.type === "M" || c.type === "L"
              ? { ...c, y: c.y * k }
              : c,
        );
      return [
        { type: "M", x, y },
        { type: "L", x: x + w, y },
        { type: "L", x: x + w, y: y + h },
        { type: "L", x, y: y + h },
        { type: "Z" },
      ];
    }
    case "circle":
    case "ellipse": {
      const rx = sd.type === "circle" ? sd.r : sd.rx;
      const ry = sd.type === "circle" ? sd.r : sd.ry;
      return [
        { type: "M", x: sd.cx + rx, y: sd.cy },
        {
          type: "A",
          rx,
          ry,
          angle: 0,
          largeArc: false,
          sweep: true,
          x: sd.cx - rx,
          y: sd.cy,
        },
        {
          type: "A",
          rx,
          ry,
          angle: 0,
          largeArc: false,
          sweep: true,
          x: sd.cx + rx,
          y: sd.cy,
        },
        { type: "Z" },
      ];
    }
    default:
      return null;
  }
}

type RectShape = Extract<ShapeData, { type: "rect" }>;

/** Corner radii; an unset one follows the other, as in SVG and the player. */
function cornerRadius(sd: RectShape): [number, number] {
  return [Math.max(0, sd.rx || sd.ry), Math.max(0, sd.ry || sd.rx)];
}

function paintBox(sd: ShapeData) {
  switch (sd.type) {
    case "rect":
      return { x: sd.x, y: sd.y, width: sd.width, height: sd.height };
    case "circle":
      return {
        x: sd.cx - sd.r,
        y: sd.cy - sd.r,
        width: sd.r * 2,
        height: sd.r * 2,
      };
    case "ellipse":
      return {
        x: sd.cx - sd.rx,
        y: sd.cy - sd.ry,
        width: sd.rx * 2,
        height: sd.ry * 2,
      };
    default: {
      const cmds = shapeCommands(sd);
      return cmds
        ? computePathBounds(cmds)
        : { x: 0, y: 0, width: 0, height: 0 };
    }
  }
}

// Keyframe emission

const isStatic = (s: Vec[], eps: number) =>
  s.every((v) => v.every((x, d) => Math.abs(x - s[0][d]) <= eps));

/** Shared easing handles; lottie-web reads per-dimension arrays but thorvg keeps only element 0. */
interface Ease {
  o: { x: number; y: number };
  i: { x: number; y: number };
}
interface Key {
  f: number;
  ease?: Ease; // absent on the last key
  hold?: boolean;
}

const LINEAR: Ease = { o: { x: 0, y: 0 }, i: { x: 1, y: 1 } };

/** False only for tests that need every sampled frame as a key. */
let reduceKeys = true;

const jump = (a: Vec, b: Vec) =>
  a.length !== b.length
    ? Number.POSITIVE_INFINITY
    : a.reduce((m, x, d) => Math.max(m, Math.abs(x - b[d])), 0);

// Easing basis per (x1, x2, span): B1, B2, B3 of the cubic at each interior sample's bezier parameter.
const GRID = 10000; // x handle resolution
/** Tolerances a mid-frame sample may stray from its frame's line before it gets a key at the half frame. */
const TURN = 10;
const MAX_Y = 4;
// NOTE: longer eased spans split into several keys; bounds the per-span basis cost.
const MAX_SPAN = 240;
const basisCache = new Map<number, Float64Array>();
let scratch = new Float64Array(0);
/**
 * Every `stride`th of the n - 1 interior samples. Cached on the coarse grid; fine-grid bases
 * reuse one scratch buffer, valid until the next call.
 */
function basis(i1: number, i2: number, n: number, stride = 1): Float64Array {
  const coarse = i1 % 500 === 0 && i2 % 500 === 0;
  const key = ((i1 * (GRID + 1) + i2) * 8192 + n) * 64 + stride;
  if (coarse) {
    const hit = basisCache.get(key);
    if (hit) return hit;
    if (basisCache.size > 20000) basisCache.clear();
  }
  const x1 = i1 / GRID;
  const x2 = i2 / GRID;
  const count = Math.ceil(n / stride) - 1;
  const len = 3 * count;
  if (!coarse && scratch.length < len) scratch = new Float64Array(len * 2);
  const b = coarse ? new Float64Array(len) : scratch;
  const X = (u: number) =>
    3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
  let u = 0;
  for (let k = 1; k <= count; k++) {
    const x = (k * stride) / n;
    // Newton from the last sample's u, bisection when it stalls (flat X').
    for (let it = 0; it < 6; it++) {
      const dx =
        3 * (1 - u) * (1 - u) * x1 +
        6 * (1 - u) * u * (x2 - x1) +
        3 * u * u * (1 - x2);
      if (dx < 1e-6) break;
      const du = (X(u) - x) / dx;
      u = Math.min(1, Math.max(0, u - du));
      if (Math.abs(du) < 1e-7) break; // converges quadratically
    }
    if (Math.abs(X(u) - x) > 1e-9) {
      let lo = 0;
      let hi = 1;
      for (let it = 0; it < 32; it++) {
        u = (lo + hi) / 2;
        if (X(u) < x) lo = u;
        else hi = u;
      }
    }
    b[3 * (k - 1)] = 3 * (1 - u) * (1 - u) * u;
    b[3 * (k - 1) + 1] = 3 * (1 - u) * u * u;
    b[3 * (k - 1) + 2] = u * u * u;
  }
  if (coarse) basisCache.set(key, b);
  return b;
}

/** One eased segment a -> e reproducing every frame and mid-frame sample within eps, or null. */
function fitEase(
  s: Vec[],
  mid: Vec[],
  a: number,
  e: number,
  eps: number,
  bounds: number[] = [],
): Ease | null {
  if (e - a === 1) return LINEAR;
  // Interior points at half-frame spacing: odd k are mid-frame samples.
  const n = 2 * (e - a);
  const at = (k: number) => (k % 2 ? mid[a + (k + 1) / 2] : s[a + k / 2]);
  const s0 = s[a];
  const R = s[e].map((v, d) => v - s0[d]);
  const lerpFits = (y: (k: number) => number) => {
    for (let k = 1; k < n; k++) {
      const yk = y(k);
      const v = at(k);
      if (v.length !== R.length) return false;
      for (let d = 0; d < R.length; d++)
        if (Math.abs(s0[d] + R[d] * yk - v[d]) > eps) return false;
    }
    return true;
  };
  if (lerpFits((k) => k / n)) return LINEAR;
  const w = R.reduce((m, r) => m + r * r, 0);
  if (w < 1e-12 || n > 2 * MAX_SPAN) return null;
  const span = R.reduce((m, r) => Math.max(m, Math.abs(r)), 0);
  // Per dimension, the bounds no sample crosses; the written curve must not cross them either.
  const e0 = s0.map(r3);
  const eR = s[e].map((v, d) => r3(v) - e0[d]);
  const lim = R.map((_, d) => {
    let lo = Number.NEGATIVE_INFINITY;
    let hi = Number.POSITIVE_INFINITY;
    for (const b of bounds) {
      let above = true;
      let below = true;
      for (let k = 0; k <= n; k++) {
        const v = k === n ? s[e][d] : at(k)[d];
        if (v < b - 1e-9) above = false;
        if (v > b + 1e-9) below = false;
      }
      if (above) lo = Math.max(lo, b);
      if (below) hi = Math.min(hi, b);
    }
    return [lo, hi];
  });
  const inBounds = (y1: number, y2: number) => {
    const [lo, hi] = curveRange(y1, y2);
    return lim.every(([l, h], d) => {
      const v1 = e0[d] + eR[d] * lo;
      const v2 = e0[d] + eR[d] * hi;
      return Math.min(v1, v2) >= l && Math.max(v1, v2) <= h;
    });
  };
  // y handles carry enough digits that rounding moves the value by under eps / 4.
  const q = Math.min(
    1e6,
    Math.max(1e3, 10 ** Math.ceil(Math.log10((4 * span) / eps))),
  );
  // Progress along (end - start); a shared curve must reproduce it in every dimension.
  const p = new Float64Array(n - 1);
  for (let k = 1; k < n; k++) {
    const v = at(k);
    let dot = 0;
    for (let d = 0; d < R.length; d++) dot += R[d] * (v[d] - s0[d]);
    p[k - 1] = dot / w;
    for (let d = 0; d < R.length; d++)
      if (Math.abs(s0[d] + R[d] * p[k - 1] - v[d]) > 2 * eps) return null;
  }
  // For fixed x handles, the y handles are a 2x2 least-squares problem, ridged toward y = x for short spans.
  // Searched on at most 32 samples; ease() checks them all.
  const stride = Math.ceil(n / 32);
  const count = Math.ceil(n / stride) - 1;
  const solve = (i1: number, i2: number) => {
    const b = basis(i1, i2, n, stride);
    const RIDGE = 1e-6;
    let a11 = RIDGE;
    let a12 = 0;
    let a22 = RIDGE;
    let r1 = (RIDGE * i1) / GRID;
    let r2 = (RIDGE * i2) / GRID;
    for (let k = 0; k < count; k++) {
      const b1 = b[3 * k];
      const b2 = b[3 * k + 1];
      const t = p[(k + 1) * stride - 1] - b[3 * k + 2];
      a11 += b1 * b1;
      a12 += b1 * b2;
      a22 += b2 * b2;
      r1 += b1 * t;
      r2 += b2 * t;
    }
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-18) return null;
    const y1 = Math.round(((r1 * a22 - r2 * a12) / det) * q) / q;
    const y2 = Math.round(((a11 * r2 - a12 * r1) / det) * q) / q;
    // Steep handles over a near-zero span amplify rounding; leave those to linear keys.
    if (Math.abs(y1) > MAX_Y || Math.abs(y2) > MAX_Y) return null;
    if (bounds.length && !inBounds(y1, y2)) return null;
    let err = 0;
    for (let k = 0; k < count; k++)
      err = Math.max(
        err,
        Math.abs(
          b[3 * k] * y1 +
            b[3 * k + 1] * y2 +
            b[3 * k + 2] -
            p[(k + 1) * stride - 1],
        ),
      );
    return { i1, i2, y1, y2, err };
  };
  type Fit = NonNullable<ReturnType<typeof solve>>;
  let best: Fit | null = null;
  const consider = (i1: number, i2: number) => {
    if (i1 < 0 || i2 < 0 || i1 > GRID || i2 > GRID) return;
    const f = solve(i1, i2);
    if (f && (!best || f.err < best.err)) best = f;
  };
  // Between samples the curve may pass their extremes only slightly, or a bounce sinks through its floor.
  const range = [0, 1];
  for (const v of p) {
    if (v < range[0]) range[0] = v;
    if (v > range[1]) range[1] = v;
  }
  const slack = (4 * eps) / span;
  const ease = (f: Fit): Ease | null => {
    if (f.err * span > eps) return null;
    const [lo, hi] = curveRange(f.y1, f.y2);
    if (lo < range[0] - slack || hi > range[1] + slack) return null;
    const b = basis(f.i1, f.i2, n);
    const y = (k: number) =>
      b[3 * (k - 1)] * f.y1 + b[3 * (k - 1) + 1] * f.y2 + b[3 * (k - 1) + 2];
    return lerpFits(y)
      ? { o: { x: f.i1 / GRID, y: f.y1 }, i: { x: f.i2 / GRID, y: f.y2 } }
      : null;
  };
  // Coarse grid, then a shrinking 3x3 search that stops at the first fit within eps.
  for (let i1 = 0; i1 <= GRID; i1 += GRID / 5)
    for (let i2 = 0; i2 <= GRID; i2 += GRID / 5) consider(i1, i2);
  for (let step = GRID / 10; ; step = Math.floor(step / 2)) {
    const c = best as Fit | null;
    if (!c) return null;
    const ok = ease(c);
    // Steps this small can't close a gap this wide.
    if (ok || step < 1 || c.err - eps / span > (4 * step) / GRID) return ok;
    for (let d1 = -step; d1 <= step; d1 += step)
      for (let d2 = -step; d2 <= step; d2 += step)
        if (d1 || d2) consider(c.i1 + d1, c.i2 + d2);
  }
}

/** Min and max of the easing curve's y over the whole segment (y handles y1, y2). */
function curveRange(y1: number, y2: number): [number, number] {
  let lo = 0;
  let hi = 1;
  const at = (t: number) =>
    3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  // y'(t) / 3 = qa t^2 + qb t + qc.
  const qa = 3 * y1 - 3 * y2 + 1;
  const qb = 2 * (y2 - 2 * y1);
  const qc = y1;
  const roots =
    Math.abs(qa) < 1e-12
      ? qb === 0
        ? []
        : [-qc / qb]
      : (() => {
          const disc = qb * qb - 4 * qa * qc;
          if (disc < 0) return [];
          const r = Math.sqrt(disc);
          return [(-qb - r) / (2 * qa), (-qb + r) / (2 * qa)];
        })();
  for (const t of roots)
    if (t > 0 && t < 1) {
      lo = Math.min(lo, at(t));
      hi = Math.max(hi, at(t));
    }
  return [lo, hi];
}

/** Every pinned sample in [a, b) equals s[a] exactly. */
const pinsEqual = (
  s: Vec[],
  pin: boolean[] | undefined,
  a: number,
  b: number,
) => !pin || s.slice(a, b).every((v, k) => !pin[a + k] || jump(v, s[a]) === 0);

/** Frame f and its mid-frame sample continue the line through s[a] and s[a + 1]. */
function onLine(s: Vec[], mid: Vec[], a: number, f: number): boolean {
  const at = (u: number) => s[a].map((x, d) => x + (s[a + 1][d] - x) * u);
  return jump(s[f], at(f - a)) <= 1e-6 && jump(mid[f], at(f - a - 0.5)) <= 1e-6;
}

/**
 * Keys for per-frame samples: a step (the change between two frames sits on one side of the
 * mid-frame sample) splits the run with a hold; each run is covered by the longest eased spans.
 * Pinned frames land exactly: each is a key, and adjacent pinned frames join only by straight lines.
 */
function keys(
  [s, mid]: Chan,
  eps: number,
  pin?: boolean[],
  bounds: number[] = [],
): Key[] {
  const n = s.length;
  if (!reduceKeys)
    return s.map((_, f) => (f === n - 1 ? { f } : { f, ease: LINEAR }));
  const out: Key[] = [];
  let a = 0;
  // NOTE: a step mid-interval still flips on the next frame; bisecting the step time would be exact.
  const single = (i: number) => {
    out.push({ f: i, ease: LINEAR });
    const half = s[i].map((x, d) => (x + s[i + 1][d]) / 2);
    if (jump(mid[i + 1], half) > TURN * eps)
      out.push({ f: i + 0.5, ease: LINEAR });
  };
  const run = (b: number) => {
    let i = a;
    while (i < b) {
      if (pin?.[i] && pin[i + 1]) {
        let e = i + 1;
        while (e < b && pin[e + 1] && onLine(s, mid, i, e + 1)) e++;
        if (e === i + 1) single(i);
        else out.push({ f: i, ease: LINEAR });
        i = e;
        continue;
      }
      let lim = i + 1;
      while (lim < b && !pin?.[lim]) lim++;
      let good = i + 1;
      let ease: Ease = LINEAR;
      let bad = lim + 1;
      for (let len = 2; i + len <= lim; len *= 2) {
        const e = fitEase(s, mid, i, i + len, eps, bounds);
        if (!e) {
          bad = i + len;
          break;
        }
        good = i + len;
        ease = e;
      }
      while (bad - good > 1) {
        const m = (good + bad) >> 1;
        const e = fitEase(s, mid, i, m, eps, bounds);
        if (e) {
          good = m;
          ease = e;
        } else bad = m;
      }
      if (good === i + 1) single(i);
      else out.push({ f: i, ease });
      i = good;
    }
  };
  for (let j = 1; j < n; j++) {
    const d = jump(s[j - 1], s[j]);
    // A step outpaces its neighbouring frames, so a tween stopping mid-frame isn't one.
    const step =
      d > 2 * eps &&
      d > (j > 1 ? jump(s[j - 2], s[j - 1]) : 0) &&
      d > (j < n - 1 ? jump(s[j], s[j + 1]) : 0) &&
      (jump(mid[j], s[j - 1]) <= d / 10 || jump(mid[j], s[j]) <= d / 10);
    if (!step) continue;
    // A flat run before the step is one hold key.
    if (
      isStatic(s.slice(a, j), eps) &&
      isStatic([s[a], ...mid.slice(a + 1, j)], eps) &&
      pinsEqual(s, pin, a, j)
    )
      out.push({ f: a, hold: true });
    else {
      run(j - 1);
      out.push({ f: j - 1, hold: true });
    }
    a = j;
  }
  run(n - 1);
  out.push({ f: n - 1 });
  return out;
}

/** Keys at half frames take the mid-frame sample. */
const keyframes = <T>(
  ks: Key[],
  [s, mid]: [T[], T[]],
  value: (v: T) => unknown,
): Item[] =>
  ks.map((k) => ({
    t: k.f,
    s: value(k.f % 1 ? mid[k.f + 0.5] : s[k.f]),
    ...(k.hold ? { h: 1 } : (k.ease ?? {})),
  }));

/** A number-vector property; `scalar` emits 1-D values as bare numbers; `pin` adds exact frames. */
function prop(
  ch: Chan,
  tol: number | Tol,
  scalar = false,
  pin?: boolean[],
): Item {
  const samples = ch[0];
  const { eps, bounds } =
    typeof tol === "number" ? { eps: tol, bounds: [] } : tol;
  const pins =
    pin || bounds.length
      ? samples.map(
          (v, f) => !!pin?.[f] || v.some((x) => bounds.includes(r3(x))),
        )
      : undefined;
  const out = (v: Vec) => (scalar ? r3(v[0]) : v.map(r3));
  if (
    isStatic(samples, eps) &&
    isStatic([samples[0], ...ch[1]], TURN * eps) &&
    pinsEqual(samples, pins, 0, samples.length)
  )
    return { a: 0, k: out(samples[0]) };
  return {
    a: 1,
    k: keyframes(keys(ch, eps, pins, bounds), ch, (v) => v.map(r3)),
  };
}

const shapeObj = (c: Contour) => ({
  c: c.c,
  v: c.v.map((p) => p.map(r3)),
  i: c.i.map((p) => p.map(r3)),
  o: c.o.map((p) => p.map(r3)),
});
const flatten = (c: Contour): Vec => [
  ...c.v.flat(),
  ...c.i.flat(),
  ...c.o.flat(),
];
const signature = (c: Contour | undefined) =>
  c ? `${+c.c}:${c.v.length}` : "-";
const EMPTY: Contour = { c: false, v: [], i: [], o: [] };

/** Contours with one vertex count and closedness: players read both from the first key only. */
function matchContours(
  frames: (Contour | undefined)[],
  mids: (Contour | undefined)[],
): [Contour[], Contour[]] {
  const drawn = [...frames, ...mids].filter((c): c is Contour => !!c?.v.length);
  if (!drawn.length) return [frames.map(() => EMPTY), mids.map(() => EMPTY)];
  const closed = drawn.every((c) => c.c);
  // Next to an open contour, a closed one returns to its start explicitly.
  const reopen = (c: Contour): Contour =>
    closed || !c.c
      ? c
      : {
          c: false,
          v: [...c.v, c.v[0]],
          i: [[0, 0], ...c.i.slice(1), c.i[0]],
          o: [...c.o, [0, 0]],
        };
  const size = Math.max(...drawn.map((c) => reopen(c).v.length));
  // NOTE: nothing drawn is a single point, which a round-capped stroke still dots; an opacity hold would hide it.
  const point: Contour = {
    c: closed,
    v: [drawn[0].v[0]],
    i: [[0, 0]],
    o: [[0, 0]],
  };
  const pad = (c: Contour | undefined): Contour => {
    const { v, i, o, c: shut } = c?.v.length ? reopen(c) : point;
    const extra = size - v.length;
    if (!extra) return { c: shut, v, i, o };
    const zero = Array.from({ length: extra }, () => [0, 0]);
    // Repeats of the last vertex; its out-tangent leaves from the final one.
    return {
      c: shut,
      v: [...v, ...zero.map(() => v[v.length - 1])],
      i: [...i, ...zero],
      o: [...o.slice(0, -1), ...zero, o[o.length - 1]],
    };
  };
  return [frames.map(pad), mids.map(pad)];
}

/** One `sh` item's `ks` from per-frame contours. */
function shapeProp(
  rawFrames: (Contour | undefined)[],
  rawMids: (Contour | undefined)[],
): Item {
  const [frames, mids] = matchContours(rawFrames, rawMids);
  const flat = frames.map(flatten);
  const flatMids = mids.map(flatten);
  if (isStatic(flat, EPS) && isStatic([flat[0], ...flatMids], TURN * EPS))
    return { a: 0, k: shapeObj(frames[0]) };
  const ks = keys([flat, flatMids], EPS);
  return { a: 1, k: keyframes(ks, [frames, mids], (c) => [shapeObj(c)]) };
}

// Transform decomposition (anchor = transform-origin, so pure spins hold `p`)

interface Tr {
  p: Vec;
  s: Vec;
  r: number;
  sk: number;
}

/** M_lin = R(r) · shearX(-tan sk) · S, matching lottie-web's skew with `sa` 0. */
function decompose(m: Matrix3x3, anchor: Vec, prevRot: number | null): Tr {
  const [a, c, e, b, d, f] = m;
  const p = [
    a * anchor[0] + c * anchor[1] + e,
    b * anchor[0] + d * anchor[1] + f,
  ];
  const sx = Math.hypot(a, b);
  const th = sx > 1e-9 ? Math.atan2(b, a) : ((prevRot ?? 0) * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const c2 = cos * c + sin * d;
  const sy = -sin * c + cos * d;
  const sk = Math.abs(sy) > 1e-9 ? Math.atan(-c2 / sy) : 0;
  let r = (th * 180) / Math.PI;
  if (prevRot !== null) {
    while (r - prevRot > 180) r -= 360;
    while (r - prevRot < -180) r += 360;
  }
  return { p, s: [sx * 100, sy * 100], r, sk: (sk * 180) / Math.PI };
}

// Paint

const rgb = (css: string) => {
  const c = parseColor(css);
  return { v: [c.r / 255, c.g / 255, c.b / 255, 1], a: clamp01(c.a) };
};

const CAP = { butt: 1, round: 2, square: 3 } as const;
const JOIN = { miter: 1, round: 2, bevel: 3 } as const;

/** Gradient channels (start, end, highlight, packed stops) per frame, or null when inactive. */
function gradientFrame(
  g: GradientData | null,
  sd: ShapeData,
  box = paintBox(sd),
) {
  if (!g || g.type === "conic-gradient") return null;
  const r = resolveGradient(g, box);
  if (r.type === "conic") return null;
  const colors: number[] = [];
  const alphas: number[] = [];
  for (const st of r.stops) {
    const c = parseColor(st.color);
    colors.push(st.offset, c.r / 255, c.g / 255, c.b / 255);
    alphas.push(st.offset, clamp01(c.a));
  }
  if (r.type === "linear")
    return {
      t: 1,
      s: [r.x1, r.y1],
      e: [r.x2, r.y2],
      h: [0, 0],
      colors,
      alphas,
    };
  const dist = Math.hypot(r.fx - r.cx, r.fy - r.cy);
  const h = r.r > 0 ? (dist / r.r) * 100 : 0;
  const ang =
    dist > 1e-9 ? (Math.atan2(r.fy - r.cy, r.fx - r.cx) * 180) / Math.PI : 0;
  return {
    t: 2,
    s: [r.cx, r.cy],
    e: [r.cx + r.r, r.cy],
    h: [h, ang],
    colors,
    alphas,
  };
}

// Converter

export class Converter {
  warnings: string[] = [];
  private skipped = new Map<string, string[]>();
  private variables: VariableDefinition[] = [];
  private assets: Item[] = [];
  private timeSampled = false;
  private size = [0, 0];
  private drawn = new Map<ParticleField, Float32Array>();
  /** False keys every sampled frame linearly (fidelity tests). */
  reduce = true;
  /** Report warnings as if a `durationMs` was given. */
  timed = false;
  /** False only lists what a particle field would lose. */
  grains = true;
  /** Throws `TOO_LARGE_TO_CHECK` rather than sample more than this. */
  maxSamples = Number.POSITIVE_INFINITY;

  /** Whether a value reads an input() the per-frame sampling can't capture. */
  private isLive(value: Value): boolean {
    return readsInput(
      value,
      this.variables,
      (p) => !(this.timeSampled && p === "time"),
    );
  }

  private skip(feature: string, node: SceneNode) {
    const ids = this.skipped.get(feature) ?? [];
    if (!ids.includes(node.id)) ids.push(node.id);
    this.skipped.set(feature, ids);
  }

  convert(
    source: string,
    { fps = 30, durationMs }: { fps?: number; durationMs?: number } = {},
  ): LottieJson {
    reduceKeys = this.reduce;
    const ast = parse(source);
    const w = ast.canvas?.width ?? 400;
    const h = ast.canvas?.height ?? 300;
    const root = buildSceneGraph(ast);
    this.size = [w, h];
    this.variables = ast.variables;
    this.timeSampled = this.timed || durationMs !== undefined;
    const headless = nullRenderer(w, h, {
      drawParticles: (field, env) => {
        if (!this.grains) return;
        field.update(env);
        this.drawn.set(field, packGrains(field));
      },
      rasterize: (...args) => {
        const canvas = newCanvas(1, 1);
        return canvas && new Canvas2DRenderer(canvas).rasterize(...args);
      },
      // Grains are read as they are drawn, so walk into every composite.
      cacheComposite: undefined,
      compositeMask: (_mode, content, mask) => {
        content();
        mask();
      },
      compositeFilter: (_filter, content) => content(),
      compositeGroup: (_opacity, _blend, content) => {
        content();
        return true;
      },
    });
    const loop = new RenderLoop(headless, new AnimationScheduler());
    loop.setScene(root);
    loop.setSceneSize(w, h);
    loop.getVariableResolver().setVariables(ast.variables);

    const duration = durationMs ?? computeSceneDuration(root);
    if (!this.timeSampled && duration <= 0 && !Number.isFinite(loop.duration))
      this.warnings.push(
        "state machine with no timeline animation exported as its initial frame",
      );
    // A scene with a length of its own is sampled over time too.
    this.timeSampled ||= duration > 0;
    const fr = Math.min(
      fps,
      duration > 0 ? (MAX_FRAMES * 1000) / duration : fps,
    );
    const op = Math.max(1, Math.round((duration / 1000) * fr));

    const recs = new Map<SceneNode, Rec>();
    const collect = (node: SceneNode) => {
      if (
        node.type === "image" ||
        (node.type === "text" && !canOutlineText())
      ) {
        if (draws(node)) this.skip(`${node.type} not exported`, node);
        return;
      }
      node.particles?.thin(MAX_GRAINS);
      recs.set(node, {
        node,
        snaps: [],
        mids: [],
        order: [],
        blend: node.mixBlendMode,
      });
      for (const c of node.children) collect(c);
    };
    collect(root);
    // Every node is sampled on each frame and half-frame.
    if (recs.size * op * 2 > this.maxSamples)
      throw new Error(TOO_LARGE_TO_CHECK);

    // The last frame samples just before the loop wraps to 0.
    const seek = (fi: number) => {
      // A hair late, so a step landing on the frame has already switched.
      const t = Math.min((fi * 1000) / fr + 1e-3, duration);
      this.drawn.clear();
      loop.seek(duration > 0 && t >= duration ? duration - 1e-3 : t);
    };
    for (let f = 0; f <= op; f++) {
      if (f > 0) {
        seek(f - 0.5);
        for (const rec of recs.values()) this.sample(rec, f, recs, true);
      }
      seek(f);
      for (const rec of recs.values()) this.sample(rec, f, recs, false);
      if (f === 0) for (const rec of recs.values()) rec.mids.push(rec.snaps[0]);
    }
    for (const rec of recs.values()) {
      this.checkGrains(rec);
      const fx = rec.snaps.map((s) => s.fx);
      if (fx.some((x) => !x)) {
        this.skip("filter/box-shadow not exported", rec.node);
        continue;
      }
      rec.blurred = fx.some((x) => x!.blur > 0);
      rec.shadowed = fx.some((x) => x!.shadow);
    }

    const segs = this.segments(root, recs, []);
    const bg = ast.canvas?.background;
    if (bg && bg !== "transparent") {
      const c = rgb(bg);
      if (c.a > 0) {
        if (segs[0]?.ctx.length !== 0) segs.unshift({ ctx: [], items: [] });
        segs[0].items.push({
          ty: "gr",
          nm: "background",
          it: [
            {
              ty: "rc",
              d: 1,
              p: { a: 0, k: [w / 2, h / 2] },
              s: { a: 0, k: [w, h] },
              r: { a: 0, k: 0 },
            },
            {
              ty: "fl",
              c: { a: 0, k: c.v },
              o: { a: 0, k: r3(c.a * 100) },
              r: 1,
            },
            trItem(),
          ],
        });
      }
    }

    this.assets = [];
    const layers = this.layers(nest(segs, recs), recs, op);
    basisCache.clear();
    for (const [feature, ids] of this.skipped) {
      const list = ids
        .slice(0, 3)
        .map((id) => `#${id}`)
        .join(", ");
      const more = ids.length > 3 ? ` +${ids.length - 3} more` : "";
      this.warnings.push(`${feature}: ${list}${more}`);
    }

    return {
      v: "5.7.4",
      fr,
      ip: 0,
      op,
      w,
      h,
      nm: "popkorn",
      ddd: 0,
      assets: this.assets,
      layers,
    };
  }

  /** Layers topmost first; a masked run gets its track matte directly above it. */
  private layers(segs: Segment[], recs: Map<SceneNode, Rec>, op: number) {
    const out: Item[] = [];
    for (const seg of segs.slice().reverse()) {
      const clips = this.masks(
        seg.ctx.filter((n) => n.clipPath),
        recs,
      );
      const fold = this.maskFold(seg.ctx, recs, clips);
      const matte = this.matte(
        seg.ctx.filter((n) => n !== fold?.node),
        recs,
      );
      if (matte)
        out.push(
          layer(`matte #${matte.source.id}`, matte.items, op, { td: 1 }),
        );
      // The fold opens with an add, so the clip chain intersects after it.
      const masks = fold
        ? [...fold.items, ...clips.map((m) => ({ ...m, mode: "i" }))]
        : clips;
      const blurs = seg.ctx.filter((n) => recs.get(n)!.blurred);
      const shadows = seg.ctx.filter((n) => recs.get(n)!.shadowed);
      // Lottie filters a layer before its masks/matte; Popkorn filters a node after its own clip/mask.
      for (const [list, what] of [
        [blurs, "clip-path/mask under a blur exported with a sharp edge"],
        [shadows, "clip-path/mask under a drop-shadow also clips the shadow"],
      ] as const) {
        const under = seg.ctx.indexOf(list[0]);
        if (under >= 0)
          for (const n of seg.ctx.slice(under))
            if (n.clipPath || n.mask) this.skip(what, n);
      }
      // Inner filters run first, as the walk composites inside out.
      const ef: Item[] = [];
      for (const n of seg.ctx.slice().reverse()) {
        const rec = recs.get(n)!;
        if (rec.blurred) ef.push(gaussianBlur(rec, ef.length + 1));
        if (rec.shadowed) ef.push(dropShadow(rec, ef.length + 1));
      }
      const blended = seg.ctx.filter((n) => recs.get(n)!.blend !== "normal");
      for (const n of blended.slice(1))
        if (recs.get(n)!.blend !== recs.get(blended[0])!.blend)
          this.skip("nested mix-blend-mode keeps the outermost", n);
      const main = layer(
        seg.ctx.length ? seg.ctx.map((n) => `#${n.id}`).join(" ") : "scene",
        seg.items,
        op,
        {
          ...(blended.length ? { bm: BLEND[recs.get(blended[0])!.blend] } : {}),
          ...(masks.length ? { hasMask: true, masksProperties: masks } : {}),
          ...(matte ? { tt: TRACK_MATTE[matte.mode] } : {}),
          ...(ef.length ? { ef } : {}),
        },
      );
      if (seg.comp) {
        const { shapes: _, ...rest } = main;
        const [w, h] = this.size;
        const content = this.layers(seg.comp, recs, op);
        const refId = `comp_${this.assets.length}`;
        this.assets.push({ id: refId, layers: content });
        out.push({ ...rest, ty: 0, refId, w, h });
      } else out.push(main);
    }
    out.forEach((l, i) => {
      l.ind = i + 1;
      if (l.tt) l.tp = i;
    });
    return out;
  }

  /** The mask source's subtree under its ancestors' transforms, i.e. where the walk paints it. */
  private matte(ctx: SceneNode[], recs: Map<SceneNode, Rec>) {
    const masked = ctx.filter((n) => n.mask);
    for (const n of masked.slice(1))
      this.skip("nested mask keeps only its outermost matte", n);
    const mask = masked[0]?.mask;
    if (!mask) return null;
    const paints = (n: SceneNode): boolean =>
      recs.has(n) && (n.shapeData.type !== "group" || n.children.some(paints));
    const unexported = (n: SceneNode): boolean =>
      !recs.has(n) || n.children.some(unexported);
    // Without its text or image the matte would be empty and hide everything under it.
    if (!paints(mask.source) && unexported(mask.source)) {
      this.skip("text or image used as a mask not exported", masked[0]);
      return null;
    }
    if (masked[0].maskLayers.length > 1)
      this.skip(
        "multi-layer mask outside Lottie's mask list keeps only its top layer",
        masked[0],
      );
    const segs = this.segments(mask.source, recs, []);
    if (segs.some((s) => s.ctx.length))
      this.skip(
        "clip-path/mask/filter/blend inside a mask source ignored",
        mask.source,
      );
    let items = segs.reverse().flatMap((s) => s.items);
    for (let p = mask.source.parent; p; p = p.parent) {
      const rec = recs.get(p);
      if (!rec) continue;
      const tr = this.transform(rec, true);
      if (holds(p, masked[0])) tr.o = { a: 0, k: 100 };
      items = [{ ty: "gr", nm: p.id || p.type, it: [...items, tr] }];
    }
    return { source: mask.source, mode: mask.mode, items };
  }

  /** Layer masks for a clip chain: the outer clip adds, nested clips intersect. */
  private masks(clips: SceneNode[], recs: Map<SceneNode, Rec>): Item[] {
    const out: Item[] = [];
    clips.forEach((node, k) => {
      const rec = recs.get(node)!;
      const frames = rec.snaps.map((s) => s.clip ?? []);
      const mids = rec.mids.map((s) => s.clip ?? []);
      const count = Math.max(...frames.map((cs) => cs.length));
      // NOTE: Lottie masks are single contours; holes fill in, and nested clips keep the first contour.
      const holed = (cs: Contour[]) =>
        cs.length > 1 &&
        (node.fillRule === "evenodd" ||
          new Set(cs.map((c) => winding(c) > 0)).size > 1);
      if (k ? count > 1 : frames.some(holed))
        this.skip(
          "clip-path with several contours exported as their union",
          node,
        );
      for (let j = 0; j < (k ? Math.min(count, 1) : count); j++)
        out.push(
          maskItem(
            k ? "i" : "a",
            false,
            shapeProp(
              frames.map((cs) => cs[j]),
              mids.map((cs) => cs[j]),
            ),
            { a: 0, k: 100 },
            `#${node.id}`,
          ),
        );
    });
    return out;
  }

  /** Layer masks for a multi-layer mask fold (CSS list reversed), or null when Lottie can't express it. */
  private maskFold(
    ctx: SceneNode[],
    recs: Map<SceneNode, Rec>,
    clips: Item[],
  ): { node: SceneNode; items: Item[] } | null {
    const node = ctx.find((n) => n.maskLayers.length > 1);
    // A multi-contour outer clip unions several adds, which can't follow the fold.
    if (!node || clips.filter((m) => m.mode === "a").length > 1) return null;
    const ls = node.maskLayers.slice();
    const n = ls.length;
    // A subtract on the bottom pair is an intersect with the bottom layer inverted.
    if (ls[n - 2].composite === "subtract") {
      const last = ls[n - 1];
      ls[n - 2] = { ...ls[n - 2], composite: "intersect" };
      ls[n - 1] = {
        ...last,
        mode: last.mode === "alpha" ? "alpha-invert" : "alpha",
      };
    }
    const items: Item[] = [];
    for (let i = n - 1; i >= 0; i--) {
      const l = ls[i];
      const path = this.maskPath(l, node, recs);
      const op = i === n - 1 ? "base" : l.composite;
      if (!path || op === "subtract" || op === "exclude") return null;
      const inverted = l.mode === "alpha-invert";
      // Lottie inv is (1 - p)·o, CSS alpha-invert is 1 - p·o: equal only when opaque.
      const inv = inverted && op === "add";
      if (inv && !path.opaque) return null;
      if (inverted && op === "base") {
        const [w, h] = this.size;
        items.push(
          maskItem("a", false, fullRect(w, h), { a: 0, k: 100 }, "canvas"),
        );
      }
      const mode = inverted
        ? op === "add"
          ? "a"
          : "s"
        : op === "intersect"
          ? "i"
          : "a";
      items.push(maskItem(mode, inv, path.pt, path.o, `#${l.source.id}`));
    }
    return { node, items };
  }

  /** A mask source as one world-space contour with its coverage opacity, or null if it isn't a plain filled path. */
  private maskPath(
    l: SceneNode["maskLayers"][number],
    masked: SceneNode,
    recs: Map<SceneNode, Rec>,
  ): { pt: Item; o: Item; opaque: boolean } | null {
    const s = l.source;
    const rec = recs.get(s);
    if (
      !rec ||
      (l.mode !== "alpha" && l.mode !== "alpha-invert") ||
      s.children.length ||
      s.filter ||
      s.clipPath ||
      s.mask ||
      s.boxShadow ||
      s.mixBlendMode !== "normal" ||
      s.fillRule === "evenodd" ||
      rec.snaps.some(
        (x) => x.fillG || ((x.stroke || x.strokeG) && x.strokeWidth > 0),
      )
    )
      return null;
    const place = (list: Snap[]) =>
      list.map((x) => {
        const cmds = shapeCommands(x.shape);
        return cmds ? placeContours(toContours(cmds), x.world) : [];
      });
    const frames = place(rec.snaps);
    const mids = place(rec.mids);
    const sig = signature(frames[0][0]);
    if (
      [...frames, ...mids].some(
        (cs) => cs.length !== 1 || signature(cs[0]) !== sig,
      )
    )
      return null;
    // Matches drawMaskSource: fill alpha × own (hidden-aware) alpha × unshared ancestors' opacity.
    const alpha = (key: "snaps" | "mids", f: number) => {
      const x = rec[key][f];
      let a = x.alpha * (x.fill ? rgb(x.fill).a : 0);
      for (let p = s.parent; p && !holds(p, masked); p = p.parent)
        a *= recs.get(p)?.[key][f].opacity ?? p.opacity;
      return [a * 100];
    };
    const o: Chan = [
      rec.snaps.map((_, f) => alpha("snaps", f)),
      rec.mids.map((_, f) => alpha("mids", f)),
    ];
    return {
      pt: shapeProp(
        frames.map((cs) => cs[0]),
        mids.map((cs) => cs[0]),
      ),
      o: prop(o, EPS_OPACITY, true),
      opaque: [...o[0], ...o[1]].every((v) => v[0] >= 100 - 1e-6),
    };
  }

  private sample(rec: Rec, f: number, recs: Map<SceneNode, Rec>, mid: boolean) {
    const n = rec.node;
    const parent = n.parent && recs.get(n.parent);
    const world = computeWorldMatrix(
      n,
      parent ? (mid ? parent.mids : parent.snaps)[f].world : undefined,
    );
    const snap = this.snap(n, world);
    if (mid) {
      rec.mids.push(snap);
      return;
    }
    rec.snaps.push(snap);
    const kids = (n.sortedChildren ?? n.children).filter(
      (k) => recs.has(k) && !k.isMaskSource,
    );
    if (f === 0) rec.order = kids;
    else if (kids.some((k, i) => k !== rec.order[i]))
      this.skip("animated z-index uses its first-frame order", n);

    if (f === 0) {
      const pressed = styled(n.hoverStyles) || styled(n.activeStyles);
      if (
        pressed ||
        n.stateStyles.some((s) => styled(s.styles) || s.animations.length)
      )
        this.skip("interactive states not exported", n);
      // Only hover and press start transitions; machines blend by their own `mix`.
      if (pressed && n.transitions.length)
        this.skip("transitions not exported", n);
      const scrubbed = n.animations.length ? n.animationTimeline : null;
      if (
        (scrubbed && this.isLive(scrubbed)) ||
        n.bindings.some((b) => this.isLive(b.value))
      )
        this.skip("input() bindings frozen at their initial value", n);
    }
  }

  private snap(n: SceneNode, world: Matrix3x3): Snap {
    const o = resolveTransformOrigin(n);
    const clip = resolveClip(n);
    const opacity = clamp01(n.opacity);
    return {
      m: computeLocalMatrix(n),
      world,
      clip: clip && clipContours(clip, world),
      anchor: [o.x, o.y],
      alpha: n.hidden || n.displayNone ? 0 : opacity,
      opacity,
      fill: n.fill,
      stroke: n.stroke,
      fillG: n.fillGradient,
      strokeG: n.strokeGradient,
      strokeWidth: n.strokeWidth,
      trim: [n.trimStart, n.trimEnd, n.trimOffset],
      dashOffset: n.strokeDashOffset,
      shape: { ...n.shapeData } as ShapeData,
      // Matches renderFilter: lengths scale with the node's world scale.
      fx: effectsOf(n, matrixScale(world)),
      grains: n.particles && this.drawn.get(n.particles),
    };
  }

  /** The node's subtree as groups, split into runs wherever the clip/mask context changes. */
  private segments(
    node: SceneNode,
    recs: Map<SceneNode, Rec>,
    ctx: SceneNode[],
  ): Segment[] {
    const rec = recs.get(node)!;
    const layered =
      node.clipPath ||
      node.mask ||
      rec.blurred ||
      rec.shadowed ||
      rec.blend !== "normal";
    const own = layered ? [...ctx, node] : ctx;
    const runs: Segment[] = []; // bottom to top
    const push = (s: Segment) => {
      const last = runs[runs.length - 1];
      if (last?.ctx === s.ctx) last.items = [...s.items, ...last.items];
      else runs.push({ ctx: s.ctx, items: s.items });
    };
    const shapes =
      node.type === "text" ? this.textItems(rec) : this.shapeItems(rec);
    if (shapes.length) push({ ctx: own, items: shapes });
    for (const child of rec.order)
      for (const s of this.segments(child, recs, own)) push(s);
    if (!runs.length) {
      if (layered) return [];
      runs.push({ ctx: own, items: [] });
    }
    const tr = this.transform(rec);
    const nm = node.id || node.type;
    return runs.map((s) => ({
      ctx: s.ctx,
      items: [{ ty: "gr", nm, it: [...s.items, tr] }],
    }));
  }

  /** `ignoreHidden` for mask-source ancestors: the matte walk applies their opacity, not visibility. */
  private transform(rec: Rec, ignoreHidden = false): Item {
    let prev: number | null = null;
    const trs = rec.snaps.map((s) => {
      const t = decompose(s.m, s.anchor, prev);
      prev = t.r;
      return t;
    });
    const mids = rec.mids.map((s, f) =>
      f ? decompose(s.m, s.anchor, trs[f - 1].r) : trs[0],
    );
    const tr = (fn: (t: Tr) => Vec): Chan => [trs.map(fn), mids.map(fn)];
    return trItem({
      // NOTE: joint, not split: lottie-web's full build crashes on split `p` in a shape `tr`.
      p: prop(
        tr((t) => t.p),
        EPS,
      ),
      a: prop(
        chan(rec, (s) => s.anchor),
        EPS,
      ),
      s: prop(
        tr((t) => t.s),
        EPS_SCALE,
      ),
      r: prop(
        tr((t) => [t.r]),
        EPS,
        true,
      ),
      o: prop(
        chan(rec, (s) => [(ignoreHidden ? s.opacity : s.alpha) * 100]),
        EPS_OPACITY,
        true,
      ),
      sk: prop(
        tr((t) => [t.sk]),
        EPS,
        true,
      ),
    });
  }

  /** Text as one outlined group per line, topmost (last) line first; moving text moves its group. */
  private textItems(rec: Rec): Item[] {
    type Text = Extract<ShapeData, { type: "text" }>;
    const text = (s: Snap) => s.shape as Text;
    const lines = (s: Snap) =>
      applyTextTransform(text(s).content, text(s).textTransform).split("\n");
    // One layout size for the whole run, so animated font-size scales a single outline.
    const size =
      rec.snaps.map((s) => text(s).fontSize).find((px) => px > 0) ?? 16;
    const count = Math.max(...rec.snaps.map((s) => lines(s).length));
    if (rec.snaps.some((s) => /\p{Emoji_Presentation}/u.test(text(s).content)))
      this.skip("emoji exported as one-color shapes", rec.node);
    const items: Item[] = [];
    for (let i = count - 1; i >= 0; i--) {
      let last: { of: PathCommand[]; px: number; out: PathCommand[] } | null =
        null;
      const line = (s: Snap): Snap => {
        const t = text(s);
        const { commands, width } = outlineLine(lines(s)[i] ?? "", t, size);
        const px = t.fontSize;
        if (last?.of !== commands || last.px !== px)
          last = {
            of: commands,
            px,
            out: commands.map((c) => mapPoints(c, (x, y) => [x * px, y * px])),
          };
        const w = width * px;
        return {
          ...s,
          shape: { type: "path", commands: last.out } as ShapeData,
          box: { x: anchorX(0, w, t.anchor), y: -px, width: w, height: px },
          trim: [0, 1, 0], // the player doesn't trim text
        };
      };
      const at = (s: Snap): Vec => {
        const { x, y, fontSize, lineHeight } = text(s);
        return [x, y + i * (lineHeight > 0 ? lineHeight : fontSize * 1.2)];
      };
      const it = this.shapeItems({
        ...rec,
        snaps: rec.snaps.map(line),
        mids: rec.mids.map(line),
      });
      if (it.length)
        items.push({
          ty: "gr",
          nm: "line",
          it: [...it, trItem({ p: prop(chan(rec, at), EPS) })],
        });
    }
    return items;
  }

  /** The node's own paint as groups: geometry + trim + stroke/fill. */
  private shapeItems(rec: Rec): Item[] {
    const snaps = rec.snaps;
    const type = snaps[0].shape.type;
    if (type === "group" || type === "text" || type === "image") return [];
    if (type === "particles") return this.grainItems(rec);
    const n = rec.node;

    const trimmed = snaps.some(
      (s) => s.trim[0] > 0 || s.trim[1] < 1 || s.trim[2] !== 0,
    );
    // Lottie el/rc start at a different point than Popkorn's outline, so trims and dashes need the exact path.
    const geom = this.geometry(rec, trimmed || n.strokeDashArray.length > 0);

    const fillOn = snaps.some((s) => s.fill && !s.fillG);
    const fillGOn = snaps.some((s) => s.fillG);
    const strokeOn = snaps.some(
      (s) => (s.stroke || s.strokeG) && s.strokeWidth > 0,
    );
    const fillItems: Item[] = [];
    const strokeItems: Item[] = [];
    const rule = n.fillRule === "evenodd" ? 2 : 1;

    if (fillOn) {
      const cs = (s: Snap) => (s.fill && !s.fillG ? rgb(s.fill) : null);
      fillItems.push({
        ty: "fl",
        c: prop(
          chan(rec, (s) => cs(s)?.v ?? [0, 0, 0, 1]),
          EPS_COLOR,
        ),
        o: prop(
          chan(rec, (s) => [(cs(s)?.a ?? 0) * 100]),
          EPS_OPACITY,
          true,
        ),
        r: rule,
      });
    }
    if (fillGOn) {
      for (const g of this.gradients(rec, (s) => s.fillG))
        fillItems.push({ ty: "gf", r: rule, ...g });
    }
    if (strokeOn) {
      const line = {
        w: prop(
          chan(rec, (s) => [s.strokeWidth]),
          EPS_WIDTH,
          true,
        ),
        lc: CAP[n.strokeLineCap],
        lj: JOIN[n.strokeLineJoin],
        ml: n.strokeMiterLimit,
        ...(n.strokeDashArray.length ? { d: this.dash(rec) } : {}),
      };
      if (snaps.some((s) => s.stroke && !s.strokeG)) {
        const cs = (s: Snap) =>
          s.stroke && !s.strokeG && s.strokeWidth > 0 ? rgb(s.stroke) : null;
        strokeItems.push({
          ty: "st",
          c: prop(
            chan(rec, (s) => cs(s)?.v ?? [0, 0, 0, 1]),
            EPS_COLOR,
          ),
          o: prop(
            chan(rec, (s) => [(cs(s)?.a ?? 0) * 100]),
            EPS_OPACITY,
            true,
          ),
          ...line,
        });
      }
      if (snaps.some((s) => s.strokeG)) {
        const drawn = (s: Snap) => (s.strokeWidth > 0 ? s.strokeG : null);
        for (const g of this.gradients(rec, drawn))
          strokeItems.push({ ty: "gs", ...g, ...line });
      }
    }
    if (!fillItems.length && !strokeItems.length) return [];

    // Lottie lists topmost first; normal paint order draws the stroke over the fill.
    const strokeFirst = n.paintOrder !== "stroke";
    if (!trimmed || !fillItems.length || !strokeItems.length) {
      const trim = trimmed && strokeItems.length ? [this.trimItem(rec)] : [];
      const paints = strokeFirst
        ? [...strokeItems, ...fillItems]
        : [...fillItems, ...strokeItems];
      return [
        { ty: "gr", nm: "shape", it: [...geom, ...trim, ...paints, trItem()] },
      ];
    }
    // Popkorn trims only the stroke, so a trimmed stroke over a fill splits in two.
    const strokeGr = {
      ty: "gr",
      nm: "stroke",
      it: [...geom, this.trimItem(rec), ...strokeItems, trItem()],
    };
    const fillGr = {
      ty: "gr",
      nm: "fill",
      it: [...geom, ...fillItems, trItem()],
    };
    return strokeFirst ? [strokeGr, fillGr] : [fillGr, strokeGr];
  }

  private checkGrains({ node }: Rec) {
    const field = node.particles;
    if (!field) return;
    if (field.count < field.total)
      this.skip("dense particles exported with only some grains", node);
    // Lottie blends a layer as a whole, so its dots cover each other.
    if (node.mixBlendMode === "plus-lighter" && field.count > 1)
      this.skip("overlapping particles don't add up to a glow", node);
    // NOTE: images decode asynchronously and convert() is synchronous; an async convert could wait for them.
    if (field.sourceNode && !field.source && hasImage(field.sourceNode))
      this.skip("particles made from an image not exported", node);
    // Listing the losses never reads the source, so only a real export can tell.
    else if (this.grains && field.sourceNode && !field.source)
      this.skip("particles with emit-from need a browser to export", node);
    if ([...field.inputs].some((p) => p !== "time" || !this.timeSampled))
      this.skip("input() bindings frozen at their initial value", node);
  }

  /** Each grain as an ordinary dot with its own keyframes. */
  private grainItems(rec: Rec): Item[] {
    const field = rec.node.particles;
    if (!field) return [];
    const out: Item[] = [];
    const colorAt = (s: Snap, g: number): Vec => {
      if (s.fillG) {
        const v = clamp01(s.grains?.[g * GRAIN + 4] ?? 0);
        const k = Math.round(v * 255) * 4;
        return [...gradientRamp(s.fillG).subarray(k, k + 4)];
      }
      if (s.fill) {
        const c = rgb(s.fill);
        return [...c.v.slice(0, 3), c.a];
      }
      const own = field.source?.rgb;
      const k = field.grainAt(g) * 3;
      return own
        ? [own[k] / 255, own[k + 1] / 255, own[k + 2] / 255, 1]
        : [0, 0, 0, 0];
    };
    // Lottie lists topmost first.
    for (let g = field.count - 1; g >= 0; g--) {
      const at = (s: Snap, i: number) => s.grains?.[g * GRAIN + i] ?? 0;
      const opacity = chan(rec, (s) => [
        at(s, 2) > 0 ? clamp01(at(s, 3)) * colorAt(s, g)[3] * 100 : 0,
      ]);
      if (opacity.every((c) => c.every((v) => v[0] <= 0))) continue;
      out.push({
        ty: "gr",
        it: [
          {
            ty: "el",
            d: 1,
            p: prop(
              chan(rec, (s) => [at(s, 0), at(s, 1)]),
              EPS_GRAIN,
            ),
            s: prop(
              chan(rec, (s) => {
                const d = Math.max(0, at(s, 2));
                return [d, d];
              }),
              EPS_GRAIN_SIZE,
            ),
          },
          {
            ty: "fl",
            c: prop(
              chan(rec, (s) => [...colorAt(s, g).slice(0, 3), 1]),
              EPS_GRAIN_COLOR,
            ),
            o: prop(opacity, EPS_GRAIN_OPACITY, true),
            r: 1,
          },
          trItem(),
        ],
      });
    }
    return out;
  }

  private geometry(rec: Rec, trimmed: boolean): Item[] {
    const snaps = rec.snaps;
    const sd0 = snaps[0].shape;
    // Lottie rects have one corner radius, so oval or per-corner radii on any frame need the exact path.
    const exact = snaps.some((s) => {
      if (s.shape.type !== "rect") return false;
      const [rx, ry] = cornerRadius(s.shape);
      return rx !== ry || !!s.shape.cornerRadii;
    });
    if (!trimmed && !exact && sd0.type === "rect") {
      const rs = (fn: (r: RectShape) => Vec) =>
        chan(rec, (s) => fn(s.shape as RectShape));
      return [
        {
          ty: "rc",
          d: 1,
          p: prop(
            rs((r) => [r.x + r.width / 2, r.y + r.height / 2]),
            EPS,
          ),
          s: prop(
            rs((r) => [r.width, r.height]),
            EPS,
          ),
          r: prop(
            rs((r) => [cornerRadius(r)[0]]),
            EPS,
            true,
          ),
        },
      ];
    }
    if (!trimmed && (sd0.type === "circle" || sd0.type === "ellipse")) {
      const es = (s: Snap) => {
        const e = s.shape as typeof sd0;
        return e.type === "circle"
          ? { p: [e.cx, e.cy], s: [e.r * 2, e.r * 2] }
          : {
              p: [e.cx, e.cy],
              s: [(e as { rx: number }).rx * 2, (e as { ry: number }).ry * 2],
            };
      };
      return [
        {
          ty: "el",
          d: 1,
          p: prop(
            chan(rec, (s) => es(s).p),
            EPS,
          ),
          s: prop(
            chan(rec, (s) => es(s).s),
            EPS,
          ),
        },
      ];
    }

    const contours = (list: Snap[]) => {
      let lastCmds: PathCommand[] | null = null;
      let lastContours: Contour[] = [];
      return list.map((s) => {
        const cmds =
          s.shape.type === "path" ? s.shape.commands : shapeCommands(s.shape);
        if (!cmds) return [];
        if (cmds !== lastCmds) {
          lastCmds = cmds;
          lastContours = toContours(cmds);
        }
        return lastContours;
      });
    };
    const frames = contours(snaps);
    const mids = contours(rec.mids);
    const count = Math.max(...frames.map((cs) => cs.length));
    const out: Item[] = [];
    for (let j = 0; j < count; j++)
      out.push({
        ty: "sh",
        ks: shapeProp(
          frames.map((cs) => cs[j]),
          mids.map((cs) => cs[j]),
        ),
      });
    return out;
  }

  private trimItem(rec: Rec): Item {
    // The player hides end <= start where Lottie swaps them, so collapse the window instead.
    const t = (fn: (v: Vec) => number) =>
      chan(rec, (s) => {
        const [a, b, o] = s.trim.map(clamp01);
        return [fn([a, Math.max(a, b), o])];
      });
    const s = t((v) => v[0] * 100);
    const e = t((v) => v[1] * 100);
    // A zero-length window must stay exactly zero, or caps paint a dot.
    const closed = s[0].map((v, f) => r3(v[0]) === r3(e[0][f][0]));
    return {
      ty: "tm",
      s: prop(s, EPS_TRIM, true, closed),
      e: prop(e, EPS_TRIM, true, closed),
      o: prop(
        t((v) => v[2] * 360),
        EPS,
        true,
      ),
      m: rec.node.trimMode === "sequential" ? 2 : 1,
    };
  }

  private dash(rec: Rec): Item[] {
    let arr = rec.node.strokeDashArray;
    if (arr.length % 2) arr = [...arr, ...arr];
    const items: Item[] = arr.map((v, i) => ({
      n: i % 2 ? "g" : "d",
      nm: `${i % 2 ? "gap" : "dash"}${i >> 1}`,
      v: { a: 0, k: r3(v) },
    }));
    items.push({
      n: "o",
      nm: "offset",
      v: prop(
        chan(rec, (s) => [s.dashOffset]),
        EPS,
        true,
      ),
    });
    return items;
  }

  /** A paint item per gradient type used (linear, radial), each shown only while its type is active. */
  private gradients(rec: Rec, pick: (s: Snap) => GradientData | null): Item[] {
    if (rec.snaps.some((s) => pick(s)?.type === "conic-gradient"))
      this.skip("conic gradient not exported", rec.node);
    const all = (list: Snap[]) =>
      list.map((s) => gradientFrame(pick(s), s.shape, s.box));
    const frames = all(rec.snaps);
    const mids = all(rec.mids);
    return [1, 2].flatMap((t) => {
      const of = (list: typeof frames) =>
        list.map((g) => (g?.t === t ? g : null));
      const g = this.gradient(of(frames), of(mids));
      return g ? [g] : [];
    });
  }

  private gradient(
    frames: ReturnType<typeof gradientFrame>[],
    mids: ReturnType<typeof gradientFrame>[],
  ): Item | null {
    const first = frames.find((g) => g);
    if (!first) return null;
    // Lottie fixes the stop count, so shorter lists repeat their last stop.
    const stops = Math.max(
      ...[...frames, ...mids].map((g) => (g?.colors.length ?? 0) / 4),
    );
    const pad = (v: number[], size: number) => {
      const out = v.slice();
      while (out.length < size * stops) out.push(...v.slice(-size));
      return out;
    };
    const hasAlpha = frames.some((g) =>
      g?.alphas.some((v, i) => i % 2 === 1 && v < 1),
    );
    type G = NonNullable<(typeof frames)[number]>;
    const ch = (fn: (g: G, on: boolean) => Vec): Chan => [
      frames.map((g) => fn(g ?? first, !!g)),
      mids.map((g) => fn(g ?? first, !!g)),
    ];
    const hl = first.t === 2;
    return {
      o: prop(
        ch((_, on) => [on ? 100 : 0]),
        EPS_OPACITY,
        true,
      ),
      t: first.t,
      s: prop(
        ch((g) => g.s),
        EPS,
      ),
      e: prop(
        ch((g) => g.e),
        EPS,
      ),
      ...(hl
        ? {
            h: prop(
              ch((g) => [g.h[0]]),
              EPS,
              true,
            ),
            a: prop(
              ch((g) => [g.h[1]]),
              EPS,
              true,
            ),
          }
        : {}),
      g: {
        p: stops,
        k: prop(
          ch((g) => [
            ...pad(g.colors, 4),
            ...(hasAlpha ? pad(g.alphas, 2) : []),
          ]),
          EPS_COLOR,
        ),
      },
    };
  }
}

function trItem(
  props: Partial<Record<"p" | "a" | "s" | "r" | "o" | "sk", Item>> = {},
): Item {
  return {
    ty: "tr",
    p: props.p ?? { a: 0, k: [0, 0] },
    a: props.a ?? { a: 0, k: [0, 0] },
    s: props.s ?? { a: 0, k: [100, 100] },
    r: props.r ?? { a: 0, k: 0 },
    o: props.o ?? { a: 0, k: 100 },
    sk: props.sk ?? { a: 0, k: 0 },
    sa: { a: 0, k: 0 },
  };
}

/** Convert Popkorn source to a Lottie animation object. No file I/O — safe for browser use. `check`: throws on a scene too large to convert just to look at. */
export function convertPopkorn(
  source: string,
  {
    check = false,
    ...opts
  }: { fps?: number; durationMs?: number; check?: boolean } = {},
): { lottie: LottieJson; warnings: string[] } {
  const c = new Converter();
  if (check) c.maxSamples = MAX_CHECK_SAMPLES;
  const lottie = c.convert(source, opts);
  return { lottie, warnings: c.warnings };
}

/** The warnings `convertPopkorn` would give, without fitting curves (most of its cost). `timed`: as if given a `durationMs`. */
export function popkornExportWarnings(
  source: string,
  { timed = false }: { timed?: boolean } = {},
): string[] {
  const c = new Converter();
  c.reduce = false;
  c.timed = timed;
  c.grains = false;
  c.maxSamples = MAX_CHECK_SAMPLES;
  try {
    c.convert(source);
  } catch (e) {
    if (e instanceof Error && e.message === TOO_LARGE_TO_CHECK)
      return [TOO_LARGE_TO_CHECK];
    throw e;
  }
  return c.warnings;
}
