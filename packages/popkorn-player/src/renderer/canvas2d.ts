import type { DeviceRect } from "../scene/bounds.js";
import type { Matrix3x3 } from "../scene/matrix.js";
import type { ParticleEnv, ParticleField } from "../scene/particles.js";
import {
  applyCommandsToPath,
  computePathBounds,
} from "../scene/path-parser.js";
import { anchorX, cssFontFamily } from "../scene/shape-bounds.js";
import type {
  BlendMode,
  FontStyle,
  MaskMode,
  TextAnchor,
} from "../scene/types.js";
import type { PaintBox } from "./gradient-geometry.js";
import { ellipseBox, resolveGradient } from "./gradient-geometry.js";
import { grainImage } from "./grains.js";
import type { ImageEntry } from "./images.js";
import { newImageDest, PendingImages, resolveImageDest } from "./images.js";
import type { RasterImage, Renderer } from "./interface.js";
import { newCanvas } from "./new-canvas.js";
import { maskModeParts, PaintStateRenderer } from "./paint-state.js";
import { paintOrderSequence, resolveStrokeDash } from "./stroke.js";
import type {
  Color,
  CornerRadii,
  GradientData,
  PathCommand,
  ResolvedClip,
} from "./types.js";
import { LUMA_COEFFICIENTS } from "./types.js";

// HTMLImageElement, or ImageBitmap in a worker.
type CanvasImage = HTMLImageElement | ImageBitmap;

// A cached composite raster: buffer (pixel (0,0) = region origin), capture signature, region.
interface RasterEntry {
  ctx: CanvasRenderingContext2D;
  signature: string;
  region: DeviceRect;
  // Last frame it was blitted or stored; this frame's entries are never evicted.
  frame: number;
}

function entryArea(e: RasterEntry): number {
  return e.ctx.canvas.width * e.ctx.canvas.height;
}

// Intrinsic size: HTMLImageElement exposes naturalWidth/Height, ImageBitmap width/height.
function imgWidth(img: CanvasImage): number {
  return "naturalWidth" in img ? img.naturalWidth : img.width;
}
function imgHeight(img: CanvasImage): number {
  return "naturalHeight" in img ? img.naturalHeight : img.height;
}

/** What the walk has asked for, against what the native context holds. */
interface TargetState {
  // Canvas order (a, b, c, d, e, f), then globalAlpha.
  want: number[];
  have: number[];
  // 7 numbers per open save().
  stack: number[];
  // Per open save(): `have` at its native save, null while it hasn't needed one.
  native: (number[] | null)[];
}

const newTargetState = (): TargetState => ({
  want: [1, 0, 0, 1, 0, 0, 1],
  have: [1, 0, 0, 1, 0, 0, 1],
  stack: [],
  native: [],
});

/** Canvas 2D backend of the Renderer interface. */
export class Canvas2DRenderer extends PaintStateRenderer implements Renderer {
  // The visible canvas: device-size authority (`this.ctx` may be a composite buffer).
  private main: CanvasRenderingContext2D;
  private ctx: CanvasRenderingContext2D;
  // Device coords of `this.ctx`'s pixel (0,0): region origin for a composite buffer, folded in by setTransform.
  private originX = 0;
  private originY = 0;
  // Transform, alpha and save() reach the context only when a draw or clip needs them.
  private state = newTargetState();
  private sampler: Canvas2DRenderer | null = null;
  private images = new Map<string, ImageEntry<CanvasImage>>();
  private pendingImages = new PendingImages();
  private imageDest = newImageDest();
  private offscreen: (CanvasRenderingContext2D | null)[] = [];
  // Composite nesting depth (mask + filter share it); each level claims its own buffer band.
  private maskDepth = 0;
  // Composite raster cache; Map insertion order is the LRU order, bounded by allocated area.
  private rasters = new Map<string, RasterEntry>();
  private rasterArea = 0;
  // Admission gate: a key earns a buffer only once its signature repeats.
  private rasterAdmit = new Map<string, string>();
  // A draw during capture lacked final pixels (image/webfont pending): blit but don't store.
  private rasterIncomplete = false;
  private capturing = false;
  private rasterFrame = 0;
  // Grid-sized blend scratches keyed by size and slot; see blendInScratch.
  private blendScratch = new Map<number, CanvasRenderingContext2D | null>();
  // Area of rasters blitted or stored this frame.
  private rasterFrameArea = 0;
  // Set until endFrame; still set at beginFrame means the last frame threw mid-draw.
  private frameOpen = false;

  constructor(canvas: HTMLCanvasElement) {
    super();
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Failed to get 2D rendering context");
    }
    this.ctx = ctx;
    this.main = ctx;
  }

  beginFrame(): void {
    if (this.frameOpen) {
      // Assigning a dimension resets the context's leaked saves, clips and blends.
      const { width, height } = this.main.canvas;
      this.main.canvas.width = width;
      this.resize(width, height);
    }
    this.frameOpen = true;
    this.rasterFrame++;
    this.rasterFrameArea = 0;
    // Reset to device space BEFORE clearRect, or the letterbox band keeps stale pixels.
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.main.clearRect(0, 0, this.main.canvas.width, this.main.canvas.height);
    this.ctx.globalAlpha = 1;
    this.state = newTargetState();
  }

  /** Bring the context's transform and alpha up to date before anything is drawn or clipped. */
  private flush(): void {
    const { want: w, have: h } = this.state;
    if (
      w[0] !== h[0] ||
      w[1] !== h[1] ||
      w[2] !== h[2] ||
      w[3] !== h[3] ||
      w[4] !== h[4] ||
      w[5] !== h[5]
    ) {
      this.ctx.setTransform(w[0], w[1], w[2], w[3], w[4], w[5]);
      for (let i = 0; i < 6; i++) h[i] = w[i];
    }
    if (w[6] !== h[6]) this.ctx.globalAlpha = h[6] = w[6];
  }

  endFrame(): void {
    this.flush();
    this.frameOpen = false;
  }

  // The context ignores an unknown color name; without this it would keep the last node's paint.
  setFill(color: Color | null): void {
    super.setFill(color);
    if (isBareWord(this.fillColor)) this.ctx.fillStyle = "#000000";
  }

  setStroke(color: Color | null, width: number): void {
    super.setStroke(color, width);
    if (isBareWord(this.strokeColor)) this.ctx.strokeStyle = "#000000";
  }

  // The CSS keyword is the globalCompositeOperation, except `normal` -> `source-over`.
  // NOTE: a single-paint node's blend outside CHEAP_BLENDS still hits Firefox's slow path; routing it through blendInScratch needs a per-shape composite.
  setBlendMode(mode: BlendMode): void {
    super.setBlendMode(mode);
    this.ctx.globalCompositeOperation = blendToGCO(mode);
  }

  drawRect(
    x: number,
    y: number,
    w: number,
    h: number,
    rx = 0,
    ry = 0,
    corners?: CornerRadii,
  ): void {
    this.flush();
    this.ctx.beginPath();
    if (corners) {
      // roundRect takes the per-corner array natively (tl, tr, br, bl).
      this.ctx.roundRect(x, y, w, h, [...corners]);
    } else if (rx > 0 || ry > 0) {
      this.ctx.roundRect(x, y, w, h, [{ x: rx, y: ry }]);
    } else {
      this.ctx.rect(x, y, w, h);
    }
    this.applyFillAndStroke({ x, y, width: w, height: h });
  }

  drawCircle(cx: number, cy: number, r: number): void {
    this.flush();
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, r, 0, Math.PI * 2);
    this.applyFillAndStroke(ellipseBox(cx, cy, r, r));
  }

  drawEllipse(cx: number, cy: number, rx: number, ry: number): void {
    this.flush();
    this.ctx.beginPath();
    this.ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    this.applyFillAndStroke(ellipseBox(cx, cy, rx, ry));
  }

  drawPath(commands: PathCommand[]): void {
    this.flush();
    this.ctx.beginPath();
    applyCommandsToPath(this.ctx, commands);
    this.applyFillAndStroke(computePathBounds(commands));
  }

  drawText(
    text: string,
    x: number,
    y: number,
    fontSize: number,
    fontFamily: string,
    fontWeight: string,
    anchor: TextAnchor,
    letterSpacing = 0,
    fontStyle: FontStyle = "normal",
  ): void {
    // A later-loading webfont re-shapes text with no state change, so don't store this capture.
    if (this.capturing && typeof document !== "undefined") {
      if (document.fonts && document.fonts.status !== "loaded")
        this.rasterIncomplete = true;
    }
    this.flush();
    // The context ignores a font it can't parse and would keep the last text's.
    this.ctx.font = "10px sans-serif";
    this.ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${cssFontFamily(fontFamily)}`;
    this.ctx.textAlign =
      anchor === "middle" ? "center" : anchor === "end" ? "right" : "left";
    this.ctx.textBaseline = "alphabetic";
    // ctx.letterSpacing is sticky: set every draw so 0 clears a prior value.
    if ("letterSpacing" in this.ctx)
      this.ctx.letterSpacing = `${letterSpacing}px`;

    // Bounding box (for gradients) matches scene/transform.getShapeBounds.
    const width = this.ctx.measureText(text).width;
    const bounds: PaintBox = {
      x: anchorX(x, width, anchor),
      y: y - fontSize,
      width,
      height: fontSize,
    };

    for (const which of paintOrderSequence(this.paintOrder)) {
      if (which === "fill") {
        const fill = this.fillGradient
          ? this.realizeGradient(this.fillGradient, bounds)
          : this.fillColor;
        if (!fill) continue;
        this.ctx.fillStyle = fill;
        this.ctx.fillText(text, x, y);
        continue;
      }
      const stroke = this.strokeGradient
        ? this.realizeGradient(this.strokeGradient, bounds)
        : this.strokeColor;
      // The context ignores a zero width and would keep the last node's.
      if (!stroke || !(this.strokeWidth > 0)) continue;
      this.ctx.lineJoin = this.lineJoin;
      this.ctx.miterLimit = this.miterLimit;
      this.ctx.strokeStyle = stroke;
      this.ctx.lineWidth = this.strokeWidth;
      this.ctx.strokeText(text, x, y);
    }
  }

  drawImage(
    src: string,
    x: number,
    y: number,
    w: number,
    h: number,
    sx?: number,
    sy?: number,
    sw?: number,
    sh?: number,
  ): void {
    if (!src) return;
    let entry = this.images.get(src);
    if (!entry) {
      const loaded = this.loadImage(src);
      if (!loaded) return; // fully headless (no Image, no fetch/createImageBitmap): node is inert
      entry = loaded;
    }
    if (!entry.loaded || !entry.img) {
      // Repaints once decoded; a raster captured now must not be stored.
      if (this.capturing && !entry.errored) this.rasterIncomplete = true;
      return;
    }
    this.flush();
    const img = entry.img;
    const d = resolveImageDest(
      this.imageDest,
      w,
      h,
      imgWidth(img),
      imgHeight(img),
      sx,
      sy,
      sw,
      sh,
    );
    // Source-cropped (object-view-box): 9-arg sample.
    if (d.cropped)
      this.ctx.drawImage(img, d.sx, d.sy, d.sw, d.sh, x, y, d.dw, d.dh);
    else this.ctx.drawImage(img, x, y, d.dw, d.dh);
  }

  drawParticles(
    field: ParticleField,
    env: ParticleEnv,
    additive: boolean,
  ): void {
    this.flush();
    const { canvas } = this.ctx;
    const img = grainImage(
      field,
      env,
      this.ctx.getTransform(),
      canvas.width,
      canvas.height,
      { gradient: this.fillGradient, color: this.fillColor },
      additive,
    );
    if (!img) return;
    // Identity blit: grains are already in device px; alpha, blend and clip still apply.
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.drawImage(img, 0, 0);
    this.ctx.restore();
  }

  rasterize(
    width: number,
    height: number,
    scale: number,
    draw: (r: Renderer) => void,
  ): RasterImage | null {
    if (!this.sampler) {
      const canvas = newCanvas(1, 1);
      if (!canvas) return null;
      this.sampler = new Canvas2DRenderer(canvas);
    }
    const r = this.sampler;
    r.resize(
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    );
    r.beginFrame();
    r.setTransform([scale, 0, 0, 0, scale, 0, 0, 0, 1]);
    draw(r);
    r.endFrame();
    if (r.hasPendingImages()) return null;
    // Dropped if the read throws: a canvas holding another site's picture stays unreadable.
    this.sampler = null;
    const { canvas } = r.ctx;
    const pixels = r.ctx.getImageData(0, 0, canvas.width, canvas.height);
    // Free the canvas but keep the decoded images for the next source.
    r.resize(1, 1);
    this.sampler = r;
    return pixels;
  }

  // Start a decode once per src: HTMLImageElement, or fetch -> createImageBitmap in a worker; null if neither exists.
  private loadImage(src: string): ImageEntry<CanvasImage> | null {
    const hasImage = typeof Image !== "undefined";
    if (
      !hasImage &&
      (typeof createImageBitmap === "undefined" || typeof fetch === "undefined")
    )
      return null;
    const entry: ImageEntry<CanvasImage> = {
      img: null,
      loaded: false,
      errored: false,
    };
    this.images.set(src, entry);
    const fail = () => {
      entry.errored = true;
      console.warn(
        `Canvas2DRenderer: failed to load image ${src.slice(0, 64)}`,
      );
    };
    if (hasImage) {
      const img = new Image();
      entry.img = img;
      this.pendingImages.track(
        new Promise<void>((resolve) => {
          img.onload = () => {
            entry.loaded = true;
            resolve();
          };
          img.onerror = () => {
            fail();
            resolve();
          };
        }),
      );
      img.src = src;
    } else {
      this.pendingImages.track(
        fetch(src)
          .then((r) => r.blob())
          .then((b) => createImageBitmap(b))
          .then((bmp) => {
            entry.img = bmp;
            entry.loaded = true;
          })
          .catch(fail),
      );
    }
    return entry;
  }

  async whenImagesSettled(): Promise<void> {
    await this.pendingImages.settled();
    await this.sampler?.whenImagesSettled();
  }

  hasPendingImages(): boolean {
    return this.pendingImages.size > 0 || !!this.sampler?.hasPendingImages();
  }

  compositeMask(
    mode: MaskMode,
    drawContent: () => void,
    drawMask: () => void,
    region?: DeviceRect,
  ): void {
    const r = region ?? this.fullRegion();
    if (r.width <= 0 || r.height <= 0) return;
    const base = this.maskDepth * 2;
    const a = this.ensureOffscreen(base, r.width, r.height);
    const b = this.ensureOffscreen(base + 1, r.width, r.height);
    if (!a || !b) {
      drawContent();
      return;
    } // headless / no offscreen: content only

    // Content -> A, mask -> B at the same origin; a nested matte re-enters at a deeper band.
    this.maskDepth++;
    try {
      this.drawInto(a, r, drawContent);
      this.drawInto(b, r, drawMask);
    } finally {
      this.maskDepth--;
    }

    // Luminance -> alpha in place, so one destination-in/out handles every mode.
    const { luminance, invert } = maskModeParts(mode);
    if (luminance) luminanceToAlpha(b, r.width, r.height);

    // destination-in keeps content under opaque mask, destination-out (invert) under transparent;
    // the clip keeps the erase off the grow-only buffer's slack.
    a.save();
    a.setTransform(1, 0, 0, 1, 0, 0);
    clipToRegion(a, 0, 0, r.width, r.height);
    a.globalCompositeOperation = invert ? "destination-out" : "destination-in";
    a.drawImage(b.canvas, 0, 0, r.width, r.height, 0, 0, r.width, r.height);
    a.restore();

    this.blitRaster(a, r);
  }

  // ctx.filter is missing on old Safari (<18).
  supportsFilter(): boolean {
    return typeof this.ctx.filter === "string";
  }

  // Blit happens in device space, so `filter` must arrive pre-scaled by world scale (ctx.filter CTM handling diverges).
  compositeFilter(
    filter: string,
    drawContent: () => void,
    region?: DeviceRect,
  ): void {
    const r = region ?? this.fullRegion();
    if (r.width <= 0 || r.height <= 0) return;
    const buf = this.ensureOffscreen(this.maskDepth * 2, r.width, r.height);
    if (!buf) {
      // Headless: draw unfiltered, bracketed so the closure's setTransform can't leak.
      this.save();
      drawContent();
      this.restore();
      return;
    }

    // A nested composite claims a deeper band, so it can't clear this buffer.
    this.maskDepth++;
    try {
      this.drawInto(buf, r, drawContent);
    } finally {
      this.maskDepth--;
    }
    // Region includes filter bleed.
    this.blitRaster(buf, r, filter);
  }

  // Content -> band buffer at full alpha, then one blit carrying the group's alpha and blend.
  compositeGroup(
    opacity: number,
    blend: BlendMode,
    drawContent: () => void,
    region?: DeviceRect,
  ): boolean {
    const r = region ?? this.fullRegion();
    if (r.width <= 0 || r.height <= 0) return true;
    const buf = this.ensureOffscreen(this.maskDepth * 2, r.width, r.height);
    if (!buf) return false;
    this.maskDepth++;
    try {
      this.drawInto(buf, r, drawContent);
    } finally {
      this.maskDepth--;
    }
    this.blitRaster(buf, r, undefined, opacity, blendToGCO(blend));
    return true;
  }

  /** Composite into a dedicated raster and blit; reuse it while signature and region match. */
  cacheComposite(
    key: string,
    signature: string,
    region: DeviceRect,
    draw: () => void,
    opacity = 1,
    blend?: BlendMode,
  ): boolean {
    if (region.width <= 0 || region.height <= 0) return true;
    const gco = blend === undefined ? "source-over" : blendToGCO(blend);
    // Retained rasters feeding a slow blend degraded later Firefox canvases in the same page; never cache those.
    if (blend !== undefined && !CHEAP_BLENDS.has(gco))
      return this.drawThrough(draw, region, opacity, blend);
    const hit = this.rasters.get(key);
    if (hit && hit.signature === signature) {
      // Re-insert to move it to the young end of the LRU.
      this.rasters.delete(key);
      this.rasters.set(key, hit);
      this.touch(hit);
      this.blitRaster(hit.ctx, region, undefined, opacity, gco);
      return true;
    }
    // First sighting of this signature: draw through without a buffer.
    if (this.rasterAdmit.get(key) !== signature) {
      this.rasterAdmit.set(key, signature);
      return this.drawThrough(draw, region, opacity, blend);
    }

    const w = gridUp(region.width);
    const h = gridUp(region.height);
    // Rasters already blitted this frame can't be evicted; past budget, draw through rather than thrash.
    if (this.rasterFrameArea + w * h > this.rasterBudget())
      return this.drawThrough(draw, region, opacity, blend);
    // Drop the superseded entry before capturing: the capture may reuse its canvas.
    let buf: CanvasRenderingContext2D | null = null;
    if (hit) {
      this.rasters.delete(key);
      this.rasterArea -= entryArea(hit);
      if (hit.ctx.canvas.width >= w && hit.ctx.canvas.height >= h)
        buf = hit.ctx;
    }
    buf ??= this.newRaster(w, h);
    if (!buf) return this.drawThrough(draw, region, opacity, blend);

    const outerIncomplete = this.rasterIncomplete;
    const outerCapturing = this.capturing;
    this.rasterIncomplete = false;
    this.capturing = true;
    try {
      // A dedicated buffer, not the banded pool, so no depth bump.
      this.drawInto(buf, region, draw);
    } finally {
      this.capturing = outerCapturing;
    }

    this.blitRaster(buf, region, undefined, opacity, gco);
    const incomplete = this.rasterIncomplete;
    // An enclosing capture inherits incompleteness.
    this.rasterIncomplete = outerIncomplete || incomplete;
    if (incomplete) return true;
    const entry: RasterEntry = { ctx: buf, signature, region, frame: -1 };
    this.touch(entry);
    this.store(key, entry);
    return true;
  }

  /** Uncached path: a group's own isolated composite, otherwise `draw` straight through. */
  private drawThrough(
    draw: () => void,
    region: DeviceRect,
    opacity: number,
    blend: BlendMode | undefined,
  ): boolean {
    if (blend !== undefined)
      return this.compositeGroup(opacity, blend, draw, region);
    draw();
    return true;
  }

  /** Count an entry toward this frame's pinned area once. */
  private touch(e: RasterEntry): void {
    if (e.frame === this.rasterFrame) return;
    e.frame = this.rasterFrame;
    this.rasterFrameArea += entryArea(e);
  }

  /** Raster pool budget: 4x the main buffer's pixels. */
  private rasterBudget(): number {
    return 4 * Math.max(1, this.main.canvas.width * this.main.canvas.height);
  }

  /** Dedicated raster allocation, never the depth-banded scratch pool. */
  private newRaster(w: number, h: number): CanvasRenderingContext2D | null {
    return createOffscreen(w, h);
  }

  /** Insert and LRU-evict to the raster budget. */
  private store(key: string, entry: RasterEntry): void {
    this.rasters.delete(key);
    this.rasters.set(key, entry);
    this.rasterArea += entryArea(entry);
    const budget = this.rasterBudget();
    for (const [k, e] of this.rasters) {
      if (this.rasterArea <= budget || k === key) break;
      this.rasters.delete(k);
      this.rasterArea -= entryArea(e);
    }
  }

  /** Blit a buffer's region-sized corner (never its stale slack) at identity onto the current target. */
  private blitRaster(
    src: CanvasRenderingContext2D,
    r: DeviceRect,
    filter?: string,
    alpha = 1,
    gco: GlobalCompositeOperation = "source-over",
  ): void {
    const dst = this.ctx;
    if (!CHEAP_BLENDS.has(gco) && this.blendInScratch(src, r, alpha, gco))
      return;
    dst.save();
    dst.setTransform(1, 0, 0, 1, 0, 0);
    dst.globalAlpha = alpha;
    dst.globalCompositeOperation = gco;
    if (filter !== undefined) dst.filter = filter;
    dst.drawImage(
      src.canvas,
      0,
      0,
      r.width,
      r.height,
      r.x - this.originX,
      r.y - this.originY,
      r.width,
      r.height,
    );
    dst.restore();
  }

  /** Blend `src` over a copy of the target's backdrop in a scratch, then write the region back (exact 1:1 copies). */
  // Firefox's software fallback for other blends reads back the whole source canvas and leaves the target slow for later frames.
  private blendInScratch(
    src: CanvasRenderingContext2D,
    r: DeviceRect,
    alpha: number,
    gco: GlobalCompositeOperation,
  ): boolean {
    const w = gridUp(r.width);
    const h = gridUp(r.height);
    const backdrop = this.scratch(w, h, 0);
    const top = this.scratch(w, h, 1);
    if (!backdrop || !top) return false;
    const dst = this.ctx;
    const dx = r.x - this.originX;
    const dy = r.y - this.originY;
    const rw = r.width;
    const rh = r.height;
    // Region-sized source, so the slow path never touches a big band buffer.
    top.clearRect(0, 0, rw, rh);
    top.drawImage(src.canvas, 0, 0, rw, rh, 0, 0, rw, rh);
    backdrop.clearRect(0, 0, rw, rh);
    backdrop.drawImage(dst.canvas, dx, dy, rw, rh, 0, 0, rw, rh);
    backdrop.globalAlpha = alpha;
    backdrop.globalCompositeOperation = gco;
    backdrop.drawImage(top.canvas, 0, 0, rw, rh, 0, 0, rw, rh);
    backdrop.globalAlpha = 1;
    backdrop.globalCompositeOperation = "source-over";
    dst.save();
    dst.setTransform(1, 0, 0, 1, 0, 0);
    dst.globalAlpha = 1;
    dst.globalCompositeOperation = "source-over";
    dst.clearRect(dx, dy, rw, rh);
    dst.drawImage(backdrop.canvas, 0, 0, rw, rh, dx, dy, rw, rh);
    dst.restore();
    return true;
  }

  /** Grid-sized scratch for a single blit, pooled by size and slot. */
  private scratch(
    w: number,
    h: number,
    slot: number,
  ): CanvasRenderingContext2D | null {
    const key = (w * 65536 + h) * 2 + slot;
    let t = this.blendScratch.get(key);
    if (t === undefined) {
      if (this.blendScratch.size >= 16) this.blendScratch.clear();
      t = createOffscreen(w, h);
      this.blendScratch.set(key, t);
    }
    return t;
  }

  /** The whole backing buffer, used when a caller supplies no region. */
  private fullRegion(): DeviceRect {
    return {
      x: 0,
      y: 0,
      width: this.main.canvas.width,
      height: this.main.canvas.height,
    };
  }

  /** Run `draw` targeting `buf` (pixel (0,0) = r's origin) cleared and clipped to `r`, then restore the target. */
  private drawInto(
    buf: CanvasRenderingContext2D,
    r: DeviceRect,
    draw: () => void,
  ): void {
    buf.save();
    buf.setTransform(1, 0, 0, 1, 0, 0);
    buf.globalAlpha = 1;
    buf.clearRect(0, 0, r.width, r.height);
    clipToRegion(buf, 0, 0, r.width, r.height);
    const main = this.ctx;
    const mainX = this.originX;
    const mainY = this.originY;
    const mainState = this.state;
    this.state = newTargetState();
    this.ctx = buf;
    this.originX = r.x;
    this.originY = r.y;
    try {
      draw();
    } finally {
      buf.restore();
      this.ctx = main;
      this.originX = mainX;
      this.originY = mainY;
      this.state = mainState;
    }
  }

  // Region-sized (filtered blit cost tracks the source surface), 64px-grid, grow-only; resize() drops the pool.
  private ensureOffscreen(
    index: number,
    w: number,
    h: number,
  ): CanvasRenderingContext2D | null {
    let ctx = this.offscreen[index];
    if (ctx === undefined) {
      ctx = createOffscreen(gridUp(w), gridUp(h));
      this.offscreen[index] = ctx;
      return ctx;
    }
    if (ctx && (ctx.canvas.width < w || ctx.canvas.height < h)) {
      // Assigning a dimension wipes the canvas; composites clear their region first anyway.
      ctx.canvas.width = Math.max(ctx.canvas.width, gridUp(w));
      ctx.canvas.height = Math.max(ctx.canvas.height, gridUp(h));
    }
    return ctx;
  }

  clip(clip: ResolvedClip): void {
    const path = new Path2D();
    switch (clip.type) {
      case "rect":
        path.rect(clip.x, clip.y, clip.width, clip.height);
        break;
      case "circle":
        path.arc(clip.cx, clip.cy, clip.r, 0, Math.PI * 2);
        break;
      case "path":
        applyCommandsToPath(path, clip.commands);
        break;
    }
    const { native, have } = this.state;
    const top = native.length - 1;
    if (top >= 0 && native[top] === null) {
      native[top] = have.slice();
      this.ctx.save();
    }
    this.flush();
    this.ctx.clip(path, this.fillRule);
  }

  // Opacity drives the native globalAlpha rather than a tracked field; like the native one, it ignores bad values.
  setOpacity(opacity: number): void {
    if (opacity >= 0 && opacity <= 1) this.state.want[6] = opacity;
  }

  save(): void {
    const { stack, native, want: w } = this.state;
    stack.push(w[0], w[1], w[2], w[3], w[4], w[5], w[6]);
    native.push(null);
  }

  restore(): void {
    const { stack, native, want: w } = this.state;
    if (native.length === 0) return;
    const have = native.pop()!;
    if (have) {
      this.ctx.restore();
      this.state.have = have;
    }
    for (let i = 6; i >= 0; i--) w[i] = stack.pop()!;
  }

  // Matrix3x3 [a, b, tx, c, d, ty, ...] -> canvas (a, c, b, d, tx, ty); non-finite values are ignored, as natively.
  transform(m: Matrix3x3): void {
    if (!isFiniteAffine(m)) return;
    const w = this.state.want;
    const [a, b, c, d] = w;
    w[0] = a * m[0] + c * m[3];
    w[1] = b * m[0] + d * m[3];
    w[2] = a * m[1] + c * m[4];
    w[3] = b * m[1] + d * m[4];
    w[4] += a * m[2] + c * m[5];
    w[5] += b * m[2] + d * m[5];
  }

  setTransform(m: Matrix3x3): void {
    if (!isFiniteAffine(m)) return;
    const w = this.state.want;
    w[0] = m[0];
    w[1] = m[3];
    w[2] = m[1];
    w[3] = m[4];
    // The target's origin is subtracted so device-space matrices address region buffers.
    w[4] = m[2] - this.originX;
    w[5] = m[5] - this.originY;
  }

  // Device size is the main canvas's, never a composite buffer's.
  getWidth(): number {
    return this.main.canvas.width;
  }

  getHeight(): number {
    return this.main.canvas.height;
  }

  resize(width: number, height: number): void {
    const c = this.main.canvas;
    if (c.width !== width) c.width = width;
    if (c.height !== height) c.height = height;
    // Drop the buffer pool and cached rasters: both belong to the old device space.
    this.offscreen.length = 0;
    this.blendScratch.clear();
    this.rasters.clear();
    this.rasterAdmit.clear();
    this.rasterArea = 0;
    this.rasterFrameArea = 0;
  }

  private applyFillAndStroke(bounds: PaintBox): void {
    for (const which of paintOrderSequence(this.paintOrder)) {
      if (which === "fill") this.fillPath(bounds);
      else this.strokePath(bounds);
    }
  }

  private fillPath(bounds: PaintBox): void {
    // Fill is never trimmed (like Lottie); gradient wins over solid.
    if (this.fillGradient) {
      this.ctx.fillStyle = this.realizeGradient(this.fillGradient, bounds);
      this.ctx.fill(this.fillRule);
    } else if (this.fillColor) {
      this.ctx.fillStyle = this.fillColor;
      this.ctx.fill(this.fillRule);
    }
  }

  private strokePath(bounds: PaintBox): void {
    const stroke = this.strokeGradient
      ? this.realizeGradient(this.strokeGradient, bounds)
      : this.strokeColor;
    // The context ignores a zero width and would keep the last node's.
    if (!stroke || !(this.strokeWidth > 0)) return;

    // Trim/dash composition; an empty trim window strokes nothing. Set per stroke so it can't leak.
    const dash = resolveStrokeDash(this.trim, this.dashArray, this.dashOffset);
    if (!dash.stroke) return;
    this.ctx.setLineDash(dash.dashArray);
    this.ctx.lineDashOffset = dash.dashOffset;

    this.ctx.lineCap = this.lineCap;
    this.ctx.lineJoin = this.lineJoin;
    this.ctx.miterLimit = this.miterLimit;
    this.ctx.strokeStyle = stroke;
    this.ctx.lineWidth = this.strokeWidth;
    this.ctx.stroke();
    this.ctx.setLineDash([]);
  }

  /** Gradient descriptor -> CanvasGradient via the shared resolver. */
  private realizeGradient(g: GradientData, b: PaintBox): CanvasGradient {
    const r = resolveGradient(g, b);
    const grad =
      r.type === "linear"
        ? this.ctx.createLinearGradient(r.x1, r.y1, r.x2, r.y2)
        : r.type === "conic"
          ? this.ctx.createConicGradient(r.startAngle, r.cx, r.cy)
          : this.ctx.createRadialGradient(r.fx, r.fy, 0, r.cx, r.cy, r.r);
    for (const stop of r.stops) grad.addColorStop(stop.offset, stop.color);
    return grad;
  }
}

// Blends Firefox's accelerated canvas composites without a software fallback.
const CHEAP_BLENDS = new Set<GlobalCompositeOperation>([
  "source-over",
  "multiply",
  "screen",
  "lighter",
]);

/** Neither `#hex` nor a color function; the builder turns every known name into one of those. */
function isBareWord(color: string | null): boolean {
  return color !== null && color[0] !== "#" && !color.endsWith(")");
}

function isFiniteAffine(m: Matrix3x3): boolean {
  return Number.isFinite(m[0] + m[1] + m[2] + m[3] + m[4] + m[5]);
}

/** CSS blend keyword -> globalCompositeOperation (`normal` = source-over, `plus-lighter` = lighter). */
function blendToGCO(mode: BlendMode): GlobalCompositeOperation {
  if (mode === "normal") return "source-over";
  if (mode === "plus-lighter") return "lighter";
  return mode as GlobalCompositeOperation;
}

/** Clip to a rect in the target's own pixels (transform already reset). */
function clipToRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
}

/** Round up to a 64px grid, never below the request. */
function gridUp(n: number): number {
  return Math.max(1, Math.ceil(n / 64) * 64);
}

/** A blank offscreen 2D context sized w×h, or null when no canvas API exists. */
function createOffscreen(
  w: number,
  h: number,
): CanvasRenderingContext2D | null {
  try {
    return newCanvas(w, h)?.getContext("2d") ?? null;
  } catch {
    /* fall through */
  }
  return null;
}

/** Rewrite alpha to luminance × alpha. NOTE: CPU pass; a ctx.filter grayscale path would avoid the readback. */
function luminanceToAlpha(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  if (width <= 0 || height <= 0) return;
  let data: ImageData;
  try {
    // The mask region sits at the buffer's corner, so the readback does too.
    data = ctx.getImageData(0, 0, width, height);
  } catch {
    return; // tainted canvas — leave as-is (treated as an alpha mask)
  }
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const lum =
      LUMA_COEFFICIENTS.r * px[i] +
      LUMA_COEFFICIENTS.g * px[i + 1] +
      LUMA_COEFFICIENTS.b * px[i + 2];
    px[i + 3] = (px[i + 3] * lum) / 255;
  }
  ctx.putImageData(data, 0, 0);
}
