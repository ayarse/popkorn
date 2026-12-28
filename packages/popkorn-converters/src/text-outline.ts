// Text as vector outlines, traced from the platform's own canvas so any font, shaping and kerning it can draw exports.
import {
  cssFontFamily,
  type PathCommand,
  type ShapeData,
} from "@popkorn/player";

type TextShape = Extract<ShapeData, { type: "text" }>;
type P = [number, number];
type Curve = [P, P, P, P];

/** One line at the origin (baseline, anchor point), for a 1px font size. */
export interface LineOutline {
  commands: PathCommand[];
  width: number;
}

const EM = 400; // traced font size in pixels
const MAX_SIDE = 8000;
const PAD = 3;
// Pixels at EM; 0.4 is 0.1% of the font size.
const FIT_ERROR = 0.4;
const CORNER = Math.cos((35 * Math.PI) / 180);

let scratch: OffscreenCanvasRenderingContext2D | null = null;

function context(): OffscreenCanvasRenderingContext2D | null {
  if (scratch) return scratch;
  try {
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1)
        : (document.createElement("canvas") as unknown as OffscreenCanvas);
    scratch = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    // No canvas here.
  }
  return scratch;
}

/** False without a canvas (the CLI, tests). */
export const canOutlineText = (): boolean => context() !== null;

const cache = new Map<string, LineOutline>();
const CACHE_MAX = 200;

/** `size` is the font size the line is laid out at; some fonts space glyphs by size. */
export function outlineLine(
  text: string,
  style: TextShape,
  size: number,
): LineOutline {
  const ls = style.fontSize > 0 ? style.letterSpacing / style.fontSize : 0;
  const font = `${style.fontStyle} ${style.fontWeight} ${size}px ${cssFontFamily(style.fontFamily)}`;
  const key = [text, font, style.anchor, ls.toFixed(4)].join("\0");
  const known = cache.get(key);
  if (known) return known;

  const ctx = context()!;
  const setup = () => {
    ctx.font = font;
    ctx.textAlign =
      style.anchor === "middle"
        ? "center"
        : style.anchor === "end"
          ? "right"
          : "left";
    ctx.textBaseline = "alphabetic";
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${ls * size}px`;
  };
  setup();
  const m = ctx.measureText(text);
  const left = m.actualBoundingBoxLeft;
  const top = m.actualBoundingBoxAscent;
  const w = left + m.actualBoundingBoxRight;
  const h = top + m.actualBoundingBoxDescent;
  const out: LineOutline = { commands: [], width: m.width / size };
  if (w > 0 && h > 0) {
    const k = Math.min(EM / size, MAX_SIDE / w, MAX_SIDE / h);
    ctx.canvas.width = Math.ceil(w * k) + 2 * PAD;
    ctx.canvas.height = Math.ceil(h * k) + 2 * PAD;
    setup(); // resizing resets the context
    ctx.setTransform(k, 0, 0, k, left * k + PAD, top * k + PAD);
    ctx.fillStyle = "#000";
    ctx.fillText(text, 0, 0);
    const { data, width, height } = ctx.getImageData(
      0,
      0,
      ctx.canvas.width,
      ctx.canvas.height,
    );
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
    ctx.canvas.width = ctx.canvas.height = 1;
    const s = 1 / (k * size);
    out.commands = traceAlpha(alpha, width, height).map((c) =>
      mapPoints(c, (x, y) => [
        (x - left * k - PAD) * s,
        (y - top * k - PAD) * s,
      ]),
    );
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

/** `c` with every point through `f`; only the kinds traceAlpha() makes. */
export function mapPoints(
  c: PathCommand,
  f: (x: number, y: number) => P,
): PathCommand {
  if (c.type === "M" || c.type === "L") {
    const [x, y] = f(c.x, c.y);
    return { type: c.type, x, y };
  }
  if (c.type === "C") {
    const [x1, y1] = f(c.x1, c.y1);
    const [x2, y2] = f(c.x2, c.y2);
    const [x, y] = f(c.x, c.y);
    return { type: "C", x1, y1, x2, y2, x, y };
  }
  return c;
}

/** Closed outlines of an 8-bit coverage image; holes run opposite to the shapes around them. */
export function traceAlpha(a: Uint8Array, w: number, h: number): PathCommand[] {
  const out: PathCommand[] = [];
  for (const loop of contourLoops(a, w, h)) {
    // Specks of antialiasing.
    if (loop.length < 8) continue;
    const curves = fitLoop(loop);
    out.push({ type: "M", x: curves[0][0][0], y: curves[0][0][1] });
    for (const [p, b, c, q] of curves)
      out.push(
        straight(p, b, c, q)
          ? { type: "L", x: q[0], y: q[1] }
          : {
              type: "C",
              x1: b[0],
              y1: b[1],
              x2: c[0],
              y2: c[1],
              x: q[0],
              y: q[1],
            },
      );
    out.push({ type: "Z" });
  }
  return out;
}

// Marching squares at half coverage; each crossed pixel edge leaves one cell and enters the next.
function contourLoops(a: Uint8Array, w: number, h: number): P[][] {
  const ISO = 127.5;
  const next = new Map<number, number>();
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      const c = [a[i], a[i + 1], a[i + w + 1], a[i + w]];
      const inside = c.map((v) => v > ISO);
      const n = +inside[0] + +inside[1] + +inside[2] + +inside[3];
      if (n === 0 || n === 4) continue;
      // Edge ids: 2i is the pixel pair (x, x+1), 2i+1 the pair (y, y+1).
      const edges = [2 * i, 2 * (i + 1) + 1, 2 * (i + w), 2 * i + 1];
      const joined = c[0] + c[1] + c[2] + c[3] > 4 * ISO;
      for (let e = 0; e < 4; e++) {
        if (!inside[e] || inside[(e + 1) & 3]) continue;
        // Clockwise from where the shape is left to where it is entered again.
        const enters = (k: number) => !inside[k & 3] && inside[(k + 1) & 3];
        let to = joined ? e + 1 : e + 3;
        while (!enters(to)) to += joined ? 1 : 3;
        next.set(edges[e], edges[to & 3]);
      }
    }
  const point = (id: number): P => {
    const i = id >> 1;
    const down = id & 1;
    const v = a[i];
    const t = (ISO - v) / (a[down ? i + w : i + 1] - v);
    const x = (i % w) + 0.5;
    const y = Math.floor(i / w) + 0.5;
    return down ? [x, y + t] : [x + t, y];
  };
  const loops: P[][] = [];
  while (next.size) {
    const start = next.keys().next().value!;
    const loop: P[] = [];
    for (let id: number | undefined = start; id !== undefined; ) {
      loop.push(point(id));
      const to: number | undefined = next.get(id);
      next.delete(id);
      id = to === start ? undefined : to;
    }
    loops.push(loop);
  }
  return loops;
}

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const dot = (a: P, b: P): number => a[0] * b[0] + a[1] * b[1];
const along = (p: P, d: P, t: number): P => [p[0] + d[0] * t, p[1] + d[1] * t];
const unit = (v: P): P => {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
};

// Points this far apart give a direction the pixel grid doesn't disturb.
const REACH = 5;
// Points either side of a corner that its rounding reaches.
const CUT = 2;

/** Cubics around a closed loop, split at its corners. */
function fitLoop(pts: P[]): Curve[] {
  const n = pts.length;
  const reach = Math.min(REACH, n >> 2);
  const at = (i: number): P => pts[((i % n) + n) % n];
  const turn = pts.map((p, i) =>
    dot(unit(sub(p, at(i - reach))), unit(sub(at(i + reach), p))),
  );
  const corners: number[] = [];
  for (let i = 0; i < n; i++) {
    if (turn[i] > CORNER) continue;
    let sharpest = true;
    for (let d = -reach; d <= reach && sharpest; d++) {
      const t = turn[(i + d + n) % n];
      if (t < turn[i] || (t === turn[i] && d < 0)) sharpest = false;
    }
    if (sharpest) corners.push(i);
  }
  const smooth = corners.length === 0;
  if (smooth) corners.push(0);
  // Half coverage rounds a corner off, so put it back where its two sides meet.
  const tip = (i: number): P => {
    const p = at(i);
    const a = at(i - CUT);
    const b = at(i + CUT);
    const u = unit(sub(a, at(i - reach)));
    const v = unit(sub(b, at(i + reach)));
    const cross = u[0] * v[1] - u[1] * v[0];
    if (Math.abs(cross) < 0.2) return p;
    const [dx, dy] = sub(b, a);
    const q = along(a, u, (dx * v[1] - dy * v[0]) / cross);
    return Math.hypot(q[0] - p[0], q[1] - p[1]) < 2 ? q : p;
  };
  const cut = smooth || reach <= CUT ? 0 : CUT;
  const tips = corners.map((i) => (cut ? tip(i) : at(i)));
  const out: Curve[] = [];
  corners.forEach((from, k) => {
    const to = k + 1 < corners.length ? corners[k + 1] : corners[0] + n;
    const run: P[] = [tips[k]];
    for (let i = from + Math.max(cut, 1); i <= to - Math.max(cut, 1); i++)
      run.push(at(i));
    run.push(tips[(k + 1) % tips.length]);
    const last = run.length - 1;
    const r = Math.min(reach, last);
    const across = unit(sub(at(from + reach), at(from - reach)));
    const t1 = smooth ? across : unit(sub(run[r], run[0]));
    const t2: P = smooth
      ? [-across[0], -across[1]]
      : unit(sub(run[last - r], run[last]));
    fit(run, 0, last, t1, t2, out);
  });
  return out;
}

const bezier = ([a, b, c, d]: Curve, t: number): P => {
  const s = 1 - t;
  const [k0, k1, k2, k3] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return [
    k0 * a[0] + k1 * b[0] + k2 * c[0] + k3 * d[0],
    k0 * a[1] + k1 * b[1] + k2 * c[1] + k3 * d[1],
  ];
};

// Schneider's fit: least-squares handles along the end tangents, reparametrize, else split at the worst point.
function fit(p: P[], lo: number, hi: number, t1: P, t2: P, out: Curve[]): void {
  const a = p[lo];
  const d = p[hi];
  const chord = Math.hypot(d[0] - a[0], d[1] - a[1]);
  if (hi - lo < 3) {
    out.push([a, along(a, t1, chord / 3), along(d, t2, chord / 3), d]);
    return;
  }
  const u = [0];
  for (let i = lo + 1; i <= hi; i++)
    u.push(
      u[u.length - 1] +
        Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]),
    );
  const length = u[u.length - 1];
  for (let i = 0; i < u.length; i++) u[i] /= length;

  let split = (lo + hi) >> 1;
  for (let pass = 0; pass < 5; pass++) {
    const curve = solve(p, lo, u, a, d, t1, t2, chord);
    let worst = 0;
    for (let i = 1; i < u.length - 1; i++) {
      const e = sub(bezier(curve, u[i]), p[lo + i]);
      const err = dot(e, e);
      if (err > worst) {
        worst = err;
        split = lo + i;
      }
    }
    if (worst <= FIT_ERROR * FIT_ERROR) {
      out.push(curve);
      return;
    }
    if (worst > 16 * FIT_ERROR * FIT_ERROR) break;
    reparametrize(curve, p, lo, u);
  }
  const r = Math.min(REACH, split - lo, hi - split);
  const t = unit(sub(p[split - r], p[split + r]));
  fit(p, lo, split, t1, t, out);
  fit(p, split, hi, [-t[0], -t[1]], t2, out);
}

function solve(
  p: P[],
  lo: number,
  u: number[],
  a: P,
  d: P,
  t1: P,
  t2: P,
  chord: number,
): Curve {
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  const mix = dot(t1, t2);
  for (let i = 0; i < u.length; i++) {
    const t = u[i];
    const s = 1 - t;
    const b1 = 3 * s * s * t;
    const b2 = 3 * s * t * t;
    const rest = sub(
      p[lo + i],
      along(
        [a[0] * (s * s * s + b1), a[1] * (s * s * s + b1)],
        d,
        b2 + t * t * t,
      ),
    );
    c00 += b1 * b1;
    c01 += b1 * b2 * mix;
    c11 += b2 * b2;
    x0 += b1 * dot(t1, rest);
    x1 += b2 * dot(t2, rest);
  }
  const det = c00 * c11 - c01 * c01;
  let l = (x0 * c11 - x1 * c01) / det;
  let r = (c00 * x1 - c01 * x0) / det;
  // Wu–Barsky fallback when the system is degenerate or a handle would flip.
  if (!(l > chord * 1e-3 && r > chord * 1e-3)) l = r = chord / 3;
  return [a, along(a, t1, l), along(d, t2, r), d];
}

// One Newton step per sample toward its nearest point on the curve.
function reparametrize(c: Curve, p: P[], lo: number, u: number[]): void {
  const [a, b, e, d] = c;
  for (let i = 1; i < u.length - 1; i++) {
    const t = u[i];
    const s = 1 - t;
    const off = sub(bezier(c, t), p[lo + i]);
    const axis = (k: 0 | 1): P => [
      3 *
        (s * s * (b[k] - a[k]) +
          2 * s * t * (e[k] - b[k]) +
          t * t * (d[k] - e[k])),
      6 * (s * (e[k] - 2 * b[k] + a[k]) + t * (d[k] - 2 * e[k] + b[k])),
    ];
    const [dx, ddx] = axis(0);
    const [dy, ddy] = axis(1);
    const den = dx * dx + dy * dy + off[0] * ddx + off[1] * ddy;
    if (den > 1e-9)
      u[i] = Math.max(0, Math.min(1, t - (off[0] * dx + off[1] * dy) / den));
  }
}

function straight(a: P, b: P, c: P, d: P): boolean {
  const u = unit(sub(d, a));
  const away = (p: P) => Math.abs(u[0] * (p[1] - a[1]) - u[1] * (p[0] - a[0]));
  return away(b) < FIT_ERROR && away(c) < FIT_ERROR;
}
