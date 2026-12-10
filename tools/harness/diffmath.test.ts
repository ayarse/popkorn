import { expect, test } from "bun:test";
import {
  aHash,
  cellRects,
  cropData,
  gridDiff,
  hamming,
  heatmap,
  regionDelta,
} from "./diffmath.js";
import { resolveInRoot } from "./serve.ts";

const W = 16,
  H = 16;

/** A W×H RGBA image, opaque background `bg`, with a `size`x`size` square of
 *  `fg` painted at (sx, sy). */
function square(
  bg: [number, number, number, number],
  fg: [number, number, number, number],
  sx: number,
  sy: number,
  size: number,
) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const inSquare = x >= sx && x < sx + size && y >= sy && y < sy + size;
      const [r, g, b, a] = inSquare ? fg : bg;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return { data, width: W, height: H };
}

test("identical images: zero deltas, hamming 0", () => {
  const img = square([255, 255, 255, 255], [255, 0, 0, 255], 4, 4, 4);
  const same = square([255, 255, 255, 255], [255, 0, 0, 255], 4, 4, 4);
  const { meanDelta, maxDelta, coverage } = regionDelta(img, same, {
    x: 0,
    y: 0,
    w: W,
    h: H,
  });
  expect(meanDelta).toBe(0);
  expect(maxDelta).toBe(0);
  expect(coverage).toBe(1);
  expect(
    hamming(
      aHash(img, { x: 0, y: 0, w: W, h: H }),
      aHash(same, { x: 0, y: 0, w: W, h: H }),
    ),
  ).toBe(0);
});

test("transparent-both pixels are excluded from comparison", () => {
  const a = square([0, 0, 0, 0], [255, 0, 0, 255], 4, 4, 4);
  const b = square([100, 100, 100, 0], [255, 0, 0, 255], 4, 4, 4); // differs in RGB but alpha=0 on both
  const { meanDelta, coverage } = regionDelta(a, b, { x: 0, y: 0, w: W, h: H });
  expect(meanDelta).toBe(0); // transparent pixels never contribute
  expect(coverage).toBeCloseTo((4 * 4) / (W * H), 5); // only the square pixels counted
});

/** A checkerboard background (so any cell without the square still has
 *  internal texture — a uniform-color cell always aHashes to all-1s, which
 *  would make two *different* uniform colors look identical) with a solid
 *  mid-gray `size`x`size` square painted at (sx, sy). */
function checkerSquare(sx: number, sy: number, size: number) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const inSquare = x >= sx && x < sx + size && y >= sy && y < sy + size;
      const v = inSquare ? 128 : (x + y) % 2 === 0 ? 0 : 255;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  return { data, width: W, height: H };
}

test("a moved square: the cell(s) it moved into rank worst, hashDist > 0", () => {
  const a = checkerSquare(0, 0, 4); // square in top-left cell
  const b = checkerSquare(8, 8, 4); // square moved to a far cell
  const cols = 4,
    rows = 4; // 4x4 pixel cells over a 16x16 image
  const { cells, meanDelta } = gridDiff(a, b, cols, rows);
  expect(meanDelta).toBeGreaterThan(0);
  // the grid's overall numbers equal a single whole-image pass, uneven cells included
  const whole = regionDelta(a, b, { x: 0, y: 0, w: W, h: H });
  for (const [c, r] of [
    [4, 4],
    [3, 5],
    [7, 1],
  ]) {
    const g = gridDiff(a, b, c, r);
    expect(g.meanDelta).toBe(whole.meanDelta);
    expect(g.maxDelta).toBe(whole.maxDelta);
  }
  expect(cells[0].hashDist).toBeGreaterThan(0);
  // worst cells should be the two cells whose content actually changed:
  // (col 0, row 0) lost the square, (col 2, row 2) gained it.
  const worstKeys = cells
    .filter((c) => c.hashDist === cells[0].hashDist)
    .map((c) => `${c.col},${c.row}`);
  expect(worstKeys).toContain("0,0");
  expect(worstKeys).toContain("2,2");
});

test("cellRects tiles the image exactly with no gaps or overlaps", () => {
  const rects = cellRects(10, 10, 3, 3);
  expect(rects.length).toBe(9);
  const totalArea = rects.reduce((s, r) => s + r.w * r.h, 0);
  expect(totalArea).toBe(100);
});

test("regionDelta reports the first worst pixel and the sample count", () => {
  const a = square([0, 0, 0, 0], [255, 0, 0, 255], 4, 4, 4);
  const b = square([0, 0, 0, 0], [0, 0, 255, 255], 6, 6, 4); // overlaps a at (6..7, 6..7)
  const full = { x: 0, y: 0, w: W, h: H };
  const { samples, worstPx, maxDelta } = regionDelta(a, b, full);
  expect(samples).toBe(16 + 16 - 4);
  expect(maxDelta).toBe(765); // ink vs nothing outranks the 510 red-vs-blue overlap
  expect(worstPx).toEqual([4, 4]); // row-major first of the tied pixels
  expect(regionDelta(a, a, full).worstPx).toBeNull();
});

test("cropData copies exactly the rect's pixels", () => {
  const img = square([1, 2, 3, 255], [9, 8, 7, 6], 5, 3, 2);
  const out = cropData(img, { x: 4, y: 3, w: 3, h: 2 });
  expect(out.length).toBe(3 * 2 * 4);
  expect(Array.from(out.subarray(0, 8))).toEqual([1, 2, 3, 255, 9, 8, 7, 6]);
  expect(Array.from(out.subarray(12, 16))).toEqual([1, 2, 3, 255]);
});

test("heatmap: opaque, red-only, amplified and clamped", () => {
  const a = new Uint8ClampedArray([10, 10, 10, 255, 0, 0, 0, 0, 5, 5, 5, 255]);
  const b = new Uint8ClampedArray([
    13, 10, 10, 255, 255, 255, 255, 0, 5, 5, 5, 9,
  ]);
  // opaque pair: RGB sum; both transparent: 0; alpha-only difference: clamped
  expect(Array.from(heatmap(a, b))).toEqual([
    8, 0, 0, 255, 0, 0, 0, 255, 255, 0, 0, 255,
  ]);
});

test("serve.ts path resolution stays inside the root", () => {
  expect(resolveInRoot("/a/b.json", "/repo")).toBe("/repo/a/b.json");
  expect(resolveInRoot("/a/../b", "/repo")).toBe("/repo/b");
  expect(resolveInRoot("/..%2f..%2fetc/passwd", "/repo")).toBeNull();
  expect(resolveInRoot("/%2e%2e/repo-sibling/x", "/repo")).toBeNull();
  expect(resolveInRoot("/%E0%A4%A", "/repo")).toBeNull(); // malformed escape
});

test("alpha-only differences count: black ink vs nothing", () => {
  const ink = square([0, 0, 0, 0], [0, 0, 0, 255], 2, 2, 5);
  const empty = square([0, 0, 0, 0], [0, 0, 0, 0], 0, 0, 0);
  const rd = regionDelta(ink, empty, { x: 0, y: 0, w: W, h: H });
  expect(rd.maxDelta).toBe(765);
  expect(rd.meanDelta).toBe(765);
  expect(rd.samples).toBe(25);
  expect(gridDiff(ink, empty, 2, 2).cells[0].hashDist).toBeGreaterThan(0);
});

test("fully opaque images: the delta is the plain RGB sum", () => {
  const a = square([10, 200, 30, 255], [255, 0, 7, 255], 3, 3, 6);
  const b = square([12, 190, 30, 255], [0, 99, 250, 255], 5, 4, 6);
  let sum = 0,
    max = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d =
      Math.abs(a.data[i] - b.data[i]) +
      Math.abs(a.data[i + 1] - b.data[i + 1]) +
      Math.abs(a.data[i + 2] - b.data[i + 2]);
    sum += d;
    max = Math.max(max, d);
  }
  const rd = regionDelta(a, b, { x: 0, y: 0, w: W, h: H });
  expect(rd.sum).toBe(sum);
  expect(rd.maxDelta).toBe(max);
  expect(rd.meanDelta).toBe(sum / (W * H));
});
