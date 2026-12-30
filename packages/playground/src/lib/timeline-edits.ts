import type {
  Declaration,
  KeyframeRule,
  Rule,
  StyleSheet,
} from "@popkorn/parser";
import {
  buildSceneGraph,
  getPropHandler,
  parse,
  type SceneNode,
  type TimelineAnimation,
} from "@popkorn/player";
import {
  applySplices,
  commitValidated,
  editTrackStem,
  escapeRe,
  fail,
  getDeclarations,
  indentAt,
  inheritedDeclarations,
  isEditTrack,
  parseCurrent,
  parseSelectorArg,
  resolveDeclarations,
  round2,
  ruleDeclarations,
  ruleSelectorFor,
  ruleSelText,
  type SourceEditResult,
  type Splice,
  setDeclaration,
} from "./source-edits";

// Timeline edits (retime, move keyframe) on the span-splice plumbing in
// source-edits.ts; every result passes its validate-before-commit gate.

export type TimelineEditResult = SourceEditResult;

// --- timeline helpers ---------------------------------------------------------

/** Whole (CSS-ident-aware) word match — `-` counts as part of an identifier. */
function includesName(text: string, name: string): boolean {
  return new RegExp(`(^|[^\\w-])${escapeRe(name)}([^\\w-]|$)`).test(text);
}

/** A time value (ms) as `123ms` or `1.5s`, in the requested unit. */
function formatTime(ms: number, unit: "s" | "ms"): string {
  return unit === "s" ? `${round2(ms / 1000)}s` : `${round2(ms)}ms`;
}

/** Detect the time unit an existing value text is written in (defaults to ms). */
function unitOf(text: string): "s" | "ms" {
  const t = text.trim();
  return /ms$/.test(t) ? "ms" : /s$/.test(t) ? "s" : "ms";
}

/** Split a value string on top-level commas (parens shield inner commas). */
function splitTopLevel(s: string): { text: string; start: number }[] {
  const items: { text: string; start: number }[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      items.push({ text: s.slice(last, i), start: last });
      last = i + 1;
    }
  }
  items.push({ text: s.slice(last), start: last });
  return items;
}

// --- retimeAnimation ---------------------------------------------------------

interface RetimeChanges {
  delay?: number;
  duration?: number;
  /** The timing a drag began at: a `calc()` time moves by the difference, so every copy keeps its offset. */
  from?: { delay: number; duration: number };
}

/** Top-level whitespace-separated tokens of one `animation:` item. */
function itemTokens(item: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i <= item.length; i++) {
    const ch = item[i];
    if (i === item.length || (depth === 0 && /\s/.test(ch))) {
      if (start !== -1) out.push({ text: item.slice(start, i), start });
      start = -1;
      continue;
    }
    if (start === -1) start = i;
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return out;
}

const PLAIN_TIME = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:ms|s)$/;

/** Whether `var(…)` can hold a time: not when its variable is written as an easing or a count. */
// NOTE: reads the name's first definition; resolving per rule is the upgrade for names defined twice.
function isTimeVar(text: string, source: string): boolean {
  const name = /^var\(\s*(--[\w-]+)/.exec(text)?.[1];
  if (!name) return false;
  const value = new RegExp(`(?<![\\w-])${escapeRe(name)}\\s*:([^;}]*)`)
    .exec(source)?.[1]
    .trim();
  return !value || PLAIN_TIME.test(value) || /^(?:calc|var)\(/.test(value);
}

/** The duration and delay tokens of one `animation:` item, in that order. */
const itemTimes = (item: string, source: string) =>
  itemTokens(item).filter(
    ({ text }) =>
      PLAIN_TIME.test(text) || /^calc\(/.test(text) || isTimeVar(text, source),
  );

/** `text` rewritten to `ms`, or shifted by `ms - from` when it is a formula; null when neither can be written. */
function retimed(text: string, ms: number, from?: number): string | null {
  const v = text.trim();
  if (PLAIN_TIME.test(v)) return formatTime(ms, unitOf(v));
  if (from === undefined) return formatTime(ms, "ms");
  const inner = /^calc\(([\s\S]*)\)$/.exec(v)?.[1].trim();
  if (inner === undefined) return null;
  // A trailing `+ 1s` or `- 1s` term takes the shift; it is outside any parens.
  const tail = /^([\s\S]*\S)\s+([+-])\s+((?:\d*\.)?\d+)(ms|s)$/.exec(inner);
  const unit = tail?.[4] === "ms" ? "ms" : "s";
  const was = tail
    ? Number(tail[3]) * (unit === "s" ? 1000 : 1) * (tail[2] === "-" ? -1 : 1)
    : 0;
  const now = was + ms - from;
  const body = tail ? tail[1] : inner;
  return Math.abs(now) < 0.5
    ? `calc(${body})`
    : `calc(${body} ${now < 0 ? "-" : "+"} ${formatTime(Math.abs(now), unit)})`;
}

/** Insert `<indent><prop>: <value>;` on its own line after `anchor`. */
function insertLonghand(
  source: string,
  anchor: Declaration,
  prop: string,
  value: string,
): Splice {
  const indent = indentAt(source, anchor.span.start);
  // Insert after the anchor's terminating `;` (span excludes it).
  let p = anchor.span.end;
  let q = p;
  while (q < source.length && /\s/.test(source[q])) q++;
  if (source[q] === ";") p = q + 1;
  return { start: p, end: p, text: `\n${indent}${prop}: ${value};` };
}

/**
 * Rewrite the delay and/or duration of the animation named `animationName` where the
 * player reads it: the rule's `animation:` item, a longhand after it, or a new longhand
 * (on a symbol instance too). `selector` may name a drawn copy or symbol part.
 */
export function retimeAnimation(
  source: string,
  selector: string,
  animationName: string,
  { from, ...changes }: RetimeChanges,
): TimelineEditResult {
  if (changes.delay === undefined && changes.duration === undefined)
    return fail("no changes requested");
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const { base } = parseSelectorArg(selector);
  const rule =
    ruleSelectorFor(source, base) + selector.trim().slice(base.length);
  let out = source;
  for (const key of ["duration", "delay"] as const) {
    const ms = changes[key];
    if (ms === undefined) continue;
    const r = retimeOne(out, rule, animationName, key, ms, from?.[key]);
    if (!r.ok) return r;
    out = r.source;
  }
  return commitValidated(out, cur.errs);
}

function retimeOne(
  source: string,
  selector: string,
  animationName: string,
  key: "delay" | "duration",
  ms: number,
  from: number | undefined,
): TimelineEditResult {
  const own = ruleDeclarations(source, selector);
  if ("error" in own) return fail(own.error);
  const prop = `animation-${key}`;
  const loc = locateTiming(
    source,
    [...inheritedDeclarations(source, selector), ...own.declarations],
    animationName,
    prop,
  );
  if (!loc)
    return fail(`animation '${animationName}' not found on '${selector}'`);
  const bound = `its ${key} is set by a variable; change that instead`;
  const isOwn = (d: Declaration) => own.declarations.includes(d);
  const items = loc.at
    ? splitTopLevel(
        source.slice(loc.at.decl.valueSpan.start, loc.at.decl.valueSpan.end),
      )
    : [];

  if (loc.at?.kind === "shorthand" && isOwn(loc.at.decl)) {
    const item = items[loc.index];
    const at = loc.at.decl.valueSpan.start + item.start;
    const times = itemTimes(item.text, source);
    const nth = key === "duration" ? 0 : 1;
    const t = times[nth];
    if (t) {
      const text = retimed(t.text, ms, from);
      if (text === null) return fail(bound);
      const start = at + t.start;
      return {
        ok: true,
        source: applySplices(source, [
          { start, end: start + t.text.length, text },
        ]),
      };
    }
    // A lone time is the duration, so a delay follows it and a duration follows the name.
    const after =
      nth === 1
        ? times[0]
        : itemTokens(item.text).find((x) => x.text === animationName);
    if (!after)
      return fail(
        `cannot set delay on '${animationName}': shorthand has no duration`,
      );
    const p = at + after.start + after.text.length;
    return {
      ok: true,
      source: applySplices(source, [
        { start: p, end: p, text: ` ${formatTime(ms, "ms")}` },
      ]),
    };
  }

  // A longhand holds one time per animation; the others keep what they had.
  const had = Array.from({ length: loc.slots }, (_, i) =>
    loc.at?.kind === "longhand"
      ? items[i % items.length].text.trim()
      : ((
          loc.at && itemTimes(items[i].text, source)[key === "duration" ? 0 : 1]
        )?.text ?? "0ms"),
  );
  const text = retimed(had[loc.index], ms, from);
  if (text === null) return fail(bound);
  had[loc.index] = text;
  const list = had.join(", ");
  if (loc.at && isOwn(loc.at.decl)) {
    const { start, end } = loc.at.decl.valueSpan;
    return {
      ok: true,
      source: applySplices(source, [{ start, end, text: list }]),
    };
  }
  if (isOwn(loc.anchor))
    return {
      ok: true,
      source: applySplices(source, [
        insertLonghand(source, loc.anchor, prop, list),
      ]),
    };
  // The symbol or repeated rule plays it, so only this instance is retimed.
  return setDeclaration(source, selector, prop, list);
}

// --- animation timing function -----------------------------------------------

// An easing token inside one `animation:` shorthand item.
const ITEM_EASING_RE =
  /(?:cubic-bezier|steps|linear)\([^)]*\)|(?<![\w-])(?:ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end)(?![\w-])/;

/** Where the animation's `longhand` value is decided, following the player's shorthand-then-longhand order. */
function locateTiming(
  source: string,
  decls: Declaration[],
  animationName: string,
  longhand = "animation-timing-function",
): {
  slots: number;
  index: number;
  /** The declaration that decides the value; null when it is the default. */
  at: { decl: Declaration; kind: "shorthand" | "longhand" } | null;
  /** Anchor for inserting a longhand. */
  anchor: Declaration;
} | null {
  const text = (d: Declaration) =>
    source.slice(d.valueSpan.start, d.valueSpan.end);
  let slots = 0;
  let index = -1;
  let anchor: Declaration | null = null;
  let at: { decl: Declaration; kind: "shorthand" | "longhand" } | null = null;
  for (const d of decls) {
    if (d.property === longhand) at = { decl: d, kind: "longhand" };
    // The shorthand resets every longhand before it.
    else if (d.property === "animation") at = { decl: d, kind: "shorthand" };
    else if (d.property !== "animation-name") continue;
    if (d.property === longhand) continue;
    const items = splitTopLevel(text(d));
    const i = items.findIndex((it) => includesName(it.text, animationName));
    if (i !== -1) [slots, index, anchor] = [items.length, i, d];
  }
  // NOTE: assumes one shorthand (or animation-name) lists this animation, as authored scenes do.
  if (at?.kind === "shorthand" && at.decl !== anchor) at = null;
  return anchor && { slots, index, at, anchor };
}

/** The animation's timing function as written in the source; null when unset (the player's `ease`). */
export function readAnimationTimingFunction(
  source: string,
  selector: string,
  animationName: string,
): string | null {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return null;
  const resolved = resolveDeclarations(cur.sheet.rules, selector);
  if ("error" in resolved) return null;
  const loc = locateTiming(source, resolved.declarations, animationName);
  if (!loc?.at) return null;
  const { decl, kind } = loc.at;
  const items = splitTopLevel(
    source.slice(decl.valueSpan.start, decl.valueSpan.end),
  );
  if (kind === "longhand")
    return items[loc.index % items.length].text.trim() || null;
  return ITEM_EASING_RE.exec(items[loc.index].text)?.[0] ?? null;
}

/**
 * Set the timing function of the animation named `animationName` on `selector`: in its
 * `animation:` shorthand item, in a winning `animation-timing-function` longhand (expanded
 * per animation when it lists fewer), or as a new longhand when neither carries one.
 */
export function setAnimationTimingFunction(
  source: string,
  selector: string,
  animationName: string,
  value: string,
): TimelineEditResult {
  const v = value.trim();
  if (!isEasing(v)) return fail(`'${v}' is not a timing function`);
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const resolved = resolveDeclarations(cur.sheet.rules, selector);
  if ("error" in resolved) return fail(resolved.error);
  const loc = locateTiming(source, resolved.declarations, animationName);
  if (!loc)
    return fail(`animation '${animationName}' not found on '${selector}'`);

  let splice: Splice;
  if (loc.at?.kind === "longhand") {
    const vs = loc.at.decl.valueSpan;
    const items = splitTopLevel(source.slice(vs.start, vs.end)).map((it) =>
      it.text.trim(),
    );
    const list = Array.from(
      { length: Math.max(loc.slots, items.length) },
      (_, i) => (i === loc.index ? v : items[i % items.length]),
    );
    splice = { start: vs.start, end: vs.end, text: list.join(", ") };
  } else if (loc.at) {
    const vs = loc.at.decl.valueSpan;
    const item = splitTopLevel(source.slice(vs.start, vs.end))[loc.index];
    const base = vs.start + item.start;
    const m = ITEM_EASING_RE.exec(item.text);
    if (m)
      splice = {
        start: base + m.index,
        end: base + m.index + m[0].length,
        text: v,
      };
    else {
      const name = new RegExp(
        `(^|[^\\w-])${escapeRe(animationName)}(?=[^\\w-]|$)`,
      ).exec(item.text)!;
      const p = base + name.index + name[0].length;
      splice = { start: p, end: p, text: ` ${v}` };
    }
  } else {
    // The other animations keep the default they had.
    const list = Array.from({ length: loc.slots }, (_, i) =>
      i === loc.index ? v : "ease",
    );
    splice = insertLonghand(
      source,
      loc.anchor,
      "animation-timing-function",
      list.join(", "),
    );
  }
  return commitValidated(applySplices(source, [splice]), cur.errs);
}

// --- moveKeyframe ------------------------------------------------------------

/**
 * Move one keyframe block of `@keyframes name` from `oldOffset` (0..1) to
 * `newOffset` by rewriting its `%` selector. When the block lists several
 * selectors, only the matching one is rewritten. A `newOffset` on another
 * stop lands on the nearest free percent on the side the stop came from.
 */
export function moveKeyframe(
  source: string,
  name: string,
  oldOffset: number,
  newOffset: number,
): TimelineEditResult {
  // Each property of the moved stop keeps its trailing hold on its last key.
  const loc = locateStop(source, name, round2(oldOffset * 100));
  const props =
    typeof loc === "string" || !loc.block
      ? []
      : loc.block.declarations
          .filter(live)
          .map((d) => written(source, d))
          .filter((p) => holdOf(source, name, p));
  let r = moveStop(source, name, oldOffset, newOffset);
  for (const p of props) if (r.ok) r = rehold(r.source, name, p, source);
  return r;
}

/** `pct` when free, else the nearest free step of `decimals` precision toward `fromPct`. */
export function freePct(
  pct: number,
  fromPct: number,
  taken: number[],
  decimals: number,
): number {
  const hit = (p: number) => taken.some((t) => Math.abs(t - p) < 0.001);
  if (!hit(pct)) return pct;
  const step = 10 ** -decimals;
  const dir = fromPct < pct ? -1 : 1;
  const k = 10 ** decimals;
  let p = Math.round(pct * k) / k;
  // Terminates at `fromPct` at the latest: the moved stop's own slot is never taken.
  while (hit(p) && p >= 0 && p <= 100) p = Math.round((p + dir * step) * k) / k;
  return Math.max(0, Math.min(100, p));
}

function moveStop(
  source: string,
  name: string,
  oldOffset: number,
  newOffset: number,
): TimelineEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const errsBefore = cur.errs;
  const kf = cur.sheet.keyframes.find((k) => k.name === name);
  if (!kf) return fail(`@keyframes '${name}' not found`);

  const oldPct = round2(oldOffset * 100);
  const approx = (a: number, b: number): boolean => Math.abs(a - b) < 0.001;

  let target: { block: KeyframeRule["blocks"][number]; index: number } | null =
    null;
  for (const b of kf.blocks) {
    const i = b.selectors.findIndex((s) => approx(s, oldPct));
    if (i !== -1) {
      target = { block: b, index: i };
      break;
    }
  }
  if (!target) return fail(`no keyframe at ${oldPct}% in @keyframes '${name}'`);

  // Every other selector (in any block) is occupied; a drop on one lands beside it.
  const taken: number[] = [];
  for (const b of kf.blocks)
    b.selectors.forEach((s, i) => {
      if (b !== target.block || i !== target.index) taken.push(s);
    });
  const newPct = freePct(round2(newOffset * 100), oldPct, taken, 2);

  // Rewrite the matching selector token inside the block's selector-list text.
  const { block, index } = target;
  const selText = source.slice(
    block.selectorSpan.start,
    block.selectorSpan.end,
  );
  const item = splitTopLevel(selText)[index];
  const lead = item.text.length - item.text.trimStart().length;
  const core = item.text.trim();
  const absStart = block.selectorSpan.start + item.start + lead;
  const edited =
    source.slice(0, absStart) +
    `${round2(newPct)}%` +
    source.slice(absStart + core.length);

  return commitValidated(edited, errsBefore);
}

// --- keyframe authoring ------------------------------------------------------

type Block = KeyframeRule["blocks"][number];

const approxPct = (a: number, b: number): boolean => Math.abs(a - b) < 0.001;

// Parser aliases that fold onto one canonical property.
const ALIASES: Record<string, string> = {
  left: "x",
  top: "y",
  background: "fill",
  color: "fill",
};
const TRANSFORM_PROPS = new Set(["transform", "translate", "rotate", "scale"]);
// Timeline rows for transforms are per-channel; each maps back to the declarations that feed it.
const CHANNEL_SOURCES: Record<string, string[]> = {
  translateX: ["translate", "transform"],
  translateY: ["translate", "transform"],
  rotate: ["rotate", "transform"],
  scaleX: ["scale", "transform"],
  scaleY: ["scale", "transform"],
  skewX: ["transform"],
  skewY: ["transform"],
};
const canonical = (p: string): string => ALIASES[p] ?? p;

const animatableCanonical = (p: string): boolean =>
  TRANSFORM_PROPS.has(p) ||
  ((p === "rotate" || !(p in CHANNEL_SOURCES)) && !!getPropHandler(p));

/** Canonical properties the parser expands `property: value` into, or null when it doesn't parse. */
function expandedProps(property: string, value: string): string[] | null {
  if (!PROP_RE.test(property) || BAD_VALUE.test(value)) return null;
  try {
    const kf = parse(`@keyframes p { 0% { ${property}: ${value}; } }`)
      .keyframes[0];
    return kf?.blocks[0]?.declarations.map((d) => d.property) ?? null;
  } catch {
    return null;
  }
}

/** The player can animate `property` (its registry plus the transform family); a value resolves shorthands like `border-radius`. */
export function isAnimatableProperty(
  property: string,
  value?: string,
): boolean {
  if (animatableCanonical(canonical(property))) return true;
  const props = value === undefined ? null : expandedProps(property, value);
  return !!props?.length && props.every(animatableCanonical);
}

const PROP_RE = /^-?-?[a-zA-Z_][\w-]*$/;

/** The property name as written (differs from `d.property` for parser expansions). */
const written = (source: string, d: Declaration): string =>
  /^[-\w]+/.exec(source.slice(d.span.start, d.span.end))?.[0] ?? d.property;

const live = (d: Declaration): boolean => d.span.end > 0;

/** The stop declaration that feeds `property` (a CSS property or a timeline channel row). */
function declFor(
  source: string,
  block: Block,
  property: string,
): Declaration | undefined {
  const p = canonical(property);
  const decls = block.declarations.filter(live);
  const exact =
    decls.find((d) => written(source, d) === property) ??
    decls.find((d) => d.property === p);
  if (exact) return exact;
  for (const src of CHANNEL_SOURCES[p] ?? []) {
    const d = decls.find((x) => x.property === src);
    if (d) return d;
  }
  if (TRANSFORM_PROPS.has(p))
    return decls.find((d) => TRANSFORM_PROPS.has(d.property));
  return undefined;
}

interface Located {
  kf: KeyframeRule;
  errs: number;
  block: Block | null;
  /** Index of the matching selector in `block.selectors`. */
  index: number;
}

/** The block's own declaration of `property` (no transform-family fallback). */
function ownDecl(
  source: string,
  b: Block,
  property: string,
): Declaration | undefined {
  const d = declFor(source, b, property);
  const p = canonical(property);
  return d &&
    (written(source, d) === property ||
      d.property === p ||
      CHANNEL_SOURCES[p]?.includes(d.property))
    ? d
    : undefined;
}

/** Parse and find the stop at `pct` in `@keyframes name`, preferring a block that sets `property`. */
function locateStop(
  source: string,
  name: string,
  pct: number,
  property?: string,
): Located | string {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return cur;
  const kf = cur.sheet.keyframes.find((k) => k.name === name);
  if (!kf) return `@keyframes '${name}' not found`;
  let found: Located | null = null;
  for (const b of kf.blocks) {
    const i = b.selectors.findIndex((s) => approxPct(s, pct));
    if (i === -1) continue;
    // Split blocks can share an offset, one per property.
    if (!property || ownDecl(source, b, property))
      return { kf, errs: cur.errs, block: b, index: i };
    found ??= { kf, errs: cur.errs, block: b, index: i };
  }
  return found ?? { kf, errs: cur.errs, block: null, index: -1 };
}

const isInline = (source: string, span: { start: number; end: number }) =>
  !source.slice(span.start, span.end).includes("\n");

/** Offset of the `{` opening a keyframe block. */
const blockOpen = (source: string, b: Block): number =>
  source.indexOf("{", b.selectorSpan.end);

/** Move selector `index` of a comma-list block into its own copy right after it. */
function isolateSplice(source: string, b: Block, index: number): Splice[] {
  const selText = source.slice(b.selectorSpan.start, b.selectorSpan.end);
  const items = splitTopLevel(selText).map((it) => it.text.trim());
  const rest = items.filter((_, i) => i !== index).join(", ");
  const copy = `${items[index]} ${source.slice(blockOpen(source, b), b.span.end)}`;
  const sep = isInline(source, b.span)
    ? " "
    : `\n${indentAt(source, b.span.start)}`;
  // The first selector's copy goes before the block, keeping stops in order.
  const insert =
    index === 0
      ? { start: b.span.start, end: b.span.start, text: `${copy}${sep}` }
      : { start: b.span.end, end: b.span.end, text: `${sep}${copy}` };
  return [
    { start: b.selectorSpan.start, end: b.selectorSpan.end, text: rest },
    insert,
  ];
}

/** Source where the stop at `pct` is a single-selector block (or null when there is none). */
function isolateStop(
  source: string,
  name: string,
  pct: number,
  property?: string,
): { source: string; loc: Located } | string {
  const loc = locateStop(source, name, pct, property);
  if (typeof loc === "string") return loc;
  if (!loc.block || loc.block.selectors.length === 1) return { source, loc };
  const next = applySplices(
    source,
    isolateSplice(source, loc.block, loc.index),
  );
  const again = locateStop(next, name, pct, property);
  if (typeof again === "string") return again;
  return { source: next, loc: { ...again, errs: loc.errs } };
}

/** Delete a span through its `;`, and its whole line when nothing else is on it. */
function removeSpan(
  source: string,
  span: { start: number; end: number },
): Splice {
  let start = span.start;
  let end = span.end;
  let q = end;
  while (q < source.length && /[ \t]/.test(source[q])) q++;
  if (source[q] === ";") end = q + 1;
  while (source[end] === " " || source[end] === "\t") end++;
  let ls = start;
  while (ls > 0 && source[ls - 1] !== "\n") ls--;
  const ownLine =
    source.slice(ls, start).trim() === "" &&
    (end === source.length || source[end] === "\n");
  if (ownLine) return { start: ls, end: end + 1, text: "" };
  while (start > 0 && (source[start - 1] === " " || source[start - 1] === "\t"))
    start--;
  return { start, end, text: start === span.start ? "" : " " };
}

/** Insert `prop: value;` as the last declaration of a keyframe block. */
function appendToBlock(
  source: string,
  b: Block,
  prop: string,
  value: string,
): Splice[] {
  const close = b.span.end - 1;
  let q = close - 1;
  while (q > 0 && /\s/.test(source[q])) q--;
  // A last declaration without its `;` gets one first.
  const semi: Splice[] =
    source[q] === ";" || source[q] === "{"
      ? []
      : [{ start: q + 1, end: q + 1, text: ";" }];
  if (isInline(source, b.span))
    return [
      {
        start: q + 1,
        end: close,
        text: `${semi.length ? ";" : ""} ${prop}: ${value}; `,
      },
    ];
  const decls = b.declarations.filter(live);
  const last = decls[decls.length - 1];
  const inner = last
    ? indentAt(source, last.span.start)
    : `${indentAt(source, b.span.start)}  `;
  let p = close;
  while (p > 0 && /[ \t]/.test(source[p - 1])) p--;
  return [...semi, { start: p, end: p, text: `${inner}${prop}: ${value};\n` }];
}

/** Raw `animation-timing-function` declaration inside a keyframe block (the parser hoists it). */
function easingDecl(
  source: string,
  b: Block,
): { span: { start: number; end: number }; value: string } | null {
  const open = blockOpen(source, b);
  const body = source.slice(open, b.span.end);
  const m = /(^|[{;\s])(animation-timing-function\s*:\s*)([^;}]*)/.exec(body);
  if (!m) return null;
  const start = open + m.index + m[1].length;
  const value = m[3].trim();
  const vStart = start + m[2].length;
  return { span: { start, end: vStart + m[3].trimEnd().length }, value };
}

const BAD_VALUE = /[;{}]/;

function checkValue(value: string): string | null {
  if (!value.trim()) return "empty value";
  if (BAD_VALUE.test(value)) return "value may not contain ';', '{' or '}'";
  return null;
}

const EASING_KEYWORDS = new Set([
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
]);
const NUM = "-?\\d*\\.?\\d+";
const BEZIER_RE = new RegExp(
  `^cubic-bezier\\(\\s*(${NUM})\\s*,\\s*${NUM}\\s*,\\s*(${NUM})\\s*,\\s*${NUM}\\s*\\)$`,
);
const STEPS_RE =
  /^steps\(\s*\d+\s*(,\s*(jump-start|jump-end|jump-none|jump-both|start|end)\s*)?\)$/;

/** A CSS `<easing-function>` the player understands (x control points in [0, 1]). */
export function isEasing(text: string): boolean {
  const t = text.trim();
  if (EASING_KEYWORDS.has(t) || STEPS_RE.test(t) || /^linear\(.+\)$/.test(t))
    return true;
  const m = BEZIER_RE.exec(t);
  if (!m) return false;
  const [x1, x2] = [Number(m[1]), Number(m[2])];
  return x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1;
}

/** The raw source of one stop: the declaration feeding `property`, and the stop's easing. */
export function readKeyframe(
  source: string,
  animationName: string,
  property: string,
  offset: number,
): { property: string; value: string; easing: string | null } | null {
  const loc = locateStop(source, animationName, round2(offset * 100), property);
  if (typeof loc === "string" || !loc.block) return null;
  const d = declFor(source, loc.block, property);
  if (!d) return null;
  return {
    property: written(source, d),
    value: source.slice(d.valueSpan.start, d.valueSpan.end),
    easing: easingDecl(source, loc.block)?.value ?? null,
  };
}

/** Accept the edit only if `property` at `pct` now reads exactly `value`. */
function landed(
  edited: string,
  errsBefore: number,
  name: string,
  pct: number,
  property: string,
  value: string,
): TimelineEditResult {
  const r = commitValidated(edited, errsBefore);
  if (!r.ok) return r;
  const read = readKeyframe(edited, name, property, pct / 100);
  if (!read || read.value !== value)
    return fail(`value for '${property}' did not apply cleanly; not applied`);
  return r;
}

/** `offset` as a percentage, snapped to the nearest existing stop within `tolerance`. */
function snapPct(kf: KeyframeRule, offset: number, tolerance: number): number {
  let pct = round2(offset * 100);
  let best = Number.POSITIVE_INFINITY;
  for (const b of kf.blocks)
    for (const s of b.selectors) {
      const dist = Math.abs(s - pct);
      if (dist <= tolerance * 100 + 1e-9 && dist < best) {
        best = dist;
        pct = s;
      }
    }
  return pct;
}

/** Set `property` at `pct` of `@keyframes name`, on that stop or a new sorted one. */
function upsertStop(
  source: string,
  animationName: string,
  property: string,
  pct: number,
  value: string,
): TimelineEditResult {
  const iso = isolateStop(source, animationName, pct, property);
  if (typeof iso === "string") return fail(iso);
  const { source: src, loc } = iso;
  let splice: Splice | Splice[];
  if (loc.block) {
    const b = loc.block;
    const d = declFor(src, b, property);
    splice =
      d && (written(src, d) === property || d.property === canonical(property))
        ? { start: d.valueSpan.start, end: d.valueSpan.end, text: value }
        : appendToBlock(src, b, property, value);
  } else {
    const blocks = loc.kf.blocks;
    const after = blocks.find((b) => Math.min(...b.selectors) > pct);
    const ref = after ?? blocks[blocks.length - 1];
    const stop = `${pct}% { ${property}: ${value}; }`;
    if (!ref) {
      const open = src.indexOf("{", loc.kf.preludeSpan.end);
      splice = { start: open + 1, end: open + 1, text: ` ${stop} ` };
    } else if (isInline(src, loc.kf.span)) {
      splice = after
        ? { start: ref.span.start, end: ref.span.start, text: `${stop} ` }
        : { start: ref.span.end, end: ref.span.end, text: ` ${stop}` };
    } else {
      const indent = indentAt(src, ref.span.start);
      splice = after
        ? {
            start: ref.span.start,
            end: ref.span.start,
            text: `${stop}\n${indent}`,
          }
        : {
            start: ref.span.end,
            end: ref.span.end,
            text: `\n${indent}${stop}`,
          };
    }
  }
  return landed(
    applySplices(src, [splice].flat()),
    loc.errs,
    animationName,
    pct,
    property,
    value,
  );
}

/** Remove `property` from the stop at `pct`; the stop goes too when it empties. */
function deleteStop(
  source: string,
  animationName: string,
  property: string,
  pct: number,
): TimelineEditResult {
  const iso = isolateStop(source, animationName, pct, property);
  if (typeof iso === "string") return fail(iso);
  const { source: src, loc } = iso;
  const b = loc.block;
  if (!b)
    return fail(`no keyframe at ${pct}% in @keyframes '${animationName}'`);
  const d = declFor(src, b, property);
  if (!d) return fail(`'${property}' is not set at ${pct}%`);
  const remaining = b.declarations.filter(
    (x) => live(x) && x.span.start !== d.span.start,
  );
  let splice: Splice;
  if (remaining.length) splice = removeSpan(src, d.span);
  else {
    const others = loc.kf.blocks.filter(
      (x) => x !== b && x.declarations.length > 0,
    );
    if (!others.length)
      return fail(
        `that is the last keyframe of '${animationName}'; remove the animation instead`,
      );
    splice = removeSpan(src, b.span);
  }
  return commitValidated(applySplices(src, [splice]), loc.errs);
}

/** Set `property` at `offset` (0..1) of `@keyframes name`, on the stop within `tolerance` or a new sorted stop. */
export function upsertKeyframeAt(
  source: string,
  animationName: string,
  property: string,
  offset: number,
  rawValue: string,
  tolerance = 0,
): TimelineEditResult {
  const bad = checkValue(rawValue);
  if (bad) return fail(bad);
  const value = rawValue.trim();
  if (!(offset >= 0 && offset <= 1)) return fail("offset must be within 0..1");
  const first = locateStop(source, animationName, -1);
  if (typeof first === "string") return fail(first);
  const pct = snapPct(first.kf, offset, tolerance);
  const r = upsertStop(source, animationName, property, pct, value);
  // Keying the end itself replaces the hold with a real 100% key.
  if (!r.ok || approxPct(pct, 100) || !holdOf(source, animationName, property))
    return r;
  const held = rehold(r.source, animationName, property, source);
  if (!held.ok) return held;
  return readKeyframe(held.source, animationName, property, pct / 100)
    ?.value === value
    ? held
    : fail(`value for '${property}' did not apply cleanly; not applied`);
}

/** Remove `property` from the stop at `offset`; the stop goes too when it empties. */
export function deleteKeyframe(
  source: string,
  animationName: string,
  property: string,
  offset: number,
): TimelineEditResult {
  const pct = round2(offset * 100);
  const r = deleteStop(source, animationName, property, pct);
  if (!r.ok || approxPct(pct, 100) || !holdOf(source, animationName, property))
    return r;
  return rehold(r.source, animationName, property, source);
}

// --- trailing hold -------------------------------------------------------------
// The editor writes a property's last key as `N%, 100%` so it holds to the end.
// That shared `100%` follows the property's last key; a 100% in its own block
// is an authored key and is never moved.

/** Where `property`'s stops sit: its last key below 100%, and the blocks that set it at 100%. */
function holdState(source: string, kf: KeyframeRule, property: string) {
  let last = -1;
  let lastBlock: Block | null = null;
  const ends: Block[] = [];
  for (const b of kf.blocks) {
    if (!ownDecl(source, b, property)) continue;
    for (const s of b.selectors)
      if (approxPct(s, 100)) ends.push(b);
      else if (s > last) {
        last = s;
        lastBlock = b;
      }
  }
  const hold =
    ends.length === 1 &&
    ends[0].selectors.some((s) => !approxPct(s, 100) && approxPct(s, last));
  return { last, lastBlock, ends, hold };
}

/** Does `property` end on an editor hold (`N%, 100%` on its last key)? */
function holdOf(source: string, name: string, property: string): boolean {
  const loc = locateStop(source, name, -1);
  return typeof loc !== "string" && holdState(source, loc.kf, property).hold;
}

/** Move `property` out of a block that also sets other properties, into its own copy just before it. */
function splitOut(source: string, b: Block, property: string): Splice[] {
  const d = ownDecl(source, b, property)!;
  const easing = easingDecl(source, b);
  const sel = source.slice(b.selectorSpan.start, b.selectorSpan.end);
  const copy = `${sel} { ${written(source, d)}: ${source.slice(d.valueSpan.start, d.valueSpan.end)};${easing ? ` animation-timing-function: ${easing.value};` : ""} }`;
  const sep = isInline(source, b.span)
    ? " "
    : `\n${indentAt(source, b.span.start)}`;
  return [
    { start: b.span.start, end: b.span.start, text: `${copy}${sep}` },
    removeSpan(source, d.span),
  ];
}

/** Move `property`'s 100% onto its current last key (after an edit to `before`, which ended on a hold). */
function rehold(
  source: string,
  name: string,
  property: string,
  before: string,
): TimelineEditResult {
  const cur = parseCurrent(before);
  if (typeof cur === "string") return fail(cur);
  let src = source;
  // Each pass makes one structural step: split, detach the old 100%, or attach the new one.
  for (let pass = 0; pass < 6; pass++) {
    const loc = locateStop(src, name, -1);
    if (typeof loc === "string") return fail(loc);
    const st = holdState(src, loc.kf, property);
    if (st.hold || !st.lastBlock) return commitValidated(src, cur.errs);
    const others = (b: Block) =>
      b.declarations.filter(live).length > 1
        ? splitOut(src, b, property)
        : null;
    const end = st.ends[0];
    let splices: Splice[];
    if (end) {
      const i = end.selectors.findIndex((x) => approxPct(x, 100));
      splices =
        others(end) ??
        (end.selectors.length > 1
          ? [selectorWithout(src, end, i)]
          : [removeSpan(src, end.span)]);
    } else
      splices = others(st.lastBlock) ?? [
        {
          start: st.lastBlock.selectorSpan.end,
          end: st.lastBlock.selectorSpan.end,
          text: ", 100%",
        },
      ];
    src = applySplices(src, splices);
  }
  return fail("could not move the trailing hold; not applied");
}

/** Rewrite a block's selector list without its item `index`. */
function selectorWithout(source: string, b: Block, index: number): Splice {
  const selText = source.slice(b.selectorSpan.start, b.selectorSpan.end);
  const items = splitTopLevel(selText).map((it) => it.text.trim());
  return {
    start: b.selectorSpan.start,
    end: b.selectorSpan.end,
    text: items.filter((_, i) => i !== index).join(", "),
  };
}

/** Set (or with `null` remove) the easing leaving the stop at `offset`; `step-end` holds. */
export function setKeyframeEasing(
  source: string,
  animationName: string,
  offset: number,
  easing: string | null,
): TimelineEditResult {
  const value = easing?.trim() ?? null;
  if (value !== null && !isEasing(value))
    return fail(`'${value}' is not an easing function`);
  const pct = round2(offset * 100);
  const iso = isolateStop(source, animationName, pct);
  if (typeof iso === "string") return fail(iso);
  const { source: src, loc } = iso;
  const b = loc.block;
  if (!b)
    return fail(`no keyframe at ${pct}% in @keyframes '${animationName}'`);
  // NOTE: easing is per block; a stop split per property eases only the first block's properties.
  const cur = easingDecl(src, b);
  let splice: Splice | Splice[] | null;
  if (value === null) splice = cur ? removeSpan(src, cur.span) : null;
  else if (cur)
    splice = {
      start: cur.span.end - cur.value.length,
      end: cur.span.end,
      text: value,
    };
  else splice = appendToBlock(src, b, "animation-timing-function", value);
  if (!splice) return { ok: true, source };
  const edited = applySplices(src, [splice].flat());
  const r = commitValidated(edited, loc.errs);
  if (!r.ok) return r;
  const after = locateStop(edited, animationName, pct);
  const got =
    typeof after === "string" || !after.block
      ? undefined
      : (easingDecl(edited, after.block)?.value ?? null);
  return got === value ? r : fail("easing did not apply cleanly; not applied");
}

// --- animation lookup --------------------------------------------------------

/** Animation names a declaration list plays, in list order. */
function animationNames(
  source: string,
  decls: Declaration[],
  known: Set<string>,
): string[] {
  const out: string[] = [];
  for (const d of decls) {
    if (d.property !== "animation" && d.property !== "animation-name") continue;
    const text = source.slice(d.valueSpan.start, d.valueSpan.end);
    for (const item of splitTopLevel(text)) {
      const hit = item.text.match(/[\w-]+/g)?.find((t) => known.has(t));
      if (hit) out.push(hit);
    }
  }
  return out;
}

/** Every `@keyframes` name mapped to the rules (and state blocks) that play it, from one parse. */
export function keyframesUsage(source: string): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  const cur = parseCurrent(source);
  if (typeof cur === "string") return usage;
  const known = new Set(cur.sheet.keyframes.map((k) => k.name));
  const note = (decls: Declaration[], sel: string) => {
    for (const n of new Set(animationNames(source, decls, known)))
      usage.set(n, [...(usage.get(n) ?? []), sel]);
  };
  const visit = (rules: Rule[]) => {
    for (const r of rules) {
      const sel = ruleSelText(r);
      note(r.declarations, sel);
      for (const st of r.states) {
        const ms = st.machineState;
        const tag = ms
          ? `:state(${ms.machine ? `${ms.machine}.` : ""}${ms.name})`
          : `:${st.state}`;
        note(st.declarations, `${sel}${tag}`);
        visit(st.children);
      }
      visit(r.children);
    }
  };
  visit(cur.sheet.rules);
  for (const def of cur.sheet.definitions) {
    note(def.declarations, `@define ${def.name}`);
    visit(def.children);
  }
  return usage;
}

/** Selectors of every rule (and state block) that plays `@keyframes name`. */
export const keyframesUsers = (source: string, name: string): string[] =>
  keyframesUsage(source).get(name) ?? [];

/** A keyframes name not yet used in the sheet, derived from `base`. */
function freshName(sheet: StyleSheet, base: string): string {
  const taken = new Set(sheet.keyframes.map((k) => k.name));
  const stem = base.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "") || "anim";
  if (!taken.has(stem)) return stem;
  let n = 2;
  while (taken.has(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
}

/** Copy a shared `@keyframes` under a new name and repoint only `selector`'s rule to it. */
export function makeKeyframesUnique(
  source: string,
  selector: string,
  animationName: string,
): TimelineEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const kf = cur.sheet.keyframes.find((k) => k.name === animationName);
  if (!kf) return fail(`@keyframes '${animationName}' not found`);
  if (keyframesUsers(source, animationName).length < 2)
    return fail(`@keyframes '${animationName}' is not shared`);
  const resolved = resolveDeclarations(cur.sheet.rules, selector);
  if ("error" in resolved) return fail(resolved.error);
  const decl = resolved.declarations.find(
    (d) =>
      (d.property === "animation" || d.property === "animation-name") &&
      includesName(
        source.slice(d.valueSpan.start, d.valueSpan.end),
        animationName,
      ),
  );
  if (!decl) return fail(`'${selector}' does not play '${animationName}'`);
  const fresh = freshName(cur.sheet, animationName);
  const vText = source.slice(decl.valueSpan.start, decl.valueSpan.end);
  const m = new RegExp(
    `(^|[^\\w-])(${escapeRe(animationName)})([^\\w-]|$)`,
  ).exec(vText);
  if (!m) return fail(`'${selector}' does not play '${animationName}'`);
  const at = decl.valueSpan.start + m.index + m[1].length;
  const clone =
    source.slice(kf.span.start, kf.preludeSpan.start) +
    fresh +
    source.slice(kf.preludeSpan.end, kf.span.end);
  const edited = applySplices(source, [
    { start: kf.span.end, end: kf.span.end, text: `\n\n${clone}` },
    { start: at, end: at + animationName.length, text: fresh },
  ]);
  const r = commitValidated(edited, cur.errs);
  if (!r.ok) return r;
  return keyframesUsers(edited, fresh).length === 1
    ? r
    : fail("could not repoint the animation; not applied");
}

/** Does any stop of `kf` declare `property` (the transform family counts as one)? */
function animates(source: string, kf: KeyframeRule, property: string): boolean {
  const p = canonical(property);
  return kf.blocks.some((b) =>
    b.declarations.some((d) =>
      TRANSFORM_PROPS.has(p)
        ? TRANSFORM_PROPS.has(d.property)
        : d.property === p || written(source, d) === property,
    ),
  );
}

/** The animation on `selector` that drives `property` (the last one in the list wins), or null. */
export function findAnimationFor(
  source: string,
  selector: string,
  property: string,
): string | null {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return null;
  const resolved = resolveDeclarations(cur.sheet.rules, selector);
  if ("error" in resolved) return null;
  const known = cur.sheet.keyframes;
  const names = animationNames(
    source,
    resolved.declarations,
    new Set(known.map((k) => k.name)),
  );
  for (let i = names.length - 1; i >= 0; i--) {
    const kf = known.find((k) => k.name === names[i]);
    if (kf && animates(source, kf, property)) return names[i];
  }
  return null;
}

// --- time → stop -------------------------------------------------------------

export interface AnimTiming {
  delay: number;
  duration: number;
  iterationCount: number;
  direction: TimelineAnimation["direction"];
}

/** Keyframe offset (0..1) playing at `localMs` on the animation clock, folding iterations and direction. */
export function offsetAtTime(
  t: AnimTiming,
  localMs: number,
): { offset: number } | { error: string } {
  if (!(t.duration > 0)) return { error: "animation has no duration" };
  const elapsed = localMs - t.delay;
  const total = t.duration * t.iterationCount;
  const eps = 0.5;
  if (elapsed < -eps)
    return { error: "the playhead is before this animation starts" };
  if (Number.isFinite(total) && elapsed > total + eps)
    return { error: "the playhead is past this animation's end" };
  const e = Math.max(
    0,
    Number.isFinite(total) ? Math.min(elapsed, total) : elapsed,
  );
  let iter = Math.floor(e / t.duration);
  let p = e / t.duration - iter;
  // The exact end of a finite run is the last iteration's 100%.
  if (Number.isFinite(total) && e >= total && iter > 0 && p < 1e-9) {
    iter -= 1;
    p = 1;
  }
  const odd = iter % 2 === 1;
  const reversed =
    t.direction === "reverse" ||
    (t.direction === "alternate" && odd) ||
    (t.direction === "alternate-reverse" && !odd);
  return { offset: reversed ? 1 - p : p };
}

const WARPED =
  "this element's time is shifted, scaled or remapped; edit its keyframes in the source";

/** The first node `base` draws that `match` accepts, and whether its clock differs from the scene's. */
function builtNode(
  sheet: StyleSheet,
  base: string,
  match: (n: SceneNode) => boolean = () => true,
): { node: SceneNode; warped: boolean } | null | string {
  let root: SceneNode;
  try {
    root = buildSceneGraph(sheet);
  } catch (e) {
    return `scene does not build: ${e instanceof Error ? e.message : String(e)}`;
  }
  const walk = (
    n: SceneNode,
    inherited: boolean,
  ): { node: SceneNode; warped: boolean } | null => {
    const warped =
      inherited ||
      n.timeOffset !== 0 ||
      n.timeScale !== 1 ||
      n.timeRemap !== null ||
      n.timeRemapValue !== null;
    const label = n.className ? `.${n.className}` : `#${n.id}`;
    if ((label === base || (n.className && `#${n.id}` === base)) && match(n))
      return { node: n, warped };
    for (const c of n.children) {
      const hit = walk(c, warped);
      if (hit) return hit;
    }
    return null;
  };
  return walk(root, false);
}

/** Timing of `animationName` on the node `selector` names, from the built scene. */
function timingFor(
  sheet: StyleSheet,
  selector: string,
  animationName: string,
): AnimTiming | string {
  const { base, state } = parseSelectorArg(selector);
  const played = (n: SceneNode) =>
    (state
      ? (n.stateStyles.find(
          (s) =>
            s.name === state.name &&
            (state.machine === null || s.machine === state.machine),
        )?.animations ?? [])
      : n.animations
    ).find((x) => x.name === animationName);
  const hit = builtNode(sheet, base, (n) => !!played(n));
  if (typeof hit === "string") return hit;
  if (!hit) return `'${selector}' does not play '${animationName}'`;
  // Machine states run on the scene clock, whatever scopes their element.
  return hit.warped && !state ? WARPED : played(hit.node)!;
}

// Stops this close to the target time (ms) are reused rather than doubled.
const SNAP_MS = 20;

/** Set `property` at `timeMs` (scene time, or time since state entry for `:state()` rules) in that animation. */
// NOTE: a class rule with per-instance timing (sibling-index() delays) maps through its first instance.
export function upsertKeyframe(
  source: string,
  selector: string,
  animationName: string,
  property: string,
  timeMs: number,
  value: string,
): TimelineEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const timing = timingFor(cur.sheet, selector, animationName);
  if (typeof timing === "string") return fail(timing);
  const at = offsetAtTime(timing, Math.round(timeMs));
  if ("error" in at)
    return (
      growTrack(
        source,
        cur.sheet,
        selector,
        animationName,
        property,
        timing,
        Math.round(timeMs),
        value,
      ) ?? fail(at.error)
    );
  return upsertKeyframeAt(
    source,
    animationName,
    property,
    at.offset,
    value,
    SNAP_MS / timing.duration,
  );
}

/** Key past the end of Edit mode's own track (one run, normal, unshared): stretch it to end at `timeMs`, old keys keeping their times; null when it isn't one. */
// NOTE: stops keep 2-decimal percentages, so past a 20s track a rescaled key can drift over 1ms.
function growTrack(
  source: string,
  sheet: StyleSheet,
  selector: string,
  name: string,
  property: string,
  t: AnimTiming,
  timeMs: number,
  value: string,
): TimelineEditResult | null {
  const { base, state } = parseSelectorArg(selector);
  const kf = sheet.keyframes.find((k) => k.name === name);
  const own = kf?.blocks.some((b) =>
    b.declarations.some((d) =>
      [d.property, written(source, d)].some((p) => isEditTrack(name, base, p)),
    ),
  );
  if (
    !own ||
    timeMs - t.delay <= t.duration ||
    t.iterationCount !== 1 ||
    t.direction !== "normal" ||
    keyframesUsers(source, name).length > 1
  )
    return null;
  // A `:state()` clock is unbounded; the scene's duration only bounds the main timeline.
  const sceneEnd = state ? undefined : sheet.canvas?.duration;
  if (sceneEnd !== undefined && timeMs > sceneEnd + 0.5)
    return fail("the playhead is past the scene's duration");
  const retimed = retimeAnimation(source, selector, name, {
    duration: timeMs - t.delay,
  });
  if (!retimed.ok) return retimed;
  const cur = parseCurrent(retimed.source);
  if (typeof cur === "string") return fail(cur);
  // The duration as written (a seconds value rounds to 10ms).
  const now = timingFor(cur.sheet, selector, name);
  const grown = cur.sheet.keyframes.find((k) => k.name === name);
  if (typeof now === "string" || !grown)
    return fail("could not lengthen the track");
  const k = t.duration / now.duration;
  // Each stop keeps its time; a stop at 100% stays as the hold to the new end.
  const splices = grown.blocks.map((b): Splice => {
    const at = b.selectors.filter((s) => !approxPct(s, 100));
    const ends = b.selectors.length > at.length;
    const sels = at.map((s) => round2(s * k));
    if (ends) sels.push(...(at.length ? [] : [round2(100 * k)]), 100);
    return {
      start: b.selectorSpan.start,
      end: b.selectorSpan.end,
      text: sels.map((s) => `${s}%`).join(", "),
    };
  });
  const rescaled = commitValidated(
    applySplices(retimed.source, splices),
    cur.errs,
  );
  if (!rescaled.ok) return rescaled;
  return upsertKeyframeAt(rescaled.source, name, property, 1, value);
}

// --- addAnimation -------------------------------------------------------------

/** Working length (ms) a scene with no length of its own is edited and keyed over. */
export const WORKING_LENGTH_MS = 3000;

/** Rewrite the authored `:root { duration }` to `ms`, in the unit it is written in. */
export function setSceneDuration(
  source: string,
  ms: number,
): TimelineEditResult {
  if (!(ms > 0)) return fail("the duration must be above 0");
  const was = getDeclarations(source, ":root")?.find(
    (d) => d.property === "duration",
  );
  if (!was) return fail("the scene has no duration of its own");
  return setDeclaration(
    source,
    ":root",
    "duration",
    formatTime(Math.round(ms), unitOf(was.value)),
  );
}

/** Options for a new animation: `lengthMs` is the scene's current length (no `:root { duration }`); `from` keys a property with no static value, and allows t = 0. */
export interface AddAnimationOpts {
  lengthMs?: number;
  from?: string;
}

/** Animate `property` from its static value (or `from`) to `value` at `timeMs` (then hold) with a new `@keyframes`. */
export function addAnimation(
  source: string,
  selector: string,
  property: string,
  timeMs: number,
  rawValue: string,
  opts: AddAnimationOpts = {},
): TimelineEditResult {
  if (!isAnimatableProperty(property, rawValue))
    return fail(`'${property}' can't be animated`);
  const bad = checkValue(rawValue) ?? (opts.from && checkValue(opts.from));
  if (bad) return fail(bad);
  timeMs = Math.round(timeMs);
  const value = rawValue.trim();
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const existing = findAnimationFor(source, selector, property);
  if (existing)
    return fail(`'${property}' is already animated by '${existing}'`);
  if (!(timeMs > 0 || (opts.from !== undefined && timeMs === 0)))
    return fail("move the playhead past 0 to start an animation");
  // The scene's own length, so a first animation doesn't shrink the timeline to its key.
  const duration =
    cur.sheet.canvas?.duration ??
    Math.max(opts.lengthMs || WORKING_LENGTH_MS, Math.ceil(timeMs));
  if (timeMs > duration)
    return fail("the playhead is past the scene's duration");
  const resolved = resolveDeclarations(cur.sheet.rules, selector);
  if ("error" in resolved) return fail(resolved.error);
  const decls = resolved.declarations;
  // What plays now: the last shorthand, the symbol's included, and any longhand after it.
  const inherited = inheritedDeclarations(source, selector);
  const all = [...inherited, ...decls];
  const last = all.map((d) => d.property).lastIndexOf("animation");
  if (all.slice(last + 1).some((d) => d.property.startsWith("animation-")))
    return fail(
      `'${selector}' uses animation-* longhands; add the animation in the source`,
    );
  const fromSymbol = inherited.includes(all[last]) ? [all[last]] : [];
  const { keyframes } = cur.sheet;
  const taken = animationNames(
    source,
    fromSymbol,
    new Set(keyframes.map((k) => k.name)),
  ).find((n) =>
    keyframes.some((k) => k.name === n && animates(source, k, property)),
  );
  if (taken)
    return fail(
      `'${property}' is already animated by '${taken}', which comes from its symbol`,
    );

  const { base, state } = parseSelectorArg(selector);
  const built = builtNode(cur.sheet, base);
  if (typeof built === "string") return fail(built);
  if (built?.warped && !state) return fail(WARPED);
  const name = freshName(cur.sheet, editTrackStem(base, property));
  const pct = round2((timeMs / duration) * 100);
  const start =
    getDeclarations(source, selector)?.find(
      (d) => d.property === property || d.property === canonical(property),
    )?.value ?? opts.from?.trim();
  const stops =
    pct === 0
      ? [`0%, 100% { ${property}: ${value}; }`]
      : [
          // No start value: CSS's implicit 0% is the base value.
          ...(start !== undefined ? [`0% { ${property}: ${start}; }`] : []),
          `${pct === 100 ? "100%" : `${pct}%, 100%`} { ${property}: ${value}; }`,
        ];
  const block = `@keyframes ${name} {\n${stops.map((s) => `  ${s}\n`).join("")}}`;
  const lastKf = cur.sheet.keyframes[cur.sheet.keyframes.length - 1];
  const at = lastKf ? lastKf.span.end : source.trimEnd().length;
  const item = `${name} ${formatTime(duration, duration % 100 === 0 ? "s" : "ms")} linear`;

  const shorthand = decls.find((d) => d.property === "animation");
  let withAnim: string;
  if (shorthand) {
    withAnim = applySplices(source, [
      { start: at, end: at, text: `\n\n${block}` },
      {
        start: shorthand.valueSpan.end,
        end: shorthand.valueSpan.end,
        text: `, ${item}`,
      },
    ]);
  } else {
    const kfAdded = applySplices(source, [
      { start: at, end: at, text: `\n\n${block}` },
    ]);
    // An own `animation` replaces the symbol's, so the symbol's tracks are listed first.
    const kept = fromSymbol
      .map((d) => source.slice(d.valueSpan.start, d.valueSpan.end).trim())
      .filter((v) => v !== "none");
    const r = setDeclaration(
      kfAdded,
      selector,
      "animation",
      [...kept, item].join(", "),
    );
    if (!r.ok) return r;
    withAnim = r.source;
  }
  const r = commitValidated(withAnim, cur.errs);
  if (!r.ok) return r;
  return findAnimationFor(withAnim, selector, property) === name
    ? r
    : fail("the new animation did not apply cleanly; not applied");
}

// --- auto-key ----------------------------------------------------------------

/** One property edit: static with auto-key off, else a keyframe at `timeMs` (new animation when none drives it). */
export function propertyEdit(
  source: string,
  selector: string,
  property: string,
  value: string,
  opts: { autoKey: boolean; timeMs: number; lengthMs?: number },
): TimelineEditResult {
  if (!opts.autoKey) return setDeclaration(source, selector, property, value);
  const anim = findAnimationFor(source, selector, property);
  if (anim)
    return upsertKeyframe(source, selector, anim, property, opts.timeMs, value);
  if (!isAnimatableProperty(property, value) || opts.timeMs < 1)
    return setDeclaration(source, selector, property, value);
  return addAnimation(source, selector, property, opts.timeMs, value, {
    lengthMs: opts.lengthMs,
  });
}

/** Re-key an edit of `selector` (`prev` → `next`) at `timeMs`, one keyframe per changed value; null when it stays a static edit. */
export function autoKeyEdit(
  prev: string,
  next: string,
  selector: string,
  // `wrote`: the properties the edit set, so one put back to its static value still moves its key.
  opts: { timeMs: number; lengthMs?: number; wrote?: string[] },
): TimelineEditResult | null {
  const before = getDeclarations(prev, selector);
  const after = before && getDeclarations(next, selector);
  if (!before || !after) return null;
  const was = new Map(before.map((d) => [d.property, d.value]));
  const now = new Map(after.map((d) => [d.property, d.value]));
  const changed = [...now].filter(
    ([p, v]) =>
      was.get(p) !== v ||
      (opts.wrote?.includes(p) && findAnimationFor(prev, selector, p)),
  );
  if (!changed.length || [...was.keys()].some((p) => !now.has(p))) return null;
  let src = prev;
  for (const [property, value] of changed) {
    const r = propertyEdit(src, selector, property, value, {
      autoKey: true,
      ...opts,
    });
    if (!r.ok) return r;
    src = r.source;
  }
  return { ok: true, source: src };
}

/** A property's value at the playhead as source text, given its static value; null when it can't be read. */
export type Pose = (property: string, staticValue: string) => string | null;

/** `selector`'s declarations as edited at `timeMs`: a keyed property reads its stop there, else `live`. */
// NOTE: `:state()` rules and properties with no static declaration show the static value.
export function declarationsAt(
  source: string,
  selector: string,
  timeMs: number,
  live?: Pose,
): { property: string; value: string }[] | null {
  const decls = getDeclarations(source, selector);
  const cur = parseCurrent(source);
  if (!decls || typeof cur === "string" || selector.includes(":state("))
    return decls;
  return decls.map((d) => {
    const anim = findAnimationFor(source, selector, d.property);
    const timing = anim && timingFor(cur.sheet, selector, anim);
    if (!anim || !timing || typeof timing === "string") return d;
    const at = offsetAtTime(timing, Math.round(timeMs));
    const k =
      "error" in at ? null : readKeyframe(source, anim, d.property, at.offset);
    const value =
      k && k.property === d.property ? k.value : live?.(d.property, d.value);
    return value ? { ...d, value } : d;
  });
}

// --- add keyframe from a layer row ------------------------------------------

// Values of common properties an element has when its rule doesn't declare them.
const IMPLICIT: Record<string, string> = {
  translate: "0px 0px",
  scale: "1",
  rotate: "0deg",
  opacity: "1",
};
// Menu order; any other animatable declaration follows in source order.
const KEY_ORDER = [
  "translate",
  "x",
  "y",
  "cx",
  "cy",
  "scale",
  "rotate",
  "transform",
  "opacity",
  "fill",
  "stroke",
  "stroke-width",
  "width",
  "height",
  "r",
  "rx",
  "ry",
  "d",
];
const NOT_KEYABLE = /^(type|animation|transition|z-index|visible-)/;

export interface KeyableProperty {
  property: string;
  /** The element's current static value, which the first keyframe holds. */
  value: string;
  /** Why it can't be keyed from here. */
  disabled?: string;
}

/** Properties a layer row can add a keyframe for: animatable, not yet keyed on `selector`, with their current value. */
export function keyableProperties(
  source: string,
  selector: string,
): KeyableProperty[] | string {
  const decls = getDeclarations(source, selector);
  if (!decls) return `no rule for '${selector}'`;
  const cur = parseCurrent(source);
  if (typeof cur === "string") return cur;
  const resolved = resolveDeclarations(cur.sheet.rules, selector);
  if ("error" in resolved) return resolved.error;
  const known = cur.sheet.keyframes;
  const keyed = new Set<string>();
  for (const n of animationNames(
    source,
    resolved.declarations,
    new Set(known.map((k) => k.name)),
  ))
    for (const b of known.find((k) => k.name === n)?.blocks ?? [])
      for (const d of b.declarations) {
        keyed.add(d.property);
        keyed.add(written(source, d));
      }
  const values = new Map<string, string>();
  const hasTransform = decls.some((d) => d.property === "transform");
  for (const [p, v] of Object.entries(IMPLICIT))
    if (!hasTransform || p === "opacity") values.set(p, v);
  for (const d of decls) values.set(d.property, d.value);
  const rank = (p: string) => {
    const i = KEY_ORDER.indexOf(p);
    return i === -1 ? KEY_ORDER.length : i;
  };
  return [...values]
    .filter(
      ([p, v]) =>
        !NOT_KEYABLE.test(p) &&
        !keyed.has(p) &&
        !keyed.has(canonical(p)) &&
        isAnimatableProperty(p, v),
    )
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([property, value]) =>
      /\b(var|input)\(/.test(value)
        ? { property, value, disabled: "bound to var()/input()" }
        : { property, value },
    );
}

/** Key `property` at `timeMs` holding `value`: into the animation already driving its family, else a new one from 0%. */
export function addKeyframe(
  source: string,
  selector: string,
  property: string,
  value: string,
  timeMs: number,
  lengthMs?: number,
): TimelineEditResult {
  const anim = findAnimationFor(source, selector, property);
  if (!anim)
    return addAnimation(source, selector, property, timeMs, value, {
      lengthMs,
      from: value,
    });
  const users = keyframesUsers(source, anim);
  if (users.length > 1)
    return fail(
      `@keyframes '${anim}' is shared by ${users.join(", ")}; make it unique first`,
    );
  const r = upsertKeyframe(source, selector, anim, property, timeMs, value);
  if (!r.ok) return r;
  // A property new to this animation also starts at 0% and holds its last key.
  const cur = parseCurrent(r.source);
  const kf =
    typeof cur === "string"
      ? undefined
      : cur.sheet.keyframes.find((k) => k.name === anim);
  if (!kf) return r;
  const st = holdState(r.source, kf, property);
  if (st.ends.length) return r;
  const start = kf.blocks.some((b) =>
    b.selectors.some((x) => approxPct(x, 0) && ownDecl(r.source, b, property)),
  )
    ? r
    : upsertStop(r.source, anim, property, 0, value.trim());
  return start.ok ? rehold(start.source, anim, property, source) : start;
}
