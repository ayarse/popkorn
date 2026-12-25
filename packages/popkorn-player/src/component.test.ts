import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import { PopkornPlayer } from "./component.js";
import type { Renderer } from "./renderer/interface.js";
import { RenderLoop } from "./runtime/loop.js";
import { formatAnimatableValue } from "./runtime/timeline.js";
import { computeViewport } from "./runtime/viewport.js";
import { buildSceneGraph } from "./scene/builder.js";
import { createDefaultTransform } from "./scene/node.js";

/** Minimal canvas/window doubles: just enough surface for InputTracker.attach/
 * detach to record listener churn, without a real DOM (this suite is DOM-free). */
function createListenerCounter() {
  let count = 0;
  return {
    count: () => count,
    addEventListener: () => {
      count++;
    },
    removeEventListener: () => {
      count--;
    },
  };
}

test("formatAnimatableValue: number trims to a short display string", () => {
  expect(formatAnimatableValue(45)).toBe("45");
  expect(formatAnimatableValue(0.5)).toBe("0.5");
  expect(formatAnimatableValue(1.23456)).toBe("1.235");
});

test("formatAnimatableValue: string passes through", () => {
  expect(formatAnimatableValue("#ff0000")).toBe("#ff0000");
});

test("formatAnimatableValue: Transform summarizes non-default channels", () => {
  const t = createDefaultTransform();
  t.translateX = 20;
  t.rotate = 45;
  expect(formatAnimatableValue(t)).toBe("x 20, rot 45°");
});

test("formatAnimatableValue: identity Transform reads as none", () => {
  expect(formatAnimatableValue(createDefaultTransform())).toBe("none");
});

test("formatAnimatableValue: uniform vs per-axis scale", () => {
  const uni = createDefaultTransform();
  uni.scaleX = uni.scaleY = 2;
  expect(formatAnimatableValue(uni)).toBe("scale 2");
  const ani = createDefaultTransform();
  ani.scaleX = 2;
  ani.scaleY = 0.5;
  expect(formatAnimatableValue(ani)).toBe("scale 2,0.5");
});

test("formatAnimatableValue: gradient / path / filter type tags", () => {
  expect(
    formatAnimatableValue({
      type: "linear-gradient",
      angle: 0,
      stops: [],
    } as never),
  ).toBe("gradient");
  expect(
    formatAnimatableValue([
      { type: "M", x: 0, y: 0 },
      { type: "L", x: 1, y: 1 },
    ] as never),
  ).toBe("path");
  expect(formatAnimatableValue([{ type: "blur", radius: 4 }] as never)).toBe(
    "filter",
  );
});

// PopkornPlayer's constructor needs a real DOM (attachShadow/document), which
// this headless suite doesn't have, so these build a bare instance via
// Object.create (skipping the constructor) and call the real, unmodified
// initializePlayer/disconnectedCallback methods directly — the two spots that
// must detach an outgoing RenderLoop's InputTracker before discarding it.

test("re-initializing the player detaches the outgoing RenderLoop's InputTracker", async () => {
  const canvas = createListenerCounter();
  const win = createListenerCounter();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = win;
  try {
    const oldLoop = new RenderLoop({} as unknown as Renderer);
    oldLoop.getInputTracker().attach(canvas as unknown as HTMLCanvasElement);
    expect(canvas.count()).toBe(3); // mousemove/mouseleave/mousedown
    expect(win.count()).toBe(2); // mouseup/scroll

    const fakePlayer = Object.create(PopkornPlayer.prototype) as PopkornPlayer;
    (fakePlayer as unknown as { renderLoop: RenderLoop }).renderLoop = oldLoop;
    // Falsy source -> initializePlayer returns right after stop()+detach(),
    // skipping the DOM-heavy rebuild below it.
    (fakePlayer as unknown as { _source: string })._source = "";

    await (
      fakePlayer as unknown as { initializePlayer(): Promise<void> }
    ).initializePlayer();

    expect(canvas.count()).toBe(0);
    expect(win.count()).toBe(0);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test("disconnectedCallback detaches the RenderLoop's InputTracker", () => {
  const canvas = createListenerCounter();
  const win = createListenerCounter();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = win;
  try {
    const loop = new RenderLoop({} as unknown as Renderer);
    loop.getInputTracker().attach(canvas as unknown as HTMLCanvasElement);
    expect(canvas.count()).toBe(3);

    const fakePlayer = Object.create(PopkornPlayer.prototype) as PopkornPlayer;
    (fakePlayer as unknown as { renderLoop: RenderLoop }).renderLoop = loop;
    (fakePlayer as unknown as { resizeObserver: null }).resizeObserver = null;
    (fakePlayer as unknown as { _resizeRaf: null })._resizeRaf = null;

    fakePlayer.disconnectedCallback();

    expect(canvas.count()).toBe(0);
    expect(win.count()).toBe(0);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

// A bare player over a 200×200 scene shown at 400×400 client px (contain, dpr 1): 1 client px = 0.5 scene units.
function editorPlayer(source: string) {
  const g = globalThis as { window?: unknown };
  const prevWindow = g.window;
  g.window = { addEventListener() {}, removeEventListener() {} };
  const loop = new RenderLoop({} as unknown as Renderer);
  loop.setScene(buildSceneGraph(parse(source)));
  loop.setSceneSize(200, 200);
  const t = loop.getInputTracker();
  t.attach({
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  } as unknown as HTMLCanvasElement);
  t.setViewport(computeViewport(200, 200, 400, 400, 1, "contain"), 400, 400);
  let redraws = 0;
  loop.redraw = () => {
    redraws++;
  };
  const player = Object.create(PopkornPlayer.prototype) as PopkornPlayer;
  (player as unknown as { renderLoop: RenderLoop }).renderLoop = loop;
  return {
    player,
    loop,
    redraws: () => redraws,
    done: () => {
      t.detach();
      g.window = prevWindow;
    },
  };
}

const EDIT_SCENE = `
  :root { width: 200px; height: 200px; }
  #ring { type: circle; cx: 50px; cy: 50px; r: 30px; stroke: #000; stroke-width: 2px; }
  #line { type: path; d: "M 20 150 L 180 150"; stroke: #000; stroke-width: 1px; }
  #wrap { type: group; transform: scale(4); > #box { type: rect; x: 30px; y: 5px; width: 10px; height: 10px; fill: #f00; } }
`;

test("hitTestAt tolerance is client px: picks strokes, unchanged without options", () => {
  const e = editorPlayer(EDIT_SCENE);
  try {
    // Line at scene y=150 = client y=300; reach = 0.5 scene + 4 client px (2 scene) = 5 client px.
    expect(e.player.hitTestAt(200, 304, { tolerance: 4 })?.id).toBe("line");
    expect(e.player.hitTestAt(200, 306, { tolerance: 4 })).toBeNull();
    expect(e.player.hitTestAt(200, 300)).toBeNull();
    // Ring outline at client x=160, reach 2 (half stroke) + 4 = 6 client px.
    expect(e.player.hitTestAt(165, 100, { tolerance: 4 })?.id).toBe("ring");
    expect(e.player.hitTestAt(167, 100, { tolerance: 4 })).toBeNull();
    expect(e.player.hitTestAt(165, 100)).toBeNull();
    expect(e.player.hitTestAt(100, 100)?.id).toBe("ring");
    // #box under scale(4): scene x 120..160, client 240..320; 4 client px reach regardless of the parent scale.
    expect(e.player.hitTestAt(323, 40, { tolerance: 4 })?.key).toBe("@2.0");
    expect(e.player.hitTestAt(326, 40, { tolerance: 4 })).toBeNull();
  } finally {
    e.done();
  }
});

test("setPreviewTransform moves getNodeQuad and hits, clears via null, clearPreviewTransforms and rebuild", () => {
  const e = editorPlayer(EDIT_SCENE);
  try {
    const before = e.player.getNodeQuad("box")!;
    // Parent space of #box is the scale(4) group: translate 10 local = 40 scene = 80 client px.
    expect(e.player.setPreviewTransform("box", [1, 0, 0, 1, 10, 0])).toBe(true);
    expect(e.redraws()).toBe(1);
    const after = e.player.getNodeQuad("box")!;
    expect(after[0].x - before[0].x).toBeCloseTo(80, 6);
    expect(after[0].y).toBeCloseTo(before[0].y, 6);
    expect(e.player.hitTestAt(250, 40)).toBeNull();
    expect(e.player.hitTestAt(330, 40)?.id).toBe("box");
    // Rotation pins the DOMMatrix order: [cos, sin, -sin, cos] turns +x to +y.
    e.player.setPreviewTransform("box", [0, 1, -1, 0, 0, 0]);
    const r = e.player.getNodeQuad("box")!;
    expect(r[1].y - r[0].y).toBeCloseTo(80, 6);
    expect(e.player.setPreviewTransform("box", [1, 0, 0])).toBe(false);
    expect(e.player.setPreviewTransform("nope", [1, 0, 0, 1, 0, 0])).toBe(
      false,
    );
    e.player.setPreviewTransform("box", null);
    expect(e.player.getNodeQuad("box")).toEqual(before);
    e.player.setPreviewTransform("box", [1, 0, 0, 1, 10, 0]);
    e.player.clearPreviewTransforms();
    expect(e.player.getNodeQuad("box")).toEqual(before);
    e.player.setPreviewTransform("box", [1, 0, 0, 1, 10, 0]);
    e.loop.setScene(buildSceneGraph(parse(EDIT_SCENE)));
    expect(e.player.getNodeQuad("box")).toEqual(before);
  } finally {
    e.done();
  }
});

test("pointToNodeLocal maps client px into the node's own space, through ancestor transforms", () => {
  const e = editorPlayer(EDIT_SCENE);
  try {
    // #box local (30, 5) → scene (120, 20) under scale(4) → client (240, 40).
    const p = e.player.pointToNodeLocal("box", 240, 40)!;
    expect(p.x).toBeCloseTo(30, 6);
    expect(p.y).toBeCloseTo(5, 6);
    const q = e.player.pointToNodeLocal("line", 40, 300)!;
    expect(q.x).toBeCloseTo(20, 6);
    expect(q.y).toBeCloseTo(150, 6);
    expect(e.player.pointToNodeLocal("nope", 0, 0)).toBeNull();
  } finally {
    e.done();
  }
});

test("preview state and pointer survive a rebuild while their targets exist", () => {
  const src = `
    :root { width: 200px; height: 200px; }
    @machine m { initial: a; state a {} state b {} }
    #box { type: rect; width: 10px; height: 10px; fill: #fff; &:hover { fill: #f00; } }
  `;
  const e = editorPlayer(src);
  const p = e.player as unknown as {
    getAttribute(n: string): string | null;
    previewStates: Map<string, string>;
    previewPointer: unknown;
    renderLoop: RenderLoop;
    reapplyPreviews(): void;
  };
  p.getAttribute = (n) => (n === "interactive" ? "false" : null);
  p.previewStates = new Map();
  p.previewPointer = null;
  try {
    e.loop.setInteractive(false);
    expect(e.player.getMachines()).toEqual([
      { machine: "m", states: ["a", "b"], initial: "a" },
    ]);
    expect(e.player.setPreviewState("m", "zz")).toBe(false);
    expect(e.player.setPreviewState("m", "b")).toBe(true);
    expect(e.player.setPreviewPointerState("nope", "hover")).toBe(false);
    expect(e.player.setPreviewPointerState("box", "hover")).toBe(true);

    // Rebuild with the same targets: both re-applied.
    const rebuild = (source: string) => {
      const loop = new RenderLoop({} as unknown as Renderer);
      loop.setScene(buildSceneGraph(parse(source)));
      loop.setInteractive(false);
      p.renderLoop = loop;
      p.reapplyPreviews();
      return loop;
    };
    let loop = rebuild(src);
    expect(loop.getStateMachineRunner().currentState("m")).toBe("b");
    expect(loop.getScene()!.children[0].interactionState).toBe("hover");

    // Targets gone: both dropped.
    loop = rebuild(`
      :root { width: 200px; height: 200px; }
      @machine m { initial: a; state a {} }
      #other { type: rect; width: 10px; height: 10px; }
    `);
    expect(loop.getStateMachineRunner().currentState("m")).toBe("a");
    expect(p.previewStates.size).toBe(0);
    expect(p.previewPointer).toBeNull();
  } finally {
    e.done();
  }
});

// A bare instance with attributes, a canvas and the reflected DOM calls initializePlayer needs.
function headlessPlayer(attrs: Record<string, string> = {}) {
  const events: string[] = [];
  const player = Object.create(PopkornPlayer.prototype) as PopkornPlayer;
  const node = () => ({ style: {}, addEventListener() {} });
  let draws = 0;
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => {
      if (k in t) return t[k];
      if (k === "canvas") return canvas;
      return () => {
        if (k === "clearRect") draws++;
      };
    },
  });
  const canvas = {
    ...node(),
    width: 0,
    height: 0,
    removeEventListener() {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
  };
  Object.assign(player, {
    canvas,
    controlsEl: node(),
    playBtn: {},
    scrub: { style: {} },
    timeEl: { style: {} },
    pendingVariables: new Map(),
    previewStates: new Map(),
    previewPointer: null,
    onScreen: true,
    svg: null,
    _source: "",
    _loadToken: 0,
    _lastSize: null,
    _lastCursor: "",
    style: { setProperty() {} },
    isConnected: true,
    getAttribute: (n: string) => attrs[n] ?? null,
    setAttribute: (n: string, v: string) => {
      const old = attrs[n] ?? null;
      attrs[n] = v;
      player.attributeChangedCallback(n, old, v);
    },
    dispatchEvent: (e: Event) => events.push(e.type),
  });
  return { player, events, draws: () => draws };
}

const PLAY_ONCE = `:root { width: 100px; height: 100px; overflow: visible; }
  #a { type: rect; width: 5px; height: 5px; fill: #f00; animation: m 1s; }
  @keyframes m { to { x: 50px; } }`;

function withPage(fn: () => void) {
  const g = globalThis as Record<string, unknown>;
  const saved = [g.window, g.requestAnimationFrame, g.cancelAnimationFrame];
  g.window = { addEventListener() {}, removeEventListener() {} };
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => {};
  try {
    fn();
  } finally {
    [g.window, g.requestAnimationFrame, g.cancelAnimationFrame] = saved;
  }
}

test("properties set before the element is defined are picked up on connect", () =>
  withPage(() => {
    const { player, events } = headlessPlayer();
    // What an un-upgraded element holds: plain own properties.
    for (const [k, value] of Object.entries({
      source: PLAY_ONCE,
      loop: true,
      fit: "cover",
    }))
      Object.defineProperty(player, k, {
        value,
        configurable: true,
        writable: true,
        enumerable: true,
      });
    player.connectedCallback();
    expect(Object.keys(player)).not.toContain("source");
    expect(player.source).toBe(PLAY_ONCE);
    expect(player.loop).toBe(true);
    expect(player.fit).toBe("cover");
    expect(events.filter((e) => e === "popkorn:ready").length).toBe(1);
    // The page is older than the 1s scene; it still hasn't completed.
    expect(events).not.toContain("popkorn:complete");
    player.disconnectedCallback();
  }));

test("play() resumes from where pause() stopped, and starts an autoplay=false player", () =>
  withPage(() => {
    const { player } = headlessPlayer({ autoplay: "false" });
    player.source = PLAY_ONCE;
    expect(player.paused).toBe(true);
    player.play();
    expect(player.paused).toBe(false);
    player.pause();
    player.seek(400);
    player.play();
    expect(player.paused).toBe(false);
    expect(player.currentTime).toBeGreaterThanOrEqual(400);
    player.stop();
  }));

test("changing fit re-fits and redraws a paused player", () =>
  withPage(() => {
    const { player, draws } = headlessPlayer();
    player.source = PLAY_ONCE;
    player.pause();
    const at = () =>
      (player as unknown as { renderLoop: RenderLoop }).renderLoop
        .getInputTracker()
        .sceneToClient(0, 0);
    expect(at()).toEqual({ x: 50, y: 0 });
    const before = draws();
    player.fit = "fill";
    expect(draws()).toBeGreaterThan(before);
    expect(at()).toEqual({ x: 0, y: 0 });
    player.stop();
  }));
