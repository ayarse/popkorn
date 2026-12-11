import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import { buildSceneGraph } from "../scene/builder.js";
import {
  createSceneNode,
  resetNodeToBase,
  snapshotNode,
} from "../scene/node.js";
import type {
  AnimationInstance,
  CircleData,
  SceneNode,
} from "../scene/types.js";
import { buildKeyframeTracks } from "./keyframes.js";
import {
  AnimationScheduler,
  animationsEndTime,
  sampleInstanceAtProgress,
  sampleNodeAtProgress,
} from "./scheduler.js";

// --- helpers -----------------------------------------------------------------

function makeAnim(partial: Partial<AnimationInstance>): AnimationInstance {
  return {
    name: "a",
    duration: 100,
    timingFunction: "linear",
    iterationCount: 1,
    direction: "normal",
    delay: 0,
    fillMode: "forwards",
    composition: "replace",
    tracks: [],
    ...partial,
  };
}

function circleNode(): SceneNode {
  const n = createSceneNode("c", "circle");
  n.shapeData = { type: "circle", cx: 0, cy: 0, r: 10 };
  n.fill = "#000000";
  n.strokeWidth = 1;
  n.base = snapshotNode(n);
  return n;
}

const r = (n: SceneNode) => (n.shapeData as CircleData).r;

// --- (1) animationsEndTime ---------------------------------------------------

test("endTime: single finite instance = delay + duration * iterations", () => {
  expect(
    animationsEndTime([
      makeAnim({ duration: 200, iterationCount: 3, delay: 50 }),
    ]),
  ).toBe(650);
});

test("endTime: multi-instance takes the latest end", () => {
  const insts = [
    makeAnim({ duration: 100, iterationCount: 1 }), // 100
    makeAnim({ duration: 200, iterationCount: 2, delay: 30 }), // 430
    makeAnim({ duration: 500, iterationCount: 1 }), // 500
  ];
  expect(animationsEndTime(insts)).toBe(500);
});

test("endTime: any infinite instance => Infinity", () => {
  const insts = [
    makeAnim({ duration: 100, iterationCount: 1 }),
    makeAnim({ duration: 100, iterationCount: Infinity }),
  ];
  expect(animationsEndTime(insts)).toBe(Infinity);
});

test("endTime: empty list => Infinity (a state with no animations never completes)", () => {
  expect(animationsEndTime([])).toBe(Infinity);
});

// --- (2) entry-time anchoring: sampleNode(node, t - entryTime) ----------------

test("anchoring: sampling at t-entryTime equals sampling a state that began at 0", () => {
  const kf = buildKeyframeTracks([
    { offset: 0, properties: { r: 0 } },
    { offset: 1, properties: { r: 100 } },
  ]);
  const anchored = circleNode();
  anchored.animations = [makeAnim({ duration: 100, tracks: kf })];
  const fresh = circleNode();
  fresh.animations = [makeAnim({ duration: 100, tracks: kf })];
  const sched = new AnimationScheduler();

  const entryTime = 1000;
  const localTime = 1040; // 40ms into the state

  resetNodeToBase(anchored);
  sched.sampleNode(anchored, localTime - entryTime); // = 40
  resetNodeToBase(fresh);
  sched.sampleNode(fresh, 40);

  expect(r(anchored)).toBe(r(fresh));
  expect(r(anchored)).toBe(40);
});

test("anchoring: before entry (negative shifted time), none/forwards => base", () => {
  const node = circleNode(); // base r = 10
  node.animations = [
    makeAnim({
      fillMode: "none",
      tracks: buildKeyframeTracks([
        { offset: 0, properties: { r: 0 } },
        { offset: 1, properties: { r: 100 } },
      ]),
    }),
  ];
  const sched = new AnimationScheduler();

  const entryTime = 1000;
  resetNodeToBase(node);
  sched.sampleNode(node, 500 - entryTime); // -500: state not yet entered
  expect(r(node)).toBe(10); // untouched -> base
});

test("anchoring: before entry (negative shifted time), backwards fill => first keyframe", () => {
  const node = circleNode(); // base r = 10, distinct from first keyframe
  node.animations = [
    makeAnim({
      fillMode: "backwards",
      tracks: buildKeyframeTracks([
        { offset: 0, properties: { r: 0 } },
        { offset: 1, properties: { r: 100 } },
      ]),
    }),
  ];
  const sched = new AnimationScheduler();

  const entryTime = 1000;
  resetNodeToBase(node);
  sched.sampleNode(node, 500 - entryTime); // -500: before entry
  expect(r(node)).toBe(0); // holds first-keyframe value, not base 10
});

// --- (3) progress sampling (animation-timeline) ------------------------------

test("progress: 0 / 0.5 / 1 map across one iteration", () => {
  const anim = makeAnim({
    duration: 100,
    tracks: buildKeyframeTracks([
      { offset: 0, properties: { r: 0 } },
      { offset: 1, properties: { r: 100 } },
    ]),
  });

  const at = (p: number) => {
    const n = circleNode();
    resetNodeToBase(n);
    sampleInstanceAtProgress(n, anim, p);
    return r(n);
  };

  expect(at(0)).toBe(0);
  expect(at(0.5)).toBe(50);
  expect(at(1)).toBe(100);
});

test("progress: clamps out-of-range values to [0,1]", () => {
  const anim = makeAnim({
    duration: 100,
    tracks: buildKeyframeTracks([
      { offset: 0, properties: { r: 0 } },
      { offset: 1, properties: { r: 100 } },
    ]),
  });

  const at = (p: number) => {
    const n = circleNode();
    resetNodeToBase(n);
    sampleInstanceAtProgress(n, anim, p);
    return r(n);
  };

  expect(at(-2)).toBe(0); // clamps low
  expect(at(3)).toBe(100); // clamps high
});

test("progress: delay and iterationCount are ignored (progress is the playhead)", () => {
  // A 5000ms delay and 10 iterations would matter on the clock; under progress
  // they are irrelevant — 0.25 maps to a quarter of ONE iteration.
  const anim = makeAnim({
    duration: 100,
    delay: 5000,
    iterationCount: 10,
    tracks: buildKeyframeTracks([
      { offset: 0, properties: { r: 0 } },
      { offset: 1, properties: { r: 100 } },
    ]),
  });
  const n = circleNode();
  resetNodeToBase(n);
  sampleInstanceAtProgress(n, anim, 0.25);
  expect(r(n)).toBe(25);
});

test("progress: direction reverse mirrors progress", () => {
  const anim = makeAnim({
    duration: 100,
    direction: "reverse",
    tracks: buildKeyframeTracks([
      { offset: 0, properties: { r: 0 } },
      { offset: 1, properties: { r: 100 } },
    ]),
  });
  const n = circleNode();
  resetNodeToBase(n);
  sampleInstanceAtProgress(n, anim, 0.25);
  expect(r(n)).toBe(75); // 1 - 0.25
});

test("progress: sampleNodeAtProgress scrubs every animation on the node", () => {
  const n = circleNode();
  n.animations = [
    makeAnim({
      duration: 100,
      tracks: buildKeyframeTracks([
        { offset: 0, properties: { r: 0 } },
        { offset: 1, properties: { r: 100 } },
      ]),
    }),
  ];
  resetNodeToBase(n);
  sampleNodeAtProgress(n, 0.5);
  expect(r(n)).toBe(50);
});

test("step-end at 50% of a 2s animation jumps at exactly t = 1000ms (CSS boundary rule)", () => {
  const root = buildSceneGraph(
    parse(
      "@keyframes k { 0% { opacity: 0; animation-timing-function: step-end; } 50% { opacity: 0.5; animation-timing-function: step-end; } 100% { opacity: 1; } } #a { type: rect; animation: k 2s linear infinite; }",
    ),
  );
  const a = root.children[0];
  const s = new AnimationScheduler();
  for (const [t, want] of [
    [999, 0],
    [1000, 0.5],
    [1999, 0.5],
    [2000, 0],
  ] as const) {
    resetNodeToBase(a);
    s.sampleNode(a, t);
    expect(a.opacity).toBe(want);
  }
});
