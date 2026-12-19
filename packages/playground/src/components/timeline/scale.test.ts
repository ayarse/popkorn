import { describe, expect, test } from "bun:test";
import {
  fitZoom,
  fmtTick,
  parseTimeMs,
  pxPerMs,
  snapMs,
  tickStep,
  ticks,
  ZOOM_MAX,
  ZOOM_MIN,
} from "./scale";

describe("timeline scale", () => {
  test("pxPerMs scales linearly with zoom", () => {
    expect(pxPerMs(1)).toBeCloseTo(0.1);
    expect(pxPerMs(2)).toBeCloseTo(0.2);
  });

  test("tickStep picks the smallest step wide enough to not crowd labels", () => {
    // At zoom 1 (0.1px/ms) a 1000ms step is 100px >= 80px minimum.
    expect(tickStep(pxPerMs(1))).toBe(1000);
    // Zoomed way in, finer steps clear the minimum first.
    expect(tickStep(pxPerMs(8))).toBe(100);
    // Zoomed out, the step grows so labels stay apart.
    expect(tickStep(pxPerMs(0.2))).toBe(5000);
  });

  test("ticks are inclusive of 0 and the end", () => {
    expect(ticks(1000, 250)).toEqual([0, 250, 500, 750, 1000]);
  });

  test("fmtTick renders seconds and sub-second ticks clearly", () => {
    expect(fmtTick(0, 1000)).toBe("0s");
    expect(fmtTick(2000, 1000)).toBe("2s");
    expect(fmtTick(250, 250)).toBe("250ms");
    expect(fmtTick(1500, 500)).toBe("1.5s");
  });

  test("snapMs rounds to the 10ms grid", () => {
    expect(snapMs(1234)).toBe(1230);
    expect(snapMs(1236)).toBe(1240);
    expect(snapMs(-7)).toBe(-10);
  });

  test("parseTimeMs reads s and ms, bare numbers in the given unit", () => {
    expect(parseTimeMs("1.5s", "ms")).toBe(1500);
    expect(parseTimeMs(" 250ms ", "s")).toBe(250);
    expect(parseTimeMs("4", "s")).toBe(4000);
    expect(parseTimeMs("4", "ms")).toBe(4);
    expect(parseTimeMs("-1s", "s")).toBeNull();
    expect(parseTimeMs("abc", "s")).toBeNull();
  });
});

test("fit zoom fills the width and clamps to the slider range", () => {
  expect(fitZoom(2000, 400)).toBe(2);
  expect(fitZoom(100, 10_000)).toBe(ZOOM_MAX);
  expect(fitZoom(1_000_000, 100)).toBe(ZOOM_MIN);
  expect(fitZoom(0, 400)).toBeNull();
});
