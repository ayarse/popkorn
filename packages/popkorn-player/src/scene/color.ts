import type { FunctionValue, Value } from "@popkorn/parser";
import {
  evalCalcStatic,
  getNumericValue,
  isCalcValue,
  isColorValue,
  isFunctionValue,
  isKeywordValue,
  isStringValue,
} from "@popkorn/parser";
import { tryParseColor } from "../renderer/color.js";
import { oklabToString, tryParseOklabColor } from "../renderer/oklab.js";
import { hasVariableReference } from "./static-vars.js";

// Canonical hex/rgba or null; folds hsl()/named colors at build time so the hot path only parses hex/rgb.
export function canonicalColor(raw: string): string | null {
  const c = tryParseColor(raw);
  if (!c)
    return raw.trim().toLowerCase() === "transparent"
      ? "rgba(0, 0, 0, 0)"
      : null;
  if (c.a >= 1) {
    const hex = (n: number) => n.toString(16).padStart(2, "0");
    return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
  }
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;
}

// Back to a CSS token so the color parsers own component rules; alpha arrives as the 4th arg.
function colorArgToken(v: Value): string {
  if (isCalcValue(v)) v = evalCalcStatic(v) ?? v;
  if (v.type === "number") return String(v.value);
  if (v.type === "length") return `${v.value}${v.unit}`;
  if (v.type === "keyword") return v.value;
  return "0";
}

function buildColorString(func: FunctionValue): string {
  if (func.name === "rgb" || func.name === "rgba") {
    const tokens = func.args.map(colorArgToken);
    return canonicalColor(`rgb(${tokens.join(", ")})`) ?? "#000000";
  }
  if (func.name === "oklab" || func.name === "oklch") {
    // Kept as oklab(), not hex: the spelling tells interpolateColor to skip sRGB.
    const tokens = func.args.map(colorArgToken);
    const args =
      tokens.length > 3
        ? `${tokens.slice(0, 3).join(" ")} / ${tokens[3]}`
        : tokens.join(" ");
    const ok = tryParseOklabColor(`${func.name}(${args})`);
    return ok ? oklabToString(ok) : "#000000";
  }
  if (func.name === "hsl" || func.name === "hsla") {
    const [h, ...rest] = func.args;
    // The hue may carry any angle unit; getNumericValue makes it degrees.
    const tokens = [h ? getNumericValue(h) : 0, ...rest.map(colorArgToken)];
    return canonicalColor(`hsl(${tokens.join(", ")})`) ?? "#000000";
  }
  return "#000000";
}

const COLOR_FUNCS = new Set(["rgb", "rgba", "hsl", "hsla", "oklab", "oklch"]);

// Named colors -> hex; other keywords pass through; `none` -> null (no paint).
export function colorStringFromValue(value: Value): string | null {
  // The parser also reads 5 and 7 hex digits, which no backend can paint.
  if (isColorValue(value))
    return tryParseColor(value.value) ? value.value : "#000000";
  if (isKeywordValue(value)) {
    if (value.value === "none") return null;
    return canonicalColor(value.value) ?? value.value;
  }
  // Host-set strings count only if they parse as a color.
  if (isStringValue(value)) return canonicalColor(value.value);
  // An unresolved var()/input() channel is no color, so a live binding keeps the build-time one.
  if (
    isFunctionValue(value) &&
    COLOR_FUNCS.has(value.name) &&
    !value.args.some(hasVariableReference)
  ) {
    return buildColorString(value);
  }
  return null;
}
