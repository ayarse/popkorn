import { expect, test } from "bun:test";
import { InputTracker, scrollProgress } from "./inputs.js";
import { computeViewport } from "./viewport.js";

// scroll.progress = scrollY / max(1, scrollHeight - innerHeight)

test("scrollProgress normalizes over the scrollable range", () => {
  // range = 2000 - 800 = 1200; at scrollY 600 => 0.5.
  expect(scrollProgress(600, 2000, 800)).toBeCloseTo(0.5, 6);
  expect(scrollProgress(0, 2000, 800)).toBe(0);
  expect(scrollProgress(1200, 2000, 800)).toBeCloseTo(1, 6);
});

test("scrollProgress stays 0 when content is shorter than the viewport", () => {
  // Zero/negative range must not divide by zero -> NaN/Infinity.
  expect(scrollProgress(0, 500, 800)).toBe(0);
  expect(Number.isFinite(scrollProgress(0, 800, 800))).toBe(true);
});

test("client↔scene mapping follows the on-screen rect, so CSS zoom on an ancestor holds", () => {
  const g = globalThis as { window?: unknown };
  const prevWindow = g.window;
  g.window = { addEventListener() {}, removeEventListener() {} };
  try {
    // Layout 200x100 CSS px at dpr 2 → 400x200 backing; an ancestor scale(2) shows it at 400x200 client px.
    let rect = { left: 10, top: 20, width: 400, height: 200 };
    const surface = {
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => rect,
    };
    const t = new InputTracker();
    t.attach(surface as unknown as HTMLCanvasElement);
    // Scene 100x50 contained in 400x200 device px: scale 4.
    t.setViewport(computeViewport(100, 50, 200, 100, 2, "contain"), 400, 200);
    const s = t.clientToScene(10 + 200, 20 + 100)!;
    expect(s.x).toBeCloseTo(50, 6);
    expect(s.y).toBeCloseTo(25, 6);
    const c = t.sceneToClient(50, 25)!;
    expect(c.x).toBeCloseTo(210, 6);
    expect(c.y).toBeCloseTo(120, 6);
    // Unzoomed (rect = layout size) the same scene point lands half as far in.
    rect = { left: 10, top: 20, width: 200, height: 100 };
    expect(t.sceneToClient(50, 25)!.x).toBeCloseTo(110, 6);
    expect(t.clientToScene(110, 70)!.y).toBeCloseTo(25, 6);
    t.detach();
  } finally {
    g.window = prevWindow;
  }
});

test("leaving the canvas hits nothing but keeps the position; a press ends wherever it is released", () => {
  const g = globalThis as { window?: unknown };
  const prevWindow = g.window;
  const target = () => {
    const on: Record<string, (e?: unknown) => void> = {};
    return {
      on,
      addEventListener: (k: string, f: (e?: unknown) => void) => {
        on[k] = f;
      },
      removeEventListener: (k: string) => {
        delete on[k];
      },
    };
  };
  const win = target();
  g.window = win;
  try {
    const canvas = {
      ...target(),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 9, height: 9 }),
    };
    const t = new InputTracker();
    t.attach(canvas as unknown as HTMLCanvasElement);
    let wakes = 0;
    t.onInput = () => wakes++;
    const { cursor } = t.getState();
    // Nothing is hovered before the mouse arrives.
    expect(cursor.outside).toBe(true);
    canvas.on.mousemove({ clientX: 4, clientY: 5 });
    canvas.on.mousedown();
    expect(cursor).toMatchObject({ outside: false, isDown: true });
    canvas.on.mouseleave();
    expect(cursor).toMatchObject({ x: 4, y: 5, outside: true, isDown: true });
    win.on.mouseup();
    expect(cursor.isDown).toBe(false);
    expect(wakes).toBe(4);
    // A release that started elsewhere on the page is not ours.
    win.on.mouseup();
    expect(wakes).toBe(4);
    t.detach();
    expect(Object.keys({ ...canvas.on, ...win.on })).toEqual([]);
  } finally {
    g.window = prevWindow;
  }
});

test("a release still counts when the page stops mouseup from bubbling", () => {
  const g = globalThis as { window?: unknown };
  const prevWindow = g.window;
  const page = new EventTarget();
  g.window = page;
  try {
    // Swallows the event before any later bubble listener sees it.
    page.addEventListener("mouseup", (e) => e.stopImmediatePropagation());
    const canvas = new EventTarget();
    const t = new InputTracker();
    t.attach(canvas as unknown as HTMLCanvasElement);
    const { cursor } = t.getState();
    canvas.dispatchEvent(new Event("mousedown"));
    page.dispatchEvent(new Event("mouseup"));
    expect(cursor.isDown).toBe(false);
    // Detached, it no longer listens.
    t.detach();
    cursor.isDown = true;
    page.dispatchEvent(new Event("mouseup"));
    expect(cursor.isDown).toBe(true);
  } finally {
    g.window = prevWindow;
  }
});
