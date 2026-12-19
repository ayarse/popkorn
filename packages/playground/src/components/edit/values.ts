// Inspector value helpers: numbers with units, picker colours, var() references.

const NUM = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i;

export function parseNumber(v: string): { n: number; unit: string } | null {
  const m = NUM.exec(v.trim());
  return m ? { n: Number(m[1]), unit: m[2] } : null;
}

const fmt = (n: number) => String(Number(n.toFixed(3)));

/** `v` plus `delta`, keeping its unit; null when `v` is not a plain number. */
export function stepNumber(v: string, delta: number): string | null {
  const p = parseNumber(v);
  return p && `${fmt(p.n + delta)}${p.unit}`;
}

/** A unitless number typed over a value with a unit takes that unit: `20` over `10px` is `20px`. */
export function keepUnit(next: string, prev: string | undefined): string {
  const unit = prev !== undefined ? parseNumber(prev)?.unit : undefined;
  const p = parseNumber(next);
  return unit && p && !p.unit ? `${next.trim()}${unit}` : next;
}

/** `#rrggbb` for a colour `<input type=color>` round-trips exactly, else null. */
export function pickerColor(v: string): string | null {
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s))
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return null;
}

/** `--x` when the whole value is `var(--x)` or `var(--x, fallback)`. */
export function varName(v: string): string | null {
  return /^var\(\s*(--[\w-]+)\s*(?:,[\s\S]*)?\)$/.exec(v.trim())?.[1] ?? null;
}

/** The winning (last) declaration of `property`. */
export function lastValue(
  decls: { property: string; value: string }[],
  property: string,
): string | undefined {
  for (let i = decls.length - 1; i >= 0; i--)
    if (decls[i].property === property) return decls[i].value;
  return undefined;
}

/** Multi-value shorthands that can set a field when its longhand is absent. */
export const SHORTHAND_OF: Record<string, string> = {
  stroke: "border",
  "stroke-width": "border",
  rx: "border-radius",
  ry: "border-radius",
};

/**
 * A number field's view of a value: `shown` is what the field displays, `store` turns a displayed
 * number back into source text in the original unit. `scale` applies only to unitless values
 * (opacity 0.5 shows as 50). Null when the value is not a plain number (var(), calc(), keywords).
 */
export function numberView(
  value: string | undefined,
  opts: { unit?: string; scale?: number } = {},
): { shown: number | null; unit: string; scale: number } | null {
  if (value === undefined)
    return { shown: null, unit: opts.unit ?? "", scale: opts.scale ?? 1 };
  const p = parseNumber(value);
  if (!p) return null;
  const scale = p.unit ? 1 : (opts.scale ?? 1);
  return { shown: Number((p.n * scale).toFixed(3)), unit: p.unit, scale };
}

/** Source text for displayed number `n` under `view`. */
export function storeNumber(
  n: number,
  view: { unit: string; scale: number },
): string {
  return `${fmt(n / view.scale)}${view.unit}`;
}

/** A time value in the other unit (`500ms` ↔ `0.5s`); null when it is not a plain time. */
export function swapTimeUnit(value: string | undefined): string | null {
  const p = value === undefined ? null : parseNumber(value);
  if (p?.unit === "ms") return `${fmt(p.n / 1000)}s`;
  if (p?.unit === "s") return `${fmt(p.n * 1000)}ms`;
  return null;
}

/** Arrow/scrub step for a unit: seconds move by tenths. */
export const unitStep = (unit: string) => (unit === "s" ? 0.1 : 1);

let gesture = 0;
/** A fresh coalesce key: one per continuous gesture, unique across remounts. */
export const nextGesture = () => `g${++gesture}`;

/** A double-quoted CSS string; escapes the user typed (`\n`, `\"`) are kept as written. */
export function cssString(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") out += i + 1 < text.length ? ch + text[++i] : "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else out += ch;
  }
  return `"${out}"`;
}
