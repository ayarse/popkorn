import type { ParticleField } from "../scene/particles.js";
import type { GrainMatrix } from "./grains.js";
import { newCanvas } from "./new-canvas.js";
import type { RGBAColor } from "./types.js";

/** Splats grains into a float buffer on the CPU, then hands back one canvas to blit. */
export class GrainRaster {
  private ctx: CanvasRenderingContext2D | null = null;
  private image: ImageData | null = null;
  // Premultiplied RGBA light per pixel.
  private acc = new Float32Array(0);

  /** `paint`: a flat color, a ramp read at `fill-position`, or null for the source's own colors. */
  draw(
    field: ParticleField,
    m: GrainMatrix,
    w: number,
    h: number,
    paint: RGBAColor | Float32Array | null,
    additive: boolean,
  ): HTMLCanvasElement | null {
    if (w < 1 || h < 1 || field.count === 0) return null;
    const flat = paint && !(paint instanceof Float32Array) ? paint : null;
    const ramp = paint instanceof Float32Array ? paint : null;
    const rgb = paint ? null : (field.source?.rgb ?? null);
    if (!flat && !ramp && !rgb) return null;
    if (!this.fit(w, h)) return null;
    const acc = this.acc;
    const { x, y, size } = field.out;
    const alpha = field.out["grain-opacity"];
    const at = field.out["fill-position"];
    const { a: ma, b: mb, c: mc, d: md, e: me, f: mf } = m;
    const scale = Math.sqrt(Math.abs(ma * md - mb * mc));
    const gain = flat ? flat.a : 1;
    let r = flat ? flat.r / 255 : 0;
    let g = flat ? flat.g / 255 : 0;
    let b = flat ? flat.b / 255 : 0;
    const n = field.count;

    for (let i = 0; i < n; i++) {
      let a = alpha[i];
      const d = size[i] * scale;
      if (!(a > 0) || !(d > 0)) continue;
      const px = ma * x[i] + mc * y[i] + me;
      const py = mb * x[i] + md * y[i] + mf;
      const rad = d < 1 ? 0.5 : d / 2;
      if (!(px > -rad && py > -rad && px < w + rad && py < h + rad)) continue;
      a = (a > 1 ? 1 : a) * gain;
      // Under a pixel wide, a grain keeps its size and loses light instead.
      if (d < 1) a *= d * d;
      if (ramp) {
        const v = at[i];
        const c = v > 0 ? (v < 1 ? (v * 255 + 0.5) | 0 : 255) * 4 : 0;
        r = ramp[c];
        g = ramp[c + 1];
        b = ramp[c + 2];
        a *= ramp[c + 3];
      } else if (rgb) {
        r = rgb[i * 3] / 255;
        g = rgb[i * 3 + 1] / 255;
        b = rgb[i * 3 + 2] / 255;
      }
      const l = px - rad;
      const t = py - rad;
      const x0 = l > 0 ? l | 0 : 0;
      const y0 = t > 0 ? t | 0 : 0;
      const x1 = Math.min(w, Math.ceil(px + rad));
      const y1 = Math.min(h, Math.ceil(py + rad));
      // Small grains cover pixels as a square, which reads the same and needs no square root.
      const round = d > 4;
      for (let yy = y0; yy < y1; yy++) {
        const top = yy > t ? yy : t;
        const bot = yy + 1 < py + rad ? yy + 1 : py + rad;
        const row = a * (bot - top);
        for (let xx = x0, q = (yy * w + x0) * 4; xx < x1; xx++, q += 4) {
          let k: number;
          if (round) {
            const dx = xx + 0.5 - px;
            const dy = yy + 0.5 - py;
            const cover = rad + 0.5 - Math.sqrt(dx * dx + dy * dy);
            if (cover <= 0) continue;
            k = cover < 1 ? a * cover : a;
          } else {
            const lo = xx > l ? xx : l;
            const hi = xx + 1 < px + rad ? xx + 1 : px + rad;
            k = row * (hi - lo);
          }
          const keep = additive ? 1 : 1 - k;
          acc[q] = acc[q] * keep + r * k;
          acc[q + 1] = acc[q + 1] * keep + g * k;
          acc[q + 2] = acc[q + 2] * keep + b * k;
          acc[q + 3] = acc[q + 3] * keep + k;
        }
      }
    }
    return this.finish(w * h);
  }

  private fit(w: number, h: number): boolean {
    this.ctx ??= newCanvas(w, h)?.getContext("2d") ?? null;
    if (!this.ctx) return false;
    const { canvas } = this.ctx;
    if (!this.image || canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      this.image = this.ctx.createImageData(w, h);
    }
    if (this.acc.length !== w * h * 4) this.acc = new Float32Array(w * h * 4);
    else this.acc.fill(0);
    return true;
  }

  private finish(n: number): HTMLCanvasElement {
    const image = this.image!;
    const px = new Uint32Array(image.data.buffer);
    const acc = this.acc;
    for (let i = 0, q = 0; i < n; i++, q += 4) {
      const a = acc[q + 3];
      if (a === 0) {
        px[i] = 0;
        continue;
      }
      const top = a > 1 ? 1 : a;
      const k = 255 / top;
      const r = acc[q] * k;
      const g = acc[q + 1] * k;
      const b = acc[q + 2] * k;
      px[i] =
        ((top * 255 + 0.5) << 24) |
        ((b > 255 ? 255 : b) << 16) |
        ((g > 255 ? 255 : g) << 8) |
        (r > 255 ? 255 : r);
    }
    this.ctx!.putImageData(image, 0, 0);
    return this.ctx!.canvas;
  }
}
