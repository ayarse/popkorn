import { expect, test } from "bun:test";
import { clip, sceneBlurb } from "./scene-blurb";

test("sceneBlurb skips the author line and flattens the description", () => {
  const src =
    "/* Author: AI Generated */\n/* Mask — big `text`\n   revealed */\n:root {}";
  expect(sceneBlurb(src)).toBe("Mask: big text revealed.");
  expect(sceneBlurb(":root {}")).toBe("");
});

test("clip cuts at a word boundary", () => {
  expect(clip("one two three", 9)).toBe("one two…");
  expect(clip("short")).toBe("short");
});
