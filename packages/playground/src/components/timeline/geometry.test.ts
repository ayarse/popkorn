import { describe, expect, test } from "bun:test";
import {
  animSpan,
  edgeScrollStep,
  isHold,
  keyHitSpan,
  type LayerNode,
  layerRows,
  MIN_DURATION,
  normalizeTimelineTime,
  snapShift,
  trimStart,
} from "./geometry";

describe("timeline drag helpers", () => {
  test("snap picks the nearest target within tolerance, measured from the raw point", () => {
    expect(snapShift([100], [90, 104, 200], 8)).toEqual({ shift: 4, at: 104 });
    expect(snapShift([100], [109], 8)).toBeNull();
    // A pill move snaps whichever edge is closer.
    expect(snapShift([100, 300], [97, 301], 8)).toEqual({ shift: 1, at: 301 });
  });

  test("key hit spans split at the midpoint with close neighbours", () => {
    const xs = [0, 6, 40];
    expect(keyHitSpan(xs, 0)).toEqual({ left: 7, right: 3 });
    expect(keyHitSpan(xs, 1)).toEqual({ left: 3, right: 7 });
    expect(keyHitSpan(xs, 2)).toEqual({ left: 7, right: 7 });
  });

  test("edge scroll is zero inside and grows past either edge", () => {
    expect(edgeScrollStep(50, 0, 100)).toBe(0);
    expect(edgeScrollStep(103, 0, 100)).toBe(1);
    expect(edgeScrollStep(160, 0, 100)).toBe(20);
    expect(edgeScrollStep(-1000, 0, 100)).toBe(-30);
  });

  test("hold covers step-end and steps(1, end) only", () => {
    expect(isHold("step-end")).toBe(true);
    expect(isHold({ type: "steps", count: 1, position: "jump-end" })).toBe(
      true,
    );
    expect(isHold({ type: "steps", count: 3, position: "jump-end" })).toBe(
      false,
    );
    expect(isHold("step-start")).toBe(false);
  });
});

describe("timeline geometry", () => {
  test("left-cap trim keeps the end fixed at the minimum duration", () => {
    // 1000ms anim from 200ms; dragging far right must not push the end out.
    const r = trimStart(200, 1000, 5000);
    expect(r.duration).toBe(MIN_DURATION);
    expect(r.delay + r.duration).toBe(1200);
  });

  test("left-cap trim snaps the in-point and keeps the end", () => {
    const r = trimStart(200, 1000, 123);
    expect(r.delay).toBe(320);
    expect(r.delay + r.duration).toBe(1200);
  });

  test("animSpan caps infinite iterations at the display end", () => {
    const inf = { delay: 100, duration: 500, iterationCount: Infinity };
    expect(animSpan(inf, 0, 3000)).toEqual({
      start: 100,
      end: 3000,
      cut: false,
    });
    expect(animSpan({ ...inf, iterationCount: 9 }, 0, 3000).cut).toBe(true);
    const fin = { delay: 100, duration: 500, iterationCount: 2 };
    expect(animSpan(fin, 50, 3000)).toEqual({
      start: 150,
      end: 1150,
      cut: false,
    });
  });

  test("normalizeTimelineTime wraps perpetual scenes and clamps machine scenes", () => {
    // Perpetual all-infinite scene (duration = Infinity, no machines) wraps per cycle
    expect(normalizeTimelineTime(7039, Infinity, 5000, false, false)).toBe(
      2039,
    );
    expect(normalizeTimelineTime(5000, Infinity, 5000, false, false)).toBe(0);
    // Paused seek right at displayEnd stays at displayEnd instead of wrapping to 0
    expect(normalizeTimelineTime(5000, Infinity, 5000, true, false)).toBe(5000);
    // Paused after free-running past displayEnd still wraps cleanly
    expect(normalizeTimelineTime(12300, Infinity, 5000, true, false)).toBe(
      2300,
    );
    // State-machine scene clamps at displayEnd instead of running to infinity
    expect(normalizeTimelineTime(18500, Infinity, 2000, false, true)).toBe(
      2000,
    );
    // Bounded scene clamps within [0, displayEnd]
    expect(normalizeTimelineTime(1500, 3000, 3000, false, false)).toBe(1500);
    expect(normalizeTimelineTime(4000, 3000, 3000, false, false)).toBe(3000);
    // Zero-duration scenes stay at 0
    expect(normalizeTimelineTime(9000, Infinity, 0, false, false)).toBe(0);
    // A still scene under a working length holds the seeked time, clamped to it
    expect(normalizeTimelineTime(1200, 0, 3000, true, false)).toBe(1200);
    expect(normalizeTimelineTime(9000, 0, 3000, false, false)).toBe(3000);
  });

  test("layerRows lists every node in tree order, unanimated ones empty", () => {
    const node = (
      id: string,
      children: LayerNode[] = [],
      animated = false,
      className?: string,
    ): LayerNode => ({
      id,
      className,
      children,
      animations: animated ? [{}] : [],
      stateStyles: [],
    });
    const root = node("root", [
      node("bg"),
      node("g", [node("a", [], true), node("d1", [], false, "dot")]),
      node("b", [], true),
    ]);
    const a = { nodeName: "#a", animations: [] };
    const b = { nodeName: "#b", animations: [] };
    const rows = layerRows(root, [a, b]);
    expect(rows.map((r) => r.nodeName)).toEqual([
      "#bg",
      "#g",
      "#a",
      ".dot",
      "#b",
    ]);
    expect(rows[2]).toEqual({ ...a, key: "@1.0" });
    expect(rows[4]).toEqual({ ...b, key: "@2" });
    expect(rows.map((r) => r.key)).toEqual(["@0", "@1", "@1.0", "@1.1", "@2"]);
    // A stale track that the tree doesn't match is kept, at the end.
    const c = { nodeName: "#gone", animations: [] };
    expect(layerRows(root, [a, c, b]).map((r) => r.nodeName)).toEqual([
      "#bg",
      "#g",
      "#a",
      ".dot",
      "#b",
      "#gone",
      "#b",
    ]);
    expect(layerRows(root, [a, c, b]).at(-1)?.key).toBeUndefined();
  });
});
