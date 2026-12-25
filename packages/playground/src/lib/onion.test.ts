import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import { buildSceneGraph, type SceneNode } from "@popkorn/player";
import { hideStill, planGhosts } from "./onion";

test("planGhosts: farthest first, fading out, never outside the scene", () => {
  const mid = planGhosts(1000, 2000);
  expect(mid.map((g) => g.timeMs)).toEqual([700, 1300, 800, 1200, 900, 1100]);
  expect(mid.map((g) => g.past)).toEqual([
    true,
    false,
    true,
    false,
    true,
    false,
  ]);
  expect(mid[0].alpha).toBeCloseTo(0.12);
  expect(mid[5].alpha).toBeCloseTo(0.5);
  expect(planGhosts(0, 150).map((g) => g.timeMs)).toEqual([100]);
  expect(planGhosts(50, Number.POSITIVE_INFINITY)).toHaveLength(3);
});

test("hideStill: only leaves that nothing moves are hidden", () => {
  const root = buildSceneGraph(
    parse(`
      #bg { type: rect; width: 10px; height: 10px; }
      #g { type: group; animation: m 1s; > #inside { type: rect; } }
      #still { type: group; > #ball { type: circle; animation: m 1s; } > #dot { type: circle; } }
      #hole { type: circle; }
      #dust { type: particles; count: 2; x: calc(input(time) * 1px); }
      #sand { type: particles; count: 2; x: 4px; }
      #cut { type: rect; mask: #hole; animation: m 1s; }
      @keyframes m { 100% { opacity: 0; } }
    `),
  );
  hideStill(root);
  const hidden: string[] = [];
  const walk = (n: SceneNode) => {
    if (n.base.displayNone) hidden.push(n.id);
    n.children.forEach(walk);
  };
  walk(root);
  expect(hidden).toEqual(["bg", "dot", "sand"]);
});
