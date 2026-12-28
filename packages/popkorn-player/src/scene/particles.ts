import type { CalcExpr, RandomValue, Value } from "@popkorn/parser";
import {
  calcConstant,
  getNumericValue,
  mapValue,
  toCanonical,
} from "@popkorn/parser";
import { inputPathOf } from "../runtime/inputs.js";
import { hashString, rand01 } from "./random.js";
import type { SceneNode } from "./types.js";

/** One node, many grains: per-grain calc() formulas run as typed-array blocks. */

export const PARTICLE_PROPS = [
  "x",
  "y",
  "size",
  "grain-opacity",
  "fill-position",
] as const;
type ParticleProp = (typeof PARTICLE_PROPS)[number];
const DEFAULTS: Record<ParticleProp, number> = {
  x: 0,
  y: 0,
  size: 1,
  "grain-opacity": 1,
  "fill-position": 0,
};
/** Properties from 0 to 1, where 50% is 0.5. */
const FRACTIONS = new Set<ParticleProp>(["grain-opacity", "fill-position"]);
export const MAX_PARTICLES = 2_000_000;

const BLOCK = 512;
const RAD = Math.PI / 180;
const NO_BUF = new Float64Array(0);

// What a term varies with: nothing, the frame, the grain, or both.
const CONST = 0;
const UNIFORM = 1;
const FIXED = 2;
const LIVE = 3;

interface Term {
  kind: number;
  op: string;
  args: Term[];
  unit: string;
  /** Block scratch, made on first use; a uniform fills it once per frame. */
  buf: Float64Array;
  /** One value per grain, for FIXED terms. */
  col: Float64Array | null;
  read?: (env: ParticleEnv) => number;
  fill?: (i: number) => number;
}

export interface ParticleEnv {
  time: number;
  input(path: string): number;
  variable(value: Value): number;
}

export interface GrainShader {
  uniforms: { name: string; read: () => number }[];
  /** Per-grain inputs by name, and their values (handed over once). */
  fixed: string[];
  columns: () => Float64Array[];
  body: string;
  roots: Record<ParticleProp, string>;
}

export interface ParticleSource {
  x: Float64Array;
  y: Float64Array;
  rgb: Uint8Array;
}

const TRIG = new Set(["sin", "cos", "tan"]);
const TO_ANGLE = new Set(["asin", "acos", "atan", "atan2"]);
const UNITLESS = new Set(["sign", "sqrt", "exp", "pow", "log"]);

export class ParticleField {
  readonly out = {} as Record<ParticleProp, Float64Array>;
  source: ParticleSource | null = null;
  sourceNode: SceneNode | null = null;
  private terms: Term[] = [];
  private byKey = new Map<string, Term>();
  private ids = new Map<Term, number>();
  private roots: Term[] = [];
  // Constants worked out; fixed columns held; `out` allocated.
  private ready = false;
  private columns = false;
  private allocated = false;
  // Undefined until tried; null where the page forbids generated code.
  private fused: ((n: number, out: object) => void) | null | undefined;
  static useFused = true;
  /** Grains worked out; fewer than `total` once thinned. */
  count: number;
  /** The authored per-grain values. */
  readonly formulas: Value[];
  /** Paths the formulas read through input(). */
  readonly inputs = new Set<string>();
  /** Whether a formula reads anything that can change besides the clock. */
  readsOutside = false;

  constructor(
    readonly total: number,
    private readonly seed: number,
    formulas: Partial<Record<ParticleProp, Value>>,
  ) {
    this.count = total;
    this.formulas = Object.values(formulas).filter((v) => v !== undefined);
    for (const p of PARTICLE_PROPS) {
      const v = formulas[p];
      const t = v ? this.value(v) : this.constant(DEFAULTS[p], "");
      this.roots.push(
        t.unit === "%" && FRACTIONS.has(p)
          ? this.node("*", [t, this.constant(0.01, "")], "")
          : t,
      );
    }
  }

  /** Work out only `max` grains spread through the field, each as it would be in full. Call before the first update. */
  thin(max: number): void {
    this.count = Math.min(max, this.total);
  }

  /** Which of all the grains the `i`th worked-out one is. */
  grainAt(i: number): number {
    if (this.count === this.total) return i;
    const roll = rand01((this.seed + Math.imul(i + 1, 0x85ebca6b)) >>> 0);
    return Math.floor(((i + roll) * this.total) / this.count);
  }

  /** Whether any grain can differ from one frame to the next. */
  get moves(): boolean {
    return this.terms.some((t) => (t.kind & UNIFORM) !== 0);
  }

  /** Term counts by kind, for the demo page. */
  get stats(): { uniform: number; fixed: number; live: number } {
    const n = (k: number) => this.terms.filter((t) => t.kind === k).length;
    return { uniform: n(CONST) + n(UNIFORM), fixed: n(FIXED), live: n(LIVE) };
  }

  // ---- compile: equal subexpressions share one term ----

  private term(
    key: string,
    kind: number,
    op: string,
    args: Term[],
    unit: string,
    extra: Pick<Term, "read" | "fill"> = {},
  ): Term {
    const hit = this.byKey.get(key);
    if (hit) return hit;
    const t: Term = {
      kind,
      op,
      args,
      unit,
      buf: NO_BUF,
      col: null,
      ...extra,
    };
    this.byKey.set(key, t);
    this.ids.set(t, this.terms.length);
    this.terms.push(t);
    return t;
  }

  private constant(v: number, unit: string): Term {
    return this.term(`c${v}${unit}`, CONST, "leaf", [], unit, {
      read: () => v,
    });
  }

  private node(op: string, args: Term[], unit: string): Term {
    const kind = args.reduce((k, a) => k | a.kind, CONST);
    const key = `${op}(${args.map((a) => this.ids.get(a)).join()})`;
    return this.term(key, kind, op, args, unit);
  }

  private value(v: Value): Term {
    if (v.type === "calc") return this.expr(v.expr);
    if (v.type === "number") return this.constant(v.value, "");
    if (v.type === "length") {
      const n = toCanonical(v.value, v.unit);
      const angle = ["deg", "rad", "grad", "turn"].includes(v.unit);
      return this.constant(n, angle ? "deg" : v.unit);
    }
    if (v.type === "keyword") {
      const c = calcConstant(v.value);
      if (c) return this.constant(c.value, "");
    }
    if (v.type === "random") return this.random(v);
    if (v.type === "variable") {
      if (v.name === "--source-x" || v.name === "--source-y") {
        const axis = v.name === "--source-x" ? "x" : "y";
        return this.term(v.name, FIXED, "leaf", [], "px", {
          fill: (i) => this.source?.[axis][i] ?? 0,
        });
      }
      this.readsOutside = true;
      return this.term(`v${v.name}`, UNIFORM, "leaf", [], "", {
        read: (env) => env.variable(v),
      });
    }
    const path = inputPathOf(v);
    if (path !== null) {
      this.inputs.add(path);
      if (path !== "time") this.readsOutside = true;
      return this.term(`i${path}`, UNIFORM, "leaf", [], "", {
        read: (env) => (path === "time" ? env.time : env.input(path)),
      });
    }
    throw new Error(`particles: can't use a ${v.type} in a grain formula`);
  }

  // `ident` was set to the call site by the builder, so var() reuse shares one roll.
  private random(v: RandomValue): Term {
    const base = (this.seed ^ hashString(v.ident ?? "")) >>> 0;
    const roll = this.term(`r${base}`, FIXED, "leaf", [], "", {
      fill: (i) => rand01((base + Math.imul(i + 1, 0x9e3779b1)) >>> 0),
    });
    const min = this.value(v.min);
    const span = this.node("-", [this.value(v.max), min], min.unit);
    if (!v.step)
      return this.node(
        "+",
        [min, this.node("*", [roll, span], span.unit)],
        span.unit,
      );
    const step = this.value(v.step);
    const buckets = this.node("floor", [this.node("/", [span, step], "")], "");
    const pick = this.node(
      "floor",
      [
        this.node(
          "*",
          [roll, this.node("+", [buckets, this.constant(1, "")], "")],
          "",
        ),
      ],
      "",
    );
    return this.node(
      "+",
      [min, this.node("*", [pick, step], step.unit)],
      span.unit,
    );
  }

  private expr(e: CalcExpr): Term {
    if (e.type === "calc-operand") return this.value(e.value);
    if (e.type === "calc-binary") {
      const l = this.expr(e.left);
      const r = this.expr(e.right);
      // A ratio of two units has none.
      const ratio = e.op === "/" && l.unit && r.unit;
      return this.node(e.op, [l, r], ratio ? "" : l.unit || r.unit);
    }
    if (e.name === "sibling-count") return this.constant(this.total, "");
    if (e.name === "sibling-index")
      return this.term("index", FIXED, "leaf", [], "", { fill: (i) => i + 1 });
    const args = e.args.map((a) => this.expr(a));
    // The unit any argument has, as in evalCalcFunction.
    const shared = args.find((a) => a.unit)?.unit ?? "";
    if (TRIG.has(e.name)) {
      const rad =
        args[0].unit === "deg"
          ? this.node("*", [args[0], this.constant(RAD, "")], "")
          : args[0];
      return this.node(e.name, [rad], "");
    }
    if (e.name === "hypot" && args.length === 1)
      return this.node("abs", args, shared);
    // Folded pairwise so every kernel takes at most two inputs.
    if (e.name === "min" || e.name === "max" || e.name === "hypot")
      return args.reduce((a, b) => this.node(e.name, [a, b], shared));
    if (e.name === "clamp")
      return this.node(
        "max",
        [args[0], this.node("min", [args[1], args[2]], shared)],
        shared,
      );
    if (e.name === "round") {
      const step = args[1] ?? this.constant(1, "");
      const op = {
        nearest: "nearest",
        up: "ceil",
        down: "floor",
        "to-zero": "trunc",
      }[e.strategy ?? "nearest"];
      const q = this.node(op, [this.node("/", [args[0], step], "")], "");
      return this.node("*", [q, step], shared);
    }
    if (e.name === "log" && args[1])
      return this.node(
        "/",
        [this.node("log", [args[0]], ""), this.node("log", [args[1]], "")],
        "",
      );
    const unit = TO_ANGLE.has(e.name)
      ? "deg"
      : UNITLESS.has(e.name)
        ? ""
        : shared;
    return this.node(e.name, args, unit);
  }

  // ---- run ----

  /** Work out this frame's grains on the CPU, into `out`. */
  update(env: ParticleEnv): void {
    this.updateUniforms(env);
    if (!this.columns) this.prepareColumns();
    if (!this.allocated) {
      this.allocated = true;
      for (const p of PARTICLE_PROPS)
        this.out[p] = new Float64Array(this.count);
      this.eachRoot((r, dst) => {
        if (r.col) dst.set(r.col);
      });
    }
    if (ParticleField.useFused && this.fused === undefined)
      this.fused = this.fuse();
    if (this.fused) this.fused(this.count, this.out);
    else {
      const live = this.terms.filter((t) => t.kind === LIVE);
      for (let at = 0; at < this.count; at += BLOCK) {
        const n = Math.min(BLOCK, this.count - at);
        for (const t of live) run(t, at, n);
        this.eachRoot((r, dst) => {
          if (r.kind === LIVE)
            for (let i = 0; i < n; i++) dst[at + i] = r.buf[i];
        });
      }
    }
    this.eachRoot((r, dst) => {
      if (r.kind <= UNIFORM) dst.fill(r.buf[0]);
    });
  }

  private eachRoot(fn: (root: Term, dst: Float64Array) => void): void {
    PARTICLE_PROPS.forEach((p, k) => {
      fn(this.roots[k], this.out[p]);
    });
  }

  /** The per-frame values every grain shares; all a GPU needs once its buffers are up. */
  updateUniforms(env: ParticleEnv): void {
    const from = this.ready ? UNIFORM : CONST;
    if (!this.ready) {
      const size = Math.max(1, Math.min(BLOCK, this.count));
      for (const t of this.terms) t.buf = new Float64Array(size);
    }
    this.ready = true;
    for (const t of this.terms) {
      if (t.kind < from || t.kind > UNIFORM) continue;
      if (!t.read) run(t, 0, 1);
      t.buf.fill(t.read ? t.read(env) : t.buf[0]);
    }
  }

  /** Fixed terms the moving ones read, or that are a property themselves. */
  private fixedInputs(): Term[] {
    const used = new Set(this.roots);
    for (const t of this.terms)
      if (t.kind === LIVE) for (const a of t.args) used.add(a);
    return this.terms.filter((t) => t.kind === FIXED && used.has(t));
  }

  // Terms that never change are worked out once; only those still read are kept.
  private prepareColumns(): void {
    const fixed = this.terms.filter((t) => t.kind === FIXED);
    const kept = this.fixedInputs().map(
      (t) => [t, new Float64Array(this.count)] as const,
    );
    for (let at = 0; at < this.count; at += BLOCK) {
      const n = Math.min(BLOCK, this.count - at);
      for (const t of fixed) {
        if (t.fill)
          for (let i = 0; i < n; i++) t.buf[i] = t.fill(this.grainAt(at + i));
        else run(t, at, n);
      }
      for (const [t, col] of kept)
        col.set(n === BLOCK ? t.buf : t.buf.subarray(0, n), at);
    }
    for (const [t, col] of kept) t.col = col;
    this.columns = true;
  }

  /** The formulas as GLSL; call after `updateUniforms`. */
  shader(): GrainShader {
    const id = (t: Term) => `t${this.ids.get(t)}`;
    const fixed = this.fixedInputs();
    const uniforms = this.terms.filter((t) => t.kind <= UNIFORM);
    const live = this.terms.filter((t) => t.kind === LIVE);
    return {
      uniforms: uniforms.map((t) => ({ name: id(t), read: () => t.buf[0] })),
      fixed: fixed.map(id),
      columns: () => {
        if (!this.columns) this.prepareColumns();
        const cols = fixed.map((t) => t.col!);
        // The GPU has its own copy; the CPU path rebuilds them if it is ever needed.
        for (const t of fixed) t.col = null;
        this.columns = false;
        this.fused = undefined;
        this.allocated = false;
        return cols;
      },
      body: live
        .map((t) => {
          const [a, b] = t.args;
          return `float ${id(t)}=${GLSL(t.op, id(a), b && id(b))};`;
        })
        .join("\n"),
      roots: Object.fromEntries(
        PARTICLE_PROPS.map((p, k) => [p, id(this.roots[k])]),
      ) as GrainShader["roots"],
    };
  }

  /** All live terms as one generated loop; null where the page's CSP forbids generated code. */
  private fuse(): ((n: number, out: object) => void) | null {
    const name = (t: Term) =>
      t.kind === FIXED ? `c${this.ids.get(t)}[i]` : `t${this.ids.get(t)}`;
    const used = new Set<Term>();
    const body: string[] = [];
    for (const t of this.terms) {
      if (t.kind !== LIVE) continue;
      const [a, b] = t.args;
      for (const x of t.args) if (x.kind !== LIVE) used.add(x);
      body.push(`const ${name(t)}=${FUSED(t.op, name(a), b && name(b))};`);
    }
    PARTICLE_PROPS.forEach((_, k) => {
      if (this.roots[k].kind === LIVE)
        body.push(`o${k}[i]=${name(this.roots[k])};`);
    });
    const inputs = [...used];
    const head = inputs.map((t, k) =>
      t.kind === FIXED
        ? `const c${this.ids.get(t)}=ins[${k}];`
        : `const t${this.ids.get(t)}=ins[${k}][0];`,
    );
    const outs = PARTICLE_PROPS.map((p, k) => `const o${k}=out["${p}"];`);
    try {
      const f = new Function(
        "ins",
        "rare",
        "n",
        "out",
        `${head.join("")}${outs.join("")}for(let i=0;i<n;i++){${body.join("")}}`,
      );
      const ins = inputs.map((t) => t.col ?? t.buf);
      return (n, out) => f(ins, RARE, n, out);
    } catch {
      return null;
    }
  }
}

/** One term as a JS expression, matching `run`. */
function FUSED(op: string, a: string, b = ""): string {
  switch (op) {
    case "+":
    case "-":
    case "*":
    case "/":
      return `${a}${op}${b}`;
    case "min":
    case "max":
    case "pow":
      return `Math.${op}(${a},${b})`;
    case "atan2":
      return `Math.atan2(${a},${b})/${RAD}`;
    case "mod":
      return `${a}-${b}*Math.floor(${a}/${b})`;
    case "rem":
      return `${a}%${b}`;
    case "hypot":
      return `Math.sqrt(${a}*${a}+${b}*${b})`;
    case "sin":
    case "cos":
    case "floor":
    case "sqrt":
    case "exp":
    case "abs":
      return `Math.${op}(${a})`;
    default:
      return `rare.${op}(${a})`;
  }
}

/** One term as a GLSL expression; `power` is defined by the shader. */
function GLSL(op: string, a: string, b = ""): string {
  switch (op) {
    case "+":
    case "-":
    case "*":
    case "/":
      return `${a}${op}${b}`;
    case "min":
    case "max":
    case "mod":
      return `${op}(${a},${b})`;
    case "rem":
      return `${a}-${b}*trunc(${a}/${b})`;
    case "pow":
      return `power(${a},${b})`;
    case "hypot":
      return `length(vec2(${a},${b}))`;
    case "atan2":
      return `degrees(atan(${a},${b}))`;
    case "asin":
    case "acos":
    case "atan":
      return `degrees(${op}(${a}))`;
    case "nearest":
      return `floor(${a}+0.5)`;
    default:
      return `${op}(${a})`;
  }
}

/** One kernel over one block; plain loops so the engine can optimise each. */
function run(t: Term, at: number, n: number): void {
  const o = t.buf;
  const [A, B] = t.args;
  const a = A.col ?? A.buf;
  const i0 = A.col ? at : 0;
  const b = B ? (B.col ?? B.buf) : a;
  const j0 = B?.col ? at : 0;
  let i = 0;
  switch (t.op) {
    case "+":
      for (; i < n; i++) o[i] = a[i0 + i] + b[j0 + i];
      return;
    case "-":
      for (; i < n; i++) o[i] = a[i0 + i] - b[j0 + i];
      return;
    case "*":
      for (; i < n; i++) o[i] = a[i0 + i] * b[j0 + i];
      return;
    case "/":
      for (; i < n; i++) o[i] = a[i0 + i] / b[j0 + i];
      return;
    case "min":
      for (; i < n; i++) o[i] = Math.min(a[i0 + i], b[j0 + i]);
      return;
    case "max":
      for (; i < n; i++) o[i] = Math.max(a[i0 + i], b[j0 + i]);
      return;
    case "mod":
      for (; i < n; i++) {
        const d = b[j0 + i];
        o[i] = a[i0 + i] - d * Math.floor(a[i0 + i] / d);
      }
      return;
    case "rem":
      for (; i < n; i++) o[i] = a[i0 + i] % b[j0 + i];
      return;
    case "hypot":
      for (; i < n; i++) o[i] = Math.sqrt(a[i0 + i] ** 2 + b[j0 + i] ** 2);
      return;
    case "pow":
      for (; i < n; i++) o[i] = a[i0 + i] ** b[j0 + i];
      return;
    case "atan2":
      for (; i < n; i++) o[i] = Math.atan2(a[i0 + i], b[j0 + i]) / RAD;
      return;
    case "sin":
      for (; i < n; i++) o[i] = Math.sin(a[i0 + i]);
      return;
    case "cos":
      for (; i < n; i++) o[i] = Math.cos(a[i0 + i]);
      return;
    case "floor":
      for (; i < n; i++) o[i] = Math.floor(a[i0 + i]);
      return;
    case "sqrt":
      for (; i < n; i++) o[i] = Math.sqrt(a[i0 + i]);
      return;
    case "exp":
      for (; i < n; i++) o[i] = Math.exp(a[i0 + i]);
      return;
    case "abs":
      for (; i < n; i++) o[i] = Math.abs(a[i0 + i]);
      return;
    default: {
      const f = RARE[t.op];
      for (; i < n; i++) o[i] = f(a[i0 + i]);
    }
  }
}

const RARE: Record<string, (v: number) => number> = {
  tan: Math.tan,
  asin: (v) => Math.asin(v) / RAD,
  acos: (v) => Math.acos(v) / RAD,
  atan: (v) => Math.atan(v) / RAD,
  sign: Math.sign,
  log: Math.log,
  ceil: Math.ceil,
  trunc: Math.trunc,
  nearest: Math.round,
};

/** Give each per-element random() its call site as identity, so it survives being inlined through var(); `once` settles the rest. */
export function tagRandom(
  value: Value,
  property: string,
  once: (v: RandomValue, site: string) => Value,
): Value {
  let n = 0;
  return mapValue(value, (v) => {
    if (v.type !== "random") return undefined;
    if (!v.perElement) return once(v, `${property}#${n++}`);
    // Already tagged where it was written, then inlined here through var().
    if (v.ident?.startsWith("@")) return v;
    const range = `${getNumericValue(v.min)},${getNumericValue(v.max)}`;
    return {
      ...v,
      ident: v.ident
        ? `@id:${v.ident}|${range}`
        : `@${property}|${range}|#${n++}`,
    };
  });
}

/** Spread the grains evenly over a picture's opaque pixels; `left`, `top` is where its corner lies. Null when it has none. */
export function sampleSource(
  img: { data: Uint8ClampedArray; width: number; height: number },
  scale: number,
  count: number,
  seed: number,
  left = 0,
  top = 0,
): ParticleSource | null {
  const { data, width } = img;
  const src: ParticleSource = {
    x: new Float64Array(count),
    y: new Float64Array(count),
    rgb: new Uint8Array(count * 3),
  };
  let total = 0;
  for (let p = 3; p < data.length; p += 4) total += data[p];
  if (total === 0) return null;
  let p = 0;
  let seen = data[3];
  for (let i = 0; i < count; i++) {
    const r = (k: number) =>
      rand01((seed + Math.imul(i * 3 + k, 0x9e3779b1)) >>> 0);
    const want = ((i + r(0)) / count) * total;
    while (seen < want && p * 4 + 7 < data.length) seen += data[++p * 4 + 3];
    src.x[i] = left + ((p % width) + r(1)) / scale;
    src.y[i] = top + (Math.floor(p / width) + r(2)) / scale;
    for (let c = 0; c < 3; c++) src.rgb[i * 3 + c] = data[p * 4 + c];
  }
  return src;
}
