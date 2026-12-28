import { afterAll, expect, test } from "bun:test";
import type { PathCommand } from "@popkorn/player";
import { convertPopkorn } from "./popkorn2lottie.js";
import { traceAlpha } from "./text-outline.js";

const SIZE = 200;

/** Coverage of `inside`, 8×8 samples a pixel, as a canvas would antialias it. */
function raster(inside: (x: number, y: number) => boolean): Uint8Array {
  const a = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < a.length; i++) {
    let n = 0;
    for (let s = 0; s < 64; s++)
      if (
        inside(
          (i % SIZE) + ((s & 7) + 0.5) / 8,
          Math.floor(i / SIZE) + ((s >> 3) + 0.5) / 8,
        )
      )
        n++;
    a[i] = Math.round((n * 255) / 64);
  }
  return a;
}

const contours = (cmds: PathCommand[]): PathCommand[][] => {
  const out: PathCommand[][] = [];
  for (const c of cmds) c.type === "M" ? out.push([c]) : out.at(-1)!.push(c);
  return out;
};

/** Points along a contour, curves sampled. */
function walk(cmds: PathCommand[]): [number, number][] {
  const pts: [number, number][] = [];
  let [px, py] = [0, 0];
  for (const c of cmds) {
    if (c.type === "C")
      for (let t = 0.1; t < 1; t += 0.1) {
        const s = 1 - t;
        const at = (a: number, b: number, d: number, e: number) =>
          s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * d + t * t * t * e;
        pts.push([at(px, c.x1, c.x2, c.x), at(py, c.y1, c.y2, c.y)]);
      }
    if ("x" in c && "y" in c) {
      [px, py] = [c.x, c.y];
      pts.push([px, py]);
    }
  }
  return pts;
}

const area = (pts: [number, number][]) =>
  pts.reduce((sum, [x, y], i) => {
    const [nx, ny] = pts[(i + 1) % pts.length];
    return sum + (x * ny - nx * y) / 2;
  }, 0);

test("traceAlpha: a ring is two smooth outlines wound opposite ways", () => {
  const paths = contours(
    traceAlpha(
      raster((x, y) => {
        const r = Math.hypot(x - 100, y - 100);
        return r < 80 && r > 40;
      }),
      SIZE,
      SIZE,
    ),
  );
  expect(paths.length).toBe(2);
  const radii = paths.map((p) => {
    const rs = walk(p).map(([x, y]) => Math.hypot(x - 100, y - 100));
    expect(Math.max(...rs) - Math.min(...rs)).toBeLessThan(1);
    expect(p.length).toBeLessThan(12);
    return Math.round(rs[0]);
  });
  expect(radii.sort()).toEqual([40, 80]);
  const [a, b] = paths.map((p) => Math.sign(area(walk(p))));
  expect(a).toBe(-b);
});

test("traceAlpha: straight edges stay lines and corners stay sharp", () => {
  const cmds = traceAlpha(
    raster((x, y) => x > 20.5 && x < 150.25 && y > 30 && y < 90),
    SIZE,
    SIZE,
  );
  expect(cmds.map((c) => c.type).join("")).toBe("MLLLLZ");
  const pts = walk(cmds);
  for (const [x, y] of [
    [20.5, 30],
    [150.25, 30],
    [150.25, 90],
    [20.5, 90],
  ])
    expect(
      Math.min(...pts.map((p) => Math.hypot(p[0] - x, p[1] - y))),
    ).toBeLessThan(0.3);
});

test("traceAlpha: shapes touching at a pixel corner still close", () => {
  const cmds = traceAlpha(
    raster(
      (x, y) => x > 20 && y > 20 && x < 100 && y < 100 && x < 60 === y < 60,
    ),
    SIZE,
    SIZE,
  );
  expect(cmds.at(-1)!.type).toBe("Z");
  expect(cmds.filter((c) => c.type === "M").length).toBeLessThanOrEqual(2);
});

// A canvas whose every glyph is a box half the font size wide and one tall.
class BoxCanvas {
  width: number;
  height: number;
  private k = [1, 0, 0];
  private boxes: number[] = [];
  font = "";
  textAlign = "left";
  readonly canvas = this;
  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
  }
  getContext() {
    return this;
  }
  private layout(text: string) {
    const size = Number(/([\d.]+)px/.exec(this.font)![1]);
    const width = (text.length * size) / 2;
    return {
      size,
      width,
      x: { left: 0, center: -width / 2, right: -width }[this.textAlign]!,
    };
  }
  measureText(text: string) {
    const { size, width, x } = this.layout(text);
    return {
      width,
      actualBoundingBoxLeft: -x,
      actualBoundingBoxRight: x + width,
      actualBoundingBoxAscent: size,
      actualBoundingBoxDescent: 0,
    };
  }
  setTransform(k: number, _b: 0, _c: 0, _d: number, x: number, y: number) {
    this.k = [k, x, y];
  }
  fillText(text: string) {
    const { size, width, x } = this.layout(text);
    const [k, dx, dy] = this.k;
    this.boxes = [x * k + dx, -size * k + dy, (x + width) * k + dx, dy];
  }
  getImageData(_x: 0, _y: 0, width: number, height: number) {
    const data = new Uint8ClampedArray(width * height * 4);
    const [x0, y0, x1, y1] = this.boxes;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (x + 0.5 > x0 && x + 0.5 < x1 && y + 0.5 > y0 && y + 0.5 < y1)
          data[(y * width + x) * 4 + 3] = 255;
    return { data, width, height };
  }
}

const globals = globalThis as { OffscreenCanvas?: unknown };
const real = globals.OffscreenCanvas;
afterAll(() => {
  globals.OffscreenCanvas = real;
});

test("text exports as one outlined group per line, placed by its anchor", () => {
  globals.OffscreenCanvas = BoxCanvas;
  const { lottie, warnings } = convertPopkorn(`
    :root { width: 200px; height: 200px; }
    @keyframes slide { 0% { x: 100px; } 100% { x: 150px; } }
    #t { type: text; content: "ab\\nabcd"; y: 50px; x: 100px; font-size: 20px; line-height: 30px;
         text-anchor: middle; fill: #f00; animation: slide 1s linear; }`);
  expect(warnings).toEqual([]);
  // biome-ignore lint/suspicious/noExplicitAny: Lottie JSON
  const node = (lottie.layers as any)[0].shapes[0].it[0];
  const lines = node.it.slice(0, -1);
  expect(lines.length).toBe(2);
  // biome-ignore lint/suspicious/noExplicitAny: Lottie JSON
  const box = (line: any) => {
    const { ks } = line.it[0].it[0];
    expect(ks.a).toBe(0); // only the group moves
    const xs = ks.k.v.map((p: number[]) => Math.round(p[0]));
    const ys = ks.k.v.map((p: number[]) => Math.round(p[1]));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  expect(lines.map(box)).toEqual([
    [-20, -20, 20, 0],
    [-10, -20, 10, 0],
  ]);
  // biome-ignore lint/suspicious/noExplicitAny: Lottie JSON
  const starts = lines.map((l: any) => l.it.at(-1).p.k[0].s);
  expect(starts).toEqual([
    [100, 80],
    [100, 50],
  ]);
  expect(
    convertPopkorn(`#e { type: text; content: "hi 🎉"; fill: #000; }`).warnings,
  ).toEqual(["emoji exported as one-color shapes: #e"]);
});
