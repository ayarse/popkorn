import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@popkorn/parser";
import { gradientRamp } from "../renderer/grains.js";
import type { GradientData } from "../renderer/types.js";
import { buildSceneGraph } from "./builder.js";
import { ParticleField, sampleSource } from "./particles.js";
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
  const s = sampleSource({ data, width: 10, height: 10 }, 2, 400, 1);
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
