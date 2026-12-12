import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import {
  buildKeyframeTracks,
  interpolateKeyframes,
} from "./animation/keyframes.js";
import { AnimationScheduler } from "./animation/scheduler.js";
import { hitTest } from "./runtime/hit-test.js";
import { buildSceneGraph } from "./scene/builder.js";
import { transformPoint } from "./scene/matrix.js";
import {
  createSceneNode,
  resetNodeToBase,
  snapshotNode,
} from "./scene/node.js";
import {
  buildMotionPath,
  parsePath,
  samplePathAt,
} from "./scene/path-parser.js";
import { computeLocalMatrix } from "./scene/transform.js";
import type {
  AnimationInstance,
  CircleData,
  KeyframeData,
  SceneNode,
} from "./scene/types.js";

// --- helpers -----------------------------------------------------------------

const build = (src: string) => buildSceneGraph(parse(src));
const cx = (n: SceneNode) => (n.shapeData as CircleData).cx;
const r = (n: SceneNode) => (n.shapeData as CircleData).r;

function circleNode(): SceneNode {
  const n = createSceneNode("c", "circle");
  n.shapeData = { type: "circle", cx: 0, cy: 0, r: 0 };
  n.fill = "rgb(0, 0, 0)";
  n.base = snapshotNode(n);
  return n;
}

function makeAnim(partial: Partial<AnimationInstance>): AnimationInstance {
  return {
    name: "a",
    duration: 100,
    timingFunction: "linear",
    iterationCount: 1,
    direction: "normal",
    delay: 0,
    fillMode: "forwards",
    tracks: [],
    ...partial,
  };
}

// --- (1) hold / step-end keyframes -------------------------------------------

test("step-end: holds the departing value across the segment, then jumps (number + color)", () => {
  const node = circleNode();
  const kf = buildKeyframeTracks([
    {
      offset: 0,
      properties: { r: 0, fill: "rgb(0, 0, 0)" },
      easing: "step-end",
    },
    { offset: 1, properties: { r: 100, fill: "rgb(100, 0, 0)" } },
  ]);

  // Anywhere inside the segment holds the first keyframe's value.
  resetNodeToBase(node);
  interpolateKeyframes(node, kf, 0.5);
  expect(r(node)).toBe(0);
  expect(node.fill).toBe("rgb(0, 0, 0)");

  resetNodeToBase(node);
  interpolateKeyframes(node, kf, 0.99);
  expect(r(node)).toBe(0);
  expect(node.fill).toBe("rgb(0, 0, 0)");

  // At the next keyframe it jumps.
  resetNodeToBase(node);
  interpolateKeyframes(node, kf, 1);
  expect(r(node)).toBe(100);
  expect(node.fill).toBe("rgb(100, 0, 0)");
});

test("skewX/skewY animate as number channels and land on the transform", () => {
  const node = circleNode();
  const kf = buildKeyframeTracks([
    { offset: 0, properties: { skewX: 0, skewY: 0 } },
    { offset: 1, properties: { skewX: 30, skewY: -10 } },
  ]);

  resetNodeToBase(node);
  interpolateKeyframes(node, kf, 0.5);
  expect(node.transform.skewX).toBeCloseTo(15, 6);
  expect(node.transform.skewY).toBeCloseTo(-5, 6);

  resetNodeToBase(node);
  interpolateKeyframes(node, kf, 1);
  expect(node.transform.skewX).toBeCloseTo(30, 6);
  expect(node.transform.skewY).toBeCloseTo(-10, 6);
});

test("skew() shorthand in @keyframes drives skewX and skewY channels", () => {
  const scene = build(
    "@keyframes s { from { transform: skew(0deg, 0deg); } to { transform: skew(40deg, 20deg); } }" +
      "#r { type: rect; width: 10px; height: 10px; animation: s 1s; }",
  );
  const node = scene.children[0];
  resetNodeToBase(node);
  interpolateKeyframes(node, node.animations[0].tracks, 0.5);
  expect(node.transform.skewX).toBeCloseTo(20, 6);
  expect(node.transform.skewY).toBeCloseTo(10, 6);
});

test("matrix() decomposes onto the channels and rebuilds the same matrix", () => {
  const cases = [
    [0.8, 0.3, 0.45, 1.1, 12, -7], // rotate + non-uniform scale + shear
    [-1, 0, 0, 1, 5, 0], // mirror
    [1, 0, 0, 1, 0, 0], // identity
  ];
  for (const [a, b, c, d, e, f] of cases) {
    const scene = build(
      `#r { type: rect; width: 10px; height: 10px; transform: matrix(${a}, ${b}, ${c}, ${d}, ${e}, ${f}); }`,
    );
    const m = computeLocalMatrix(scene.children[0]);
    const want = [a, c, e, b, d, f];
    const got = [m[0], m[1], m[2], m[3], m[4], m[5]];
    for (let i = 0; i < 6; i++) expect(got[i]).toBeCloseTo(want[i], 9);
  }
});

test("step-end parses from the animation shorthand and per-keyframe", () => {
  const root = build(`
    @keyframes blink { 0% { opacity: 1; } 50% { opacity: 0; animation-timing-function: step-end; } 100% { opacity: 1; } }
    #a { type: circle; r: 10px; animation: blink 1s step-end infinite; }
  `);
  const node = root.children[0];
  expect(node.animations[0].timingFunction).toBe("step-end");
  // The 50% keyframe's step-end easing, on the opacity track.
  const opacity = node.animations[0].tracks.find(
    (t) => t.property === "opacity",
  )!;
  expect(opacity.stops.find((s) => s.offset === 0.5)!.easing).toBe("step-end");
});

// --- (2) arc-length sampler --------------------------------------------------

test("sampler: straight line is exact for point and tangent", () => {
  const mp = buildMotionPath(parsePath("M 0 0 L 100 0"));
  expect(mp.length).toBeCloseTo(100, 6);
  const s = samplePathAt(mp, 0.25);
  expect(s.x).toBeCloseTo(25, 6);
  expect(s.y).toBeCloseTo(0, 6);
  expect(s.angle).toBeCloseTo(0, 6);

  // Vertical line -> tangent points down (+y), angle = PI/2.
  const v = samplePathAt(buildMotionPath(parsePath("M 0 0 L 0 100")), 0.5);
  expect(v.angle).toBeCloseTo(Math.PI / 2, 6);
});

test("sampler: quarter circle within tolerance", () => {
  // Quarter arc, radius 100, centre (0,0), from (100,0) to (0,100).
  const mp = buildMotionPath(parsePath("M 100 0 A 100 100 0 0 1 0 100"));
  expect(mp.length).toBeCloseTo((Math.PI / 2) * 100, 0); // ~157, chord-flattened
  const mid = samplePathAt(mp, 0.5);
  expect(mid.x).toBeCloseTo(Math.SQRT1_2 * 100, 0); // ~70.7
  expect(mid.y).toBeCloseTo(Math.SQRT1_2 * 100, 0);
});

test("sampler: tangent is continuous along a cubic, exact at the ends, abrupt at corners", () => {
  const mp = buildMotionPath(parsePath("M 10 10 C 30 10 90 70 90 90"));
  // Analytic tangent B'(t)/3 of that cubic.
  const tangent = (t: number) => {
    const mt = 1 - t;
    return Math.atan2(
      mt * mt * 0 + 2 * mt * t * 60 + t * t * 20,
      mt * mt * 20 + 2 * mt * t * 60 + t * t * 0,
    );
  };
  expect(samplePathAt(mp, 0).angle).toBeCloseTo(0, 9);
  expect(samplePathAt(mp, 1).angle).toBeCloseTo(Math.PI / 2, 9);

  const N = 4000;
  let prev = samplePathAt(mp, 0).angle;
  let maxStep = 0;
  for (let i = 1; i <= N; i++) {
    const a = samplePathAt(mp, i / N).angle;
    maxStep = Math.max(maxStep, Math.abs(a - prev));
    prev = a;
  }
  expect(maxStep).toBeLessThan(0.005); // per-segment angle was ~0.05 rad jumps

  // Mid-segment angles stay within 0.5 deg of the analytic tangent at the matching parameter.
  for (let k = 0; k < 32; k++) {
    const d = (mp.cumulative[k] + mp.cumulative[k + 1]) / 2 / mp.length;
    const err = Math.abs(samplePathAt(mp, d).angle - tangent((k + 0.5) / 32));
    expect(err).toBeLessThan(0.5 * (Math.PI / 180));
  }

  const corner = buildMotionPath(parsePath("M 0 0 L 100 0 L 100 100"));
  expect(samplePathAt(corner, 0.4999).angle).toBeCloseTo(0, 9);
  expect(samplePathAt(corner, 0.5001).angle).toBeCloseTo(Math.PI / 2, 9);

  // Closed smooth loop: the angle at 0% and 100% agree despite the zero-length Z.
  const loop = buildMotionPath(
    parsePath("M 100 0 A 100 100 0 0 1 -100 0 A 100 100 0 0 1 100 0 Z"),
  );
  const a0 = samplePathAt(loop, 0).angle;
  const a1 = samplePathAt(loop, 1).angle;
  expect(Math.cos(a0 - a1)).toBeCloseTo(1, 9);
  expect(Number.isNaN(a1)).toBe(false);
});

// --- (3) offset-distance drives the local matrix -----------------------------

test("offset-distance animates via the registry and moves the local matrix", () => {
  const node = createSceneNode("n", "rect");
  node.shapeData = {
    type: "rect",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rx: 0,
    ry: 0,
  };
  node.offsetPath = buildMotionPath(parsePath("M 0 0 L 100 0"));
  node.base = snapshotNode(node);

  const kf = buildKeyframeTracks([
    { offset: 0, properties: { "offset-distance": 0 } },
    { offset: 1, properties: { "offset-distance": 1 } },
  ]);
  resetNodeToBase(node);
  interpolateKeyframes(node, kf, 0.5);
  expect(node.offsetDistance).toBeCloseTo(0.5, 6);

  // Local matrix places the node's origin 50px along the path.
  const p = transformPoint(computeLocalMatrix(node), 0, 0);
  expect(p.x).toBeCloseTo(50, 6);
  expect(p.y).toBeCloseTo(0, 6);
});

test("offset-rotate auto applies the path tangent to the local matrix", () => {
  const node = createSceneNode("n", "rect");
  node.shapeData = {
    type: "rect",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rx: 0,
    ry: 0,
  };
  node.offsetPath = buildMotionPath(parsePath("M 0 0 L 0 100")); // vertical, tangent PI/2
  node.offsetDistance = 0.5;
  node.offsetRotate = { auto: true, angle: 0 };

  const m = computeLocalMatrix(node);
  // Rotation by PI/2: [cos, -sin] = [0, -1]; translation is the path point (0,50).
  expect(m[0]).toBeCloseTo(0, 6);
  expect(m[1]).toBeCloseTo(-1, 6);
  expect(m[2]).toBeCloseTo(0, 6);
  expect(m[5]).toBeCloseTo(50, 6);
});

test("offset-distance 0 places the node at the path START, not identity", () => {
  const node = createSceneNode("n", "rect");
  node.shapeData = {
    type: "rect",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rx: 0,
    ry: 0,
  };
  node.offsetPath = buildMotionPath(parsePath("M 40 40 L 100 40"));
  // Per CSS, offset-distance:0 sits the node at the path's first point (40,40) —
  // not at the identity offset. (A node holding its first keyframe before its
  // offset-distance animation begins must show there, not collapse to origin.)
  const p = transformPoint(computeLocalMatrix(node), 0, 0);
  expect(p.x).toBeCloseTo(40, 6);
  expect(p.y).toBeCloseTo(40, 6);
});

test("no offset-path leaves the node at its authored position", () => {
  const node = createSceneNode("n", "rect");
  node.shapeData = {
    type: "rect",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rx: 0,
    ry: 0,
  };
  // No motion path -> the sampled placement is skipped entirely (identity).
  const p = transformPoint(computeLocalMatrix(node), 0, 0);
  expect(p.x).toBeCloseTo(0, 6);
  expect(p.y).toBeCloseTo(0, 6);
});

// --- (4) hit-test shares the motion-path matrix ------------------------------

test("hit-test agrees with the render matrix for a node mid-path", () => {
  const root = createSceneNode("root", "group");
  const rect = createSceneNode("r", "rect");
  rect.shapeData = {
    type: "rect",
    x: 0,
    y: 0,
    width: 20,
    height: 20,
    rx: 0,
    ry: 0,
  };
  rect.offsetPath = buildMotionPath(parsePath("M 0 0 L 100 0"));
  rect.offsetDistance = 0.5; // placed at x+50, no rotation (tangent angle 0)
  rect.interactive = true; // hit-test only records interactive nodes
  rect.parent = root;
  root.children.push(rect);

  // The offset moved the box to world x [50,70]; a point there hits it.
  expect(hitTest(root, { x: 60, y: 10 })).toBe(rect);
  // The authored position (x [0,20]) is now empty.
  expect(hitTest(root, { x: 10, y: 10 })).toBe(null);
});

// --- (5) negative animation-delay --------------------------------------------

test("negative delay: value at t=0 equals a zero-delay animation at t=|delay|", () => {
  const kf = buildKeyframeTracks([
    { offset: 0, properties: { r: 0 } },
    { offset: 1, properties: { r: 100 } },
  ]);
  const sched = new AnimationScheduler();

  const a = circleNode();
  a.animations = [
    makeAnim({
      delay: -450,
      duration: 100,
      iterationCount: Infinity,
      tracks: kf,
    }),
  ];
  resetNodeToBase(a);
  sched.sampleNode(a, 0);

  const b = circleNode();
  b.animations = [
    makeAnim({
      delay: 0,
      duration: 100,
      iterationCount: Infinity,
      tracks: kf,
    }),
  ];
  resetNodeToBase(b);
  sched.sampleNode(b, 450);

  expect(r(a)).toBeCloseTo(r(b), 6);
  expect(r(a)).toBeCloseTo(50, 6); // 450 % 100 = 50
});

test("negative delay: iteration accounting includes the skipped part (alternate)", () => {
  const kf = buildKeyframeTracks([
    { offset: 0, properties: { r: 0 } },
    { offset: 1, properties: { r: 100 } },
  ]);
  const node = circleNode();
  // local = 0 - (-125) = 125 -> iteration 1 (odd) -> alternate reverses.
  node.animations = [
    makeAnim({
      delay: -125,
      duration: 100,
      iterationCount: Infinity,
      direction: "alternate",
      tracks: kf,
    }),
  ];
  resetNodeToBase(node);
  new AnimationScheduler().sampleNode(node, 0);
  // Odd iteration reverses progress 0.25 -> 0.75 -> r = 75. A naive "restart at
  // t=0" would land in iteration 0 (r = 25), so 75 proves the skip is counted.
  expect(r(node)).toBeCloseTo(75, 6);
});

test("negative delay: backwards fill never shows (animation already active at t=0)", () => {
  const node = circleNode();
  (node.shapeData as CircleData).r = 999; // base distinct from the first keyframe
  node.base = snapshotNode(node);
  node.animations = [
    makeAnim({
      delay: -50,
      duration: 100,
      fillMode: "backwards",
      tracks: buildKeyframeTracks([
        { offset: 0, properties: { r: 0 } },
        { offset: 1, properties: { r: 100 } },
      ]),
    }),
  ];
  resetNodeToBase(node);
  new AnimationScheduler().sampleNode(node, 0);
  expect(r(node)).toBeCloseTo(50, 6); // active value, not first-keyframe 0 or base 999
});

// --- (6) offset-path parses end-to-end ---------------------------------------

// --- (5b) multi-subpath motion paths: M jumps are zero-length ----------------

test("multi-subpath length excludes the gap between subpaths (getTotalLength)", () => {
  // Two 100-long spans with a 100-wide gap; total travel is 200, not 300.
  const mp = buildMotionPath(parsePath("M 0 0 L 100 0 M 200 0 L 300 0"));
  expect(mp.length).toBeCloseTo(200, 6);
});

test("sampling past a subpath's end jumps to the next subpath's start", () => {
  const mp = buildMotionPath(parsePath("M 0 0 L 100 0 M 200 0 L 300 0"));
  // distance 0.5 sits exactly on the boundary: the first span ends at (100,0)
  // but a getPointAtLength jump lands us at the SECOND span's start (200,0).
  const at = samplePathAt(mp, 0.5);
  expect(at.x).toBeCloseTo(200, 6);
  expect(at.y).toBeCloseTo(0, 6);
  // Just past the boundary continues along the second span.
  const past = samplePathAt(mp, 0.5 + 1 / 200);
  expect(past.x).toBeCloseTo(201, 6);
});

test("an even sweep over two subpaths never lands inside the gap", () => {
  const mp = buildMotionPath(parsePath("M 0 0 L 100 0 M 200 0 L 300 0"));
  const N = 40;
  for (let i = 0; i < N; i++) {
    const { x } = samplePathAt(mp, i / (N - 1));
    // Every sample must be ON a drawn span: x in [0,100] or [200,300], never
    // interpolated across the (100,200) gap.
    const onSpan =
      (x >= -1e-6 && x <= 100 + 1e-6) || (x >= 200 - 1e-6 && x <= 300 + 1e-6);
    expect(onSpan).toBe(true);
  }
});

// --- (6) offset-path parses end-to-end ---------------------------------------

test("builder: offset-path / offset-distance / offset-rotate parse onto the node", () => {
  const root = build(`
    #plane {
      type: rect; width: 20px; height: 20px;
      offset-path: path('M 0 0 L 100 0');
      offset-distance: 25%;
      offset-rotate: auto 90deg;
    }
  `);
  const node = root.children[0];
  expect(node.offsetPath).not.toBeNull();
  expect(node.offsetPath!.length).toBeCloseTo(100, 6);
  expect(node.offsetDistance).toBeCloseTo(0.25, 6);
  expect(node.offsetRotate).toEqual({ auto: true, angle: 90 });
  // Base captured the authored distance so per-frame reset restores it.
  expect(node.base.offsetDistance).toBeCloseTo(0.25, 6);
  void cx;
});

test("builder: offset-distance folds sibling-index() to a distinct value per copy", () => {
  const root = build(`
    @define dot {
      type: circle; r: 2px;
      offset-path: path('M 0 0 L 100 0');
      offset-distance: calc(sibling-index() / sibling-count() * 100%);
    }
    #swarm { use: dot; repeat: 4; }
  `);
  const copies = root.children;
  expect(copies.length).toBe(4);
  // 1/4, 2/4, 3/4, 4/4 — the `* 100%` folds to a percent (→ 0..1 fraction),
  // NOT the bare numeric 25/50/75/100 that would clamp to 1.
  const got = copies.map((n) => n.offsetDistance);
  expect(got[0]).toBeCloseTo(0.25, 6);
  expect(got[1]).toBeCloseTo(0.5, 6);
  expect(got[2]).toBeCloseTo(0.75, 6);
  expect(got[3]).toBeCloseTo(1, 6);
  // Distinct per copy, so the sampler places each at its own spot on the path.
  expect(new Set(got).size).toBe(4);
});
