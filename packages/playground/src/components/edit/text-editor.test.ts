import { describe, expect, test } from "bun:test";
import { parse, type Quad } from "@popkorn/player";
import { contentLiteral, quadMatrix } from "@/components/edit/text-editor";

describe("text editor", () => {
  test("contentLiteral parses back to the typed text", () => {
    for (const text of [
      'say "hi"',
      "a\nb",
      "literal \\n",
      "end\\",
      "",
      "it's",
    ]) {
      const v = parse(`#t { content: ${contentLiteral(text)}; }`).rules[0]
        .declarations[0].value;
      expect(v).toEqual({ type: "string", value: text });
    }
  });

  test("quadMatrix maps the local box onto the quad", () => {
    // 100×20 box, rotated 90° and doubled, top-left at client (50, 10).
    const quad: Quad = [
      { x: 50, y: 10 },
      { x: 50, y: 210 },
      { x: 10, y: 210 },
      { x: 10, y: 10 },
    ];
    expect(quadMatrix(quad, 100, 20, 5, 5)).toEqual([0, 2, -2, 0, 45, 5]);
    // Empty text: the x axis is inferred from the y axis.
    const flat: Quad = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 40 },
      { x: 0, y: 40 },
    ];
    expect(quadMatrix(flat, 0, 20, 0, 0)).toEqual([2, -0, 0, 2, 0, 0]);
    expect(quadMatrix(flat, 0, 0, 0, 0)).toBeNull();
  });
});
