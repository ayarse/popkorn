// Declaration Value → paint, gradient, clip, mask, filter and offset data.

import type { FunctionValue, Value } from "@popkorn/parser";
import {
  evalCalcStatic,
  getNumericValue,
  getStringValue,
  isCalcValue,
  isColorValue,
  isFunctionValue,
  isKeywordValue,
  isLengthValue,
  isListValue,
  isNumberValue,
  isStringValue,
} from "@popkorn/parser";
import { tryParseColor } from "../renderer/color.js";
import type { HueMethod } from "../renderer/oklab.js";
import type {
  GradientData,
  GradientInterpolation,
  GradientPoint,
  GradientStop,
  PathCommand,
  RadialSize,
} from "../renderer/types.js";
import { canonicalColor, colorStringFromValue } from "./color.js";
import { parsePath } from "./path-parser.js";
import type { PendingMask } from "./post-build.js";
import type {
  ClipPathData,
  FilterOp,
  MaskComposite,
  MaskMode,
  OffsetRotate,
  SceneNode,
  StateStyles,
} from "./types.js";
import { MASK_COMPOSITES, MASK_MODES } from "./types.js";

// The keyword when `v` is one of `options`, else null.
export function oneOf<T extends string>(
  v: Value,
  options: readonly T[],
): T | null {
  return isKeywordValue(v) && (options as readonly string[]).includes(v.value)
    ? (v.value as T)
    : null;
}

// Split a comma list; a bare value is a single-element list.
export function commaValues(value: Value): Value[] {
  return isListValue(value) && value.separator === "comma"
    ? value.values
    : [value];
}

// Any list's items; a bare value is a single-element list.
export function listValues(value: Value): Value[] {
  return isListValue(value) ? value.values : [value];
}

const isNumeric = (v: Value): boolean => isLengthValue(v) || isNumberValue(v);

const numericArgs = (func: FunctionValue): number[] =>
  func.args.filter(isNumeric).map(getNumericValue);

// The commands of a `path('…')` value, else null.
function pathCommands(v: Value): PathCommand[] | null {
  if (!isFunctionValue(v) || v.name !== "path") return null;
  const arg = v.args[0];
  return arg && isStringValue(arg) ? parsePath(arg.value) : null;
}

// A shadow's lengths in order plus its color, which may sit anywhere (default black: no currentcolor).
function shadowParts(parts: Value[]): { lengths: number[]; color: string } {
  const lengths: number[] = [];
  let color = "#000000";
  for (const p of parts) {
    if (isNumeric(p)) lengths.push(getNumericValue(p));
    else color = colorStringFromValue(p) || color;
  }
  return { lengths, color };
}

// CSS gradient functions accepted as fill/stroke paint (all via parseGradient).
export const GRADIENT_FN = new Set([
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
]);

// fill/stroke → its solid or gradient channel; the other one goes null, or undeclared in a state block (`inState`).
export function applyPaint(
  target: Pick<
    StateStyles,
    "fill" | "stroke" | "fillGradient" | "strokeGradient"
  >,
  prop: "fill" | "stroke",
  value: Value,
  inState: boolean,
): void {
  const paint = parsePaint(value);
  const gradient = prop === "fill" ? "fillGradient" : "strokeGradient";
  const other = inState ? undefined : null;
  if (paint?.type === "gradient") {
    // Invalid gradient falls back to no fill.
    target[gradient] = paint.gradient;
    target[prop] = other;
  } else if (paint) {
    target[prop] = paint.color;
    target[gradient] = other;
  }
}

/** Image source from a `url('…')` function value, or a bare string. */
export function imageSrc(value: Value): string {
  if (isFunctionValue(value) && value.name === "url") {
    return value.args.length > 0 ? getStringValue(value.args[0]) : "";
  }
  return getStringValue(value);
}

// Fill/stroke → gradient or color (either null if invalid/none); null if not paint.
export function parsePaint(
  value: Value,
):
  | { type: "gradient"; gradient: GradientData | null }
  | { type: "color"; color: string | null }
  | null {
  if (isFunctionValue(value) && GRADIENT_FN.has(value.name)) {
    return { type: "gradient", gradient: parseGradient(value) };
  }
  // Named colors normalize to hex at build, so endpoints are hex.
  if (isKeywordValue(value) && value.value === "none") {
    return { type: "color", color: null };
  }
  const color = colorStringFromValue(value);
  if (color !== null) return { type: "color", color };
  return null;
}

const ANGLE_UNITS: readonly string[] = ["deg", "rad", "grad", "turn"];

const RADIAL_SIZES: ReadonlySet<string> = new Set<RadialSize>([
  "closest-side",
  "closest-corner",
  "farthest-side",
  "farthest-corner",
]);

const isColorKeyword = (color: string): boolean =>
  canonicalColor(color) !== null || color.toLowerCase() === "currentcolor";

// CSS <position> from args[i]: lengths, percentages or side keywords; a lone value centres the other axis.
function readPosition(
  args: Value[],
  i: number,
): { point: GradientPoint; next: number } | null {
  const sides: Record<string, number> = {
    left: 0,
    top: 0,
    right: 1,
    bottom: 1,
  };
  const read = (v?: Value) => {
    if (!v) return null;
    if (isKeywordValue(v)) {
      if (v.value === "center") return { v: 0.5, box: true, axis: null };
      const at = sides[v.value];
      if (at === undefined) return null;
      const axis = v.value === "left" || v.value === "right" ? "x" : "y";
      return { v: at, box: true, axis };
    }
    if (isLengthValue(v) && v.unit === "%")
      return { v: v.value / 100, box: true, axis: null };
    if (isLengthValue(v) || isNumberValue(v))
      return { v: getNumericValue(v), box: false, axis: null };
    return null;
  };
  const a = read(args[i]);
  if (!a) return null;
  const b = read(args[i + 1]);
  const centre = { v: 0.5, box: true, axis: null };
  const swap = a.axis === "y" || b?.axis === "x";
  const [x, y] = swap ? [b ?? centre, a] : [a, b ?? centre];
  const point: GradientPoint = { x: x.v, y: y.v };
  if (x.box) point.xBox = true;
  if (y.box) point.yBox = true;
  return { point, next: i + (b ? 2 : 1) };
}

// Flattened gradient args → GradientData; null without color stops.
function parseGradient(func: FunctionValue): GradientData | null {
  // `repeating-<kind>()` tiles the stop run; otherwise the kind carries through.
  const repeating = func.name.startsWith("repeating-");
  const kind = repeating ? func.name.slice("repeating-".length) : func.name;
  const isLinear = kind === "linear-gradient";
  const isConic = kind === "conic-gradient";
  const args = func.args;
  let i = 0;

  const num = (v?: Value): number | null =>
    v && (isLengthValue(v) || isNumberValue(v)) ? getNumericValue(v) : null;

  // `in <space> [<method> hue]`, either side of the direction.
  // NOTE: only oklab/oklch are realized; other spaces degrade to sRGB.
  let interpolate: GradientInterpolation | undefined;
  const keywordAt = (k: number): string | null => {
    const a = args[k];
    return a && isKeywordValue(a) ? a.value : null;
  };
  const eatInterpolation = (): void => {
    if (keywordAt(i) !== "in") return;
    const space = keywordAt(i + 1);
    if (space === null) return;
    // Consume unrealized spaces too, so they aren't misread as colour stops.
    i += 2;
    if (space !== "oklab" && space !== "oklch") {
      if (keywordAt(i + 1) === "hue") i += 2;
      return;
    }
    let hue: HueMethod | undefined;
    const method = keywordAt(i);
    if (space === "oklch" && keywordAt(i + 1) === "hue") {
      if (
        method === "shorter" ||
        method === "longer" ||
        method === "increasing" ||
        method === "decreasing"
      ) {
        hue = method;
        i += 2;
      }
    }
    interpolate = { space, hue };
  };
  eatInterpolation();

  // CSS default linear direction is `to bottom` (180deg).
  let angle = 180;
  if (
    isLinear &&
    i === 0 &&
    args.length > 0 &&
    isLengthValue(args[0]) &&
    ANGLE_UNITS.includes(args[0].unit)
  ) {
    angle = getNumericValue(args[0]);
    i = 1;
  }
  eatInterpolation();

  // `to right`, `to top left`: a side is an angle, a corner depends on the box.
  let corner: { x: -1 | 1; y: -1 | 1 } | undefined;
  if (isLinear && keywordAt(i) === "to") {
    const p = readPosition(args, i + 1);
    if (p && args.slice(i + 1, p.next).every(isKeywordValue)) {
      const x = Math.sign(p.point.x - 0.5);
      const y = Math.sign(p.point.y - 0.5);
      if (x && y) corner = { x: x as -1 | 1, y: y as -1 | 1 };
      else angle = x ? (x > 0 ? 90 : 270) : y > 0 ? 180 : 0;
      i = p.next;
    }
  }

  // Centre, shared by conic and radial.
  let at: GradientPoint | undefined;
  // conic: `from <angle>` (0 = up, clockwise).
  let fromAngle = 0;
  // Lottie geometry: linear `from/to`, radial `circle <r> at … [from <focal>]`.
  let from: GradientPoint | undefined;
  let to: GradientPoint | undefined;
  let radius: number | undefined;
  let size: RadialSize | undefined;
  let focal: GradientPoint | undefined;
  for (;;) {
    const kw = keywordAt(i);
    const x = num(args[i + 1]);
    if (isConic && kw === "from" && x != null) {
      fromAngle = x;
      i += 2;
      continue;
    }
    if (kw === "at" || (!isConic && (kw === "to" || kw === "from"))) {
      const p = readPosition(args, i + 1);
      if (!p) break;
      if (kw === "at") at = p.point;
      else if (kw === "to") to = p.point;
      else if (isLinear) from = p.point;
      else focal = p.point;
      i = p.next;
      continue;
    }
    if (kind !== "radial-gradient") break;
    // NOTE: an ellipse paints as a circle of its longer radius; the backends have no elliptical gradient.
    if (kw === "circle" || kw === "ellipse") i++;
    else if (kw !== null && RADIAL_SIZES.has(kw)) {
      size = kw as RadialSize;
      i++;
    } else if (num(args[i]) != null)
      radius = Math.max(radius ?? 0, num(args[i++])!);
    else break;
  }
  eatInterpolation();

  const stops: GradientStop[] = [];
  const clear = new Set<GradientStop>(); // the `transparent` ones
  while (i < args.length) {
    const arg = args[i++];
    const color = colorStringFromValue(arg);
    // Skip anything that isn't a color; a bad stop makes the canvas throw.
    if (color === null || (isKeywordValue(arg) && !isColorKeyword(color)))
      continue;
    let offset: number | null = null;
    const next = args[i];
    // `%` for every kind; conic also accepts `deg` (fraction of a turn).
    if (next && isLengthValue(next) && next.unit === "%") {
      offset = next.value / 100;
      i++;
    } else if (
      isConic &&
      next &&
      isLengthValue(next) &&
      ANGLE_UNITS.includes(next.unit)
    ) {
      offset = getNumericValue(next) / 360;
      i++;
    }
    const stop = { color, offset: offset ?? -1 };
    stops.push(stop);
    if (isKeywordValue(arg) && arg.value.toLowerCase() === "transparent")
      clear.add(stop);
  }

  if (stops.length === 0) return null;

  // Backends mix unpremultiplied, so a `transparent` stop borrows its neighbour's hue to fade cleanly.
  // NOTE: between two hues only the previous one is matched; splitting the stop in two would fix both.
  stops.forEach((stop, k) => {
    const near = stops[k - 1] ?? stops[k + 1];
    const c = clear.has(stop) && near && tryParseColor(near.color);
    if (c) stop.color = `rgba(${c.r}, ${c.g}, ${c.b}, 0)`;
  });

  // Fill in any omitted stop offsets by even distribution.
  const n = stops.length;
  for (let k = 0; k < n; k++) {
    if (stops[k].offset < 0) {
      stops[k].offset = n === 1 ? 0 : k / (n - 1);
    }
  }

  if (isConic)
    return {
      type: "conic-gradient",
      from: fromAngle,
      stops,
      at,
      repeating,
      interpolate,
    };
  return isLinear
    ? {
        type: "linear-gradient",
        angle,
        corner,
        stops,
        from,
        to,
        repeating,
        interpolate,
      }
    : {
        type: "radial-gradient",
        stops,
        radius,
        size,
        at,
        focal,
        repeating,
        interpolate,
      };
}

// clip-path: circle(r at x y) | inset(t r b l) | path('d'); null = unclipped.
export function parseClipPath(value: Value): ClipPathData | null {
  // Space-separated path()s union (Lottie add-mode) as one nonzero path.
  if (isListValue(value)) {
    const commands: PathCommand[] = [];
    for (const v of value.values) commands.push(...(pathCommands(v) ?? []));
    return commands.length > 0 ? { type: "path", commands } : null;
  }

  if (!isFunctionValue(value)) return null;

  if (value.name === "circle") {
    // Args: [r, keyword 'at', x, y] — collect the numeric ones in order.
    const nums = numericArgs(value);
    if (nums.length === 0) return null;
    return { type: "circle", r: nums[0], x: nums[1] ?? 0, y: nums[2] ?? 0 };
  }

  if (value.name === "inset") {
    const nums = numericArgs(value);
    if (nums.length === 0) return null;
    // CSS shorthand: 1 -> all, 2 -> (t/b, l/r), 4 -> t r b l.
    const top = nums[0];
    const right = nums[1] ?? top;
    const bottom = nums[2] ?? top;
    const left = nums[3] ?? right;
    return { type: "inset", top, right, bottom, left };
  }

  const commands = pathCommands(value);
  return commands ? { type: "path", commands } : null;
}

// `mask: #<id> [alpha|luminance][-invert], …` (top layer first); resolved after build.
export function parseMask(
  node: SceneNode,
  value: Value,
  pendingMasks: PendingMask[],
): void {
  const groups = commaValues(value);
  const layers: PendingMask["layers"] = [];
  for (const g of groups) {
    let sourceId: string | null = null;
    let mode: MaskMode = "alpha";
    for (const v of listValues(g)) {
      // A hex-like id (`#fade`) lexes as a color; mask takes no colors.
      if (isColorValue(v) && v.value.startsWith("#")) {
        sourceId = v.value.slice(1);
        continue;
      }
      if (!isKeywordValue(v)) continue;
      if (v.value.startsWith("#")) sourceId = v.value.slice(1);
      else mode = oneOf(v, MASK_MODES) ?? mode;
    }
    if (sourceId) layers.push({ sourceId, mode });
  }
  if (layers.length > 0) pendingMasks.push({ node, layers });
}

// `mask-composite: <op>, …`, one per mask layer (CSS repeats the list to fit).
export function parseMaskComposite(value: Value): MaskComposite[] {
  const out: MaskComposite[] = [];
  for (const v of commaValues(value)) {
    const op = isKeywordValue(v) ? oneOf(v, MASK_COMPOSITES) : null;
    out.push(op ?? "add");
  }
  return out;
}

// blur, drop-shadow (default black: no currentcolor), color-adjusts (% → 0..1).
export function parseFilter(value: Value): FilterOp[] | null {
  const ops: FilterOp[] = [];
  // A color-adjust scalar: percent -> fraction (50% => 0.5), else the number.
  const frac = (v: Value | undefined, dflt: number): number => {
    if (!v) return dflt;
    if (isLengthValue(v) && v.unit === "%") return getNumericValue(v) / 100;
    return getNumericValue(v);
  };
  for (const v of listValues(value)) {
    if (!isFunctionValue(v)) continue;
    if (v.name === "blur") {
      ops.push({
        type: "blur",
        radius: v.args[0] ? getNumericValue(v.args[0]) : 0,
      });
    } else if (
      v.name === "brightness" ||
      v.name === "contrast" ||
      v.name === "saturate" ||
      v.name === "grayscale" ||
      v.name === "sepia" ||
      v.name === "invert" ||
      v.name === "opacity"
    ) {
      ops.push({ type: v.name, amount: frac(v.args[0], 1) });
    } else if (v.name === "hue-rotate") {
      ops.push({
        type: "hue-rotate",
        amount: v.args[0] ? getNumericValue(v.args[0]) : 0,
      });
    } else if (v.name === "drop-shadow") {
      const { lengths, color } = shadowParts(v.args);
      ops.push({
        type: "drop-shadow",
        dx: lengths[0] ?? 0,
        dy: lengths[1] ?? 0,
        blur: lengths[2] ?? 0,
        color,
      });
    }
  }
  return ops.length ? ops : null;
}

// box-shadow → drop-shadow FilterOps; source order = first paints on top. An op's blur is a sigma, half of CSS's box-shadow blur.
export function parseBoxShadow(value: Value): FilterOp[] | null {
  if (isKeywordValue(value) && value.value === "none") return null;
  // Comma list of shadows, each a space list or a lone value.
  const groups = commaValues(value);
  const ops: FilterOp[] = [];
  for (const g of groups) {
    const parts = listValues(g);
    // `inset` must not reach the color read, which keeps any keyword.
    const rest = parts.filter((p) => oneOf(p, ["inset"]) === null);
    const inset = rest.length < parts.length;
    const { lengths, color } = shadowParts(rest);
    // dx/dy are required in CSS; a shadow with neither is inert — skip it.
    if (lengths.length < 2) continue;
    ops.push({
      type: "drop-shadow",
      dx: lengths[0],
      dy: lengths[1],
      blur: (lengths[2] ?? 0) / 2,
      spread: lengths[3] ?? 0,
      color,
      inset,
    });
  }
  return ops.length ? ops : null;
}

// offset-rotate: `auto` (default) | `<angle>` | `auto <angle>`.
export function parseOffsetRotate(value: Value): OffsetRotate {
  let auto = false;
  let angle = 0;
  let sawAuto = false;
  let sawAngle = false;
  for (const v of listValues(value)) {
    if (isKeywordValue(v) && v.value === "auto") {
      auto = true;
      sawAuto = true;
    } else if (isNumeric(v)) {
      angle = getNumericValue(v);
      sawAngle = true;
    }
  }
  // Nothing recognized -> CSS default `auto`.
  if (!sawAuto && !sawAngle) auto = true;
  return { auto, angle };
}

// 50% → 0.5; a bare number is taken as-is.
export function normalizeFraction(value: Value): number {
  // Fold calc() first so `calc(… * 100%)` keeps its percent unit.
  const v = isCalcValue(value) ? (evalCalcStatic(value) ?? value) : value;
  if (isLengthValue(v) && v.unit === "%") return v.value / 100;
  return getNumericValue(v);
}
