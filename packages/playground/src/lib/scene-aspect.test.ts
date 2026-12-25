import { expect, test } from "bun:test";
import { sceneAspect } from "./scene-aspect";

test("sceneAspect reads the canvas box in any order, else 1", () => {
  expect(sceneAspect(":root { width: 400px; height: 200px; }")).toBe(2);
  expect(sceneAspect(":root { height: 200px; /* w */ width: 400px }")).toBe(2);
  expect(sceneAspect("#a { type: rect; }")).toBe(1);
  expect(sceneAspect(":root { width: 400px; height: 0px; }")).toBe(1);
  expect(sceneAspect("#a { x: url(oops) }")).toBe(1);
});

test("sceneAspect stays quick on hostile text", () => {
  const started = performance.now();
  sceneAspect(":root{".repeat(16_000));
  sceneAspect(`:root{${"width:1px;".repeat(10_000)}`);
  expect(performance.now() - started).toBeLessThan(1000);
});
