import { afterAll, expect, test } from "bun:test";
import { parsePath } from "../scene/path-parser.js";
import type { BlendMode, MaskMode } from "../scene/types.js";
import { Canvas2DRenderer } from "./canvas2d.js";

// Canvas globalCompositeOperation -> CSS blend keyword (source-over == normal,
// recorded as undefined). Every other gCO value IS the CSS mix-blend-mode name.
function gcoToBlend(gco: string): BlendMode | undefined {
  if (!gco || gco === "source-over") return undefined;
  return gco === "lighter" ? "plus-lighter" : (gco as BlendMode);
}

import type {
  ClipObs,
  ConformanceHarness,
  ConformanceTrace,
  GroupObs,
  MaskObs,
  NormGradient,
  PaintObs,
  TextObs,
} from "./conformance.js";
import { registerConformance } from "./conformance.js";
import { resolveGradient } from "./gradient-geometry.js";
import type { Renderer } from "./interface.js";
import { realizeGradientAttrs, SVGRenderer } from "./svg.js";
import type { GradientData } from "./types.js";

// =============================================================================
// Canvas2D harness
// =============================================================================
//
// Canvas2D is immediate-mode: it emits native ctx calls, so the recording ctx
// captures fill()/stroke() (with the live fillStyle/strokeStyle/lineDash) as
// paint events, and the compositeMask offscreen blits (gCO) + luminanceToAlpha
// getImageData passes as mask events. A recording buffer is minted per offscreen
// index (real ensureOffscreen returns null under bun), so the mask path runs
// headlessly — the same override the existing canvas2d-mask test uses.

type CanvasEvent =
  | { type: "paint"; index: string | number; obs: PaintObs }
  | { type: "clip"; index: string | number; obs: ClipObs }
  | {
      type: "blit";
      srcIndex: number;
      dstIndex: string | number;
      gco: string;
      filter: string;
      alpha: number;
    }
  | { type: "text"; index: string | number; obs: TextObs }
  | { type: "luma"; index: number }
  | { type: "line"; index: string | number; pt: number[] };

// Path2D is absent under bun, so Canvas2DRenderer.clip (which does `new Path2D()`)
// needs a stand-in that records the region it builds. Rect is all the artboard
// clip uses; other kinds record their type so a non-rect clip is still observable.
class FakePath2D {
  __clip: ClipObs | undefined;
  rect(x: number, y: number, width: number, height: number): void {
    this.__clip = { type: "rect", x, y, width, height };
  }
  arc(): void {
    this.__clip = { type: "circle" };
  }
  moveTo(): void {
    this.__clip ??= { type: "path" };
  }
  lineTo(): void {
    this.__clip ??= { type: "path" };
  }
  bezierCurveTo(): void {
    this.__clip ??= { type: "path" };
  }
  quadraticCurveTo(): void {
    this.__clip ??= { type: "path" };
  }
  // A rounded-rect / ellipse clip path lands here (arcs -> ctx.ellipse); it's a
  // compound outline, so record it as a `path` clip (not a native circle).
  ellipse(): void {
    this.__clip ??= { type: "path" };
  }
  closePath(): void {}
}

interface RecGradient {
  __grad: "linear" | "radial" | "conic";
  coords: number[];
  stops: { offset: number; color: string }[];
  addColorStop(offset: number, color: string): void;
}

function normRecGradient(g: RecGradient): NormGradient {
  return { type: g.__grad, coords: g.coords, stops: g.stops };
}

function recCtx(
  width: number,
  height: number,
  index: string | number,
  log: CanvasEvent[],
): any {
  let dash: number[] = [];
  // save/restore stack for the composite state blits set and must not leak.
  const stack: [number, string, string][] = [];
  const ctx: any = {
    canvas: { width, height, __index: index },
    fillStyle: "#000000",
    strokeStyle: "#000000",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 4,
    lineDashOffset: 0,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    // path building — geometry is irrelevant to the semantics under test
    beginPath() {},
    rect() {},
    roundRect() {},
    arc() {},
    ellipse() {},
    moveTo() {},
    lineTo(x: number, y: number) {
      log.push({ type: "line", index, pt: [x, y] });
    },
    bezierCurveTo() {},
    quadraticCurveTo() {},
    closePath() {},
    clip(path?: FakePath2D) {
      if (path && path.__clip)
        log.push({ type: "clip", index, obs: path.__clip });
    },
    save() {
      stack.push([ctx.globalAlpha, ctx.globalCompositeOperation, ctx.filter]);
    },
    restore() {
      const top = stack.pop();
      if (top)
        [ctx.globalAlpha, ctx.globalCompositeOperation, ctx.filter] = top;
    },
    setTransform() {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    transform() {},
    clearRect() {},
    putImageData() {},
    setLineDash(a: number[]) {
      dash = a.slice();
    },
    measureText() {
      return { width: 0 };
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      if (typeof index === "number") log.push({ type: "luma", index });
      return { data: new Uint8ClampedArray(w * h * 4) };
    },
    createLinearGradient(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
    ): RecGradient {
      const g: RecGradient = {
        __grad: "linear",
        coords: [x1, y1, x2, y2],
        stops: [],
        addColorStop(o, c) {
          this.stops.push({ offset: o, color: c });
        },
      };
      return g;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      _r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): RecGradient {
      // Canvas args are (fx,fy,0, cx,cy,r); normalize to [cx,cy,r,fx,fy].
      const g: RecGradient = {
        __grad: "radial",
        coords: [x1, y1, r1, x0, y0],
        stops: [],
        addColorStop(o, c) {
          this.stops.push({ offset: o, color: c });
        },
      };
      return g;
    },
    createConicGradient(startAngle: number, x: number, y: number): RecGradient {
      // Canvas args are (startAngle, cx, cy); normalize to [cx,cy,startAngle].
      const g: RecGradient = {
        __grad: "conic",
        coords: [x, y, startAngle],
        stops: [],
        addColorStop(o, c) {
          this.stops.push({ offset: o, color: c });
        },
      };
      return g;
    },
    fill(_rule?: string) {
      const style = ctx.fillStyle;
      const obs: PaintObs =
        style && style.__grad
          ? { kind: "fill", gradient: normRecGradient(style) }
          : { kind: "fill", color: style };
      const blend = gcoToBlend(ctx.globalCompositeOperation);
      if (blend) obs.blend = blend;
      log.push({ type: "paint", index, obs });
    },
    stroke() {
      const style = ctx.strokeStyle;
      const obs: PaintObs =
        style && style.__grad
          ? {
              kind: "stroke",
              gradient: normRecGradient(style),
              dashArray: dash.slice(),
              dashOffset: ctx.lineDashOffset,
            }
          : {
              kind: "stroke",
              color: style,
              dashArray: dash.slice(),
              dashOffset: ctx.lineDashOffset,
            };
      const blend = gcoToBlend(ctx.globalCompositeOperation);
      if (blend) obs.blend = blend;
      log.push({ type: "paint", index, obs });
    },
    fillText(text: string) {
      log.push({
        type: "text",
        index,
        obs: { text, italic: String(ctx.font).startsWith("italic") },
      });
    },
    strokeText() {},
    drawImage(src: any) {
      if (src instanceof FakeCanvas) {
        const blend = gcoToBlend(ctx.globalCompositeOperation);
        log.push({ type: "paint", index, obs: { kind: "fill", blend } });
      }
      if (src && typeof src.__index === "number") {
        log.push({
          type: "blit",
          srcIndex: src.__index,
          dstIndex: index,
          gco: ctx.globalCompositeOperation,
          filter: ctx.filter,
          alpha: ctx.globalAlpha,
        });
      }
    },
  };
  return ctx;
}

function canvasTrace(
  log: CanvasEvent[],
  width: number,
  height: number,
): ConformanceTrace {
  const paints = log
    .filter(
      (e): e is Extract<CanvasEvent, { type: "paint" }> =>
        e.type === "paint" && e.index === "main",
    )
    .map((e) => e.obs);
  // Mask modes: each destination-in/out blit is one composite's mask-apply step.
  // luma passes since the previous mode-blit scope this composite (buffers are
  // reused across sequential composites, so membership must be order-scoped).
  const masks: MaskObs[] = [];
  let recentLuma = new Set<number>();
  for (const e of log) {
    if (e.type === "luma") recentLuma.add(e.index);
    else if (e.type === "blit" && e.gco.startsWith("destination")) {
      const luma = recentLuma.has(e.srcIndex);
      const invert = e.gco === "destination-out";
      masks.push({ mode: canvasMode(luma, invert) });
      recentLuma = new Set();
    }
  }
  const clips = log
    .filter(
      (e): e is Extract<CanvasEvent, { type: "clip" }> =>
        e.type === "clip" && e.index === "main",
    )
    .map((e) => e.obs);
  // A filtered composite is a blit onto the main canvas with ctx.filter live.
  const filters = log
    .filter(
      (e): e is Extract<CanvasEvent, { type: "blit" }> =>
        e.type === "blit" && e.dstIndex === "main" && e.filter !== "none",
    )
    .map((e) => e.filter);
  const lines = log
    .filter(
      (e): e is Extract<CanvasEvent, { type: "line" }> =>
        e.type === "line" && e.index === "main",
    )
    .map((e) => e.pt);
  // A group composite is the one blit carrying alpha or a blend (mask/filter blits land at 1, source-over).
  const groups: GroupObs[] = log
    .filter(
      (e): e is Extract<CanvasEvent, { type: "blit" }> =>
        e.type === "blit" &&
        !e.gco.startsWith("destination") &&
        (e.alpha !== 1 || e.gco !== "source-over"),
    )
    .map((e) => {
      const blend = gcoToBlend(e.gco);
      return blend ? { opacity: e.alpha, blend } : { opacity: e.alpha };
    });
  const texts = log
    .filter(
      (e): e is Extract<CanvasEvent, { type: "text" }> => e.type === "text",
    )
    .map((e) => e.obs);
  return { paints, masks, clips, filters, groups, texts, lines, width, height };
}

function canvasMode(luma: boolean, invert: boolean): MaskMode {
  if (luma) return invert ? "luminance-invert" : "luminance";
  return invert ? "alpha-invert" : "alpha";
}

const canvasHarness: ConformanceHarness = {
  backend: "canvas2d",
  run(ops) {
    // Canvas2DRenderer.clip news up a Path2D; provide the recording stand-in.
    (globalThis as { Path2D?: unknown }).Path2D = FakePath2D;
    installFakeDom();
    const log: CanvasEvent[] = [];
    const W = 20,
      H = 20;
    const main = recCtx(W, H, "main", log);
    const r = new Canvas2DRenderer({ getContext: () => main } as any);
    const buffers = new Map<number, any>();
    (r as any).ensureOffscreen = (i: number) => {
      let b = buffers.get(i);
      if (!b) {
        b = recCtx(main.canvas.width, main.canvas.height, i, log);
        buffers.set(i, b);
      }
      return b;
    };
    r.beginFrame();
    ops(r);
    r.endFrame();
    return canvasTrace(log, r.getWidth(), r.getHeight());
  },
};

// =============================================================================
// SVG harness
// =============================================================================
//
// SVG is retained: after a frame it holds a <g>/shape/def tree, so the trace is
// read back from the DOM. Paint order is a single `paint-order` attribute (not
// two calls), so the paints array is synthesized from each shape's fill/stroke
// attrs in that order. Mask modes are reverse-mapped from mask-type + the
// coverage-filter primitive chain.

class FakeElement {
  attrs = new Map<string, string>();
  childNodes: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  textContent = "";
  constructor(public tagName: string) {}
  get firstChild(): FakeElement | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): FakeElement | null {
    const p = this.parentNode;
    if (!p) return null;
    return p.childNodes[p.childNodes.indexOf(this) + 1] ?? null;
  }
  appendChild(c: FakeElement): FakeElement {
    c.remove();
    c.parentNode = this;
    this.childNodes.push(c);
    return c;
  }
  insertBefore(c: FakeElement, ref: FakeElement | null): FakeElement {
    c.remove();
    c.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c);
    else this.childNodes.splice(i, 0, c);
    return c;
  }
  replaceChild(n: FakeElement, o: FakeElement): FakeElement {
    const i = this.childNodes.indexOf(o);
    if (i >= 0) {
      n.remove();
      n.parentNode = this;
      o.parentNode = null;
      this.childNodes[i] = n;
    }
    return o;
  }
  removeChild(c: FakeElement): FakeElement {
    const i = this.childNodes.indexOf(c);
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      c.parentNode = null;
    }
    return c;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    for (const n of nodes) this.appendChild(n);
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, String(v));
  }
  removeAttribute(n: string): void {
    this.attrs.delete(n);
  }
  getAttribute(n: string): string | null {
    return this.attrs.get(n) ?? null;
  }
  setAttributeNS(_ns: string, n: string, v: string): void {
    this.attrs.set(n, String(v));
  }
  addEventListener(): void {}
}

// Holds a particle field's pixels; 2D only, so the CPU path draws them.
class FakeCanvas extends FakeElement {
  width = 0;
  height = 0;
  style = {};
  getContext(kind: string): unknown {
    if (kind !== "2d") return null;
    return {
      canvas: this,
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData() {},
      drawImage() {},
    };
  }
}

const realDocument = (globalThis as { document?: unknown }).document;
afterAll(() => {
  (globalThis as { document?: unknown }).document = realDocument;
});

function installFakeDom(): FakeElement {
  (globalThis as { document?: unknown }).document = {
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createElement: (tag: string) => new FakeCanvas(tag),
  };
  const svg = new FakeElement("svg");
  svg.setAttribute("width", "100");
  svg.setAttribute("height", "100");
  return svg;
}

function findAll(
  root: FakeElement,
  pred: (e: FakeElement) => boolean,
): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (e: FakeElement) => {
    if (pred(e)) out.push(e);
    for (const c of e.childNodes) walk(c);
  };
  walk(root);
  return out;
}
function findEl(
  root: FakeElement,
  pred: (e: FakeElement) => boolean,
): FakeElement | null {
  return findAll(root, pred)[0] ?? null;
}

const SHAPE_TAGS = new Set([
  "rect",
  "circle",
  "ellipse",
  "path",
  "text",
  "image",
  "foreignObject",
]);

function svgGradientById(
  defs: FakeElement,
  ref: string,
): NormGradient | undefined {
  const m = ref.match(/^url\(#(.+)\)$/);
  if (!m) return undefined;
  const el = findEl(defs, (e) => e.getAttribute("id") === m[1]);
  if (!el) return undefined;
  const num = (n: string) => Number(el.getAttribute(n));
  const stops = el.childNodes
    .filter((c) => c.tagName === "stop")
    .map((s) => ({
      offset: Number(s.getAttribute("offset")),
      color: s.getAttribute("stop-color") as string,
    }));
  return el.tagName === "linearGradient"
    ? {
        type: "linear",
        coords: [num("x1"), num("y1"), num("x2"), num("y2")],
        stops,
      }
    : {
        type: "radial",
        coords: [num("cx"), num("cy"), num("r"), num("fx"), num("fy")],
        stops,
      };
}

function svgTrace(svg: FakeElement, r: SVGRenderer): ConformanceTrace {
  const defs = svg.childNodes[0];
  const rootG = svg.childNodes[1];
  const paints: PaintObs[] = [];
  for (const el of findAll(rootG, (e) => SHAPE_TAGS.has(e.tagName))) {
    const fillAttr = el.getAttribute("fill");
    const strokeAttr = el.getAttribute("stroke");
    const dashAttr = el.getAttribute("stroke-dasharray");
    const dashArray = dashAttr ? dashAttr.split(" ").map(Number) : [];
    const dashOffAttr = el.getAttribute("stroke-dashoffset");
    const dashOffset = dashOffAttr ? Number(dashOffAttr) : 0;
    const order =
      el.getAttribute("paint-order") === "stroke"
        ? ["stroke", "fill"]
        : ["fill", "stroke"];
    // mix-blend-mode rides the element's `style`; reverse-map to the keyword.
    const styleAttr = el.getAttribute("style") ?? "";
    const blend = styleAttr.includes("mix-blend-mode:")
      ? (styleAttr.split("mix-blend-mode:")[1].trim() as BlendMode)
      : undefined;
    // Particles: the pixels carry the fill.
    if (el.tagName === "foreignObject") paints.push({ kind: "fill", blend });
    for (const kind of order) {
      if (kind === "fill" && fillAttr && fillAttr !== "none") {
        const grad = fillAttr.startsWith("url(")
          ? svgGradientById(defs, fillAttr)
          : undefined;
        paints.push(
          grad
            ? { kind: "fill", gradient: grad, blend }
            : { kind: "fill", color: fillAttr, blend },
        );
      } else if (kind === "stroke" && strokeAttr && strokeAttr !== "none") {
        const grad = strokeAttr.startsWith("url(")
          ? svgGradientById(defs, strokeAttr)
          : undefined;
        paints.push(
          grad
            ? { kind: "stroke", gradient: grad, dashArray, dashOffset, blend }
            : {
                kind: "stroke",
                color: strokeAttr,
                dashArray,
                dashOffset,
                blend,
              },
        );
      }
    }
  }

  const masks: MaskObs[] = findAll(defs, (e) => e.tagName === "mask").map(
    (mask) => ({ mode: svgMaskMode(defs, mask) }),
  );
  // Each <clipPath> holds one shape; reverse-map it to the shared ClipObs.
  const clips: ClipObs[] = findAll(defs, (e) => e.tagName === "clipPath")
    .map((cp) => cp.firstChild)
    .filter((s): s is FakeElement => s !== null)
    .map((s) => {
      const num = (n: string) => Number(s.getAttribute(n));
      if (s.tagName === "rect")
        return {
          type: "rect" as const,
          x: num("x"),
          y: num("y"),
          width: num("width"),
          height: num("height"),
        };
      if (s.tagName === "circle") return { type: "circle" as const };
      return { type: "path" as const };
    });
  // A filtered composite is a wrapper <g> carrying `style="filter: …"`.
  const filters = findAll(rootG, (e) =>
    (e.getAttribute("style") ?? "").includes("filter:"),
  ).map((e) => (e.getAttribute("style") as string).replace(/^filter:\s*/, ""));
  const lines = findAll(rootG, (e) => e.tagName === "path").flatMap((e) =>
    svgLineEnds(e.getAttribute("d") ?? ""),
  );
  // A group composite is a <g> carrying opacity or mix-blend-mode.
  const groups: GroupObs[] = findAll(
    rootG,
    (e) =>
      e.tagName === "g" &&
      (e.getAttribute("opacity") !== null ||
        (e.getAttribute("style") ?? "").includes("mix-blend-mode:")),
  ).map((e) => {
    const style = e.getAttribute("style") ?? "";
    const opacity = Number(e.getAttribute("opacity") ?? "1");
    return style.includes("mix-blend-mode:")
      ? {
          opacity,
          blend: style.split("mix-blend-mode:")[1].trim() as BlendMode,
        }
      : { opacity };
  });
  const texts: TextObs[] = findAll(rootG, (e) => e.tagName === "text").map(
    (e) => ({
      text: e.textContent,
      italic: e.getAttribute("font-style") === "italic",
    }),
  );
  return {
    paints,
    masks,
    clips,
    filters,
    groups,
    texts,
    lines,
    width: r.getWidth(),
    height: r.getHeight(),
  };
}

// SVG-spec current point for the absolute line commands pathToD emits (Z returns to the subpath start).
function svgLineEnds(d: string): number[][] {
  const out: number[][] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  for (const c of parsePath(d)) {
    if (c.type === "M") [x, y, sx, sy] = [c.x, c.y, c.x, c.y];
    else if (c.type === "Z") [x, y] = [sx, sy];
    else if (c.type === "L" || c.type === "H" || c.type === "V") {
      if (c.type !== "V") x = c.x;
      if (c.type !== "H") y = c.y;
      out.push([x, y]);
    }
  }
  return out;
}

function svgMaskMode(defs: FakeElement, mask: FakeElement): MaskMode {
  // luminance leaves NO mask-type attr; every other mode normalizes to an alpha
  // mask plus an optional coverage filter (see maskModePlumbing).
  if (mask.getAttribute("mask-type") !== "alpha") return "luminance";
  const filterG = findEl(
    mask,
    (e) => e.tagName === "g" && e.getAttribute("filter") !== null,
  );
  const filterRef = filterG?.getAttribute("filter");
  if (!filterRef) return "alpha";
  const m = filterRef.match(/^url\(#(.+)\)$/);
  const filter = m ? findEl(defs, (e) => e.getAttribute("id") === m[1]) : null;
  const hasLuma = filter
    ? findEl(
        filter,
        (e) =>
          e.tagName === "feColorMatrix" &&
          e.getAttribute("type") === "luminanceToAlpha",
      ) !== null
    : false;
  return hasLuma ? "luminance-invert" : "alpha-invert";
}

const svgHarness: ConformanceHarness = {
  backend: "svg",
  run(ops) {
    const svg = installFakeDom();
    const r = new SVGRenderer(svg as unknown as SVGSVGElement);
    r.resize(100, 100);
    r.beginFrame();
    ops(r);
    r.endFrame();
    return svgTrace(svg, r);
  },
};

// =============================================================================
// Run the shared conformance table against both player-package backends.
// =============================================================================

registerConformance({ test, expect }, canvasHarness);
registerConformance({ test, expect }, svgHarness);

// =============================================================================
// Expected divergences (documented, NOT unified — a silent change fails here).
// =============================================================================

// SVG has no headless text metrics, so it sizes a text node's gradient box by a
// 0.6em advance approximation, where Canvas2D uses measureText. This is a
// deliberate divergence: the two backends realize DIFFERENT gradient geometry
// for the same text fill.
// NOTE: the cross-backend text-gradient GEOMETRY check is DROPPED — Canvas's
// measureText is unavailable under bun (recCtx returns width 0), so there is no
// headless truth to compare SVG's approximation against. We pin SVG's own rule.
test("divergence [svg] text gradient bounds use the 0.6em advance approximation", () => {
  const svg = installFakeDom();
  const r = new SVGRenderer(svg as unknown as SVGSVGElement);
  r.resize(100, 100);
  const g: GradientData = {
    type: "linear-gradient",
    angle: 90,
    stops: [
      { offset: 0, color: "#ff0000" },
      { offset: 1, color: "#0000ff" },
    ],
  };

  r.beginFrame();
  r.setFill(null);
  r.setFillGradient(g);
  r.drawText("ABCD", 10, 40, 20, "sans-serif", "normal", "start");
  r.endFrame();

  const defs = svg.childNodes[0] as FakeElement;
  const grad = svgGradientById(
    defs,
    `url(#${(findEl(defs, (e) => e.tagName === "linearGradient") as FakeElement).getAttribute("id")})`,
  )!;
  // Bounds mirror svg.ts drawText: width = len*fontSize*0.6, height = fontSize,
  // box origin (x, y-fontSize). Assert the gradient matches resolveGradient over
  // that approximate box, proving the backend consumes the 0.6em rule.
  const approxBox = {
    x: 10,
    y: 40 - 20,
    width: "ABCD".length * 20 * 0.6,
    height: 20,
  };
  const rg = resolveGradient(g, approxBox);
  const expected = rg.type === "linear" ? [rg.x1, rg.y1, rg.x2, rg.y2] : [];
  for (let i = 0; i < expected.length; i++)
    expect(grad.coords[i]).toBeCloseTo(expected[i], 4);
});

// SVG has no conic-gradient primitive, so the backend degrades a conic paint to
// a flat fill of its middle stop (see svg.conicFallbackColor). Deliberate: the
// same GradientData paints an angular sweep on Canvas/Skia but a solid on SVG.
test("divergence [svg] conic gradient degrades to a flat middle-stop fill", () => {
  const g: GradientData = {
    type: "conic-gradient",
    from: 0,
    stops: [
      { offset: 0, color: "#ff0000" },
      { offset: 0.5, color: "#00ff00" },
      { offset: 1, color: "#0000ff" },
    ],
  };
  const s = svgHarness.run((r) => {
    r.setFill(null);
    r.setFillGradient(g);
    r.drawRect(0, 0, 20, 10);
  });
  const fill = s.paints.find((p) => p.kind === "fill");
  // Middle stop (index floor((3-1)/2) = 1) is #00ff00; NOT a url() gradient ref.
  expect(fill?.gradient).toBeUndefined();
  expect(fill?.color).toBe("#00ff00");
});

// A sanity check that the canvas + svg gradient realizations genuinely agree on
// the shared resolveGradient output (the anti-drift the table enforces per-case;
// this is a direct, backend-to-backend cross-check on one gradient).
test("canvas and svg realize identical linear-gradient endpoints", () => {
  const g: GradientData = {
    type: "linear-gradient",
    angle: 45,
    stops: [
      { offset: 0, color: "#ff0000" },
      { offset: 1, color: "#0000ff" },
    ],
  };
  const box = { x: 0, y: 0, width: 20, height: 10 };
  const c = canvasHarness.run((r) => {
    r.setFill(null);
    r.setFillGradient(g);
    r.drawRect(0, 0, 20, 10);
  });
  const s = svgHarness.run((r) => {
    r.setFill(null);
    r.setFillGradient(g);
    r.drawRect(0, 0, 20, 10);
  });
  const cg = c.paints.find((p) => p.kind === "fill")!.gradient!;
  const sg = s.paints.find((p) => p.kind === "fill")!.gradient!;
  const attrs = realizeGradientAttrs(g, box); // shared realizer both consume
  expect(attrs.tag).toBe("linearGradient");
  for (let i = 0; i < 4; i++) expect(cg.coords[i]).toBeCloseTo(sg.coords[i], 4);
});
