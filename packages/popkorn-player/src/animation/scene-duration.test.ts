import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import type { Renderer } from "../renderer/interface.js";
import { RenderLoop } from "../runtime/loop.js";
import { buildSceneGraph } from "../scene/builder.js";
import { createSceneNode } from "../scene/node.js";
import type { AnimationInstance, SceneNode } from "../scene/types.js";
import { computeSceneDuration } from "./scheduler.js";

function anim(partial: Partial<AnimationInstance>): AnimationInstance {
  return {
    name: "a",
    duration: 1000,
    timingFunction: "linear",
    iterationCount: 1,
    direction: "normal",
    delay: 0,
    fillMode: "forwards",
    tracks: [],
    ...partial,
  };
}

function node(id: string, animations: AnimationInstance[] = []): SceneNode {
  const n = createSceneNode(id, "group");
  n.animations = animations;
  return n;
}

test("sceneDuration: finite = max(delay + duration × iterations)", () => {
  const root = node("root");
  const a = node("a", [
    anim({ duration: 1000, iterationCount: 2, delay: 500 }),
  ]); // 2500
  const b = node("b", [anim({ duration: 800, iterationCount: 1 })]); // 800
  root.children.push(a, b);
  expect(computeSceneDuration(root)).toBe(2500);
});

test("sceneDuration: infinite iterations count as ONE iteration", () => {
  const root = node("root");
  root.children.push(
    node("spin", [anim({ duration: 3000, iterationCount: Infinity })]),
  );
  expect(computeSceneDuration(root)).toBe(3000);
});

test("sceneDuration: no animations => 0", () => {
  const root = node("root");
  root.children.push(node("a"), node("b"));
  expect(computeSceneDuration(root)).toBe(0);
});

// --- `:root { duration }` -----------------------------------------------------

const nullRenderer = () =>
  new Proxy({} as Renderer, {
    get: (_, k) => (k === "supportsFilter" ? () => true : () => {}),
  });

const loopFor = (css: string) => {
  const root = buildSceneGraph(parse(css));
  const loop = new RenderLoop(nullRenderer());
  loop.setScene(root);
  loop.pause();
  return { root, loop };
};

test("sceneDuration: :root duration overrides the latest animation end", () => {
  const { root, loop } = loopFor(
    ":root { width: 10px; height: 10px; duration: 3s; } @keyframes k { to { opacity: 0; } } #a { type: rect; animation: k 1s; }",
  );
  expect(root.sceneDuration).toBe(3000);
  expect(computeSceneDuration(root)).toBe(3000);
  expect(loop.duration).toBe(3000);
  loop.seek(2500); // static tail: still inside the clip
  expect(loop.currentTime).toBe(2500);
  loop.seek(9000); // play-once holds at the authored end
  expect(loop.currentTime).toBe(3000);
});

test("sceneDuration: visibility-window-only scene gets a length from :root duration", () => {
  const { loop } = loopFor(
    ":root { width: 10px; height: 10px; duration: 2000ms; } #a { type: rect; visible-from: 500ms; visible-until: 1500ms; }",
  );
  expect(loop.duration).toBe(2000);
});

test("sceneDuration: an authored duration bounds all-infinite and time-scoped scenes", () => {
  const perpetual = loopFor(
    ":root { duration: 4s; } @keyframes k { to { opacity: 0; } } #a { type: rect; animation: k 1s infinite; }",
  );
  expect(perpetual.loop.duration).toBe(4000); // wraps at 4s instead of free-running
  const scoped = loopFor(
    ":root { duration: 4s; } @keyframes k { to { opacity: 0; } } #g { type: group; time-scale: 0.5; > #a { type: rect; animation: k 1s; } }",
  );
  scoped.loop.seek(9000);
  expect(scoped.loop.currentTime).toBe(4000);
});

test("sceneDuration: time scoping counts in scene time", () => {
  const length = (scope: string, anim: string) =>
    computeSceneDuration(
      loopFor(
        `@keyframes k { to { opacity: 0; } } #g { type: group; ${scope} > #a { type: rect; animation: k ${anim}; } }`,
      ).root,
    );
  expect(length("time-offset: 2s;", "1s")).toBe(3000);
  expect(length("time-offset: -0.5s;", "1s")).toBe(500);
  expect(length("time-offset: 1s; time-scale: 0.5;", "1s 1s")).toBe(5000);
  // A loop started early keeps its whole cycle.
  expect(length("time-offset: -0.5s;", "1s infinite")).toBe(1000);
  expect(length("time-remap: 0s 0s, 4s 1s;", "1s")).toBe(4000);
});

test("sceneDuration: machine scenes stay unbounded; duration only feeds export length", () => {
  const { root, loop } = loopFor(
    ":root { duration: 4s; } @machine m { initial: a; state a {} } #a { type: rect; &:state(a) { opacity: 0.5; } }",
  );
  expect(loop.duration).toBe(Infinity);
  expect(computeSceneDuration(root)).toBe(4000);
});
