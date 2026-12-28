import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import { buildKeyframeTracks } from "../animation/keyframes.js";
import { filterToCSS } from "../renderer/filter-css.js";
import type { Renderer } from "../renderer/interface.js";
import type {
  Color,
  GradientData,
  PathCommand,
  ResolvedClip,
  TrimDescriptor,
} from "../renderer/types.js";
import { buildSceneGraph } from "../scene/builder.js";
import type { Matrix3x3 } from "../scene/matrix.js";
import { IDENTITY_MATRIX } from "../scene/matrix.js";
import { createSceneNode, snapshotNode } from "../scene/node.js";
import type {
  AnimationInstance,
  BlendMode,
  CircleData,
  FillRule,
  MaskMode,
  SceneNode,
  StrokeLineCap,
  TextAnchor,
} from "../scene/types.js";
import { RenderLoop } from "./loop.js";
import { sceneExportLength, sceneIsPerpetual } from "./scene-analysis.js";

// A dot whose opacity ramps 0 -> 1 over a single 3s iteration, then holds
// (fill: forwards). sceneDuration is that iteration (3000). A FINITE clip — it
// exercises the wrap/clamp/complete machinery; contrast `perpetualDot`. The
// recording renderer captures the sampled opacity as the first (only) setOpacity
// call per frame.
function fadingDot(): SceneNode {
  const node = createSceneNode("dot", "circle");
  node.shapeData = { type: "circle", cx: 0, cy: 0, r: 10 };
  node.opacity = 0;
  node.base = snapshotNode(node);
  const fade: AnimationInstance = {
    name: "fade",
    duration: 3000,
    timingFunction: "linear",
    iterationCount: 1,
    direction: "normal",
    delay: 0,
    fillMode: "forwards",
    tracks: buildKeyframeTracks([
      { offset: 0, properties: { opacity: 0 } },
      { offset: 1, properties: { opacity: 1 } },
    ]),
  };
  node.animations = [fade];
  return node;
}

// Like `fadingDot` but the ramp is `infinite`. sceneDuration is still the single
// iteration (3000), yet the scene has no honest end: it's all-infinite with no
// visibility window, so the loop treats it as unbounded and free-runs the clock.
function perpetualDot(): SceneNode {
  const node = fadingDot();
  node.animations[0].iterationCount = Infinity;
  return node;
}

// Minimal no-op renderer that records setOpacity calls (in draw order) and
// counts frames (beginFrame calls) so tests can assert that a repaint happened.
function createRecordingRenderer(): Renderer & {
  opacities: number[];
  fills: (Color | null)[];
  texts: string[];
  paths: PathCommand[][];
  filters: string[];
  clips: ResolvedClip[];
  blends: BlendMode[];
  frames: number;
} {
  return {
    opacities: [],
    fills: [],
    texts: [],
    paths: [],
    filters: [],
    clips: [],
    blends: [],
    frames: 0,
    clear() {},
    beginFrame() {
      this.frames++;
    },
    endFrame() {},
    drawRect() {},
    drawCircle() {},
    drawEllipse() {},
    drawPath(c: PathCommand[]) {
      this.paths.push(c);
    },
    drawText(text: string) {
      this.texts.push(text);
    },
    drawImage() {},
    supportsFilter() {
      return true;
    },
    compositeFilter(filter: string, drawContent: () => void) {
      this.filters.push(filter);
      drawContent();
    },
    clip(c: ResolvedClip) {
      this.clips.push(c);
    },
    compositeMask(_m: MaskMode, drawContent: () => void, drawMask: () => void) {
      drawContent();
      drawMask();
    },
    setFill(c: Color | null) {
      this.fills.push(c);
    },
    setFillGradient(_g: GradientData | null) {},
    setStroke(_c: Color | null, _w: number) {},
    setStrokeGradient(_g: GradientData | null) {},
    setStrokeLineCap(_c: StrokeLineCap) {},
    setStrokeLineJoin() {},
    setStrokeMiterLimit() {},
    setTrim(_t: TrimDescriptor | null) {},
    setDash() {},
    setFillRule(_r: FillRule) {},
    setPaintOrder() {},
    setBlendMode(mode: BlendMode) {
      this.blends.push(mode);
    },
    setOpacity(opacity: number) {
      this.opacities.push(opacity);
    },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform(_m: Matrix3x3) {},
    getWidth() {
      return 100;
    },
    getHeight() {
      return 100;
    },
  };
}

test("render walk: group opacity cascades multiplicatively to children", () => {
  const parent = createSceneNode("parent", "group");
  parent.opacity = 0.5;
  parent.base = snapshotNode(parent);

  const child = createSceneNode("child", "circle");
  child.shapeData = { type: "circle", cx: 0, cy: 0, r: 10 };
  child.opacity = 0.6;
  child.base = snapshotNode(child);
  child.parent = parent;
  parent.children.push(child);

  const renderer = createRecordingRenderer();
  const loop = new RenderLoop(renderer);
  loop.setScene(parent);
  loop.seek(0); // resolves + draws one frame while stopped

  // Parent draws at its own opacity (0.5); child's effective opacity is the
  // product of the inherited parent alpha and its own opacity (0.5 * 0.6).
  expect(renderer.opacities[0]).toBeCloseTo(0.5, 6);
  expect(renderer.opacities[1]).toBeCloseTo(0.3, 6);
});

// Regression: seek(t) must repaint synchronously even while paused-and-running.
// A paused loop keeps its rAF alive for interaction, but a backgrounded tab
// throttles rAF to nothing, so seek can't defer the repaint to the next frame —
// the displayed frame would stay stale (invariant 4: seek is a pure function of
// time, and that includes what's on the canvas).
test("seek repaints synchronously while paused (does not wait for the next rAF)", () => {
  // Stub rAF so start() can flip the loop to "running" without ever delivering a
  // real frame afterwards — modelling a throttled/backgrounded tab.
  const g = globalThis as unknown as {
    requestAnimationFrame?: (cb: (t: number) => void) => number;
  };
  const prevRaf = g.requestAnimationFrame;
  g.requestAnimationFrame = () => 0; // schedule, but never call back

  try {
    const node = createSceneNode("dot", "circle");
    node.shapeData = { type: "circle", cx: 0, cy: 0, r: 10 };
    node.base = snapshotNode(node);

    const renderer = createRecordingRenderer();
    const loop = new RenderLoop(renderer);
    loop.setScene(node);
    loop.start(); // one synchronous frame, then a rAF that never fires
    loop.pause(); // frozen, but still "running"
    expect(loop.paused).toBe(true);
    expect(loop.running).toBe(true);

    const before = renderer.frames;
    loop.seek(500);
    // Exactly one repaint happened right now, without any rAF tick.
    expect(renderer.frames).toBe(before + 1);
    expect(loop.currentTime).toBe(500);
  } finally {
    g.requestAnimationFrame = prevRaf;
  }
});

// Loop OFF: past the scene duration a finite timeline holds at the end of one
// full pass ("play once and stop"). (Paused first, mirroring the demo's scrub
// flow, so currentTime is exact rather than free-running by wall clock.)
test("loop off: time past duration clamps to sceneDuration", () => {
  const renderer = createRecordingRenderer();
  const loop = new RenderLoop(renderer);
  loop.setScene(fadingDot()); // sceneDuration = 3000, loop defaults off
  loop.pause();

  loop.seek(3000);
  const opacityAtEnd = renderer.opacities.at(-1)!;
  expect(loop.currentTime).toBe(3000);

  // Seek well past the end: currentTime and the sampled frame both hold at 3000.
  loop.seek(9000);
  expect(loop.currentTime).toBe(3000);
  expect(renderer.opacities.at(-1)!).toBe(opacityAtEnd);

  // Idempotent (invariant 4): seeking further past the end gives the same frame.
  loop.seek(12000);
  expect(loop.currentTime).toBe(3000);
  expect(renderer.opacities.at(-1)!).toBe(opacityAtEnd);
});

// `complete` fires exactly once when a play-once timeline first passes its end,
// stays latched across held-at-end frames, and re-arms after a seek back inside.
test("complete fires once at end, re-fires after seek-back", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(fadingDot()); // sceneDuration = 3000, loop off
  loop.pause();

  let completes = 0;
  loop.setCompleteCallback(() => completes++);

  loop.seek(1000); // inside the clip — no completion
  expect(completes).toBe(0);

  loop.seek(9000); // past the end — fires once
  expect(completes).toBe(1);

  loop.seek(12000); // still past — latched, no re-fire
  expect(completes).toBe(1);

  loop.seek(500); // back inside — re-arms
  loop.seek(9000); // past again — fires once more
  expect(completes).toBe(2);
});

// A looping scene never "completes" — the timeline wraps instead of ending.
test("complete never fires while looping", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(fadingDot());
  loop.setLoop(true);

  let completes = 0;
  loop.setCompleteCallback(() => completes++);

  loop.seek(4000);
  loop.seek(7000);
  expect(completes).toBe(0);
});

// Loop ON: past the duration the timeline wraps back into [0, duration) so the
// animation keeps cycling. (Not paused — the wrap only runs on a live timeline.)
test("loop on: time past duration wraps", () => {
  const renderer = createRecordingRenderer();
  const loop = new RenderLoop(renderer);
  loop.setScene(fadingDot());
  loop.setLoop(true);

  atFrozenClock(() => {
    loop.seek(4000); // 4000 % 3000 = 1000 -> one third through the ramp
    expect(loop.currentTime).toBe(1000);
  });
  expect(renderer.opacities.at(-1)!).toBeCloseTo(1000 / 3000, 3);

  // Turning loop back off then seeking past the end freezes at the duration.
  loop.setLoop(false);
  loop.pause();
  loop.seek(8000);
  expect(loop.currentTime).toBe(3000);
});

/**
 * Run `fn` with `performance.now` frozen at a single instant.
 *
 * An unpaused timeline reads its time as `now - timelineZero`, so a `seek()`
 * that re-anchors the clock and the `currentTime` read that follows observe two
 * DIFFERENT instants — currentTime lands a fraction of a millisecond past the
 * seek target. That drift is real elapsed time, normally microseconds but enough
 * to break an exact assertion whenever the machine is loaded. These tests are
 * about which time the loop picks (fold / clamp / free-run), not about how long
 * the assertion took to run, so pinning the clock makes them exact.
 *
 * Pausing instead would change what is under test: the loop only folds a looping
 * timeline while it is NOT paused (see runtime/loop drawFrame).
 */
function atFrozenClock<T>(fn: () => T): T {
  const perf = globalThis.performance;
  const real = perf.now.bind(perf);
  const instant = real();
  perf.now = () => instant;
  try {
    return fn();
  } finally {
    perf.now = real;
  }
}

// --- state-machine scenes are unbounded --------------------------------------

// A machine scene has a base animation (#bg) giving sceneDuration = 1000, plus a
// one-shot state animation on #dot that ends at 1000 and holds (default `both`).
// The machine's initial state is active from setScene, so #dot's slide is live.
function machineScene(dotFill = ""): SceneNode {
  return buildSceneGraph(
    parse(`
    :root { width: 100px; height: 100px; }
    @machine m { initial: a; state a {} }
    #bg  { type: circle; r: 5; animation: pulse 1000ms linear; }
    #dot { type: circle; r: 5; &:state(a) { animation: slide 1000ms linear${dotFill}; } }
    @keyframes pulse { 0% { cx: 0 } 100% { cx: 10 } }
    @keyframes slide { 0% { cx: 0 } 100% { cx: 100 } }
  `),
  );
}
const nodeCx = (root: SceneNode, id: string): number => {
  const find = (n: SceneNode): SceneNode | undefined =>
    n.id === id ? n : n.children.map(find).find(Boolean);
  return (find(root)!.shapeData as CircleData).cx;
};

// The loop attribute is inert for a machine scene: the clock is monotonic (no
// wrap), so the state animation's entry anchor never folds negative and replays.
// Without the fix, seeking to 2000 would wrap to 0 and re-run the slide.
test("machine scene: loop enabled does not wrap past sceneDuration", () => {
  const root = machineScene();
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root);
  loop.setLoop(true);

  atFrozenClock(() => {
    loop.seek(2000); // past sceneDuration (1000)
    expect(loop.currentTime).toBe(2000); // monotonic — NOT folded to 1000/0
  });
  expect(nodeCx(root, "dot")).toBeCloseTo(100); // slide held at end, not replayed
});

// isStatic (the "finished/settled" signal) is never true for a machine scene —
// it can always still transition — even well past the base duration.
test("machine scene: isStatic never becomes true (never finishes)", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(machineScene());
  loop.seek(5000);
  expect(loop.isStatic()).toBe(false);
});

// Contrast: a finite clip (no machine, no all-infinite free-run) still clamps
// past its duration exactly as before — the unbounded opt-out must not leak to
// scenes that have an honest end.
test("finite scene still clamps past duration (unchanged)", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(fadingDot()); // finite, sceneDuration 3000
  loop.pause();
  loop.seek(9000);
  expect(loop.currentTime).toBe(3000); // still clamped, not free-running
});

// --- all-infinite scenes are unbounded ---------------------------------------

// The predicate: true only when the scene has an animation and EVERY animation
// is infinite, with no visibility windows anywhere.
test("sceneIsPerpetual: true for an all-infinite scene", () => {
  expect(sceneIsPerpetual(perpetualDot())).toBe(true);
});

test("sceneIsPerpetual: false when any animation is finite", () => {
  const root = perpetualDot();
  // Add a second, finite animation on the same node -> not all-infinite.
  root.animations.push({
    ...root.animations[0],
    name: "blip",
    iterationCount: 2,
  });
  expect(sceneIsPerpetual(root)).toBe(false);
  // A plain finite scene is likewise not perpetual.
  expect(sceneIsPerpetual(fadingDot())).toBe(false);
});

test("sceneIsPerpetual: false with no animations at all", () => {
  const bare = createSceneNode("dot", "circle");
  expect(sceneIsPerpetual(bare)).toBe(false);
});

test("sceneIsPerpetual: false when an all-infinite node has a visibility window", () => {
  const root = perpetualDot();
  root.visibleFrom = 1000; // opens once under a monotonic clock; bars free-run
  expect(sceneIsPerpetual(root)).toBe(false);
});

// The loop treats an all-infinite scene as unbounded: with looping ON the clock
// does NOT fold at sceneDuration (contrast the finite `loop on: wraps` test,
// which folds 4000 -> 1000). The animations cycle by wall clock instead.
test("all-infinite scene: loop on does not wrap past sceneDuration", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(perpetualDot()); // sceneDuration 3000
  loop.setLoop(true);

  atFrozenClock(() => {
    loop.seek(4000); // past sceneDuration
    expect(loop.currentTime).toBe(4000); // free-running, NOT folded to 1000
  });
});

// It never "completes" and never settles — perpetual by definition (CSS infinite
// never ends), even with looping OFF.
test("all-infinite scene: never completes, never static", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(perpetualDot()); // loop off
  let completes = 0;
  loop.setCompleteCallback(() => completes++);

  atFrozenClock(() => {
    loop.seek(9000); // well past sceneDuration
    expect(loop.currentTime).toBe(9000); // free-runs, no play-once clamp
  });
  expect(completes).toBe(0); // infinite never ends
  expect(loop.isStatic()).toBe(false); // perpetually animating
});

// A scene with ANY finite-iteration animation is NOT perpetual, so the wrap
// stays — this is the fence that keeps converted Lottie (which never emits
// `infinite`) on the wrapping clock.
test("mixed finite+infinite scene keeps the wrap", () => {
  const root = buildSceneGraph(
    parse(`
    :root { width: 100px; height: 100px; }
    #spin { type: circle; r: 5; animation: turn 2000ms linear infinite; }
    #once { type: circle; r: 5; animation: slide 3000ms linear; }
    @keyframes turn { 0% { cx: 0 } 100% { cx: 10 } }
    @keyframes slide { 0% { cx: 0 } 100% { cx: 10 } }
  `),
  );
  expect(sceneIsPerpetual(root)).toBe(false);

  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root); // sceneDuration 3000
  loop.setLoop(true);
  atFrozenClock(() => {
    loop.seek(4000);
    expect(loop.currentTime).toBe(1000); // folded 4000 % 3000
  });
});

// `duration` reports Infinity for an unbounded (all-infinite) scene — the timeline
// free-runs and has no honest end, so the UI can't scrub to a nominal endpoint.
test("duration: Infinity for an all-infinite (perpetual) scene", () => {
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(perpetualDot());
  expect(loop.duration).toBe(Infinity);
});

// A scene with any finite-iteration animation stays on the wrapping clock (see
// the test above), so `duration` reports the finite nominal value.
test("duration: finite for a mixed finite+infinite scene", () => {
  const root = buildSceneGraph(
    parse(`
    :root { width: 100px; height: 100px; }
    #spin { type: circle; r: 5; animation: turn 2000ms linear infinite; }
    #once { type: circle; r: 5; animation: slide 3000ms linear; }
    @keyframes turn { 0% { cx: 0 } 100% { cx: 10 } }
    @keyframes slide { 0% { cx: 0 } 100% { cx: 10 } }
  `),
  );
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root);
  expect(loop.duration).toBe(3000);
});

// Continuity across the old wrap boundary: two infinite animations of different
// periods (2000, 3000) give sceneDuration 3000. Node #a returns to its start
// each 2000ms cycle, so under the free-running clock its cx at t=duration-1 and
// t=duration+1 is frame-continuous. Under the old wrap, t=3001 folded to 1 and
// snapped #a from mid-cycle back to phase 0 (a ~20px jump). Path morphs would
// write shapeData.commands; here the animated channel is shapeData.cx.
test("all-infinite scene: values are continuous across the old wrap boundary", () => {
  const root = buildSceneGraph(
    parse(`
    :root { width: 100px; height: 100px; }
    #a { type: circle; r: 5; animation: bob 2000ms linear infinite; }
    #b { type: circle; r: 5; animation: drift 3000ms linear infinite; }
    @keyframes bob { 0% { cx: 0 } 50% { cx: 20 } 100% { cx: 0 } }
    @keyframes drift { 0% { cx: 0 } 100% { cx: 30 } }
  `),
  );
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root); // sceneDuration 3000
  loop.setLoop(true);

  loop.seek(2999);
  const before = nodeCx(root, "a");
  loop.seek(3001);
  const after = nodeCx(root, "a");
  expect(Math.abs(after - before)).toBeLessThan(0.1); // no wrap-induced jump
});

// A one-shot state animation with the default (unwritten) fill holds its final
// keyframe after completion for as long as the state stays active — loop OFF, so
// the hold comes from `both`, not from wrapping.
test("state animation with default fill holds its final frame after completion", () => {
  const root = machineScene();
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root); // loop off
  loop.seek(3000); // slide ended at 1000; state still `a`
  expect(nodeCx(root, "dot")).toBeCloseTo(100);
});

// An explicit `animation-fill-mode: none` in a state block is respected: the
// state animation snaps back to base (cx 0) on completion.
test("state animation with explicit fill:none snaps back to base on completion", () => {
  const root = machineScene("; animation-fill-mode: none");
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root);
  loop.seek(3000); // past the 1000ms end
  expect(nodeCx(root, "dot")).toBeCloseTo(0);
});

// Chained track matte: a masked content whose matte SOURCE is itself masked.
// The source must composite against its own matte (a nested compositeMask), not
// paint whole — otherwise the source's full shape leaks into the alpha channel
// and the content spills far past its intended region (the Mail Box regression:
// a matte source's shape flooded the canvas). Two composites must run: the outer
// content->source, and the nested source->source2.
test("chained matte: a matte source with its own mask composites nested, not solid", () => {
  const sheet = parse(`
    :root { width: 100px; height: 100px; }
    #wrap {
      type: group;
      > #content { type: rect; x: 0; y: 0; width: 50px; height: 50px; fill: #ff0000; mask: #src alpha; }
      > #src { type: rect; x: 0; y: 0; width: 50px; height: 50px; fill: #00ff00; mask: #src2 alpha; }
      > #src2 { type: rect; x: 0; y: 0; width: 30px; height: 30px; fill: #0000ff; }
    }
  `);
  const root = buildSceneGraph(sheet);
  let composites = 0;
  const renderer = createRecordingRenderer();
  renderer.compositeMask = (
    _m: MaskMode,
    drawContent: () => void,
    drawMask: () => void,
  ) => {
    composites++;
    drawContent();
    drawMask();
  };
  const loop = new RenderLoop(renderer);
  loop.setScene(root);
  loop.seek(0);
  expect(composites).toBe(2); // outer content->src, nested src->src2 (was 1 before the fix)
});

// Regression: a quick tap whose press AND release both land between two live
// frames must still fire a machine click(). The loop samples cursor.isDown once
// per live frame; without the `pressed` edge latch (set by the input layer on
// press, consumed here) the rising edge is lost — isDown reads false at sample
// time — so pointerdown/click never fire. This is the Expo/RN "tapping a shape
// does nothing" bug: onResponderGrant+Release beat the next rAF tick.
test("tap between frames fires machine click (pressed edge latch)", () => {
  const g = globalThis as unknown as {
    requestAnimationFrame?: (cb: (t: number) => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  const prevRaf = g.requestAnimationFrame;
  const prevCancel = g.cancelAnimationFrame;
  const q: ((t: number) => void)[] = [];
  g.requestAnimationFrame = (cb) => q.push(cb);
  g.cancelAnimationFrame = () => {};
  try {
    const root = buildSceneGraph(
      parse(`
        :root { width: 100px; height: 100px; }
        @machine m { initial: off; state off { to: on on click(#bulb); } state on {} }
        #bulb { type: circle; cx: 50; cy: 50; r: 50; }
      `),
    );
    const loop = new RenderLoop(createRecordingRenderer());
    loop.setScene(root);
    loop.start(); // live frame 0, schedules frame 1

    // Emulate the input layer for a tap that lands entirely between frames:
    // grant sets position + isDown + the pressed latch, release clears isDown.
    const cursor = loop.getInputTracker().getState().cursor;
    cursor.x = 50;
    cursor.y = 50;
    cursor.isDown = true;
    cursor.pressed = true; // set by InputTracker.handleMouseDown / RN onTouch
    cursor.isDown = false; // release before the next frame samples

    q.shift()?.(16); // live frame 1 — detects the latched tap

    expect(loop.getStateMachineRunner().currentState("m")).toBe("on");
    expect(cursor.pressed).toBe(false); // latch consumed exactly once
    loop.stop();
  } finally {
    g.requestAnimationFrame = prevRaf;
    g.cancelAnimationFrame = prevCancel;
  }
});

// Machine hover triggers share the hover hit-test, so leaving the artboard over overhanging paint ends hover.
test("machine hoverstart/hoverend follow the clipped hover hit", () => {
  const g = globalThis as unknown as {
    requestAnimationFrame?: (cb: (t: number) => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  const prevRaf = g.requestAnimationFrame;
  const prevCancel = g.cancelAnimationFrame;
  const q: ((t: number) => void)[] = [];
  g.requestAnimationFrame = (cb) => q.push(cb);
  g.cancelAnimationFrame = () => {};
  try {
    const root = buildSceneGraph(
      parse(`
        :root { width: 100px; height: 100px; }
        @machine m {
          initial: off;
          state off { to: on on hoverstart(#pad); }
          state on { to: off on hoverend(#pad); }
        }
        #pad { type: circle; cx: 90; cy: 50; r: 30; }
      `),
    );
    const loop = new RenderLoop(createRecordingRenderer());
    loop.setScene(root);
    loop.setSceneSize(100, 100);
    const cursor = loop.getInputTracker().getState().cursor;
    cursor.x = 95;
    cursor.y = 50;
    loop.start();
    q.shift()?.(16);
    expect(loop.getStateMachineRunner().currentState("m")).toBe("on");

    cursor.x = 110; // still over the circle, but outside the artboard clip
    q.shift()?.(32);
    q.shift()?.(48);
    expect(loop.getStateMachineRunner().currentState("m")).toBe("off");
    loop.stop();
  } finally {
    g.requestAnimationFrame = prevRaf;
    g.cancelAnimationFrame = prevCancel;
  }
});

// --- typed var() bindings (colors + strings) ---------------------------------

// Build a scene, wire :root vars into a fresh resolver, and drive one frame.
function loadWithResolver(src: string) {
  const ast = parse(src);
  const renderer = createRecordingRenderer();
  const loop = new RenderLoop(renderer);
  const resolver = loop.getVariableResolver();
  resolver.setVariables(ast.variables);
  loop.setScene(buildSceneGraph(ast));
  return { loop, renderer, resolver };
}

test("var() carries a color into fill; host setVariable re-resolves it", () => {
  const { loop, renderer, resolver } = loadWithResolver(
    `:root { --accent: #ff5533; }
     #box { type: rect; width: 10; height: 10; fill: var(--accent); }`,
  );
  loop.seek(0);
  // The last solid fill this frame is the resolved accent color.
  expect(renderer.fills.at(-1)).toBe("#ff5533");

  // A host color override (string) re-resolves through the binding step.
  renderer.fills.length = 0;
  resolver.setVariable("accent", "#00aa88");
  loop.seek(0);
  expect(renderer.fills.at(-1)).toBe("#00aa88");
});

test("named-color var() normalizes to hex in a paint slot", () => {
  const { loop, renderer } = loadWithResolver(
    `:root { --c: tomato; }
     #box { type: rect; width: 10; height: 10; fill: var(--c); }`,
  );
  loop.seek(0);
  expect(renderer.fills.at(-1)).toBe("#ff6347");
});

test("var() carries a string into text content; host update re-resolves", () => {
  const { loop, renderer, resolver } = loadWithResolver(
    `:root { --label: "Hi"; }
     #t { type: text; content: var(--label); }`,
  );
  loop.seek(0);
  expect(renderer.texts.at(-1)).toBe("Hi");

  renderer.texts.length = 0;
  resolver.setVariable("label", "Bye");
  loop.seek(0);
  expect(renderer.texts.at(-1)).toBe("Bye");
});

test("a string var in a numeric slot degrades to 0 (graceful)", () => {
  const { loop, renderer } = loadWithResolver(
    `:root { --oops: "not a number"; }
     #box { type: rect; width: 10; height: 10; fill: #000; opacity: var(--oops); }`,
  );
  loop.seek(0);
  expect(renderer.opacities.at(-1)).toBe(0);
});

// --- box-shadow --------------------------------------------------------------

function loadScene(src: string) {
  const renderer = createRecordingRenderer();
  const loop = new RenderLoop(renderer);
  loop.setScene(buildSceneGraph(parse(src)));
  loop.seek(0);
  return renderer;
}

test("box-shadow: outer no-spread rides the CSS drop-shadow filter path", () => {
  const r = loadScene(
    "#b { type: rect; width: 10; height: 10; fill: #fff; box-shadow: 4px 6px 8px #ff0000; }",
  );
  // The shadow is realized as a drop-shadow() in the composited filter string.
  expect(r.filters.some((f) => f.includes("drop-shadow("))).toBe(true);
  expect(r.filters.some((f) => f.includes("#ff0000"))).toBe(true);
});

test("box-shadow: outer spread on a rect draws a blurred shadow shape", () => {
  const r = loadScene(
    "#b { type: rect; width: 20; height: 20; fill: #fff; box-shadow: 0px 0px 5px 4px #ff0000; }",
  );
  // Geometric path: a blur filter wraps a drawn shadow shape filled with color.
  expect(r.filters.some((f) => f.startsWith("blur("))).toBe(true);
  expect(r.paths.length).toBeGreaterThan(0);
  expect(r.fills).toContain("#ff0000");
});

test("box-shadow: inset clips to the shape and punches an evenodd hole", () => {
  const r = loadScene(
    "#b { type: rect; width: 20; height: 20; fill: #fff; box-shadow: inset 0px 0px 4px 2px #00ff00; }",
  );
  // The inset shadow clips to the rect and draws a compound cover+hole path.
  expect(
    r.clips.some((c) => c.type === "rect" && c.width === 20 && c.height === 20),
  ).toBe(true);
  expect(r.paths.length).toBeGreaterThan(0);
  expect(r.fills).toContain("#00ff00");
});

test("box-shadow: inset on a rounded rect clips to the outline path, not a bbox", () => {
  const r = loadScene(
    "#b { type: rect; width: 20; height: 20; border-radius: 6; fill: #fff; box-shadow: inset 1px 1px 4px 2px #00ff00; }",
  );
  // Regression: a rounded rect must clip to its real outline (a path clip), so
  // the inset shadow hugs the rounded corners instead of leaking to a bbox rect.
  expect(r.clips.some((c) => c.type === "path")).toBe(true);
  expect(r.clips.some((c) => c.type === "rect")).toBe(false);
  expect(r.fills).toContain("#00ff00");
});

// --- multi-line text + letter-spacing ----------------------------------------

test("text: multi-line content draws one line per \\n", () => {
  const r = loadScene(
    '#t { type: text; content: "a\\nb\\nc"; font-size: 10px; }',
  );
  expect(r.texts).toEqual(["a", "b", "c"]);
});

test("text: single line still draws exactly once", () => {
  const r = loadScene('#t { type: text; content: "hello"; }');
  expect(r.texts).toEqual(["hello"]);
});

// --- mix-blend-mode ----------------------------------------------------------

test("mix-blend-mode brackets the shape draw (mode then reset to normal)", () => {
  const r = loadScene(
    "#b { type: rect; width: 10; height: 10; fill: #f00; mix-blend-mode: multiply; }",
  );
  // The blend is set before the shape and reset after — so it can't leak.
  expect(r.blends).toEqual(["multiply", "normal"]);
});

test("mix-blend-mode: normal (default) sets no blend at all", () => {
  const r = loadScene("#b { type: rect; width: 10; height: 10; fill: #f00; }");
  expect(r.blends).toEqual([]);
});

// --- filter string: adjacent-blur collapse + identity skip -------------------

test("filterToCSS collapses adjacent blurs into one sqrt-sum blur", () => {
  const css = filterToCSS(
    [
      { type: "blur", radius: 9 },
      { type: "blur", radius: 89 },
    ],
    1,
  );
  // Independent Gaussians compose as sigma = sqrt(9^2 + 89^2).
  expect(css).toBe(`blur(${Math.sqrt(9 * 9 + 89 * 89)}px)`);
});

test("filterToCSS collapses on the device values (scale folded in)", () => {
  const css = filterToCSS(
    [
      { type: "blur", radius: 3 },
      { type: "blur", radius: 4 },
    ],
    2,
  );
  expect(css).toBe("blur(10px)"); // sqrt(6^2 + 8^2)
});

test("filterToCSS never collapses across a non-blur op", () => {
  const css = filterToCSS(
    [
      { type: "blur", radius: 3 },
      { type: "drop-shadow", dx: 1, dy: 2, blur: 4, color: "#ff0000" },
      { type: "blur", radius: 4 },
    ],
    1,
  );
  // Order-dependent: three functions, the two blurs untouched.
  expect(css).toBe("blur(3px) drop-shadow(1px 2px 4px #ff0000) blur(4px)");
});

test("filterToCSS collapses each adjacent run separately", () => {
  const css = filterToCSS(
    [
      { type: "blur", radius: 3 },
      { type: "blur", radius: 4 },
      { type: "brightness", amount: 2 },
      { type: "blur", radius: 6 },
      { type: "blur", radius: 8 },
    ],
    1,
  );
  expect(css).toBe("blur(5px) brightness(2) blur(10px)");
});

test("filterToCSS returns null when every op is identity", () => {
  expect(filterToCSS([{ type: "blur", radius: 0 }], 1)).toBe(null);
  // Sub-half-device-pixel blur, either from a small radius or a small scale.
  expect(filterToCSS([{ type: "blur", radius: 0.4 }], 1)).toBe(null);
  expect(filterToCSS([{ type: "blur", radius: 4 }], 0.1)).toBe(null);
  expect(filterToCSS([{ type: "hue-rotate", amount: 0 }], 1)).toBe(null);
  expect(filterToCSS([{ type: "hue-rotate", amount: 360 }], 1)).toBe(null);
  expect(filterToCSS([{ type: "brightness", amount: 1 }], 1)).toBe(null);
  expect(filterToCSS([{ type: "opacity", amount: 1 }], 1)).toBe(null);
  expect(filterToCSS([{ type: "grayscale", amount: 0 }], 1)).toBe(null);
  expect(filterToCSS([{ type: "invert", amount: 0 }], 1)).toBe(null);
  expect(
    filterToCSS(
      [{ type: "drop-shadow", dx: 2, dy: 2, blur: 3, color: "transparent" }],
      1,
    ),
  ).toBe(null);
  expect(
    filterToCSS(
      [{ type: "drop-shadow", dx: 2, dy: 2, blur: 3, color: "rgba(0,0,0,0)" }],
      1,
    ),
  ).toBe(null);
  expect(
    filterToCSS(
      [{ type: "drop-shadow", dx: 0, dy: 0, blur: 0, color: "#ff000000" }],
      1,
    ),
  ).toBe(null);
});

test("filterToCSS keeps non-identity ops and drops identity ones", () => {
  const css = filterToCSS(
    [
      { type: "brightness", amount: 1 },
      { type: "blur", radius: 0.1 },
      { type: "saturate", amount: 2 },
      { type: "hue-rotate", amount: 0 },
    ],
    1,
  );
  expect(css).toBe("saturate(2)");
});

test("filterToCSS keeps an opaque zero-blur shadow (it paints a silhouette)", () => {
  const css = filterToCSS(
    [{ type: "drop-shadow", dx: 0, dy: 0, blur: 0, color: "#ff0000" }],
    1,
  );
  expect(css).toBe("drop-shadow(0px 0px 0px #ff0000)");
});

test("filter: an all-identity filter draws inline with no composite", () => {
  const r = loadScene(
    "#b { type: rect; width: 10; height: 10; fill: #f00; filter: blur(0px) brightness(1); }",
  );
  expect(r.filters).toEqual([]);
  // The node still paints — the composite is skipped, not the draw.
  expect(r.fills).toContain("#f00");
});

test("filter: chained blurs composite once with the collapsed radius", () => {
  const r = loadScene(
    "#b { type: rect; width: 10; height: 10; fill: #f00; filter: blur(3px) blur(4px); }",
  );
  expect(r.filters).toEqual(["blur(5px)"]);
});

// A mask double-walks (content pass + source pass), so a filtered mask source
// shared by two masked nodes is reached twice per frame at the same transform.
// Deriving its filter string and blit region is a subtree bounds walk each time;
// the per-frame memo derives it once. The memo is frame-scoped, so a second seek
// re-derives (the timeline stays a pure function of time).
test("filter: a node reached twice in one frame plans its composite once", () => {
  const root = buildSceneGraph(
    parse(`
      :root { width: 100px; height: 100px; }
      #a { type: rect; width: 20px; height: 20px; fill: #f00; mask: #src alpha; }
      #b { type: rect; width: 20px; height: 20px; fill: #0f0; mask: #src alpha; }
      #src { type: circle; cx: 50; cy: 50; r: 20; fill: #fff; filter: blur(4px); }
    `),
  );
  const renderer = createRecordingRenderer();
  const loop = new RenderLoop(renderer);
  const proto = Object.getPrototypeOf(loop) as {
    planFilter: (...args: unknown[]) => unknown;
  };
  const real = proto.planFilter;
  let plans = 0;
  (loop as unknown as { planFilter: unknown }).planFilter = function (
    this: unknown,
    ...args: unknown[]
  ) {
    plans++;
    return real.apply(this, args);
  };

  loop.setScene(root);
  loop.seek(0);
  // Both masks composite the source, so the filter is applied twice...
  expect(renderer.filters).toEqual(["blur(4px)", "blur(4px)"]);
  // ...off a single derivation.
  expect(plans).toBe(1);

  loop.seek(16);
  expect(plans).toBe(2); // next frame re-derives; nothing carries over
});

function loadTimeScene(src: string) {
  const ast = parse(src);
  const root = buildSceneGraph(ast);
  const loop = new RenderLoop(createRecordingRenderer());
  loop.setScene(root);
  loop.getVariableResolver().setVariables(ast.variables);
  return { ast, root, loop };
}

test("seek drives input(time): a time-only scene samples a distinct frame per seek", () => {
  const { root, loop } =
    loadTimeScene(`:root { width: 100px; height: 100px; --t: input(time); }
    #dot { type: circle; r: 5px; cx: calc(var(--t) / 100); }`);
  const cx = () => (root.children[0].shapeData as { cx: number }).cx;
  loop.seek(0);
  expect(cx()).toBe(0);
  loop.seek(1000);
  expect(cx()).toBe(10);
  loop.seek(250);
  expect(cx()).toBe(2.5);
});

test("sceneExportLength: fixed, open (time / perpetual loop LCM) and none", () => {
  const len = (src: string) => {
    const ast = parse(`:root { width: 100px; height: 100px; } ${src}`);
    return sceneExportLength(buildSceneGraph(ast), ast.variables);
  };
  const kf = "@keyframes k { to { opacity: 0; } }";
  expect(len("#a { type: rect; width: 1px; height: 1px; }")).toEqual({
    fixed: true,
    ms: 0,
  });
  expect(len(`${kf} #a { type: rect; animation: k 2s; }`)).toEqual({
    fixed: true,
    ms: 2000,
  });
  // Grain formulas read the time without being bindings.
  for (const x of ["calc(input(time) * 1px)", "var(--t)"])
    expect(
      len(
        `:root { --t: input(time); } #p { type: particles; count: 2; x: ${x}; }`,
      ),
    ).toEqual({ fixed: false, suggestedMs: 5000 });
  expect(len("#p { type: particles; count: 2; x: 4px; }")).toEqual({
    fixed: true,
    ms: 0,
  });
  expect(
    len(`:root { --t: input(time); } #a { type: rect; x: var(--t); }`),
  ).toEqual({ fixed: false, suggestedMs: 5000 });
  expect(
    len(
      `${kf} #a { type: rect; animation: k 2s infinite; } #b { type: rect; animation: k 1.5s infinite alternate; }`,
    ),
  ).toEqual({ fixed: false, suggestedMs: 6000 });
  expect(
    len(
      `${kf} #a { type: rect; animation: k 7.001s infinite; } #b { type: rect; animation: k 9.003s infinite; }`,
    ),
  ).toEqual({ fixed: false, suggestedMs: 9003 });
  expect(
    len(
      "@machine m { initial: a; state a {} } #a { type: rect; width: 1px; height: 1px; }",
    ),
  ).toBeNull();
});

test("rect with only rx (or only ry) rounds both axes, as in SVG", () => {
  const radii: [number?, number?][] = [];
  const renderer = createRecordingRenderer();
  renderer.drawRect = (_x, _y, _w, _h, rx, ry) => radii.push([rx, ry]);
  const loop = new RenderLoop(renderer);
  loop.setScene(
    buildSceneGraph(
      parse(`
        #a { type: rect; width: 40px; height: 20px; rx: 6px; fill: #000; }
        #b { type: rect; width: 40px; height: 20px; ry: 4px; fill: #000; }
      `),
    ),
  );
  loop.seek(0);
  expect(radii).toEqual([
    [6, 6],
    [4, 4],
  ]);
});

test("sceneExportLength: an authored :root duration is the fixed length", () => {
  const ast = parse(
    ":root { width: 10px; height: 10px; duration: 4s; } @keyframes k { to { opacity: 0; } } #a { type: rect; animation: k 1s infinite; }",
  );
  expect(sceneExportLength(buildSceneGraph(ast), ast.variables)).toEqual({
    fixed: true,
    ms: 4000,
  });
});

// Walk a source through a recorder whose compositeGroup records and runs the content.
function walkGrouped(src: string) {
  const r = createRecordingRenderer() as ReturnType<
    typeof createRecordingRenderer
  > & { groups: [number, BlendMode][] };
  r.groups = [];
  r.compositeGroup = (opacity, blend, drawContent) => {
    r.groups.push([opacity, blend]);
    drawContent();
    return true;
  };
  const loop = new RenderLoop(r);
  loop.setScene(buildSceneGraph(parse(src)));
  loop.seek(0);
  return r;
}

test("group opacity composites the subtree once; children draw at their own alpha", () => {
  const r = walkGrouped(`#p { type: group; opacity: 0.5;
    > #a { type: rect; width: 10px; height: 10px; fill: red; }
    > #b { type: rect; width: 10px; height: 10px; fill: blue; opacity: 0.6; } }`);
  expect(r.groups).toEqual([[0.5, "normal"]]);
  // Root, then #p, #a, #b: inside the composite #p contributes 1, not 0.5.
  expect(r.opacities).toEqual([1, 1, 1, 0.6]);
});

test("a nested semi-transparent group composites inside its parent's composite", () => {
  const r = walkGrouped(`#p { type: group; opacity: 0.5;
    > #q { type: group; opacity: 0.5;
      > #a { type: rect; width: 10px; height: 10px; fill: red; }
      > #b { type: rect; width: 10px; height: 10px; fill: blue; } } }`);
  expect(r.groups).toEqual([
    [0.5, "normal"],
    [0.5, "normal"],
  ]);
});

test("a fully transparent or single-paint node skips the group composite", () => {
  expect(
    walkGrouped(`#p { type: group; opacity: 0;
      > #a { type: rect; fill: red; } > #b { type: rect; fill: blue; } }`)
      .groups,
  ).toEqual([]);
  const r = walkGrouped(`#p { type: group; opacity: 0.5;
    > #a { type: rect; width: 10px; height: 10px; fill: red; } }`);
  expect(r.groups).toEqual([]);
  expect(r.opacities.at(-1)).toBeCloseTo(0.5, 6);
});

test("a mask source's own opacity scales its coverage", () => {
  const r =
    walkGrouped(`#m { type: rect; width: 10px; height: 10px; fill: white; opacity: 0.25; }
    #a { type: rect; width: 10px; height: 10px; fill: red; mask: #m; }`);
  // Content draws first, then the source at its opacity.
  expect(r.opacities.slice(-2)).toEqual([1, 0.25]);
});

test("text draws its text-transform'd content with font-style", () => {
  const r = createRecordingRenderer();
  const styles: (string | undefined)[] = [];
  r.drawText = (text: string, ...rest: unknown[]) => {
    r.texts.push(text);
    styles.push(rest[7] as string | undefined);
  };
  const loop = new RenderLoop(r);
  loop.setScene(
    buildSceneGraph(
      parse(
        `#t { type: text; content: "hello world"; text-transform: capitalize; font-style: italic; fill: black; }`,
      ),
    ),
  );
  loop.seek(0);
  expect(r.texts).toEqual(["Hello World"]);
  expect(styles).toEqual(["italic"]);
});

test("multi-layer mask region: inverted layers keep the content box, plain layers clip to their union", () => {
  const regions = (src: string) => {
    const r = createRecordingRenderer();
    const seen: (unknown | undefined)[] = [];
    r.compositeMask = (_m, content, mask, region) => {
      seen.push(region);
      content();
      mask();
    };
    const loop = new RenderLoop(r);
    loop.setScene(buildSceneGraph(parse(src)));
    loop.seek(0);
    return seen;
  };
  const scene = (b: string) =>
    `#a { type: rect; x: 0px; y: 0px; width: 10px; height: 10px; fill: white; }
     #b { type: rect; x: 20px; y: 0px; width: 10px; height: 10px; fill: white; }
     #c { type: rect; x: 60px; y: 0px; width: 10px; height: 10px; fill: red; mask: #a, ${b}; }`;
  // Plain layers: content (60..70) misses the union (0..30), so nothing composites.
  expect(regions(scene("#b"))).toEqual([]);
  // An inverted layer can cover the content, so the content box stays.
  const inv = regions(scene("#b alpha-invert")) as { x: number }[];
  expect(inv.length).toBeGreaterThan(0);
  for (const reg of inv) expect(reg.x).toBeLessThanOrEqual(58);
});

// Scalar coverage at one probe point: draws composite source-over, compositeMask multiplies by (inverted) mask coverage.
function maskCoverage(mask: string, composite: string, cov: number[]): number {
  const stack = [0];
  let alpha = 1;
  const over = (s: number) => {
    const c = stack[stack.length - 1];
    stack[stack.length - 1] = c + s - c * s;
  };
  const r = createRecordingRenderer();
  r.setOpacity = (a: number) => {
    alpha = a;
  };
  r.drawRect = (x: number, y: number, w: number, h: number) => {
    if (x <= 5 && 5 <= x + w && y <= 5 && 5 <= y + h) over(alpha);
  };
  r.compositeMask = (mode, content, drawMask) => {
    stack.push(0);
    content();
    const c = stack.pop()!;
    stack.push(0);
    drawMask();
    const m = stack.pop()!;
    // White coverage fills: luminance == alpha here.
    over(c * (mode.endsWith("invert") ? 1 - m : m));
  };
  const sources = cov
    .map(
      (v, i) =>
        `#s${i} { type: rect; width: 10px; height: 10px; fill: #ffffff; opacity: ${v}; }`,
    )
    .join("\n");
  const loop = new RenderLoop(r);
  loop.setScene(
    buildSceneGraph(
      parse(
        `${sources} #c { type: rect; width: 10px; height: 10px; fill: #ff0000; mask: ${mask}; mask-composite: ${composite}; }`,
      ),
    ),
  );
  loop.seek(0);
  return stack[0];
}

// Scalar coverage at probe points through the real walk; `group` adds a compositeGroup that blits its subtree at its opacity.
function probeCoverage(
  src: string,
  points: [number, number][],
  group: boolean,
) {
  let groups = 0;
  return {
    values: points.map(([px, py]) => {
      const stack = [0];
      let alpha = 1;
      const over = (s: number) => {
        const c = stack[stack.length - 1];
        stack[stack.length - 1] = c + s - c * s;
      };
      const r = createRecordingRenderer();
      r.setOpacity = (a: number) => {
        alpha = a;
      };
      r.drawRect = (x: number, y: number, w: number, h: number) => {
        if (x <= px && px <= x + w && y <= py && py <= y + h) over(alpha);
      };
      r.compositeMask = (mode, content, drawMask) => {
        stack.push(0);
        content();
        const c = stack.pop()!;
        stack.push(0);
        drawMask();
        const m = stack.pop()!;
        over(c * (mode.endsWith("invert") ? 1 - m : m));
      };
      if (group)
        r.compositeGroup = (opacity, _blend, draw) => {
          groups++;
          stack.push(0);
          draw();
          over(stack.pop()! * opacity);
          return true;
        };
      const loop = new RenderLoop(r);
      loop.setScene(buildSceneGraph(parse(src)));
      loop.seek(0);
      return stack[0];
    }),
    groups,
  };
}

test("a shared semi-transparent ancestor applies once, not to the mask coverage too", () => {
  // #far keeps #p's walked paint count at 2 so compositeGroup isolates it.
  const scene = (sources: string, mask: string) =>
    `#p { type: group; opacity: 0.5; ${sources}
      > #c { type: rect; x: 0px; y: 0px; width: 20px; height: 20px; fill: #ff0000; ${mask} }
      > #far { type: rect; x: 100px; y: 100px; width: 5px; height: 5px; fill: #000000; } }`;
  const full = `> #a { type: rect; x: 0px; y: 0px; width: 20px; height: 20px; fill: #ffffff; }`;
  const half = `> #b { type: rect; x: 0px; y: 0px; width: 10px; height: 10px; fill: #ffffff; }`;
  const pts: [number, number][] = [
    [5, 5],
    [15, 5],
  ];
  const cases: [string, number[]][] = [
    [scene(full, "mask: #a alpha;"), [0.5, 0.5]],
    [scene(half, "mask: #b alpha-invert;"), [0, 0.5]],
    [scene(full + half, "mask: #a, #b; mask-composite: subtract;"), [0, 0.5]],
    // An ancestor of the source alone still scales coverage.
    [
      scene(`> #w { type: group; opacity: 0.5; ${full} }`, "mask: #a alpha;"),
      [0.25, 0.25],
    ],
  ];
  for (const group of [false, true])
    for (const [src, want] of cases) {
      const { values, groups } = probeCoverage(src, pts, group);
      if (group) expect(groups).toBeGreaterThan(0);
      for (const [i, v] of values.entries()) expect(v).toBeCloseTo(want[i], 6);
    }
});

test("mask-composite fold matches the CSS compositing operators", () => {
  for (const a of [0, 1, 0.5])
    for (const b of [0, 1, 0.5]) {
      const two = (op: string) => maskCoverage("#s0, #s1", op, [a, b]);
      expect(two("add")).toBeCloseTo(a + b - a * b, 6);
      expect(two("subtract")).toBeCloseTo(a * (1 - b), 6);
      expect(two("intersect")).toBeCloseTo(a * b, 6);
      // Inverted layer: coverage flips before compositing.
      expect(
        maskCoverage("#s0, #s1 alpha-invert", "intersect", [a, b]),
      ).toBeCloseTo(a * (1 - b), 6);
      // Exclude is exact for hard-edged coverage only.
      if (a % 1 === 0 && b % 1 === 0)
        expect(two("exclude")).toBeCloseTo(a !== b ? 1 : 0, 6);
    }
});

test("mask-composite: three layers fold top-first; the Lottie add/subtract/intersect chain maps to inverted intersects", () => {
  for (const a of [0, 1, 0.5])
    for (const b of [0, 1, 0.5])
      for (const c of [0, 1, 0.5]) {
        // a subtract (b intersect c)
        expect(
          maskCoverage("#s0, #s1, #s2", "subtract, intersect", [a, b, c]),
        ).toBeCloseTo(a * (1 - b * c), 6);
        // Lottie masks [m1 add, m2 subtract, m3 intersect] = m1·(1-m2)·m3, written top-first reversed.
        const [m1, m2, m3] = [a, b, c];
        expect(
          maskCoverage("#s2, #s1 alpha-invert, #s0", "intersect, intersect", [
            m1,
            m2,
            m3,
          ]),
        ).toBeCloseTo(m1 * (1 - m2) * m3, 6);
      }
});

test("angle units (deg/rad/grad/turn) resolve to degrees: static, @keyframes and var()", () => {
  const ast = parse(`:root { --a: 0.25turn; }
    @keyframes spin { from { transform: rotate(0turn); } to { transform: rotate(1turn); } }
    #s { type: rect; width: 1; height: 1; transform: rotate(0.5turn) skewX(100grad); }
    #k { type: rect; width: 1; height: 1; animation: spin 1s linear; }
    #v { type: rect; width: 1; height: 1; transform: rotate(var(--a)); offset-rotate: 3.141592653589793rad; }`);
  const loop = new RenderLoop(createRecordingRenderer());
  loop.getVariableResolver().setVariables(ast.variables);
  const scene = buildSceneGraph(ast);
  loop.setScene(scene);
  loop.seek(500);
  const [s, k, v] = scene.children;
  expect(s.transform.rotate).toBeCloseTo(180);
  expect(s.transform.skewX).toBeCloseTo(90);
  expect(k.transform.rotate).toBeCloseTo(180);
  expect(v.transform.rotate).toBeCloseTo(90);
  expect(v.offsetRotate.angle).toBeCloseTo(180);
});
