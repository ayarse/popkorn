import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@popkorn/parser";
import type { Renderer } from "../renderer/interface.js";
import { buildSceneGraph } from "../scene/builder.js";
import { RenderLoop } from "./loop.js";
import { sceneLastChange } from "./scene-analysis.js";
import { timelineTracks } from "./timeline.js";

// A manual clock and rAF queue: `run(ms)` delivers 16 ms frames only while one is requested.
const g = globalThis as unknown as Record<string, unknown>;
const saved = {
  raf: g.requestAnimationFrame,
  caf: g.cancelAnimationFrame,
  now: performance.now,
};
let now = 0;
let pending: ((t: number) => void) | null = null;

beforeEach(() => {
  // Page-lifetime time, far past any scene's end.
  now = 100_000;
  pending = null;
  performance.now = () => now;
  g.requestAnimationFrame = (cb: (t: number) => void) => {
    expect(pending).toBeNull(); // never two frames in flight
    pending = cb;
    return 1;
  };
  g.cancelAnimationFrame = () => {
    pending = null;
  };
});
afterEach(() => {
  g.requestAnimationFrame = saved.raf;
  g.cancelAnimationFrame = saved.caf;
  performance.now = saved.now;
});

function run(ms: number): number {
  let frames = 0;
  for (const end = now + ms; now < end; ) {
    now += 16;
    const cb = pending;
    pending = null;
    if (cb) {
      frames++;
      cb(now);
    }
  }
  return frames;
}

function recorder(over: Partial<Renderer> = {}) {
  const calls: [string, unknown[]][] = [];
  const renderer = new Proxy(over as Record<string, unknown>, {
    get: (t, k: string) => {
      if (k in t) return t[k];
      if (k === "getWidth" || k === "getHeight") return () => 100;
      if (k === "compositeMask")
        return (_m: string, content: () => void, mask: () => void) => {
          calls.push([k, []]);
          content();
          mask();
        };
      // Optional capabilities stay absent.
      if (/^(cache|supports|filtersUse|has|when|composite)/.test(k))
        return undefined;
      return (...args: unknown[]) => void calls.push([k, args]);
    },
  }) as unknown as Renderer;
  return { calls, renderer };
}

function load(src: string, over?: Partial<Renderer>) {
  const { calls, renderer } = recorder(over);
  const ast = parse(src);
  const loop = new RenderLoop(renderer);
  const root = buildSceneGraph(ast);
  loop.setScene(root);
  loop.setSceneSize(100, 100);
  loop.getVariableResolver().setVariables(ast.variables);
  return { calls, loop, root };
}

const BOX = "type: rect; width: 100px; height: 100px; fill: #f00;";
const MOVE = "@keyframes move { from { x: 0px } to { x: 50px } }";
const ONCE = `#a { ${BOX} animation: move 1s linear forwards; } ${MOVE}`;

/** Start `src`, let it finish and go idle. */
function idle(src: string, over?: Partial<Renderer>) {
  const s = load(src, over);
  s.loop.start();
  run(3000);
  expect(pending).toBeNull();
  return s;
}

test("a finished scene completes once and idles on its last frame", () => {
  const { loop, root } = load(ONCE);
  let done = 0;
  loop.setCompleteCallback(() => done++);
  loop.redraw(); // before start(): the page is old, the scene isn't
  expect(done).toBe(0);
  loop.start();
  const frames = run(3000);
  expect(done).toBe(1);
  expect(frames).toBeGreaterThan(60);
  expect(frames).toBeLessThan(70);
  expect((root.children[0].shapeData as { x: number }).x).toBe(50);
  expect(run(1000)).toBe(0);
  expect(loop.running).toBe(true);
  expect(loop.currentTime).toBe(1000);
  // Turned into a loop late, it restarts from the end it shows.
  loop.setLoop(true);
  run(16);
  expect(loop.currentTime).toBeLessThan(20);
});

test("scenes that keep changing never idle", () => {
  const still = `#a { ${BOX} }`;
  const cases: Record<string, string> = {
    infinite: `#a { ${BOX} animation: move 1s infinite; } ${MOVE}`,
    "input(time)": `:root { --t: input(time); } #a { ${BOX} x: calc(var(--t) * 1px); }`,
    machine: `@machine m { initial: a; state a {} } ${still}`,
    "time-remap": `#a { ${BOX} time-remap: 0s 0s, 9s 1s; animation: move 1s; } ${MOVE}`,
  };
  for (const [name, src] of Object.entries(cases)) {
    const { loop } = load(src);
    loop.start();
    run(3000);
    expect([name, run(160)]).toEqual([name, 10]);
    loop.stop();
    expect(pending).toBeNull();
  }
  const { loop } = load(ONCE);
  loop.setLoop(true);
  loop.start();
  run(3000);
  expect(run(160)).toBe(10);
});

test("particles idle unless a formula reads the time", () => {
  const over: Partial<Renderer> = {
    drawParticles: (field, env) => field.updateUniforms(env),
  };
  const frames = (x: string) => {
    const src = `:root { --t: input(time); } #p { type: particles; count: 3; x: ${x}; }`;
    const { loop } = load(src, over);
    loop.start();
    run(3000);
    const n = run(160);
    loop.stop();
    return n;
  };
  expect(frames("random(per-element, 0px, 9px)")).toBe(0);
  expect(frames("calc(input(cursor.x) * 1px)")).toBe(0);
  expect(frames("calc(input(time) * 1px)")).toBe(10);
  expect(frames("calc(var(--t) * 1px)")).toBe(10);
});

test("a still emit-from field stays awake until its source is read", () => {
  let img: { data: Uint8ClampedArray; width: number; height: number } | null =
    null;
  const over: Partial<Renderer> = {
    drawParticles: () => {},
    rasterize: () => img,
  };
  const { loop, root } = load(
    `#s { ${BOX} } #p { type: particles; count: 3; emit-from: #s; x: var(--source-x); }`,
    over,
  );
  loop.start();
  run(1000);
  expect(pending).not.toBeNull();
  img = { data: new Uint8ClampedArray([0, 0, 0, 255]), width: 1, height: 1 };
  run(1000);
  expect(pending).toBeNull();
  expect(
    root.children.find((n) => n.particles)!.particles!.source,
  ).not.toBeNull();
});

test("time-offset and visibility windows run to their real end, then idle", () => {
  const scoped = `#g { type: group; time-offset: 1.5s; time-scale: 0.5; > #a { ${BOX} animation: move 1s forwards; } } ${MOVE}`;
  expect(sceneLastChange(buildSceneGraph(parse(scoped)))).toBe(3500);
  for (const src of [scoped, `#a { ${BOX} visible-until: 2s; }`]) {
    const { loop, root } = load(src);
    loop.start();
    run(1900);
    expect(pending).not.toBeNull();
    run(1700);
    expect(pending).toBeNull();
    const a = root.children[0].children[0];
    if (a) expect((a.shapeData as { x: number }).x).toBe(50);
    else expect(root.children[0].hidden).toBe(true);
  }
});

test("every input that can change the picture wakes an idle loop", () => {
  const src = `:root { --v: 0; --tap: trigger; } #a { ${BOX} opacity: var(--v); &:hover { fill: #0f0; } }`;
  const wakes: Record<string, (l: RenderLoop) => void> = {
    wake: (l) => l.wake(),
    seek: (l) => l.seek(0),
    redraw: (l) => l.redraw(),
    reset: (l) => l.reset(),
    pause: (l) => l.pause(),
    resume: (l) => l.resume(),
    setScene: (l) => l.setScene(buildSceneGraph(parse(src))),
    setBackgroundColor: (l) => l.setBackgroundColor("#fff"),
    setSceneSize: (l) => l.setSceneSize(50, 50),
    setViewport: (l) => l.setViewport([2, 0, 0, 0, 2, 0, 0, 0, 1]),
    setClip: (l) => l.setClip(false),
    setLoop: (l) => l.setLoop(true),
    setInteractive: (l) => l.setInteractive(false),
    setVariable: (l) => l.getVariableResolver().setVariable("v", 1),
    fire: (l) => l.getVariableResolver().fire("tap"),
    enqueueMachineEvent: (l) => l.enqueueMachineEvent("go"),
    pointer: (l) => l.getInputTracker().onInput?.(),
    visible: (l) => {
      l.setVisible(false);
      l.setVisible(true);
    },
  };
  for (const [name, wake] of Object.entries(wakes)) {
    const { loop } = idle(src);
    wake(loop);
    const frames = run(160);
    expect([name, frames >= 2, pending]).toEqual([name, true, null]);
  }
  const { loop } = idle(src);
  loop.setInteractive(false);
  run(160);
  loop.setPreviewPointer(loop.getScene()!.children[0], "hover");
  expect(run(160)).toBe(2);
});

test("mouse, scroll, resize, media-query and font events wake it; stop() unsubscribes", () => {
  const targets = {
    window: new EventTarget(),
    canvas: new EventTarget(),
    media: new EventTarget(),
    fonts: new EventTarget(),
  };
  const prev = { w: g.window, d: g.document, m: g.matchMedia };
  g.window = Object.assign(targets.window, { innerHeight: 1 });
  g.document = { fonts: targets.fonts };
  g.matchMedia = () => targets.media;
  try {
    const { loop } = idle(`#a { ${BOX} }`);
    loop.getInputTracker().attach(
      Object.assign(targets.canvas, {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 9, height: 9 }),
      }) as unknown as HTMLCanvasElement,
    );
    const events: [EventTarget, string][] = [
      [targets.canvas, "mousemove"],
      [targets.canvas, "mousedown"],
      [targets.window, "mouseup"],
      [targets.canvas, "mouseleave"],
      [targets.window, "scroll"],
      [targets.window, "resize"],
      [targets.media, "change"],
      [targets.fonts, "loadingdone"],
    ];
    for (const [target, type] of events) {
      target.dispatchEvent(new Event(type));
      expect([type, run(160)]).toEqual([type, 2]);
    }
    loop.stop();
    loop.getInputTracker().detach();
    loop.wake();
    expect(pending).toBeNull();
  } finally {
    g.window = prev.w;
    g.document = prev.d;
    g.matchMedia = prev.m;
  }
});

test("the mouse leaving ends :hover, then the loop idles", () => {
  const { loop, root } = load(
    `#a { ${BOX} opacity: 0.2; &:hover { opacity: 1; } }`,
  );
  const cursor = loop.getInputTracker().getState().cursor;
  cursor.x = cursor.y = 50;
  loop.start();
  run(100);
  expect(root.children[0].opacity).toBe(1);
  expect(pending).toBeNull();
  cursor.outside = true;
  loop.wake();
  run(100);
  expect(root.children[0].opacity).toBe(0.2);
  expect(pending).toBeNull();
});

test("paused: a hover transition plays out, a trigger resets, then it idles", () => {
  const { loop, root } = load(
    `:root { --tap: trigger; } #a { ${BOX} opacity: 0.2; transition: opacity 200ms linear; &:hover { opacity: 1; } }
     #b { ${BOX} x: 200px; opacity: var(--tap); }
     #c { ${BOX} y: 300px; animation: move 1s infinite; } ${MOVE}`,
  );
  const cursor = loop.getInputTracker().getState().cursor;
  cursor.x = -1;
  loop.start();
  run(100);
  loop.pause();
  run(100);
  expect(pending).toBeNull();
  const t = loop.currentTime;
  cursor.x = cursor.y = 50;
  loop.wake();
  run(100);
  const mid = root.children[0].opacity;
  expect(mid > 0.2 && mid < 1).toBe(true);
  run(300);
  expect(root.children[0].opacity).toBe(1);
  expect(pending).toBeNull();
  loop.getVariableResolver().fire("tap");
  run(16);
  expect(root.children[1].opacity).toBe(1);
  run(100);
  expect(root.children[1].opacity).toBe(0);
  expect(pending).toBeNull();
  expect(loop.currentTime).toBe(t);
});

test("paused: a chain of machine transitions settles before idling", () => {
  const { loop } = load(`
    @machine m { initial: a; state a { to: b on event(go); } state b { to: c; } state c { to: d; } state d { to: e; } state e {} }
    #a { ${BOX} }`);
  loop.start();
  loop.pause();
  run(100);
  expect(pending).toBeNull();
  loop.enqueueMachineEvent("go");
  run(200);
  expect(loop.getStateMachineRunner().currentState("m")).toBe("e");
  expect(pending).toBeNull();
});

test("a pending image keeps an otherwise idle loop drawing until it lands", () => {
  let loading = true;
  const { loop } = load(`#a { ${BOX} }`, { hasPendingImages: () => loading });
  loop.start();
  expect(run(160)).toBe(10);
  loading = false;
  expect(run(160)).toBeGreaterThan(0);
  expect(run(160)).toBe(0);
});

test("off-screen: no frames, the clock keeps running, and completion lands on return", () => {
  const { loop, calls } = load(ONCE);
  let done = 0;
  loop.setCompleteCallback(() => done++);
  loop.setVisible(false);
  loop.start(); // still paints its first frame
  expect(calls.some(([k]) => k === "drawRect")).toBe(true);
  expect(run(500)).toBe(0);
  expect(loop.currentTime).toBeCloseTo(500, -2);
  expect(loop.paused).toBe(false);
  run(1500);
  loop.setVisible(true);
  run(100);
  expect(done).toBe(1);
  expect(loop.currentTime).toBe(1000);

  // A paused scene comes back where it was.
  loop.seek(300);
  loop.pause();
  loop.setVisible(false);
  run(500);
  loop.setVisible(true);
  run(100);
  expect(loop.currentTime).toBe(300);
});

test("a throwing frame is logged once and playback goes on", () => {
  let bad = true;
  let drawn = 0;
  const { loop } = load(`#a { ${BOX} animation: move 1s infinite; } ${MOVE}`, {
    drawRect: () => {
      if (bad) throw new Error("boom");
      drawn++;
    },
  });
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    loop.start();
    run(160);
    expect(error).toHaveBeenCalledTimes(1);
    bad = false;
    run(160);
    expect(drawn).toBe(10);
  } finally {
    error.mockRestore();
  }
});

test("values an easing overshoots stay in CSS range", () => {
  const { loop, calls, root } = load(`
    #c { type: circle; r: 40px; fill: #f00; stroke: #000; stroke-width: 4px; clip-path: circle(-4px at 0px 0px); animation: a 1s cubic-bezier(0.3, 0, 0.3, 2) forwards; }
    #e { type: ellipse; rx: 40px; ry: 30px; fill: #f00; animation: b 1s cubic-bezier(0.3, 0, 0.3, 2) forwards; }
    #r { type: rect; width: 50px; height: 50px; rx: 9px; fill: #f00; animation: b 1s cubic-bezier(0.3, 0, 0.3, 2) forwards; }
    #k { type: rect; width: 50px; height: 50px; border-radius: 1px 9px 9px 9px; fill: #f00; animation: d 1s cubic-bezier(0.3, 0, 0.3, 2) forwards; }
    #s { type: circle; r: -5px; fill: #f00; }
    @keyframes a { to { r: 0px; opacity: 0; stroke-width: 0px; } }
    @keyframes b { to { rx: 0px; ry: 0px; } }
    @keyframes d { to { border-top-left-radius: 0px; } }`);
  loop.pause();
  loop.seek(700);
  const circle = calls.find(([k]) => k === "drawCircle")!;
  expect(circle[1][2]).toBe(0);
  expect(root.children[0].opacity).toBe(0);
  expect(root.children[0].strokeWidth).toBe(0);
  const args = calls
    .filter(([k]) => /^draw(Circle|Ellipse)$/.test(k))
    .flatMap(([, a]) => a.slice(2));
  for (const [k, a] of calls)
    if (k === "drawRect") args.push(a[4], a[5], ...((a[6] as number[]) ?? []));
  const clip = calls.find(([k]) => k === "clip" || k === "drawCircle");
  expect(clip).toBeDefined();
  for (const [k, a] of calls)
    if (k === "clip" && (a[0] as { r?: number }).r !== undefined)
      args.push((a[0] as { r: number }).r);
  expect(args.length).toBeGreaterThan(8);
  expect(args.every((v) => (v as number) >= 0)).toBe(true);
});

test("masks nested through many shared sources stay bounded", () => {
  let src = `#n40 { ${BOX} }`;
  for (let i = 39; i >= 0; i--)
    src += `#n${i} { ${BOX} mask: #n${i + 1}, #n${i + 1}; }`;
  const { loop, calls } = load(src, {
    // Hashing the same graph for the raster cache must stay bounded too.
    cacheComposite: (_k, _s, _r, draw) => {
      draw();
      return true;
    },
  });
  loop.seek(0);
  expect(calls.filter(([k]) => k === "compositeMask").length).toBeLessThan(
    5000,
  );
});

test("a bound percentage is a fraction for opacity-like properties", () => {
  const { loop, root } = load(
    `:root { --p: 50%; } #a { ${BOX} opacity: var(--p); trim-end: calc(var(--p) / 2); }`,
  );
  loop.seek(0);
  expect(root.children[0].opacity).toBe(0.5);
  expect(root.children[0].trimEnd).toBe(0.25);
});

test("a live colour replaces a gradient paint, which returns when the colour goes", () => {
  const { loop, root } = load(
    `:root { --p: linear-gradient(90deg, #f00, #00f); }
     #a { ${BOX} fill: var(--p); stroke: var(--p); stroke-width: 2px; }`,
  );
  const a = root.children[0];
  const vars = loop.getVariableResolver();
  loop.seek(0);
  expect([!!a.fillGradient, !!a.strokeGradient]).toEqual([true, true]);
  vars.setVariable("p", "#00ff00");
  loop.seek(0);
  expect([a.fill, a.stroke]).toEqual(["#00ff00", "#00ff00"]);
  expect([a.fillGradient, a.strokeGradient]).toEqual([null, null]);
  vars.setVariable("p", 5);
  loop.seek(0);
  expect([!!a.fillGradient, !!a.strokeGradient]).toEqual([true, true]);
});

test("a fade to or from transparent keeps the other colour's hue", () => {
  const { loop, root } = load(`
    #a { ${BOX} animation: out 1s linear; } #b { ${BOX} animation: in 1s linear; }
    @keyframes out { from { fill: #ff0000 } to { fill: transparent } }
    @keyframes in { from { fill: transparent } to { fill: oklab(0.6 0.2 0.1) } }`);
  loop.pause();
  loop.seek(500);
  expect(root.children[0].fill).toBe("rgba(255, 0, 0, 0.500)");
  expect(root.children[1].fill).toMatch(/^oklab\(0\.[56].* \/ 0\.5\)$/);
});

test("every gallery scene has timeline labels", () => {
  const dir = join(import.meta.dir, "../../../../examples/popkorn");
  const labels: Record<string, string[]> = {};
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".css"))) {
    const tracks = timelineTracks(
      buildSceneGraph(parse(readFileSync(join(dir, f), "utf8"))),
    );
    labels[f] = tracks.flatMap((t) =>
      t.animations.flatMap((a) =>
        a.properties.flatMap((p) => p.keyframes.map((k) => k.value)),
      ),
    );
  }
  const all = Object.values(labels).flat();
  expect(all.every((v) => typeof v === "string" && v !== "")).toBe(true);
  expect(all.some((v) => /^xywh\([\d. ]+\)$/.test(v))).toBe(true);
});
