import type { ParticleEnv, ParticleField } from "../scene/particles.js";
import { parseColor } from "./color.js";
import { GrainGpu } from "./grain-gpu.js";
import { GrainRaster } from "./grain-raster.js";
import type { GradientData } from "./types.js";

export type GrainMatrix = Pick<DOMMatrix, "a" | "b" | "c" | "d" | "e" | "f">;

/** What a field is drawn with, as the renderer holds it. */
export interface GrainPaint {
  gradient: GradientData | null;
  color: string | null;
}

const RAMP_CACHE_CAP = 64;
const ramps = new Map<string, Float32Array>();

/** 256 colors (RGBA 0..1, straight alpha) along a gradient; `fill-position` 0..1 reads across them. */
export function gradientRamp(g: GradientData): Float32Array {
  const key = JSON.stringify(g.stops);
  let out = ramps.get(key);
  if (out) return out;
  out = new Float32Array(1024);
  const stops = g.stops.map(({ offset, color }) => {
    const c = parseColor(color);
    return { offset, rgba: [c.r / 255, c.g / 255, c.b / 255, c.a] };
  });
  let k = 0;
  for (let i = 0; i < 256 && stops.length; i++) {
    const t = i / 255;
    while (k < stops.length - 1 && stops[k + 1].offset <= t) k++;
    const a = stops[k];
    const b = stops[k + 1] ?? a;
    const span = b.offset - a.offset;
    const f = span > 0 ? Math.min(1, Math.max(0, (t - a.offset) / span)) : 0;
    for (let c = 0; c < 4; c++)
      out[i * 4 + c] = a.rgba[c] + (b.rgba[c] - a.rgba[c]) * f;
  }
  if (ramps.size >= RAMP_CACHE_CAP) ramps.clear();
  ramps.set(key, out);
  return out;
}

// Shared by every player on the page: browsers allow only a few WebGL contexts.
const gpu = new GrainGpu();
const cpu = new GrainRaster();

/** A field's grains as `w`×`h` device pixels, from the GPU or else the CPU; draw it before the next call. */
export function grainImage(
  field: ParticleField,
  env: ParticleEnv,
  m: GrainMatrix,
  w: number,
  h: number,
  { gradient, color }: GrainPaint,
  additive: boolean,
): HTMLCanvasElement | null {
  const paint = gradient
    ? gradientRamp(gradient)
    : color
      ? parseColor(color)
      : null;
  field.updateUniforms(env);
  const args = [field, m, w, h, paint, additive] as const;
  const img = gpu.draw(...args);
  if (img) return img;
  field.update(env);
  return cpu.draw(...args);
}
