import { describe, expect, test } from "bun:test";
import {
  type Cubic,
  cubicAt,
  deletePoint,
  insertPoint,
  isSmooth,
  moveAnchor,
  moveHandle,
  nearestOnCubic,
  nearestSegment,
  type PathModel,
  parseD,
  segmentCount,
  segmentCubic,
  serializeD,
  toggleSmooth,
} from "./path-points";

const model = (d: string) => parseD(d) as PathModel;

/** Points sampled along every segment, for comparing outlines regardless of how `d` spells them. */
function samples(m: PathModel, per = 8) {
  const out: { x: number; y: number }[] = [];
  for (const s of m)
    for (let i = 0; i < segmentCount(s); i++)
      for (let k = 0; k <= per; k++)
        out.push(cubicAt(segmentCubic(s, i), k / per));
  return out;
}

/** Every point of `a` lies on the outline of `b`. */
function onOutline(a: PathModel, b: PathModel, tol = 0.02) {
  for (const p of samples(a, 16)) {
    const n = nearestSegment(b, p);
    expect(n!.dist).toBeLessThan(tol);
  }
}

describe("parseD", () => {
  test("relative commands, implicit lineto and compact numbers resolve to absolute anchors", () => {
    const m = model("m10 10l10-5.5.5 5h5v5");
    expect(m).toHaveLength(1);
    expect(m[0].points.map((p) => [p.x, p.y])).toEqual([
      [10, 10],
      [20, 4.5],
      [20.5, 9.5],
      [25.5, 9.5],
      [25.5, 14.5],
    ]);
  });

  test("a closed subpath whose last point is the start merges it; a second subpath follows", () => {
    const m = model(
      "M0 0 C10 0 10 10 0 10 C-10 10 -10 0 0 0 Z m 50 0 l 10 0 l 0 10 z",
    );
    expect(m).toHaveLength(2);
    expect(m[0].closed).toBe(true);
    expect(m[0].points).toHaveLength(2);
    expect(m[0].points[0].in).toEqual({ x: -10, y: 0 });
    expect(m[1].points.map((p) => [p.x, p.y])).toEqual([
      [50, 0],
      [60, 0],
      [60, 10],
    ]);
    expect(m[1].closed).toBe(true);
  });

  test("S reflects, Q and T elevate to cubics on the same curve", () => {
    const m = model("M0 0 C0 10 10 10 10 0 S20 -10 20 0");
    expect(m[0].points[1].out).toEqual({ x: 10, y: -10 });
    const q = model("M0 0 Q10 10 20 0 T40 0");
    // The quadratic's midpoint (t = .5) is (10, 5); its cubic elevation passes through it.
    expect(cubicAt(segmentCubic(q[0], 0), 0.5).y).toBeCloseTo(5, 9);
    expect(cubicAt(segmentCubic(q[0], 1), 0.5).y).toBeCloseTo(-5, 9);
  });

  test("arcs are refused, empty paths are null", () => {
    expect(parseD("M0 0 A5 5 0 0 1 10 0")).toBe("arc");
    expect(parseD("")).toBeNull();
  });
});

describe("serializeD", () => {
  test("round-trips relative + closed paths to the same outline in absolute M/L/C/Z", () => {
    const src =
      "m10 10 c5 -10 15 -10 20 0 s15 10 20 0 l0 20 h-40 z M100 100 q10 -20 20 0 t20 0";
    const m = model(src);
    const d = serializeD(m);
    expect(d).toMatch(/^M[-\d. LCZM]+$/);
    expect(d).not.toMatch(/[a-z]/);
    const back = model(d);
    expect(serializeD(back)).toBe(d);
    onOutline(m, back);
    onOutline(back, m);
  });

  test("pen-tool formatting: two decimals, no -0", () => {
    expect(serializeD(model("M0.001 -0.001 L1.23456 2"))).toBe("M0 0 L1.23 2");
    expect(serializeD(model("M0 0 L10 0 L10 10 Z"))).toBe(
      "M0 0 L10 0 L10 10 Z",
    );
  });
});

describe("edits", () => {
  const base = model("M0 0 C0 -10 20 -10 20 0 C20 10 40 10 40 0");

  test("moveAnchor carries its handles", () => {
    const m = moveAnchor(base, 0, 1, { x: 25, y: 5 });
    expect(m[0].points[1]).toEqual({
      x: 25,
      y: 5,
      in: { x: 25, y: -5 },
      out: { x: 25, y: 15 },
    });
    expect(base[0].points[1].x).toBe(20);
  });

  test("moveHandle mirrors a smooth anchor, keeps the opposite length, Alt breaks it", () => {
    expect(isSmooth(base[0].points[1])).toBe(true);
    const m = moveHandle(base, 0, 1, "out", { x: 30, y: 0 });
    expect(m[0].points[1].out).toEqual({ x: 30, y: 0 });
    expect(m[0].points[1].in!.x).toBeCloseTo(10, 9);
    expect(m[0].points[1].in!.y).toBeCloseTo(0, 9);
    const b = moveHandle(base, 0, 1, "out", { x: 30, y: 0 }, true);
    expect(b[0].points[1].in).toEqual({ x: 20, y: -10 });
    // A corner (handles not collinear) never mirrors.
    const c = moveHandle(b, 0, 1, "out", { x: 30, y: 5 });
    expect(c[0].points[1].in).toEqual({ x: 20, y: -10 });
  });

  test("insertPoint keeps a curve's shape (de Casteljau) and a line straight", () => {
    const { model: m, index } = insertPoint(base, 0, 0, 0.3);
    expect(index).toBe(1);
    expect(m[0].points).toHaveLength(4);
    onOutline(m, base, 1e-4);
    onOutline(base, m, 1e-4);
    const line = model("M0 0 L10 0 L10 10 Z");
    const l = insertPoint(line, 0, 2, 0.5);
    expect(l.index).toBe(3);
    expect(l.model[0].points[3]).toEqual({ x: 5, y: 5 });
    expect(serializeD(l.model)).toBe("M0 0 L10 0 L10 10 L5 5 Z");
  });

  test("deletePoint joins neighbours and refuses to go below two points", () => {
    const m = deletePoint(model("M0 0 L10 0 L10 10"), 0, 1)!;
    expect(serializeD(m)).toBe("M0 0 L10 10");
    expect(deletePoint(m, 0, 0)).toBeNull();
  });

  test("toggleSmooth: corner gets collinear handles, smooth loses them", () => {
    const tri = model("M0 0 L10 0 L20 0");
    const s = toggleSmooth(tri, 0, 1);
    expect(isSmooth(s[0].points[1])).toBe(true);
    expect(s[0].points[1].out!.x).toBeCloseTo(10 + 10 / 3, 9);
    const c = toggleSmooth(s, 0, 1);
    expect(c[0].points[1].in).toBeUndefined();
    expect(c[0].points[1].out).toBeUndefined();
  });
});

test("nearestOnCubic finds the foot of a point", () => {
  const c: Cubic = [
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 0 },
  ];
  const r = nearestOnCubic(c, { x: 5, y: 20 });
  expect(r.t).toBeCloseTo(0.5, 4);
  expect(r.dist).toBeCloseTo(12.5, 4);
  const n = nearestSegment(model("M0 0 L10 0 M0 10 L10 10"), { x: 3, y: 9 });
  expect(n).toMatchObject({ s: 1, seg: 0 });
  expect(n!.t).toBeCloseTo(0.3, 4);
});
