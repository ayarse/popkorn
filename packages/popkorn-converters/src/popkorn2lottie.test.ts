import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@popkorn/parser";
import {
  AnimationScheduler,
  buildSceneGraph,
  type Matrix3x3,
  multiplyMatrices,
  type Renderer,
  RenderLoop,
} from "@popkorn/player";
import { convertLottie } from "./lottie2popkorn.js";
import {
  Converter,
  convertPopkorn,
  popkornExportWarnings,
  TOO_LARGE_TO_CHECK,
} from "./popkorn2lottie.js";

const GALLERY = join(import.meta.dir, "..", "..", "..", "examples", "popkorn");

interface Draw {
  x: number;
  y: number;
  lin: number[];
  alpha: number;
}

/** Plays `source` and records each painted primitive's world centre, linear matrix and alpha. */
function drawsAt(source: string, times: number[]): Draw[][] {
  const ast = parse(source);
  let m: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const stack: Matrix3x3[] = [];
  let alpha = 1;
  let draws: Draw[] = [];
  const rec = (cx: number, cy: number) => {
    if (alpha < 0.01) return;
    draws.push({
      x: m[0] * cx + m[1] * cy + m[2],
      y: m[3] * cx + m[4] * cy + m[5],
      lin: [m[0], m[1], m[3], m[4]],
      alpha,
    });
  };
  const impl: Partial<Renderer> = {
    beginFrame: () => {
      alpha = 1;
    },
    save: () => {
      stack.push(m);
    },
    restore: () => {
      m = stack.pop() ?? m;
    },
    transform: (t) => {
      m = multiplyMatrices(m, t);
    },
    setTransform: (t) => {
      m = t;
    },
    setOpacity: (a) => {
      alpha = a;
    },
    drawRect: (x, y, w, h) => rec(x + w / 2, y + h / 2),
    drawCircle: (cx, cy) => rec(cx, cy),
    drawEllipse: (cx, cy) => rec(cx, cy),
    // A path's start point survives the round trip; its control-hull box doesn't.
    drawPath: (cmds) => {
      const m0 = cmds[0];
      if (m0?.type === "M") rec(m0.x, m0.y);
    },
    // Stage-sized so group composites don't cull off-viewport subtrees.
    getWidth: () => ast.canvas?.width ?? 400,
    getHeight: () => ast.canvas?.height ?? 300,
  };
  const renderer = new Proxy(impl as Renderer, {
    get: (t, k) => (t as any)[k] ?? (() => {}),
  });
  const loop = new RenderLoop(renderer, new AnimationScheduler());
  loop.setScene(buildSceneGraph(ast));
  loop.setSceneSize(ast.canvas?.width ?? 400, ast.canvas?.height ?? 300);
  loop.getVariableResolver().setVariables(ast.variables);
  if (ast.canvas?.background) loop.setBackgroundColor(ast.canvas.background);
  return times.map((t) => {
    draws = [];
    loop.seek(t);
    return draws;
  });
}

/** Port of lottie-web 5.12.2 BezierEaser: Float32 sample table, 4 Newton steps, 10 bisections. */
const easings = new Map<string, (x: number) => number>();
function lottieEasing(x1: number, y1: number, x2: number, y2: number) {
  const key = `${x1}_${y1}_${x2}_${y2}`;
  const hit = easings.get(key);
  if (hit) return hit;
  const A = (a1: number, a2: number) => 1 - 3 * a2 + 3 * a1;
  const B = (a1: number, a2: number) => 3 * a2 - 6 * a1;
  const C = (a1: number) => 3 * a1;
  const calc = (t: number, a1: number, a2: number) =>
    ((A(a1, a2) * t + B(a1, a2)) * t + C(a1)) * t;
  const slope = (t: number) =>
    3 * A(x1, x2) * t * t + 2 * B(x1, x2) * t + C(x1);
  const table = new Float32Array(11);
  for (let i = 0; i < 11; i++) table[i] = calc(i * 0.1, x1, x2);
  const tForX = (x: number) => {
    let start = 0;
    let cur = 1;
    for (; cur !== 10 && table[cur] <= x; ++cur) start += 0.1;
    --cur;
    const dist = (x - table[cur]) / (table[cur + 1] - table[cur]);
    let t = start + dist * 0.1;
    const s0 = slope(t);
    if (s0 >= 0.001) {
      for (let i = 0; i < 4; i++) {
        const s = slope(t);
        if (s === 0) return t;
        t -= (calc(t, x1, x2) - x) / s;
      }
      return t;
    }
    if (s0 === 0) return t;
    let lo = start;
    let hi = start + 0.1;
    let i = 0;
    let dx: number;
    do {
      t = lo + (hi - lo) / 2;
      dx = calc(t, x1, x2) - x;
      if (dx > 0) hi = t;
      else lo = t;
    } while (Math.abs(dx) > 1e-7 && ++i < 10);
    return t;
  };
  const get = (x: number) => {
    if (x1 === y1 && x2 === y2) return x;
    if (x === 0) return 0;
    if (x === 1) return 1;
    return calc(tForX(x), y1, y2);
  };
  easings.set(key, get);
  return get;
}

/** Port of lottie-web's keyframed `interpolateValue` (scalar handles; Float32 for vectors and shapes). */
function evalLottie(k: any[], f: number): number[] {
  const flat = (s: any): number[] =>
    s[0]?.v ? [...s[0].v.flat(), ...s[0].i.flat(), ...s[0].o.flat()] : s;
  const len = k.length - 1;
  let i = 0;
  let a = k[0];
  let b = k[1];
  for (;;) {
    a = k[i];
    b = k[i + 1];
    if (i === len - 1 && f >= b.t) {
      if (a.h) a = b;
      break;
    }
    if (b.t > f || i >= len - 1) break;
    i++;
  }
  if (a.to || a.ti) throw new Error("spatial to/ti keys are not exported");
  if (a.o && Array.isArray(a.o.x))
    throw new Error("per-dimension handles are not exported");
  const s0 = flat(a.s);
  const s1 = flat(b.s ?? a.e);
  let perc = 0;
  if (a.h !== 1)
    perc =
      f >= b.t
        ? 1
        : f < a.t
          ? 0
          : lottieEasing(a.o.x, a.o.y, a.i.x, a.i.y)((f - a.t) / (b.t - a.t));
  const v = s0.map((x, d) => (a.h === 1 ? x : x + (s1[d] - x) * perc));
  return v.length > 1 || a.s[0]?.v ? Array.from(Float32Array.from(v)) : v;
}

/** Worst error per property name between reduced keys and every sampled frame. */
function fidelity(source: string, fps?: number): Record<string, number> {
  const run = (reduce: boolean) => {
    const c = new Converter();
    c.reduce = reduce;
    return c.convert(source, fps ? { fps } : {}) as any;
  };
  const worst: Record<string, number> = {};
  const flat = (s: any): number[] =>
    s[0]?.v ? [...s[0].v.flat(), ...s[0].i.flat(), ...s[0].o.flat()] : s;
  const walk = (a: any, b: any, name: string) => {
    if (!a || typeof a !== "object") return;
    if (a.a === 1 && Array.isArray(a.k)) {
      const ka = a.k.map((k: any) => ({ ...k, s: flat(k.s) }));
      for (const kb of b.k) {
        const want = flat(kb.s);
        const got = evalLottie(ka, kb.t);
        for (let d = 0; d < want.length; d++)
          worst[name] = Math.max(worst[name] ?? 0, Math.abs(want[d] - got[d]));
      }
      return;
    }
    for (const key in a) walk(a[key], b?.[key], key);
  };
  walk(run(true).layers, run(false).layers, "");
  return worst;
}

function roundTrip(source: string) {
  const { lottie, warnings } = convertPopkorn(source);
  const back = convertLottie(JSON.parse(JSON.stringify(lottie)));
  return { lottie: lottie as any, warnings, css: back.css };
}

describe("popkorn2lottie", () => {
  test("static scene emits static values and a background", () => {
    const { lottie, warnings } = roundTrip(`
      :root { width: 100px; height: 80px; background: #102030; }
      #box { type: rect; x: 10px; y: 20px; width: 30px; height: 10px; fill: #ff0000; }
    `);
    expect(warnings).toEqual([]);
    expect(lottie.op).toBe(1);
    const [scene, bg] = lottie.layers[0].shapes;
    expect(bg.nm).toBe("background");
    const box = scene.it[0];
    expect(box.nm).toBe("box");
    const [shape] = box.it;
    const rc = shape.it[0];
    expect(rc.ty).toBe("rc");
    expect(rc.p).toEqual({ a: 0, k: [25, 25] });
    expect(rc.s).toEqual({ a: 0, k: [30, 10] });
    expect(shape.it[1]).toMatchObject({
      ty: "fl",
      c: { a: 0, k: [1, 0, 0, 1] },
    });
  });

  test("dashed circle exports as a path so the dash starts at 3 o'clock", () => {
    const { lottie } = roundTrip(`
      #c { type: circle; cx: 50px; cy: 50px; r: 40px; stroke: #fff; stroke-width: 4; stroke-dasharray: 100 200; }
    `);
    const [shape] = lottie.layers[0].shapes[0].it[0].it;
    expect(shape.it[0].ty).toBe("sh");
    expect(shape.it[0].ks.k.v[0]).toEqual([90, 50]);
  });

  const node = (src: string) => {
    const { lottie, warnings } = convertPopkorn(src) as {
      lottie: any;
      warnings: string[];
    };
    const g = lottie.layers[0].shapes[0].it[0];
    return { lottie, warnings, shape: g.it[0].it, tr: g.it.at(-1) };
  };

  test("infinite animation's last frame samples before the loop wraps", () => {
    const { tr } = node(`
      #s { type: rect; width: 10px; height: 10px; fill: #0f0; animation: mv 1s linear infinite; }
      @keyframes mv { from { transform: translate(0px, 0px); } to { transform: translate(50px, 0px); } }
    `);
    expect(tr.p.k.at(-1).s).toEqual([50, 0]);
  });

  test("rx alone rounds both corner axes", () => {
    const { shape } = node(
      `#r { type: rect; width: 40px; height: 20px; rx: 8px; fill: #f00; }`,
    );
    expect(shape[0]).toMatchObject({ ty: "rc", r: { k: 8 } });
  });

  test("corner radii that only start to change later are exported", () => {
    const { shape, warnings } = node(
      `#r { type: rect; width: 40px; height: 20px; fill: #f00; animation: k 1s; }
      @keyframes k { 50% { border-top-left-radius: 0px; } 100% { border-top-left-radius: 8px; } }`,
    );
    expect(warnings).toEqual([]);
    expect(shape[0].ty).toBe("sh");
    const last = shape[0].ks.k.at(-1).s[0];
    expect(last.v.some(([x]: number[]) => Math.abs(x - 8) < 0.1)).toBe(true);
  });

  test("oval rect corners export as the exact path", () => {
    const { shape, warnings } = node(
      `#r { type: rect; width: 40px; height: 20px; rx: 12px; ry: 4px; fill: #f00; }`,
    );
    expect(warnings).toEqual([]);
    expect(shape[0].ty).toBe("sh");
    expect(shape[0].ks.k.v).toEqual([
      [12, 0],
      [28, 0],
      [40, 4],
      [40, 16],
      [28, 20],
      [12, 20],
      [0, 16],
      [0, 4],
    ]);
  });

  test("backwards trim exports an empty window, not Lottie's swapped one", () => {
    const { shape } = node(
      `#c { type: circle; cx: 50px; cy: 50px; r: 20px; stroke: #f00; stroke-width: 2; trim-start: 0.8; trim-end: 0.2; }`,
    );
    const tm = shape.find((i: any) => i.ty === "tm");
    expect([tm.s.k, tm.e.k]).toEqual([80, 80]);
  });

  test("trim-mode maps to tm.m and survives the round trip", () => {
    for (const [mode, m] of [
      ["simultaneous", 1],
      ["sequential", 2],
    ] as const) {
      const src = `#p { type: path; d: "M0 0 L10 0 M0 20 L30 20"; stroke: #f00; stroke-width: 2; trim-end: 50%; trim-mode: ${mode}; }`;
      const { shape, lottie } = node(src);
      expect(shape.find((i: any) => i.ty === "tm").m).toBe(m);
      expect(shape.filter((i: any) => i.ty === "sh").length).toBe(2);
      const back = convertLottie(lottie).css;
      expect(back.includes("trim-mode: sequential")).toBe(m === 2);
    }
  });

  test("single-curve closed path keeps its one-vertex contour", () => {
    const { shape } = node(
      `#p { type: path; d: "M 50 10 C 90 90 10 90 50 10 Z"; fill: #f00; }`,
    );
    expect(shape[0].ty).toBe("sh");
    expect(shape[0].ks.k).toMatchObject({ c: true, v: [[50, 10]] });
  });

  test("mask source under a hidden ancestor still mattes", () => {
    const { lottie } = node(`
      #defs { type: group; display: none;
        > #m { type: circle; cx: 50px; cy: 50px; r: 20px; fill: #fff; }
      }
      #g { type: group; mask: #m alpha;
        > #r { type: rect; width: 100px; height: 100px; fill: #0f0; }
      }
    `);
    const defs = lottie.layers[0].shapes[0].it[0];
    expect(defs.nm).toBe("defs");
    expect(defs.it.at(-1).o.k).toBe(100);
  });

  test("clip-path splits layers and masks in scene space; nested clips intersect", () => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 200px; height: 100px; }
      #a { type: rect; width: 10px; height: 10px; fill: #f00; }
      #g { type: group; transform: translate(50px, 0px); clip-path: circle(10 at 5 5);
        > #r { type: rect; width: 20px; height: 20px; fill: #0f0; }
        > #in { type: rect; width: 8px; height: 8px; fill: #00f; clip-path: inset(2px); }
      }
      #c { type: rect; width: 10px; height: 10px; fill: #fff; }
    `) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([]);
    expect(lottie.layers.map((l: any) => l.nm)).toEqual([
      "scene",
      "#g #in",
      "#g",
      "scene",
    ]);
    expect(lottie.layers.map((l: any) => l.ind)).toEqual([1, 2, 3, 4]);
    const [outer, inner] = lottie.layers[1].masksProperties;
    expect(outer.mode).toBe("a");
    expect(inner.mode).toBe("i");
    const xs = (m: any) => m.pt.k.v.map((p: number[]) => p[0]);
    expect(Math.min(...xs(outer))).toBeCloseTo(45, 3);
    expect(Math.max(...xs(outer))).toBeCloseTo(65, 3);
    expect(inner.pt.k.v).toEqual([
      [52, 2],
      [56, 2],
      [56, 6],
      [52, 6],
    ]);
    expect(lottie.layers[2].masksProperties).toHaveLength(1);
    expect(lottie.layers[0].masksProperties).toBeUndefined();
  });

  test("mask exports as a track matte placed where the walk paints the source", () => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 200px; height: 100px; }
      #src { type: group; transform: translate(30px, 0px);
        > #dot { type: circle; cx: 5px; cy: 5px; r: 5px; fill: #fff; }
      }
      #g { type: group; transform: translate(50px, 0px); mask: #src luminance-invert;
        > #r { type: rect; width: 20px; height: 20px; fill: #0f0; }
      }
    `) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([]);
    const [matte, content, ...rest] = lottie.layers;
    expect(rest).toEqual([]);
    expect(matte).toMatchObject({ nm: "matte #src", td: 1, ind: 1 });
    expect(content).toMatchObject({ nm: "#g", tt: 4, tp: 1, ind: 2 });
    const root = matte.shapes[0];
    const src = root.it[0];
    expect(src.nm).toBe("src");
    expect(src.it.at(-1).p.k).toEqual([30, 0]);
    expect(src.it[0].nm).toBe("dot");
  });

  test("decomposes rotate/scale around transform-origin with anchor = origin", () => {
    const { lottie } = roundTrip(`
      :root { width: 200px; height: 200px; }
      #b { type: rect; x: 0px; y: 0px; width: 40px; height: 20px; fill: #fff;
           transform: translate(50px, 60px) rotate(30deg) scale(2, 0.5);
           transform-origin: 50% 50%; }
    `);
    const tr = lottie.layers[0].shapes[0].it[0].it.at(-1);
    expect(tr.a.k).toEqual([20, 10]);
    expect(tr.p.k).toEqual([70, 70]);
    expect(tr.r.k).toBeCloseTo(30, 3);
    expect(tr.s.k[0]).toBeCloseTo(200, 3);
    expect(tr.s.k[1]).toBeCloseTo(50, 3);
    expect(tr.sk.k).toBeCloseTo(0, 3);
  });

  test("linear motion collapses to its endpoints; rotation unwraps past 180", () => {
    const { lottie } = roundTrip(`
      :root { width: 200px; height: 200px; }
      #b { type: circle; r: 5px; fill: #fff; animation: go 1s linear; }
      @keyframes go {
        from { transform: translate(0px, 0px) rotate(0deg); }
        to { transform: translate(100px, 0px) rotate(350deg); }
      }
    `);
    expect(lottie.op).toBe(30);
    const tr = lottie.layers[0].shapes[0].it[0].it.at(-1);
    expect(tr.p.k.map((k: any) => k.t)).toEqual([0, 30]);
    expect(tr.p.k[1].s).toEqual([100, 0]);
    expect(tr.r.k.at(-1).s[0]).toBeCloseTo(350, 3);
  });

  test("paint order follows z-index (topmost first in Lottie)", () => {
    const { lottie } = roundTrip(`
      :root { width: 100px; height: 100px; }
      #a { type: circle; r: 5px; fill: #f00; z-index: 2; }
      #b { type: circle; r: 5px; fill: #0f0; }
      #c { type: circle; r: 5px; fill: #00f; }
    `);
    const names = lottie.layers[0].shapes[0].it
      .slice(0, -1)
      .map((g: any) => g.nm);
    expect(names).toEqual(["a", "c", "b"]);
  });

  test("unsupported features warn with ids", () => {
    const { warnings } = roundTrip(`
      :root { width: 100px; height: 100px; }
      #t { type: text; content: "hi"; fill: #fff; }
      #g { type: circle; r: 5px; fill: #fff; filter: brightness(2); }
      #h { type: circle; r: 5px; fill: #fff; filter: blur(2px) brightness(2); }
    `);
    expect(warnings).toContain("text not exported: #t");
    expect(warnings).toContain("filter/box-shadow not exported: #g, #h");
  });

  test("interactive states, @machine/:state(), and transition warn", () => {
    const hover = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #btn { type: rect; width: 20px; height: 20px; fill: #fff; &:hover { fill: #f00; } }
    `);
    expect(hover.warnings).toContain("interactive states not exported: #btn");

    const machine = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      @machine lamp {
        initial: off;
        state off { to: on on click(#lamp); }
        state on { to: off on click(#lamp); }
      }
      #lamp {
        type: circle; cx: 50px; cy: 50px; r: 20px; fill: #333;
        &:state(on) { fill: #ff0; }
      }
    `);
    expect(
      machine.warnings.some((w) =>
        w.startsWith("interactive states not exported:"),
      ),
    ).toBe(true);
    expect(machine.warnings.some((w) => w.includes("#lamp"))).toBe(true);

    const trans = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #card { type: rect; width: 40px; height: 20px; fill: #fff; transition: fill 200ms ease; &:hover { fill: #f00; } }
    `);
    expect(trans.warnings).toContain("transitions not exported: #card");
  });

  const blurOf = (l: any) => l.ef?.[0]?.ef[0].v;

  test("blur() exports its own layer with a world-scaled Gaussian Blur", () => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #a { type: rect; width: 10px; height: 10px; fill: #f00; }
      #g { type: group; transform: scale(2); opacity: 0.5;
        > #b { type: circle; r: 5px; fill: #fff; filter: blur(3px); }
      }
      #c { type: rect; width: 10px; height: 10px; fill: #00f; }
    `) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([]);
    expect(lottie.layers.map((l: any) => l.nm)).toEqual([
      "scene",
      "#b",
      "scene",
    ]);
    const [fx] = lottie.layers[1].ef;
    expect(fx).toMatchObject({ ty: 29, mn: "ADBE Gaussian Blur 2", en: 1 });
    expect(blurOf(lottie.layers[1]).k).toBeCloseTo(20, 3);
    expect(lottie.layers[0].ef).toBeUndefined();
    const g = lottie.layers[1].shapes[0].it[0];
    expect(g.nm).toBe("g");
    expect(g.it.at(-1).o.k).toBe(50);
  });

  test("animated blur radius animates Blurriness", () => {
    const { lottie } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #b { type: circle; r: 5px; fill: #fff; animation: f 1s linear; }
      @keyframes f { from { filter: blur(0px); } to { filter: blur(6px); } }
    `) as { lottie: any };
    const v = blurOf(lottie.layers[0]);
    expect(v.a).toBe(1);
    expect(v.k[0].s[0]).toBeCloseTo(0, 3);
    expect(v.k.at(-1).s[0]).toBeCloseTo(20, 1);
  });

  test("clip-path on a blurred node warns; an ancestor clip does not", () => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #g { type: group; clip-path: inset(1px);
        > #b { type: circle; r: 5px; fill: #fff; filter: blur(1px); clip-path: inset(2px); }
      }
    `) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([
      "clip-path/mask under a blur exported with a sharp edge: #b",
    ]);
    expect(lottie.layers[0].masksProperties).toHaveLength(2);
    expect(lottie.layers[0].ef).toHaveLength(1);
  });

  test("path morph animates one sh with compatible vertices", () => {
    const { lottie } = roundTrip(`
      :root { width: 100px; height: 100px; }
      #p { type: path; d: "M0 0 L10 0 L10 10 Z"; fill: #fff; animation: m 1s ease-in-out; }
      @keyframes m { to { d: "M0 0 L20 0 L20 20 Z"; } }
    `);
    const sh = lottie.layers[0].shapes[0].it[0].it[0].it[0];
    expect(sh.ty).toBe("sh");
    expect(sh.ks.a).toBe(1);
    expect(sh.ks.k[0].s[0].v).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    expect(sh.ks.k.at(-1).s[0].v).toEqual([
      [0, 0],
      [20, 0],
      [20, 20],
    ]);
  });

  test("step-end exports one hold key per step and no interpolated in-between", () => {
    const { lottie } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      @keyframes k {
        0% { transform: translate(0px, 0px); fill: #ff0000; animation-timing-function: step-end; }
        50% { transform: translate(50px, 0px); fill: #0000ff; animation-timing-function: step-end; }
        100% { transform: translate(0px, 0px); fill: #ff0000; }
      }
      #a { type: rect; width: 20px; height: 20px; fill: #ff0000; animation: k 2s linear infinite; }
    `) as { lottie: any };
    const g = lottie.layers[0].shapes[0].it[0];
    for (const p of [g.it.at(-1).p, g.it[0].it[1].c]) {
      const holds = p.k.filter((k: any) => k.h === 1);
      expect(holds).toHaveLength(1);
      expect(holds[0].o).toBeUndefined();
      expect(holds[0].i).toBeUndefined();
      const next = p.k[p.k.indexOf(holds[0]) + 1];
      // The step lands on frame 30 (1s at 30fps); 31 if the player samples a frame late.
      expect([30, 31]).toContain(next.t);
      for (let f = holds[0].t; f < next.t; f += 0.5)
        expect(evalLottie(p.k, f)).toEqual(holds[0].s);
      expect(p.k.every((k: any) => k.s.length === holds[0].s.length)).toBe(
        true,
      );
    }
  });

  test("a cubic-bezier tween fits one eased key pair within tolerance", () => {
    const src = `
      :root { width: 100px; height: 100px; }
      @keyframes k { 0% { transform: translate(0px, 0px); } 100% { transform: translate(80px, 40px); } }
      #a { type: rect; width: 20px; height: 20px; fill: #f00; animation: k 2s cubic-bezier(.6, 0, .4, 1); }
    `;
    const { lottie } = convertPopkorn(src) as { lottie: any };
    const p = lottie.layers[0].shapes[0].it[0].it.at(-1).p;
    expect(p.k).toHaveLength(2);
    expect(typeof p.k[0].o.x).toBe("number");
    expect(fidelity(src).p).toBeLessThan(0.051);
  });

  test("eased keys reproduce every sampled frame of round-tripped Lottie files", () => {
    for (const f of ["bouncy_ball.json", "Shapes.json", "success.json"]) {
      const j = JSON.parse(
        readFileSync(join(GALLERY, "..", "lottie", f), "utf8"),
      );
      const worst = fidelity(convertLottie(j).css, j.fr);
      for (const [k, err] of Object.entries(worst))
        expect(err).toBeLessThan(k === "o" ? 0.26 : 0.051);
    }
  });

  test("eased opacity and stroke width never leave their domain between frames", () => {
    // lottie-web canvas assigns raw opacity to globalAlpha, so a -0.2 overshoot keeps the previous alpha.
    const j = JSON.parse(
      readFileSync(join(GALLERY, "..", "lottie", "success.json"), "utf8"),
    );
    const sources: [string, number?][] = [
      [convertLottie(j).css, j.fr],
      [readFileSync(join(GALLERY, "04-symbols-and-motion-path.css"), "utf8")],
    ];
    const bad: string[] = [];
    const walk = (o: any, parent: any, key: string, at: string) => {
      if (!o || typeof o !== "object") return;
      const [lo, hi] =
        key === "o" && parent?.ty !== "tm"
          ? [0, 100]
          : key === "w"
            ? [0, Number.POSITIVE_INFINITY]
            : [];
      if (lo !== undefined && o.a === 1) {
        for (let f = o.k[0].t; f <= o.k.at(-1).t; f += 1 / 16) {
          const v = evalLottie(o.k, f)[0];
          if (v < lo || v > hi) bad.push(`${at}.${key}@${f}=${v}`);
        }
        return;
      }
      for (const k in o) walk(o[k], o, k, o.nm ? `${at}/${o.nm}` : at);
    };
    for (const [src, fps] of sources)
      walk(convertPopkorn(src, fps ? { fps } : {}).lottie, null, "", "");
    expect(bad.slice(0, 5)).toEqual([]);
    // The koi pond samples a 24s loop across a few hundred nodes.
  }, 30_000);

  test("no shape-group transform carries split position", () => {
    const lottie = (f: string) => {
      const j = JSON.parse(
        readFileSync(join(GALLERY, "..", "lottie", f), "utf8"),
      );
      return convertPopkorn(convertLottie(j).css, { fps: j.fr }).lottie;
    };
    const split: string[] = [];
    const walk = (o: any, at: string) => {
      if (!o || typeof o !== "object") return;
      if (o.ty === "tr" && (o.p?.s || o.px)) split.push(at);
      for (const k in o) walk(o[k], at);
    };
    walk(lottie("success.json"), "success");
    walk(lottie("Shapes.json"), "Shapes");
    const sym = readFileSync(
      join(GALLERY, "04-symbols-and-motion-path.css"),
      "utf8",
    );
    walk(convertPopkorn(sym).lottie, "04");
    expect(split).toEqual([]);
  }, 60_000);

  test("a closing trim and a fade to 0 land exactly on every frame", () => {
    const src = `
      :root { width: 100px; height: 100px; }
      @keyframes close { 0% { trim-start: 0%; } 60%, 100% { trim-start: 60%; } }
      @keyframes fade { 0% { opacity: 1; } 55%, 100% { opacity: 0; } }
      #c { type: circle; cx: 50px; cy: 50px; r: 30px; stroke: #f00; stroke-width: 6;
        stroke-linecap: round; trim-end: 60%; animation: close 3s ease-out; }
      #r { type: rect; width: 20px; height: 20px; fill: #0f0; animation: fade 3s ease-in; }
    `;
    const run = (reduce: boolean) => {
      const c = new Converter();
      c.reduce = reduce;
      return c.convert(src) as any;
    };
    const [got, want] = [run(true), run(false)];
    const find = (o: any, pick: (x: any) => any): any => {
      if (!o || typeof o !== "object") return;
      const hit = pick(o);
      if (hit) return hit;
      for (const k in o) {
        const r = find(o[k], pick);
        if (r) return r;
      }
    };
    const val = (p: any, f: number) => (p.a ? evalLottie(p.k, f)[0] : p.k);
    const tm = (l: any) => find(l, (o) => o.ty === "tm" && o);
    const fadeOf = (l: any) =>
      find(l, (o) => o.ty === "gr" && o.nm === "r" && o.it.at(-1).o);
    const [tg, tw] = [tm(got), tm(want)];
    const [og, ow] = [fadeOf(got), fadeOf(want)];
    let closed = 0;
    let faded = 0;
    for (let f = 0; f < got.op; f++) {
      if (val(tw.s, f) === val(tw.e, f)) {
        closed++;
        expect(val(tg.s, f)).toBe(val(tg.e, f));
      }
      if (val(ow, f) === 0) {
        faded++;
        expect(val(og, f)).toBe(0);
      }
    }
    expect(closed).toBeGreaterThan(10);
    expect(faded).toBeGreaterThan(10);
  });

  test("mix-blend-mode exports its own layer with bm", () => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #a { type: rect; width: 50px; height: 50px; fill: #f00; }
      #g { type: group; mix-blend-mode: multiply;
        > #b { type: rect; width: 50px; height: 50px; fill: #0f0; }
        > #c { type: rect; x: 20px; width: 50px; height: 50px; fill: #00f; }
      }
      #d { type: rect; width: 10px; height: 10px; fill: #fff; mix-blend-mode: plus-lighter; }
    `) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([]);
    expect(lottie.layers.map((l: any) => [l.nm, l.bm])).toEqual([
      ["#d", 16],
      ["#g", 1],
      ["scene", 0],
    ]);
  });

  test("nested blend modes keep the outermost and warn", () => {
    const { lottie, warnings } = convertPopkorn(`
      #g { type: group; mix-blend-mode: screen;
        > #b { type: rect; width: 50px; height: 50px; fill: #0f0; mix-blend-mode: difference; }
      }
    `) as { lottie: any; warnings: string[] };
    expect(lottie.layers[0].bm).toBe(2);
    expect(warnings).toEqual(["nested mix-blend-mode keeps the outermost: #b"]);
  });

  const shadowOf = (l: any) => l.ef.find((e: any) => e.ty === 25);

  test("drop-shadow exports AE Drop Shadow and round-trips", () => {
    const src = `
      :root { width: 100px; height: 100px; }
      #b { type: circle; cx: 50px; cy: 50px; r: 10px; fill: #fff; filter: drop-shadow(3px 4px 2px rgba(255, 0, 0, 0.5)); }
    `;
    const { lottie, warnings } = roundTrip(src);
    expect(warnings).toEqual([]);
    const fx = shadowOf(lottie.layers[0]);
    expect(fx).toMatchObject({ mn: "ADBE Drop Shadow", en: 1 });
    const v = fx.ef.map((e: any) => e.v.k);
    expect(v[0]).toEqual([1, 0, 0, 1]);
    expect(v[1]).toBeCloseTo(127.5, 3);
    expect(v[2]).toBeCloseTo((Math.atan2(4, 3) * 180) / Math.PI + 90, 2);
    expect(v[3]).toBeCloseTo(5, 3);
    expect(v[4]).toBeCloseTo(8, 3);
    const back = convertLottie(JSON.parse(JSON.stringify(lottie))).css;
    expect(back).toMatch(/drop-shadow\(3px 4px 2px rgba\(255, 0, 0, 0\.5\)\)/);
  });

  test("blur then drop-shadow chains both effects in order; other chains warn", () => {
    const { lottie } = convertPopkorn(
      `#b { type: circle; r: 5px; fill: #fff; filter: blur(2px) drop-shadow(1px 1px 1px #000); }`,
    ) as { lottie: any };
    expect(lottie.layers[0].ef.map((e: any) => e.ty)).toEqual([29, 25]);
    const { warnings } = convertPopkorn(
      `#b { type: circle; r: 5px; fill: #fff; filter: drop-shadow(1px 1px 1px #000) blur(2px); }`,
    );
    expect(warnings).toEqual(["filter/box-shadow not exported: #b"]);
  });

  test("stacked blurs merge, plain box-shadows export, no-op filters are silent", () => {
    const fx = (css: string) => {
      const { lottie, warnings } = convertPopkorn(
        `#b { type: circle; r: 5px; fill: #fff; ${css} }`,
      ) as { lottie: any; warnings: string[] };
      return { ef: lottie.layers[0].ef ?? [], warnings };
    };
    const blurs = fx("filter: blur(3px) blur(4px);");
    expect(blurs.warnings).toEqual([]);
    expect(blurs.ef[0].ef[0].v.k).toBeCloseTo(5 / 0.3, 2);
    const box = fx("box-shadow: 0px 4px 2px rgba(0, 0, 0, 0.5);");
    expect(box.warnings).toEqual([]);
    expect(box.ef[0].ty).toBe(25);
    expect(box.ef[0].ef[3].v.k).toBe(4);
    expect(fx("filter: brightness(1);")).toEqual({ ef: [], warnings: [] });
    for (const lost of ["0px 4px 2px 3px #000", "inset 0px 4px 2px #000"])
      expect(fx(`box-shadow: ${lost};`).warnings).toEqual([
        "filter/box-shadow not exported: #b",
      ]);
  });

  // Gallery -> Lottie -> Popkorn must paint the same primitives at the same world pose/alpha.
  for (const name of [
    "02-basics--bounce-and-cascade.css",
    "03-hierarchy.css",
    "06-morph--jellyfish.css",
    "05-trim-path.css",
    "04-symbols-and-motion-path.css",
    "16-procedural--x-logo.css",
  ]) {
    test(`round-trips ${name}`, () => {
      const source = readFileSync(join(GALLERY, name), "utf8");
      const { lottie, css } = roundTrip(source);
      expect(() => parse(css)).not.toThrow();
      const frames = [0, 0.27, 0.5, 0.81].map((f) => Math.round(f * lottie.op));
      const times = frames.map((f) => (f * 1000) / lottie.fr);
      const a = drawsAt(source, times);
      const b = drawsAt(css, times);
      // Fit error compounds through nested orbits, so the tolerance grows with the stage.
      const tol = Math.max(1, lottie.w / 800);
      for (let i = 0; i < times.length; i++) {
        // Text/images/non-blur filters are dropped by the export, so compare as a subsequence.
        let j = 0;
        for (const d of b[i]) {
          while (
            j < a[i].length &&
            (Math.abs(a[i][j].x - d.x) > tol || Math.abs(a[i][j].y - d.y) > tol)
          )
            j++;
          expect(j).toBeLessThan(a[i].length);
          const o = a[i][j++];
          for (let k = 0; k < 4; k++)
            expect(Math.abs(o.lin[k] - d.lin[k])).toBeLessThan(0.02);
          expect(Math.abs(o.alpha - d.alpha)).toBeLessThan(0.02);
        }
        expect(b[i].length).toBeGreaterThan(a[i].length * 0.6);
      }
      // Long gallery scenes sample thousands of frames twice and fit every channel.
    }, 30_000);
  }
});

describe("popkorn2lottie input(time) with an export length", () => {
  const countAnimated = (v: unknown): number => {
    if (!v || typeof v !== "object") return 0;
    const o = v as Record<string, unknown>;
    return (
      (o.a === 1 ? 1 : 0) +
      Object.values(o).reduce<number>((n, c) => n + countAnimated(c), 0)
    );
  };
  const field = readFileSync(
    join(import.meta.dir, "../../popkorn-player/test/repeat-field.css"),
    "utf8",
  );

  test("without a length it freezes and warns", () => {
    const { lottie, warnings } = convertPopkorn(field);
    expect(countAnimated(lottie)).toBe(0);
    expect(warnings.some((w) => w.includes("frozen"))).toBe(true);
  });

  test("durationMs samples time-driven frames and drops the frozen warning", () => {
    const { lottie, warnings } = convertPopkorn(field, { durationMs: 200 });
    expect((lottie as { op: number }).op).toBe(6);
    expect(countAnimated(lottie)).toBeGreaterThan(1000);
    expect(warnings.some((w) => w.includes("frozen"))).toBe(false);
  });

  test("cursor input still warns with a length", () => {
    const { warnings } = convertPopkorn(
      `:root { width: 100px; height: 100px; --x: input(cursor.x); }
       #a { type: rect; width: 10px; height: 10px; x: var(--x); }`,
      { durationMs: 1000 },
    );
    expect(warnings.some((w) => w.includes("frozen"))).toBe(true);
  });
});

describe("popkorn2lottie multi-layer masks", () => {
  interface Src {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    o?: number;
    dx?: number; // translated parent group
  }
  type Layer = [id: string, mode: "alpha" | "alpha-invert"];
  const OPS: Record<string, (s: number, d: number) => number> = {
    add: (s, d) => s + d - s * d,
    subtract: (s, d) => s * (1 - d),
    intersect: (s, d) => s * d,
    exclude: (s, d) => s * (1 - d) + d * (1 - s),
  };
  const inRect = (s: Src, px: number, py: number) =>
    px > s.x + (s.dx ?? 0) &&
    px < s.x + (s.dx ?? 0) + s.w &&
    py > s.y &&
    py < s.y + s.h
      ? 1
      : 0;

  function scene(
    srcs: Src[],
    layers: Layer[],
    ops: string[],
    extra = "",
  ): string {
    const rect = (s: Src) =>
      `#${s.id} { type: rect; x: ${s.x}px; y: ${s.y}px; width: ${s.w}px; height: ${s.h}px; fill: #fff; opacity: ${s.o ?? 1}; }`;
    const defs = srcs
      .map((s) =>
        s.dx
          ? `> #p${s.id} { type: group; transform: translate(${s.dx}px, 0px); > ${rect(s)} }`
          : `> ${rect(s)}`,
      )
      .join("\n");
    const mask = layers.map(([id, m]) => `#${id} ${m}`).join(", ");
    return `
      :root { width: 100px; height: 100px; }
      #defs { type: group; display: none; ${defs} }
      #c { type: rect; width: 100px; height: 100px; fill: #f00; mask: ${mask}; mask-composite: ${ops.join(", ")}; ${extra} }
    `;
  }

  /** CSS fold, bottom up: R(last) = C(last), R(i) = op_i(C(i), R(i+1)). */
  function cssCoverage(
    srcs: Src[],
    layers: Layer[],
    ops: string[],
    px: number,
    py: number,
  ): number {
    const cov = ([id, mode]: Layer) => {
      const s = srcs.find((q) => q.id === id)!;
      const c = inRect(s, px, py) * (s.o ?? 1);
      return mode === "alpha-invert" ? 1 - c : c;
    };
    let r = cov(layers[layers.length - 1]);
    for (let i = layers.length - 2; i >= 0; i--)
      r = OPS[ops[i]](cov(layers[i]), r);
    return r;
  }

  const inPolygon = (v: number[][], px: number, py: number) => {
    let inside = false;
    for (let i = 0, j = v.length - 1; i < v.length; j = i++)
      if (
        v[i][1] > py !== v[j][1] > py &&
        px <
          ((v[j][0] - v[i][0]) * (py - v[i][1])) / (v[j][1] - v[i][1]) + v[i][0]
      )
        inside = !inside;
    return inside ? 1 : 0;
  };

  /** Lottie mask list in array order: per-mask coverage, then add/subtract/intersect. */
  function lottieCoverage(masks: any[], px: number, py: number): number {
    let acc = 0;
    for (const m of masks) {
      const p = inPolygon(m.pt.k.v, px, py);
      const c = (m.inv ? 1 - p : p) * (m.o.k / 100);
      if (m.mode === "a") acc = acc + c - acc * c;
      else if (m.mode === "s") acc *= 1 - c;
      else if (m.mode === "i") acc *= c;
      else throw new Error(`mode ${m.mode}`);
    }
    return acc;
  }

  function expectFaithful(
    srcs: Src[],
    layers: Layer[],
    ops: string[],
    clip?: (px: number, py: number) => number,
  ) {
    const { lottie, warnings } = convertPopkorn(
      scene(
        srcs,
        layers,
        ops,
        clip ? "clip-path: inset(10px 0px 0px 0px);" : "",
      ),
    ) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([]);
    const content = lottie.layers.find((l: any) => l.nm === "#c");
    expect(lottie.layers.some((l: any) => l.td)).toBe(false);
    expect(content.tt).toBeUndefined();
    expect(content.hasMask).toBe(true);
    for (let py = 1.5; py < 100; py += 4)
      for (let px = 1.5; px < 100; px += 4)
        expect(lottieCoverage(content.masksProperties, px, py)).toBeCloseTo(
          cssCoverage(srcs, layers, ops, px, py) * (clip?.(px, py) ?? 1),
          6,
        );
    return content.masksProperties;
  }

  const A: Src = { id: "a", x: 10, y: 10, w: 50, h: 50 };
  const B: Src = { id: "b", x: 10, y: 20, w: 50, h: 50, dx: 20, o: 0.5 };
  const C: Src = { id: "c3", x: 0, y: 40, w: 90, h: 30 };

  test("two layers: inverted half-opacity layer intersects as a subtract mask", () => {
    const masks = expectFaithful(
      [A, B],
      [
        ["b", "alpha-invert"],
        ["a", "alpha"],
      ],
      ["intersect"],
    );
    expect(masks.map((m: any) => [m.nm, m.mode, m.inv, m.o.k])).toEqual([
      ["#a", "a", false, 100],
      ["#b", "s", false, 50],
    ]);
  });

  test("two layers: add, intersect and a bottom-pair subtract", () => {
    for (const op of ["add", "intersect", "subtract"])
      expectFaithful(
        [A, B],
        [
          ["a", "alpha"],
          ["b", "alpha"],
        ],
        [op],
      );
    expectFaithful(
      [A, B],
      [
        ["a", "alpha"],
        ["b", "alpha-invert"],
      ],
      ["subtract"],
    );
  });

  test("three layers: add over an inverted intersect, and an inverted half-opacity base", () => {
    expectFaithful(
      [A, B, C],
      [
        ["c3", "alpha"],
        ["a", "alpha-invert"],
        ["b", "alpha"],
      ],
      ["add", "intersect"],
    );
    const masks = expectFaithful(
      [A, B, C],
      [
        ["a", "alpha"],
        ["c3", "alpha"],
        ["b", "alpha-invert"],
      ],
      ["intersect", "add"],
    );
    expect(masks[0].nm).toBe("canvas");
  });

  test("a clip-path on the masked node intersects after the fold", () => {
    const masks = expectFaithful(
      [A, B],
      [
        ["a", "alpha"],
        ["b", "alpha"],
      ],
      ["add"],
      (_, py) => (py > 10 ? 1 : 0),
    );
    expect(masks.at(-1)).toMatchObject({ nm: "#c", mode: "i" });
  });

  test("a fold outside the mask list keeps the top layer as a matte and warns", () => {
    for (const [layers, ops, extra] of [
      [
        [
          ["a", "alpha"],
          ["b", "alpha"],
        ],
        ["exclude"],
        "",
      ],
      // Lottie inv is (1 - p)·o, not 1 - p·o.
      [
        [
          ["b", "alpha-invert"],
          ["a", "alpha"],
        ],
        ["add"],
        "",
      ],
      [
        [
          ["a", "alpha"],
          ["c3", "alpha"],
          ["b", "alpha"],
        ],
        ["subtract", "add"],
        "",
      ],
    ] as [Layer[], string[], string][]) {
      const { lottie, warnings } = convertPopkorn(
        scene([A, B, C], layers, ops, extra),
      ) as { lottie: any; warnings: string[] };
      expect(warnings).toEqual([
        "multi-layer mask outside Lottie's mask list keeps only its top layer: #c",
      ]);
      expect(lottie.layers[0]).toMatchObject({
        nm: `matte #${layers[0][0]}`,
        td: 1,
      });
      expect(lottie.layers[1].tt).toBe(layers[0][1] === "alpha" ? 1 : 2);
      expect(lottie.layers[1].masksProperties).toBeUndefined();
    }
    const stroked = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #a { type: rect; width: 50px; height: 50px; stroke: #fff; stroke-width: 2px; }
      #b { type: rect; width: 20px; height: 20px; fill: #fff; }
      #c { type: rect; width: 100px; height: 100px; fill: #f00; mask: #a, #b; mask-composite: add; }
    `);
    expect(stroked.warnings).toEqual([
      "multi-layer mask outside Lottie's mask list keeps only its top layer: #c",
    ]);
  });

  test("round-trips a Lottie add + subtract mask pair through Popkorn", () => {
    const box = (x: number, y: number, w: number, h: number) => ({
      a: 0,
      k: {
        c: true,
        v: [
          [x, y],
          [x + w, y],
          [x + w, y + h],
          [x, y + h],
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
    const mask = (mode: string, pt: unknown) => ({
      mode,
      inv: false,
      pt,
      o: { a: 0, k: 100 },
      x: { a: 0, k: 0 },
    });
    const input = {
      v: "5.7.4",
      fr: 30,
      ip: 0,
      op: 30,
      w: 100,
      h: 100,
      layers: [
        {
          ty: 4,
          ind: 1,
          nm: "box",
          ip: 0,
          op: 30,
          st: 0,
          ks: {
            o: { a: 0, k: 100 },
            r: { a: 0, k: 0 },
            p: { a: 0, k: [0, 0, 0] },
            a: { a: 0, k: [0, 0, 0] },
            s: { a: 0, k: [100, 100, 100] },
          },
          hasMask: true,
          masksProperties: [
            mask("a", box(10, 10, 60, 60)),
            mask("s", box(30, 30, 60, 20)),
          ],
          shapes: [
            {
              ty: "gr",
              it: [
                {
                  ty: "rc",
                  d: 1,
                  p: { a: 0, k: [50, 50] },
                  s: { a: 0, k: [100, 100] },
                  r: { a: 0, k: 0 },
                },
                {
                  ty: "fl",
                  c: { a: 0, k: [1, 0, 0, 1] },
                  o: { a: 0, k: 100 },
                  r: 1,
                },
                {
                  ty: "tr",
                  p: { a: 0, k: [0, 0] },
                  a: { a: 0, k: [0, 0] },
                  s: { a: 0, k: [100, 100] },
                  r: { a: 0, k: 0 },
                  o: { a: 0, k: 100 },
                },
              ],
            },
          ],
        },
      ],
    };
    const { css } = convertLottie(input);
    expect(css).toContain("mask-composite: intersect");
    const { lottie, warnings } = convertPopkorn(css) as {
      lottie: any;
      warnings: string[];
    };
    expect(warnings).toEqual([]);
    const masked = lottie.layers.find((l: any) => l.masksProperties);
    expect(lottie.layers.some((l: any) => l.td)).toBe(false);
    const out = masked.masksProperties;
    expect(out.map((m: any) => [m.mode, m.inv, m.o.k])).toEqual([
      ["a", false, 100],
      ["s", false, 100],
    ]);
    for (let py = 1.5; py < 100; py += 4)
      for (let px = 1.5; px < 100; px += 4)
        expect(lottieCoverage(out, px, py)).toBeCloseTo(
          lottieCoverage(input.layers[0].masksProperties, px, py),
          6,
        );
  });

  test("a blurred multi-mask node keeps the sharp-edge warning", () => {
    const { lottie, warnings } = convertPopkorn(
      scene(
        [A, B],
        [
          ["a", "alpha"],
          ["b", "alpha"],
        ],
        ["add"],
        "filter: blur(2px);",
      ),
    ) as { lottie: any; warnings: string[] };
    expect(warnings).toEqual([
      "clip-path/mask under a blur exported with a sharp edge: #c",
    ]);
    expect(lottie.layers[0].masksProperties).toHaveLength(2);
    expect(lottie.layers[0].ef).toHaveLength(1);
  });
});

test("a morph between mismatched paths exports as one keyed shape", () => {
  const src = `
    :root { width: 100px; height: 100px; }
    #p { type: path; d: 'M0 0 L100 0 L100 100 L0 100 Z'; fill: #000;
      animation: m 1s ease-in-out 0.2s infinite; }
    @keyframes m { 50% { d: 'M50 0 A50 50 0 0 1 50 100 A50 50 0 0 1 50 0 Z M40 40 L60 40 L50 60 Z'; } }
  `;
  const { lottie, warnings } = convertPopkorn(src);
  expect(warnings).toEqual([]);
  const shapes: any[] = [];
  JSON.stringify(lottie, (_, v) => {
    if (v?.ty === "sh") shapes.push(v);
    return v;
  });
  expect(shapes).toHaveLength(2);
  for (const s of shapes) {
    expect(s.ks.a).toBe(1);
    expect(new Set(s.ks.k.map((k: any) => k.s[0].v.length)).size).toBe(1);
    expect(s.ks.k.some((k: any) => k.h === 1)).toBe(false);
  }
});

test("a path that starts late or swaps structure keeps one vertex count", () => {
  const ks = (rule: string, frames: string) => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #p { type: path; fill: #000; ${rule} }
      @keyframes m { ${frames} }
    `);
    expect(warnings).toEqual([]);
    let k: any[] = [];
    JSON.stringify(lottie, (_, v) => {
      if (v?.ty === "sh") k = v.ks.k;
      return v;
    });
    const shapes = k.map((x) => x.s[0]);
    expect(new Set(shapes.map((s) => `${s.c}:${s.v.length}`)).size).toBe(1);
    return { k, shapes };
  };
  // A point until the delayed animation starts, then one smooth morph.
  const late = ks(
    "animation: m 1s linear 1s 1 forwards;",
    "0% { d: 'M0 0 L9 0 L9 9 Z'; } 100% { d: 'M0 0 L50 0 L50 50 Z'; }",
  );
  expect(new Set(late.shapes[0].v.map(String)).size).toBe(1);
  expect(late.k.length).toBeLessThanOrEqual(4);
  expect(late.shapes[late.shapes.length - 1].v).toEqual([
    [0, 0],
    [50, 0],
    [50, 50],
  ]);
  // An authored swap stays one jump.
  const swap = ks(
    "d: 'M0 0 L9 0 L9 9 Z'; animation: m 1s step-end infinite;",
    "50% { d: 'M0 0 L9 0 L9 9 L0 9 Z'; }",
  );
  expect(swap.k[0].h).toBe(1);
  expect(swap.shapes.map((s) => s.v)).toContainEqual([
    [0, 0],
    [9, 0],
    [9, 9],
    [9, 9],
  ]);
  // Closed beside open: the closing edge is drawn.
  const open = ks(
    "d: 'M0 0 L9 0 L9 9 Z'; animation: m 1s step-end infinite;",
    "50% { d: 'M0 0 L9 0 L9 9'; }",
  );
  expect(open.shapes[0].v[3]).toEqual([0, 0]);
});

test("a text mask exports unmasked with a warning", () => {
  for (const source of [
    `#m { type: text; content: "hi"; fill: #000; }`,
    `#m { type: group; > #t { type: text; content: "hi"; fill: #000; } }`,
  ]) {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      ${source}
      #b { type: rect; width: 50px; height: 50px; fill: #f00; mask: #m alpha; }
    `) as { lottie: any; warnings: string[] };
    expect(warnings).toContain("text or image used as a mask not exported: #b");
    expect(lottie.layers.some((l: any) => l.tt || l.td)).toBe(false);
  }
});

test("features with no effect on the export stay silent", () => {
  const warn = (body: string) =>
    convertPopkorn(`:root { width: 100px; height: 100px; } ${body}`).warnings;
  const box = "type: rect; width: 9px; height: 9px; fill: #fff;";
  const quiet = [
    `#a { ${box} transition: fill 1s; }`,
    `#a { ${box} &:hover {} }`,
    `#a { type: text; content: ""; fill: #fff; }`,
    `#a { type: text; content: "hi"; }`,
    // Sampled over the scene's own length.
    `#a { ${box} transform: translateX(calc(input(time) * 0.02px)); }
     #b { ${box} animation: m 1s; } @keyframes m { 100% { opacity: 0; } }`,
    // Islands and same-direction overlaps really are a union.
    `#a { ${box} clip-path: path("M0 0 H4 V4 H0 Z M5 5 H9 V9 H5 Z"); }`,
    `#a { type: text; content: ""; z-index: 1; animation: z 1s; }
     #b { ${box} } @keyframes z { 100% { z-index: -1; } }`,
  ];
  for (const s of quiet)
    expect(warn(s).filter((w) => !w.startsWith("text not"))).toEqual([]);
  expect(warn(quiet[2])).toEqual([]);
  expect(warn(quiet[3])).toEqual([]);

  expect(
    warn(`#a { ${box} clip-path: path("M0 0 H9 V9 H0 Z M3 3 V6 H6 V3 Z"); }`),
  ).toEqual(["clip-path with several contours exported as their union: #a"]);
  // Siblings that share a class still count as two layers.
  expect(
    warn(`.s { ${box} z-index: 1; animation: z 1s step-end; } .s { ${box} z-index: 2; }
          @keyframes z { 50% { z-index: 3; } }`),
  ).toEqual([expect.stringContaining("animated z-index")]);
});

test("a gradient that changes type or stop count keeps painting", () => {
  const gradients = (to: string) => {
    const { lottie, warnings } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #r { type: rect; width: 100px; height: 100px; fill: linear-gradient(#f00, #00f); animation: m 1s step-end infinite; }
      @keyframes m { 50% { fill: ${to}; } }
    `);
    const out: any[] = [];
    JSON.stringify(lottie, (_, v) => {
      if (v?.ty === "gf") out.push(v);
      return v;
    });
    return { out, warnings };
  };
  const more = gradients("linear-gradient(#f00, #0f0, #00f)");
  expect(more.warnings).toEqual([]);
  expect(more.out).toHaveLength(1);
  expect(more.out[0].o.k).toBe(100);
  expect(more.out[0].g.p).toBe(3);
  for (const k of more.out[0].g.k.k) expect(k.s).toHaveLength(12);

  const radial = gradients("radial-gradient(#f00, #00f)");
  expect(radial.warnings).toEqual([]);
  expect(radial.out.map((g) => g.t).sort()).toEqual([1, 2]);
  const [lin, rad] = [1, 2].map((t) => radial.out.find((g) => g.t === t));
  expect(lin.o.k.map((k: any) => k.s[0])).toEqual([100, 0, 0]);
  expect(rad.o.k.map((k: any) => k.s[0])).toEqual([0, 100, 100]);

  const conic = gradients("conic-gradient(#f00, #00f)");
  expect(conic.warnings).toEqual(["conic gradient not exported: #r"]);
});

test("popkornExportWarnings gives the export's warnings", () => {
  const src = `
    :root { width: 100px; height: 100px; }
    #p { type: rect; width: 9px; height: 9px; fill: conic-gradient(#000, #fff); }
    #b { type: rect; width: 50px; height: 50px; fill: #f00; filter: hue-rotate(40deg);
      clip-path: path('M0 0 L20 0 L20 20 Z'); animation: x 1s ease infinite; }
    @keyframes x { 50% { transform: translate(40px, 10px); } }
  `;
  const { warnings } = convertPopkorn(src);
  expect(warnings.length).toBeGreaterThan(1);
  expect(popkornExportWarnings(src)).toEqual(warnings);
});

test("a check refuses a scene too large to sample", () => {
  const rects = Array.from(
    { length: 150 },
    (_, i) => `#r${i} { type: rect; width: 9px; height: 9px; fill: #f00; }`,
  ).join("\n");
  const src = `:root { width: 100px; height: 100px; duration: 300s; } ${rects}`;
  expect(popkornExportWarnings(src)).toEqual([TOO_LARGE_TO_CHECK]);
  expect(() => convertPopkorn(src, { check: true })).toThrow(
    TOO_LARGE_TO_CHECK,
  );
  const small = `:root { width: 100px; height: 100px; duration: 1s; } ${rects}`;
  expect(popkornExportWarnings(small)).toEqual([]);
  expect(convertPopkorn(small, { check: true })).toEqual(convertPopkorn(small));
});

test("popkornExportWarnings with timed drops what a chosen length captures", () => {
  const src = `
    :root { width: 100px; height: 100px; }
    #t { type: rect; width: 9px; height: 9px; transform: translateX(calc(input(time) * 1px)); }
    #c { type: rect; width: 9px; height: 9px; transform: translateX(calc(input(cursor.x) * 1px)); }
  `;
  const { warnings } = convertPopkorn(src, { durationMs: 1000 });
  expect(warnings).toEqual([
    "input() bindings frozen at their initial value: #c",
  ]);
  expect(popkornExportWarnings(src, { timed: true })).toEqual(warnings);
  expect(popkornExportWarnings(src)).not.toEqual(warnings);
});

test("a step landing on a frame switches on that frame, reversed too", () => {
  for (const direction of ["normal", "reverse"]) {
    const { lottie } = convertPopkorn(
      `:root { width: 100px; height: 100px; duration: 0.5s; }
       #a { type: rect; width: 10px; height: 10px; fill: #f00; animation: m 0.5s steps(3) ${direction} infinite; }
       @keyframes m { from { transform: translateX(0px); } to { transform: translateX(90px); } }`,
      { fps: 30 },
    );
    const times = new Set<number>();
    JSON.stringify(lottie, (k, v) => {
      if (k === "p" && v?.a === 1) for (const key of v.k) times.add(key.t);
      return v;
    });
    expect([...times]).toEqual(expect.arrayContaining([5, 10]));
    expect(times.has(6) || times.has(11)).toBe(false);
  }
});

test("a blended group split by a child's clip blends once, as a precomp", () => {
  const scene = (blend: string) =>
    convertPopkorn(
      `:root { width: 100px; height: 100px; }
       #g { type: group; ${blend}
         > #a { type: rect; width: 60px; height: 60px; fill: #f00; }
         > #b { type: rect; x: 30px; width: 60px; height: 60px; fill: #0f0; clip-path: circle(20px at 50px 30px); }
       }`,
    ).lottie;
  const { layers, assets } = scene("mix-blend-mode: multiply;");
  expect(layers).toHaveLength(1);
  expect(layers[0]).toMatchObject({ ty: 0, bm: 1, refId: assets[0].id });
  expect(assets[0].layers).toHaveLength(2);
  expect(assets[0].layers.every((l: any) => l.bm === 0)).toBe(true);
  expect(scene("").assets).toEqual([]);
});

test("a bounce turns at its floor between frames, never past it", () => {
  for (const dur of [0.3, 0.5, 0.7, 1.3]) {
    const src = `
      :root { width: 400px; height: 400px; duration: 3s; }
      @keyframes b { 0% { transform: translate(0px, 0px); animation-timing-function: ease-in; }
        50% { transform: translate(0px, 200px); animation-timing-function: ease-out; }
        100% { transform: translate(0px, 0px); } }
      #a { type: rect; width: 20px; height: 20px; fill: #f00; animation: b ${dur}s infinite; }`;
    const { lottie } = convertPopkorn(src) as { lottie: any };
    const p = lottie.layers[0].shapes[0].it[0].it.at(-1).p.k;
    const frames = Array.from({ length: 89 * 16 }, (_, i) => i / 16);
    const want = drawsAt(
      src,
      frames.map((f) => (f * 1000) / 30),
    );
    let worst = 0;
    frames.forEach((f, i) => {
      const y = evalLottie(p, f)[1];
      worst = Math.max(worst, Math.abs(y - (want[i][0].y - 10)));
    });
    expect(worst).toBeLessThan(0.6);
  }
});

test("an overshooting fade stays within 0..100", () => {
  const { lottie } = convertPopkorn(`
    :root { width: 100px; height: 100px; }
    @keyframes f { 0% { opacity: 0; fill: rgba(255, 0, 0, 0); } 100% { opacity: 1; fill: rgba(255, 0, 0, 1); } }
    #a { type: rect; width: 20px; height: 20px; animation: f 1s cubic-bezier(.3, 1.6, .6, 1) both; }
  `) as { lottie: any };
  const seen: number[] = [];
  const walk = (o: any) => {
    if (!o || typeof o !== "object") return;
    if (o.o?.a === 1)
      for (let f = 0; f <= 30; f += 1 / 4) seen.push(evalLottie(o.o.k, f)[0]);
    for (const k in o) walk(o[k]);
  };
  walk(lottie.layers);
  expect(Math.max(...seen)).toBe(100);
  expect(Math.min(...seen)).toBe(0);
});

test("a group's fade reaches its masked content once", () => {
  const opacities = (mask: string) => {
    const { lottie } = convertPopkorn(`
      :root { width: 100px; height: 100px; }
      #g { type: group; opacity: 0.5;
        > #n { type: group; opacity: 0.8;
          > #m { type: rect; width: 40px; height: 40px; fill: #fff; }
          > #m2 { type: rect; width: 40px; height: 40px; fill: #fff; }
        }
        > #c { type: rect; width: 50px; height: 50px; fill: #0f0; ${mask} }
      }`) as { lottie: any };
    return lottie;
  };
  const matte = opacities("mask: #m alpha;").layers[0];
  const g = matte.shapes[0].it[0];
  expect([g.nm, g.it.at(-1).o.k]).toEqual(["g", 100]);
  expect([g.it[0].nm, g.it[0].it.at(-1).o.k]).toEqual(["n", 80]);
  const folded = opacities("mask: #m alpha, #m2 alpha;").layers.find(
    (l: any) => l.masksProperties,
  );
  expect(folded.masksProperties.map((m: any) => m.o.k)).toEqual([80, 80]);
});

test("particles export as keyframed dots, in masks too", () => {
  const field = (count: number, mask = "") =>
    `:root { width: 100px; height: 100px; duration: 1s; random-seed: 1; }
     #m { type: rect; width: 50px; height: 50px; fill: #fff; }
     #p { type: particles; count: ${count}; x: calc(sibling-index() * 10px + input(time) * 0.02px); y: 30px;
          size: 4px; fill: linear-gradient(90deg, #f00, #00f); fill-position: calc((sibling-index() - 1) / 2); ${mask} }`;
  const dots = (json: any): any[] => {
    const found: any[] = [];
    JSON.stringify(json, (_, v) => {
      if (v?.ty === "gr" && v.it[0]?.ty === "el") found.push(v.it);
      return v;
    });
    return found;
  };
  for (const mask of ["", "mask: #m alpha;"]) {
    const { lottie, warnings } = convertPopkorn(field(3, mask), {
      durationMs: 1000,
    });
    expect(warnings).toEqual([]);
    const all = dots(lottie);
    expect(all).toHaveLength(3);
    // Topmost first, so the last is grain 1.
    const [el, fl] = all[2];
    expect(el.p.k.map((k: any) => [k.t, k.s])).toEqual([
      [0, [10, 30]],
      [30, [30, 30]],
    ]);
    expect(el.s.k).toEqual([4, 4]);
    expect(fl.c.k).toEqual([1, 0, 0, 1]);
    expect(all[0][1].c.k).toEqual([0, 0, 1, 1]);
  }
  const dense = convertPopkorn(field(5000), { durationMs: 100 });
  expect(dots(dense.lottie)).toHaveLength(1000);
  expect(dense.warnings).toEqual([
    "dense particles exported with only some grains: #p",
  ]);
  expect(popkornExportWarnings(field(5000), { timed: true })).toEqual(
    dense.warnings,
  );
  const glow = (count: number) =>
    convertPopkorn(field(count, "mix-blend-mode: plus-lighter;"), {
      durationMs: 100,
    }).warnings;
  expect(glow(3)).toEqual(["overlapping particles don't add up to a glow: #p"]);
  expect(glow(1)).toEqual([]);
});

test("particles made from an image say so, in the list of losses too", () => {
  const scene = (source: string) =>
    `#s { ${source} } #p { type: particles; count: 3; emit-from: #s; x: var(--source-x); }`;
  const image = scene(
    "type: group; > #i { type: image; content: url('a.png'); width: 9px; height: 9px; }",
  );
  const loss = "particles made from an image not exported: #p";
  expect(convertPopkorn(image).warnings).toContain(loss);
  expect(popkornExportWarnings(image)).toContain(loss);
  // Bun has no canvas to read a plain shape with.
  const shape = scene("type: rect; width: 9px; height: 9px; fill: #f00;");
  expect(convertPopkorn(shape).warnings).toEqual([
    "particles with emit-from need a browser to export: #p",
  ]);
  expect(popkornExportWarnings(shape)).toEqual([]);
});
