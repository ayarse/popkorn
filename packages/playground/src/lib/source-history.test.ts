import { describe, expect, test } from "bun:test";
import { addRule, moveElements } from "./source-edits";
import { SourceHistory } from "./source-history";

describe("SourceHistory", () => {
  test("push, undo, redo", () => {
    const h = new SourceHistory("a");
    expect(h.canUndo).toBe(false);
    h.push("b");
    h.push("c");
    expect(h.undo()).toBe("b");
    expect(h.undo()).toBe("a");
    expect(h.undo()).toBeNull();
    expect(h.redo()).toBe("b");
    expect(h.present).toBe("b");
    expect(h.canRedo).toBe(true);
  });

  test("identical push is a no-op", () => {
    const h = new SourceHistory("a");
    h.push("a");
    expect(h.canUndo).toBe(false);
  });

  test("a new push clears redo", () => {
    const h = new SourceHistory("a");
    h.push("b");
    h.undo();
    h.push("c");
    expect(h.canRedo).toBe(false);
    expect(h.undo()).toBe("a");
  });

  test("same key coalesces into one entry, undo breaks the run", () => {
    const h = new SourceHistory("a");
    h.push("b", "drag");
    h.push("c", "drag");
    h.push("d", "drag");
    expect(h.undo()).toBe("a");
    expect(h.canUndo).toBe(false);
    h.redo();
    h.push("e", "drag");
    expect(h.undo()).toBe("d");
    h.push("x", "other");
    h.push("y", "drag");
    expect(h.undo()).toBe("x");
  });

  test("minified flag travels with each entry", () => {
    const h = new SourceHistory("a");
    h.push("A", undefined, true);
    h.push("Ab");
    expect(h.minified).toBe(true);
    h.push("c", "agent", false);
    h.push("d", "agent");
    expect(h.minified).toBe(false);
    expect(h.undo()).toBe("Ab");
    expect(h.minified).toBe(true);
    h.undo();
    h.undo();
    expect(h.minified).toBe(false);
    h.redo();
    expect(h.minified).toBe(true);
    h.push("A", undefined, false);
    expect([h.present, h.minified, h.canRedo]).toEqual(["A", false, true]);
  });

  test("reset drops both stacks", () => {
    const h = new SourceHistory("a");
    h.push("b");
    h.undo();
    h.reset("z");
    expect(h.present).toBe("z");
    expect(h.canUndo || h.canRedo).toBe(false);
  });

  test("bounded by entry count and total size", () => {
    const h = new SourceHistory("0", 3);
    for (let i = 1; i <= 10; i++) h.push(String(i));
    expect([h.undo(), h.undo(), h.undo(), h.undo()]).toEqual([
      "9",
      "8",
      "7",
      null,
    ]);

    const big = new SourceHistory("x".repeat(10), 100, 25);
    big.push("y".repeat(10));
    big.push("z".repeat(10));
    expect(big.undo()).toBe("y".repeat(10));
    expect(big.canUndo).toBe(false);
  });

  // Walks every state back and forth, checking exact text at each step.
  const roundTrip = (states: string[]) => {
    const h = new SourceHistory(states[0]);
    for (const s of states.slice(1)) h.push(s);
    for (let i = states.length - 2; i >= 0; i--)
      expect(h.undo()).toBe(states[i]);
    expect(h.undo()).toBeNull();
    for (let i = 1; i < states.length; i++) expect(h.redo()).toBe(states[i]);
    expect(h.redo()).toBeNull();
  };

  test("splices round-trip edits at start, middle, end and full replacement", () => {
    const base = "a { fill: red; }\nb { fill: blue; }\n";
    roundTrip([
      base,
      `X${base}`,
      `X${base.replace("blue", "green")}`,
      `X${base.replace("blue", "green")}c {}`,
      "totally different",
      "",
      "aaa",
      "aaaa",
      "aa",
      "abab",
      "baba",
    ]);
  });

  test("coalesced run undoes to the state before the run, redo restores the end", () => {
    const h = new SourceHistory("x = 0;");
    h.push("x = 1;");
    for (let i = 2; i <= 9; i++)
      h.push(`x = ${i}; // ${"!".repeat(i)}`, "drag");
    h.push("x = 1;", "drag");
    h.push(`x = 77;${"?".repeat(20)}`, "drag");
    expect(h.undo()).toBe("x = 1;");
    expect(h.undo()).toBe("x = 0;");
    expect(h.redo()).toBe("x = 1;");
    expect(h.redo()).toBe(`x = 77;${"?".repeat(20)}`);
    h.undo();
    h.push("x = 1;!");
    expect(h.canRedo).toBe(false);
    expect(h.undo()).toBe("x = 1;");
  });

  test("small edits on a large source keep every entry within the char budget", () => {
    const big = "p { fill: red; }\n".repeat(15_000);
    const h = new SourceHistory(big, 100, 600_000);
    const states = [big];
    for (let i = 0; i < 150; i++) {
      const cur = states[i];
      const at = (i * 7919) % cur.length;
      states.push(`${cur.slice(0, at)}/*${i}*/${cur.slice(at)}`);
      h.push(states[i + 1]);
    }
    let steps = 0;
    while (h.undo() !== null) steps++;
    expect(steps).toBe(100);
    expect(h.present).toBe(states[50]);
  });

  test("cap eviction drops the oldest splice and keeps the rest exact", () => {
    const states = ["s0", "s01", "xs01", "xs01y", "x01y", "x0Q1y"];
    const h = new SourceHistory(states[0], 3);
    for (const s of states.slice(1)) h.push(s);
    expect([h.undo(), h.undo(), h.undo(), h.undo()]).toEqual([
      "x01y",
      "xs01y",
      "xs01",
      null,
    ]);
    expect([h.redo(), h.redo(), h.redo()]).toEqual(["xs01y", "x01y", "x0Q1y"]);
  });
});

test("two canvas creates and a multi-move undo as three steps", () => {
  // The edit layer writes creates and drag moves without a coalesce key.
  const s0 = "#hello { type: rect; width: 10px; height: 10px; }";
  const h = new SourceHistory(s0);
  const add = (src: string, id: string) => {
    const r = addRule(
      src,
      `#${id} {\n  type: rect;\n  x: 1px;\n  y: 1px;\n  width: 5px;\n  height: 5px;\n}`,
    );
    if (!r.ok) throw new Error(r.error);
    return r.source;
  };
  const s1 = add(s0, "rect-1");
  h.push(s1);
  const s2 = add(s1, "rect-2");
  h.push(s2);
  const m = moveElements(s2, [
    { selector: "#rect-1", type: "rect", dx: 4, dy: 2 },
    { selector: "#rect-2", type: "rect", dx: 4, dy: 2 },
  ]);
  if (!m.ok) throw new Error(m.error);
  h.push(m.source);
  expect(h.undo()).toBe(s2);
  expect(h.undo()).toBe(s1);
  expect(h.canUndo).toBe(true);
  expect(h.undo()).toBe(s0);
  expect(h.canUndo).toBe(false);
});
