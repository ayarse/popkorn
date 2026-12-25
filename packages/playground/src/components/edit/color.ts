// Colour picker maths and the scene palette; parsing is the player's own `tryParseColor`.

import { tryParseColor } from "@popkorn/player";
import { round2 } from "@/lib/source-edits";

export type Rgba = { r: number; g: number; b: number; a: number };
/** h 0..360, s/v 0..1, a 0..1. */
export type Hsva = { h: number; s: number; v: number; a: number };

export const parseColor = (v: string): Rgba | null => tryParseColor(v);

export function rgbToHsv({ r, g, b, a }: Rgba): Hsva {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max, a };
}

export function hsvToRgb({ h, s, v, a }: Hsva): Rgba {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return { r: f(5), g: f(3), b: f(1), a };
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");

/** `#rrggbb`, or `#rrggbbaa` when translucent. */
export function toHex({ r, g, b, a }: Rgba): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${a < 1 ? hex2(a * 255) : ""}`;
}

/** Writes `c` in the notation `like` used: rgb()/rgba() stays functional, anything else becomes hex. */
export function formatColor(c: Rgba, like = ""): string {
  if (!/^\s*rgba?\(/i.test(like)) return toHex(c);
  return c.a < 1
    ? `rgba(${c.r}, ${c.g}, ${c.b}, ${round2(c.a)})`
    : `rgb(${c.r}, ${c.g}, ${c.b})`;
}

/** `value` with its alpha replaced; null when it is not a plain colour. */
export function withAlpha(value: string, alpha: number): string | null {
  const c = parseColor(value);
  return c && formatColor({ ...c, a: Math.max(0, Math.min(1, alpha)) }, value);
}

/** A paint value that is a gradient function (drawn by the browser as-is for the swatch). */
export const isGradient = (v: string) => /gradient\(/i.test(v);

// Hex and rgb()/hsl() literals inside declaration values (a `:` region ending in `;` or `}`, never a selector).
const VALUE_RE = /:([^;{}]*)(?=[;}])/g;
const LITERAL_RE = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^()]*\)/gi;

const MAX_LITERALS = 16;

/** Colour custom properties defined on root, and the distinct literal colours the source uses. */
export function sceneColors(
  source: string,
  rootDecls: { property: string; value: string }[],
): { vars: { name: string; value: string }[]; literals: string[] } {
  const vars = rootDecls
    .filter((d) => d.property.startsWith("--") && parseColor(d.value))
    .map((d) => ({ name: d.property, value: d.value }));
  const seen = new Set<string>();
  const literals: string[] = [];
  for (const m of source.matchAll(VALUE_RE))
    for (const [lit] of m[1].matchAll(LITERAL_RE)) {
      const c = parseColor(lit);
      const key = c && toHex(c);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      literals.push(lit);
      if (literals.length >= MAX_LITERALS) return { vars, literals };
    }
  return { vars, literals };
}
