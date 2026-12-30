/** Cursor, touch and scroll state for input(cursor.*)/input(scroll.*). */

import { isFunctionValue, isKeywordValue, type Value } from "@popkorn/parser";
import { deviceToScene, IDENTITY_VIEWPORT, type Viewport } from "./viewport.js";

type Point = { x: number; y: number };

export interface InputState {
  cursor: {
    x: number;
    y: number;
    isDown: boolean;
    // Latched until the loop consumes it, so a tap between frames still edges.
    pressed: boolean;
    // The mouse is off the canvas: hits nothing, while x/y keep their last value.
    outside?: boolean;
  };
  scroll: {
    x: number;
    y: number;
    // 0..1 over the scrollable range; raw offset stays in x/y.
    progress: number;
  };
  time: number;
}

export class InputTracker {
  private state: InputState = {
    cursor: { x: 0, y: 0, isDown: false, pressed: false },
    scroll: { x: 0, y: 0, progress: 0 },
    time: 0,
  };

  /** Called after every pointer or scroll event. */
  onInput: (() => void) | null = null;

  private canvas: HTMLCanvasElement | null = null;
  // Device px → scene coords, so hit-testing and input(cursor.*) survive fit/DPR.
  private viewport: Viewport = IDENTITY_VIEWPORT;
  // Backing-buffer size; over the on-screen rect it gives client→device px, CSS zoom included.
  private deviceWidth = 0;
  private deviceHeight = 0;

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    this.state.cursor.outside = true;
    canvas.addEventListener("mousemove", this.handleMouseMove);
    canvas.addEventListener("mouseleave", this.handleMouseLeave);
    canvas.addEventListener("mousedown", this.handleMouseDown);
    // On window: a press can be released off the canvas. Capturing, so a page that stops mouseup can't hide it.
    window.addEventListener("mouseup", this.handleMouseUp, true);
    window.addEventListener("scroll", this.handleScroll);
  }

  detach(): void {
    if (this.canvas) {
      this.canvas.removeEventListener("mousemove", this.handleMouseMove);
      this.canvas.removeEventListener("mouseleave", this.handleMouseLeave);
      this.canvas.removeEventListener("mousedown", this.handleMouseDown);
      window.removeEventListener("mouseup", this.handleMouseUp, true);
      window.removeEventListener("scroll", this.handleScroll);
    }
    this.canvas = null;
  }

  getState(): InputState {
    return this.state;
  }

  setViewport(
    viewport: Viewport,
    deviceWidth: number,
    deviceHeight: number,
  ): void {
    this.viewport = viewport;
    this.deviceWidth = deviceWidth;
    this.deviceHeight = deviceHeight;
  }

  update(time: number): void {
    this.state.time = time;
  }

  /** Viewport client px → scene coords; null when detached or not laid out. */
  // NOTE: the surface rect is an AABB, so a rotated/skewed ancestor transform maps wrongly; only scale/translate hold.
  clientToScene(clientX: number, clientY: number): Point | null {
    if (!this.canvas) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    // Client px → device px (backing / on-screen size per axis; 1:1 before the first size) → scene.
    return deviceToScene(
      this.viewport,
      ((clientX - rect.left) * (this.deviceWidth || rect.width)) / rect.width,
      ((clientY - rect.top) * (this.deviceHeight || rect.height)) / rect.height,
    );
  }

  /** Scene coords → viewport client px; inverse of `clientToScene`. */
  sceneToClient(x: number, y: number): Point | null {
    if (!this.canvas) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const vp = this.viewport;
    return {
      x:
        rect.left +
        ((vp.offsetX + x * vp.scaleX) * rect.width) /
          (this.deviceWidth || rect.width),
      y:
        rect.top +
        ((vp.offsetY + y * vp.scaleY) * rect.height) /
          (this.deviceHeight || rect.height),
    };
  }

  private handleMouseMove = (e: MouseEvent): void => {
    const scene = this.clientToScene(e.clientX, e.clientY);
    if (!scene) return;
    this.state.cursor.x = scene.x;
    this.state.cursor.y = scene.y;
    this.state.cursor.outside = false;
    this.onInput?.();
  };

  private handleMouseLeave = (): void => {
    this.state.cursor.outside = true;
    this.onInput?.();
  };

  private handleMouseDown = (): void => {
    this.state.cursor.outside = false;
    this.state.cursor.isDown = true;
    this.state.cursor.pressed = true;
    this.onInput?.();
  };

  private handleMouseUp = (): void => {
    if (!this.state.cursor.isDown) return;
    this.state.cursor.isDown = false;
    this.onInput?.();
  };

  private handleScroll = (): void => {
    this.state.scroll.x = window.scrollX;
    this.state.scroll.y = window.scrollY;
    this.state.scroll.progress = scrollProgress(
      window.scrollY,
      document.documentElement?.scrollHeight ?? 0,
      window.innerHeight,
    );
    this.onInput?.();
  };
}

/** scrollY / max(1, range); the max keeps a zero range at 0 rather than NaN. */
export function scrollProgress(
  scrollY: number,
  scrollHeight: number,
  innerHeight: number,
): number {
  return scrollY / Math.max(1, scrollHeight - innerHeight);
}

/** `input(cursor.x)` → "cursor.x"; null for anything else. */
export function inputPathOf(v: Value): string | null {
  if (!isFunctionValue(v) || v.name !== "input") return null;
  const arg = v.args[0];
  return arg && isKeywordValue(arg) ? arg.value : null;
}
