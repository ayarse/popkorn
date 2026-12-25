import { expect, test } from "bun:test";
import { throttleCommit, typedChange } from "@/components/edit/fields";
import { swapTimeUnit } from "@/components/edit/values";

test("throttleCommit: prompt first commit, 50ms pacing, trailing flush", () => {
  let t = 0;
  let next = 1;
  const frames = new Map<number, () => void>();
  const sent: [string | null, string | undefined][] = [];
  const { schedule, flush } = throttleCommit(
    (v, k) => sent.push([v, k]),
    50,
    (cb) => {
      frames.set(next, cb);
      return next++;
    },
    (id) => frames.delete(id),
    () => t,
  );
  const frame = () => {
    t += 16;
    const due = [...frames.values()];
    frames.clear();
    for (const cb of due) cb();
  };

  schedule("1", "g1");
  frame();
  expect(sent).toEqual([["1", "g1"]]);
  for (let i = 2; i <= 5; i++) {
    schedule(String(i), "g1");
    frame();
  }
  // Four 16ms frames after the first commit: one more, on the first frame >=50ms later.
  expect(sent).toEqual([
    ["1", "g1"],
    ["5", "g1"],
  ]);
  schedule("6", "g1");
  flush();
  expect(sent.at(-1)).toEqual(["6", "g1"]);
  expect(frames.size).toBe(0);
  flush();
  expect(sent.length).toBe(3);

  // A new gesture commits on the next frame despite the recent flush.
  schedule("a", "g2");
  frame();
  expect(sent.at(-1)).toEqual(["a", "g2"]);
});

test("swapTimeUnit converts ms and s, and leaves other values alone", () => {
  expect(swapTimeUnit("500ms")).toBe("0.5s");
  expect(swapTimeUnit("1.25s")).toBe("1250ms");
  expect(swapTimeUnit("-0.3s")).toBe("-300ms");
  expect(swapTimeUnit("10px")).toBeNull();
  expect(swapTimeUnit("var(--d)")).toBeNull();
  expect(swapTimeUnit(undefined)).toBeNull();
});

test("typedChange: only what the person typed is written", () => {
  expect(typedChange(null, "", "20px")).toBeNull();
  expect(typedChange("30px ", "10px", "20px")).toBe("30px");
  // Typed back to where they began while an agent wrote 20px.
  expect(typedChange("10px", "10px", "20px")).toBeNull();
  expect(typedChange("20px", "10px", "20px")).toBeNull();
  expect(typedChange("", "10px", "10px")).toBe("");
});
