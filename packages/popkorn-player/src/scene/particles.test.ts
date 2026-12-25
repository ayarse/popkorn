import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@popkorn/parser";
import { gradientRamp } from "../renderer/grains.js";
import type { Renderer } from "../renderer/interface.js";
import type { GradientData } from "../renderer/types.js";
import { RenderLoop } from "../runtime/loop.js";
import { buildSceneGraph } from "./builder.js";
import type { Matrix3x3 } from "./matrix.js";
import { IDENTITY_MATRIX, multiplyMatrices, transformPoint } from "./matrix.js";
import { MAX_PARTICLES, ParticleField, sampleSource } from "./particles.js";
import type { SceneNode } from "./types.js";

const env = (time: number) => ({ time, input: () => 0, variable: () => 0 });
const find = (n: SceneNode): ParticleField | undefined =>
  n.particles ?? n.children.map(find).find(Boolean);
const field = (body: string, root = "random-seed: 1;") =>
  find(
    buildSceneGraph(parse(`:root { ${root} } #p { type: particles; ${body} }`)),
  )!;

test("each grain has its own index and roll; var() reuse shares the roll", () => {
  const f = field(
    "count: 1500; --u: random(per-element, 10px, 20px); x: var(--u); y: calc(var(--u) * 2); size: calc(sibling-index() / sibling-count()); grain-opacity: random(per-element, 0, 1);",
  );
  f.update(env(0));
  const { x, y, size, "grain-opacity": alpha } = f.out;
  expect(new Set(x).size).toBeGreaterThan(1490);
  expect(x.every((v, i) => v >= 10 && v < 20 && y[i] === v * 2)).toBe(true);
  expect([size[0], size[1499]]).toEqual([1 / 1500, 1]);
  // Two rolls on one grain are unrelated.
  let cov = 0;
  for (let i = 0; i < 1500; i++) cov += ((x[i] - 15) / 10) * (alpha[i] - 0.5);
  expect(Math.abs(cov / 1500)).toBeLessThan(0.01);
});

test("a plain random() is one roll for the whole field", () => {
  const f = field(
    "count: 50; x: random(0px, 100px); y: random(--row, 0px, 100px);",
  );
  f.update(env(0));
  expect(new Set(f.out.x).size).toBe(1);
  expect(new Set(f.out.y).size).toBe(1);
  expect(f.out.x[0]).toBeGreaterThan(0);
});

test("a thinned field keeps the grains it works out as they were", () => {
  const src =
    "count: 1000; x: calc(sibling-index() * 1px); y: random(per-element, 0px, 9px); size: calc(sibling-count() * 1px);";
  const [full, few] = [field(src), field(src)];
  few.thin(10);
  full.update(env(0));
  few.update(env(0));
  expect(few.out.x.length).toBe(10);
  for (let i = 0; i < 10; i++) {
    const k = few.grainAt(i);
    expect(few.out.x[i]).toBe(k + 1);
    expect(few.out.y[i]).toBe(full.out.y[k]);
    expect(few.out.size[i]).toBe(1000);
  }
});

test("emit-from finds a node with a hex-shaped id, in every repeat copy", () => {
  const root = buildSceneGraph(
    parse(
      ":root { random-seed: 1; } #g { type: group; repeat: 2; > #fade { type: rect; width: 9px; height: 9px; fill: #f00; } > #p { type: particles; count: 3; emit-from: #fade; x: var(--source-x); } }",
    ),
  );
  expect(
    root.children.map((g) => g.children[1].particles?.sourceNode?.id),
  ).toEqual(["fade-1", "fade-2"]);
});

test("a gradient ramp blends between stops and keeps alpha", () => {
  const ramp = gradientRamp({
    type: "linear-gradient",
    angle: 90,
    stops: [
      { offset: 0, color: "#ff0000" },
      { offset: 1, color: "rgba(0, 0, 255, 0)" },
    ],
  } as GradientData);
  expect([...ramp.subarray(0, 4)]).toEqual([1, 0, 0, 1]);
  expect(ramp[51 * 4]).toBeCloseTo(0.8);
  expect([...ramp.subarray(1020)]).toEqual([0, 0, 1, 0]);
});

test("time moves grains, and going back gives the same frame", () => {
  const f = field("count: 3; x: calc(sibling-index() * input(time) * 1px);");
  f.update(env(10));
  expect([...f.out.x]).toEqual([10, 20, 30]);
  f.update(env(20));
  f.update(env(10));
  expect([...f.out.x]).toEqual([10, 20, 30]);
});

test("the generated loop and the CSP-safe one agree on every demo", () => {
  const dir = join(import.meta.dir, "../../../../examples/particles");
  const all =
    "count: 700; --a: calc(sibling-index() / 97 - 3 + input(time) / 1000); x: calc(rem(var(--a), 2) + mod(var(--a), 2) + atan2(var(--a), 2) / 1deg + tan(var(--a)) + atan(var(--a)) / 1deg); y: calc(round(var(--a), 0.5) + round(up, var(--a)) + round(to-zero, var(--a)) + hypot(var(--a), 3, 4) + sign(var(--a))); size: calc(pow(abs(var(--a)), 1.5) + log(abs(var(--a)) + 1, 2) + sin(var(--a) * 90deg) + exp(var(--a)));";
  const scenes = readdirSync(dir)
    .filter((f) => f.endsWith(".css"))
    .map((f) =>
      readFileSync(join(dir, f), "utf8").replace(/count: \d+/, "count: 900"),
    );
  scenes.push(`:root { random-seed: 1; } #p { type: particles; ${all} }`);
  for (const src of scenes) {
    const [a, b] = [true, false].map((fused) => {
      ParticleField.useFused = fused;
      const f = find(buildSceneGraph(parse(src)))!;
      f.update(env(3210));
      return f.out;
    });
    ParticleField.useFused = true;
    for (const p of [
      "x",
      "y",
      "size",
      "grain-opacity",
      "fill-position",
    ] as const) {
      expect(a[p].every(Number.isFinite)).toBe(true);
      expect(a[p]).toEqual(b[p]);
    }
  }
});

test("emit-from lands grains on the opaque pixels, with their color", () => {
  const data = new Uint8ClampedArray(10 * 10 * 4);
  for (const p of [22, 77]) data.set([200, p, 0, 255], p * 4);
  const s = sampleSource({ data, width: 10, height: 10 }, 2, 400, 1)!;
  const cells = new Map<string, number>();
  for (let i = 0; i < 400; i++) {
    const k = `${Math.floor(s.x[i] * 2)},${Math.floor(s.y[i] * 2)},${s.rgb[i * 3 + 1]}`;
    cells.set(k, (cells.get(k) ?? 0) + 1);
  }
  expect(cells).toEqual(
    new Map([
      ["2,2,22", 200],
      ["7,7,77", 200],
    ]),
  );
});

/** Fills rects into a real pixel buffer; composites draw straight through. */
function pixelRenderer(size: number): Renderer {
  const make = (w: number, h: number, data?: Uint8ClampedArray): Renderer => {
    let m = IDENTITY_MATRIX;
    const saved: Matrix3x3[] = [];
    const own: Partial<Renderer> = {
      getWidth: () => w,
      getHeight: () => h,
      supportsFilter: () => true,
      cacheComposite: undefined,
      save: () => void saved.push(m),
      restore: () => {
        m = saved.pop()!;
      },
      setTransform: (next) => {
        m = next;
      },
      transform: (next) => {
        m = multiplyMatrices(m, next);
      },
      compositeFilter: (_css, content) => content(),
      compositeGroup: (_alpha, _blend, content) => {
        content();
        return true;
      },
      drawRect: (x, y, rw, rh) => {
        const a = transformPoint(m, x, y);
        const b = transformPoint(m, x + rw, y + rh);
        for (let py = Math.max(0, a.y); data && py < Math.min(h, b.y); py++)
          for (let px = Math.max(0, a.x); px < Math.min(w, b.x); px++)
            data.set([255, 0, 0, 255], (py * w + px) * 4);
      },
      drawParticles: () => {},
      rasterize: (sw, sh, scale, draw) => {
        const [width, height] = [sw * scale, sh * scale];
        const pixels = new Uint8ClampedArray(width * height * 4);
        draw(make(width, height, pixels));
        return { data: pixels, width, height };
      },
    };
    return new Proxy(own as Renderer, {
      get: (t, k) => (k in t ? t[k as keyof Renderer] : () => {}),
    });
  };
  return make(size, size);
}

/** Where the grains start, `[left, top, right, bottom]`, after drawing at `times`. */
function sampledBox(body: string, times = [0], zoom = 1): number[] | null {
  const root = buildSceneGraph(
    parse(`:root { width: 100px; height: 100px; random-seed: 1; } ${body}`),
  );
  const loop = new RenderLoop(pixelRenderer(100 * zoom));
  loop.setScene(root);
  loop.setSceneSize(100, 100);
  loop.setViewport([zoom, 0, 0, 0, zoom, 0, 0, 0, 1]);
  for (const t of times) loop.seek(t);
  const s = find(root)!.source;
  if (!s) return null;
  return [
    Math.min(...s.x),
    Math.min(...s.y),
    Math.max(...s.x),
    Math.max(...s.y),
  ].map(Math.round);
}

const dust =
  "#dust { type: particles; count: 4000; emit-from: #s; x: var(--source-x); y: var(--source-y); }";
const shape = "type: rect; x: 60px; y: 60px; width: 20px; height: 20px;";

test("emit-from reads its source in place under filters and opacity, at any zoom", () => {
  for (const zoom of [0.5, 1, 3])
    for (const style of [
      "fill: red;",
      "fill: red; filter: blur(1px);",
      "fill: red; stroke: red; stroke-width: 0px; opacity: 0.5;",
    ])
      expect(sampledBox(`#s { ${shape} ${style} } ${dust}`, [0], zoom)).toEqual(
        [60, 60, 80, 80],
      );
});

test("emit-from keeps the parts of a source at negative coordinates", () => {
  for (const style of ["", "filter: blur(1px);"])
    expect(
      sampledBox(
        `#g { type: group; transform: translate(50px, 50px) rotate(30deg); > #s { type: rect; x: -20px; y: -10px; width: 40px; height: 20px; fill: red; ${style} } > ${dust} }`,
      ),
    ).toEqual([-20, -10, 20, 10]);
});

test("emit-from reads its source at rest, whenever the field is first drawn", () => {
  const moving = `@keyframes m { from { x: 0px; opacity: 0; } to { x: 40px; } } #s { ${shape} fill: red; opacity: 0; visible-from: 1s; animation: m 1s; } ${dust}`;
  for (const times of [[0], [500], [2000, 0]])
    expect(sampledBox(moving, times)).toEqual([60, 60, 80, 80]);
});

test("a source with nothing to read gives no grains", () => {
  expect(sampledBox(`#s { type: group; } ${dust}`)).toBeNull();
});

test("random() and sibling-index() outside the grain formulas resolve per node", () => {
  const all = (type: string) =>
    buildSceneGraph(
      parse(
        `:root { random-seed: 1; } #p { type: ${type}; repeat: 3; --i: sibling-index(); opacity: calc(var(--i) * 0.2); z-index: sibling-index(); transform: rotate(random(per-element, 10deg, 90deg)); count: calc(sibling-index() * 10); x: calc(var(--i) * 1px); }`,
      ),
    ).children;
  const fields = all("particles");
  const values = (nodes: SceneNode[]) =>
    nodes.map((n) => [n.opacity, n.zIndex, n.transform.rotate]);
  expect(values(fields)).toEqual(values(all("rect")));
  expect(new Set(fields.map((n) => n.transform.rotate)).size).toBe(3);
  expect(fields.map((n) => n.particles!.total)).toEqual([10, 20, 30]);
  // In a grain formula the same property still means each grain.
  const p = fields[1].particles!;
  p.update(env(0));
  expect([...p.out.x.subarray(0, 3)]).toEqual([1, 2, 3]);
});

test("the particle ceiling covers the whole scene, repeat copies included", () => {
  const build = (repeat: number, count: number, before = "") =>
    buildSceneGraph(
      parse(
        `${before} #p { type: particles; repeat: ${repeat}; count: ${count}; }`,
      ),
    );
  expect(() => build(2, MAX_PARTICLES / 2)).not.toThrow();
  expect(() => build(3, MAX_PARTICLES / 2)).toThrow("particles in all");
  const nan = "#n { type: particles; count: calc(sqrt(-1)); }";
  expect(() => build(3, MAX_PARTICLES / 2, nan)).toThrow("particles in all");
});

test("percentages are fractions in grain-opacity and fill-position", () => {
  const first = (value: string) => {
    const f = field(
      `count: 2; grain-opacity: ${value}; fill-position: ${value};`,
    );
    f.update(env(1000));
    expect(f.out["fill-position"][0]).toBe(f.out["grain-opacity"][0]);
    return f.out["grain-opacity"][0];
  };
  expect(first("50%")).toBe(0.5);
  expect(first("0.5")).toBe(0.5);
  expect(first("calc(100% - input(time) * 0.02%)")).toBeCloseTo(0.8);
  expect(first("calc(sibling-index() * 25%)")).toBe(0.25);
  expect(first("max(0, 100% - input(time) * 0.02%)")).toBeCloseTo(0.8);
  // A ratio of percentages is already a plain number.
  expect(first("calc(50% / 100%)")).toBe(0.5);
  const f = field("count: 2; grain-opacity: random(per-element, 20%, 40%);");
  f.update(env(0));
  const rolled = f.out["grain-opacity"][0];
  expect(rolled).toBeGreaterThanOrEqual(0.2);
  expect(rolled).toBeLessThan(0.4);
});

test("hypot() of one negative length is positive", () => {
  const f = field("count: 1; x: hypot(calc(sibling-index() * -3px));");
  f.update(env(0));
  expect(f.out.x[0]).toBe(3);
});

test("a page that forbids generated code is asked once per field", () => {
  const f = field("count: 2; x: calc(input(time) * 1px);");
  const real = globalThis.Function;
  let asked = 0;
  globalThis.Function = (() => {
    asked++;
    throw new EvalError("blocked");
  }) as unknown as FunctionConstructor;
  try {
    for (const t of [1, 2, 3]) f.update(env(t));
  } finally {
    globalThis.Function = real;
  }
  expect(asked).toBe(1);
  expect([...f.out.x]).toEqual([3, 3]);
});

test("a :root variable reading the clock follows the node's time-offset", () => {
  const ast = parse(
    ":root { --t: calc(input(time) * 1px); } #p { type: particles; count: 1; x: var(--t); time-offset: 400ms; }",
  );
  const root = buildSceneGraph(ast);
  const renderer = new Proxy(
    {
      getWidth: () => 10,
      getHeight: () => 10,
      drawParticles: (f: ParticleField, e: Parameters<typeof f.update>[0]) =>
        f.update(e),
    } as unknown as Renderer,
    { get: (t, k) => Reflect.get(t, k) ?? (() => {}) },
  );
  const loop = new RenderLoop(renderer);
  loop.setScene(root);
  loop.getVariableResolver().setVariables(ast.variables);
  loop.seek(1000);
  expect(find(root)!.out.x[0]).toBe(600);
  loop.getVariableResolver().setVariable("--t", 7);
  loop.seek(1000);
  expect(find(root)!.out.x[0]).toBe(7);
});
