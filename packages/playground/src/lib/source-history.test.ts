import { describe, expect, test } from "bun:test";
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
});
