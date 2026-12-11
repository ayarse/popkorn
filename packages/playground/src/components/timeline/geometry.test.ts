import { describe, expect, test } from "bun:test";
import {
  animSpan,
  MIN_DURATION,
  normalizeTimelineTime,
  trimStart,
} from "./geometry";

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

  test("animSpan caps infinite iterations at the display end, faded", () => {
    const inf = { delay: 100, duration: 500, iterationCount: Infinity };
    expect(animSpan(inf, 0, 3000)).toEqual({
      start: 100,
      end: 3000,
      faded: true,
    });
    const fin = { delay: 100, duration: 500, iterationCount: 2 };
    expect(animSpan(fin, 50, 3000)).toEqual({
      start: 150,
      end: 1150,
      faded: false,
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
  });
});
