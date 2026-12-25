import {
  type Diagnostic,
  NAMED_COLOR_RGB,
  offsetToLineCol,
  parse,
  type StyleSheet,
} from "@popkorn/parser";
import {
  buildSceneGraph,
  computeWorldMatrix,
  type Matrix3x3,
  type SceneNode,
  transformPoint,
} from "@popkorn/player";
import { readDocs, type ToolOutput } from "./agent-defs";
import { applyEdits } from "./edits";
import type { ExportTarget } from "./export-target";

export type ToolContext = {
  getSource(): string;
  commit(next: string): void;
  // Marks the start of a new agent request (announce with `request`).
  startTurn?: () => void;
  // Workspace export target; defaults to "lottie" when omitted.
  getExportTarget?: () => ExportTarget;
  // What a Lottie export of the scene would drop; render_frames reports it.
  lottieWarnings?: (source: string) => Promise<string[]>;
  // Currently selected element selector from canvas or timeline (e.g. "#ball").
  getSelection?: () => string | null;
  // Optional curated gallery scenes for the read_example tool. Absent (the
  // default) → the tool reports that no examples are available.
  examples?: { name: string; source: string }[];
  // Browser-only render_frames backend; absent → the tool reports it's unavailable.
  renderFrames?: (
    source: string,
    args: Record<string, unknown>,
  ) => Promise<ToolOutput>;
};

// ----------------------------------------------------------------------------
// Outline scanner
//
// A brace-depth scanner over the raw text — deliberately NOT the parser/AST, so
// the outline stays cheap and survives sources that don't fully parse. It honors
// /* */ comments and single/double-quoted strings so braces inside them don't
// count toward nesting.
// ----------------------------------------------------------------------------

type TopItem =
  | { kind: "decl"; prop: string }
  | {
      kind: "block";
      header: string;
      inner: string;
      startLine: number;
      endLine: number;
    };

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

// Shared comment/string skipping — the palette scanner (stripNonCode) and the
// line-aware outline scanner (scanTop) both consume these so the "what counts
// as code" rule lives in one place. `onNewline` lets a caller track line
// numbers; omit it when line position doesn't matter.
function skipComment(text: string, i: number, onNewline?: () => void): number {
  i += 2; // past /*
  const n = text.length;
  while (i < n && !(text[i] === "*" && text[i + 1] === "/")) {
    if (text[i] === "\n") onNewline?.();
    i++;
  }
  return i + 2; // past */ (overshoot on unterminated is harmless — clamped by i<n)
}
function skipString(text: string, i: number, onNewline?: () => void): number {
  const q = text[i];
  const n = text.length;
  i++;
  while (i < n && text[i] !== q) {
    if (text[i] === "\\") {
      i++;
      if (i < n) {
        if (text[i] === "\n") onNewline?.();
        i++;
      }
      continue;
    }
    if (text[i] === "\n") onNewline?.();
    i++;
  }
  return i < n ? i + 1 : i; // past closing quote
}

function declProp(buf: string): string {
  const colon = buf.indexOf(":");
  if (colon === -1) return "";
  const prop = buf.slice(0, colon).trim();
  return /^--?[a-zA-Z][\w-]*$|^[a-zA-Z][\w-]*$/.test(prop) ? prop : "";
}

// Scan the top level of `text`: emit declarations and balanced `{}` blocks in
// document order. Line numbers are 1-indexed and offset by `baseLine`.
function scanTop(text: string, baseLine = 1): TopItem[] {
  const items: TopItem[] = [];
  const n = text.length;
  let i = 0;
  let line = baseLine;

  const eatComment = () => {
    i = skipComment(text, i, () => line++);
  };
  const eatString = () => {
    i = skipString(text, i, () => line++);
  };

  let buf = "";
  let bufStartLine = line;
  let haveStart = false;

  const flushDecl = () => {
    const prop = declProp(buf);
    if (prop) items.push({ kind: "decl", prop });
    buf = "";
    haveStart = false;
  };

  while (i < n) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "*") {
      eatComment();
      continue;
    }
    if (c === '"' || c === "'") {
      if (!haveStart) {
        bufStartLine = line;
        haveStart = true;
      }
      const start = i;
      eatString();
      buf += text.slice(start, i);
      continue;
    }
    if (c === ";") {
      flushDecl();
      i++;
      continue;
    }
    if (c === "{") {
      const header = normalizeWs(buf);
      const headerLine = haveStart ? bufStartLine : line;
      i++; // past {
      const innerStartIdx = i;
      let depth = 1;
      while (i < n && depth > 0) {
        const d = text[i];
        if (d === "/" && text[i + 1] === "*") {
          eatComment();
          continue;
        }
        if (d === '"' || d === "'") {
          eatString();
          continue;
        }
        if (d === "{") {
          depth++;
          i++;
          continue;
        }
        if (d === "}") {
          depth--;
          i++;
          continue;
        }
        if (d === "\n") line++;
        i++;
      }
      const closeIdx = depth === 0 ? i - 1 : i;
      const inner = text.slice(innerStartIdx, closeIdx);
      items.push({
        kind: "block",
        header,
        inner,
        startLine: headerLine,
        endLine: line,
      });
      buf = "";
      haveStart = false;
      continue;
    }
    if (c === "\n") {
      line++;
      buf += c;
      i++;
      continue;
    }
    if (!haveStart && !/\s/.test(c)) {
      bufStartLine = line;
      haveStart = true;
    }
    buf += c;
    i++;
  }
  flushDecl(); // trailing semicolon-less declaration
  return items;
}

function topBlocks(source: string): Extract<TopItem, { kind: "block" }>[] {
  return scanTop(source).filter(
    (it): it is Extract<TopItem, { kind: "block" }> => it.kind === "block",
  );
}

function truncateList(names: string[], max: number): string {
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")}, …(+${names.length - max})`;
}

function summarize(block: Extract<TopItem, { kind: "block" }>): string {
  const items = scanTop(block.inner);
  if (/^@keyframes\b/.test(block.header)) {
    // Animated property names across all keyframe steps. animation-timing-function
    // is easing metadata, not an animated channel — NOTE: excluded on purpose.
    const props: string[] = [];
    for (const it of items) {
      if (it.kind !== "block") continue;
      for (const d of scanTop(it.inner)) {
        if (
          d.kind === "decl" &&
          d.prop !== "animation-timing-function" &&
          !props.includes(d.prop)
        ) {
          props.push(d.prop);
        }
      }
    }
    return props.length ? `animates ${truncateList(props, 10)}` : "(empty)";
  }
  const props: string[] = [];
  let nested = 0;
  for (const it of items) {
    if (it.kind === "decl") {
      if (!props.includes(it.prop)) props.push(it.prop);
    } else {
      nested++;
    }
  }
  const parts: string[] = [];
  if (props.length) parts.push(truncateList(props, 10));
  if (nested) parts.push(`${nested} nested`);
  return parts.join("; ") || "(empty)";
}

// ----------------------------------------------------------------------------
// Palette scan
//
// Colors used in the scene, most-frequent first — the recolor/swap-palette
// hint. Runs over code with comments and strings stripped (stripNonCode), so
// `content: "gold"` and commented-out colors never count.
// ----------------------------------------------------------------------------

// Return `text` with /* */ comments and quoted strings blanked to a space, so
// braces/colons/colors inside them don't count. Mirrors scanTop's skipping via
// the shared skipComment/skipString.
function stripNonCode(text: string): string {
  const n = text.length;
  let out = "";
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "*") {
      i = skipComment(text, i);
      out += " ";
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipString(text, i);
      out += " ";
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const HEX_RE =
  /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;
const FN_RE = /\b(rgba?|hsla?)\(([^()]*)\)/gi;
const HEX_FULL =
  /^#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})$/;
const FN_FULL = /^(?:rgba?|hsla?)\([^)]*\)$/i;
const COLOR_PROPS = new Set(["fill", "stroke", "background"]);
const PALETTE_CAP = 24;

// Canonical spelling of an rgb()/hsl() call: lowercase name, args trimmed and
// comma-joined with ", " — so `rgb(255,230,109)` and `rgb(255, 230, 109)`
// count as one.
function canonFn(name: string, args: string): string {
  const parts = args
    .split(",")
    .map((s) => normalizeWs(s))
    .join(", ");
  return `${name.toLowerCase()}(${parts})`;
}

function isColorValue(v: string): boolean {
  return (
    HEX_FULL.test(v) || FN_FULL.test(v) || NAMED_COLOR_RGB.has(v.toLowerCase())
  );
}

// Append a `Palette:` line to the outline, or nothing if the scene has no
// colors. Entries: `#hex ×N`, `rgb(...) ×N`, `name ×N`, and color custom
// properties as `--brand: #e94560 (var, ×N uses)`.
function paletteLine(source: string): string | null {
  const code = stripNonCode(source);

  // {key → {text, count, order}} for literal colors; insertion order = first
  // seen, which we lean on for stable tie-breaking.
  type Entry = { text: string; count: number; order: number };
  const counts = new Map<string, Entry>();
  let order = 0;
  const bump = (key: string, display: string) => {
    const hit = counts.get(key);
    if (hit) hit.count++;
    else counts.set(key, { text: display, count: 1, order: order++ });
  };
  const scanNamed = (val: string) => {
    for (const m of val.matchAll(/[a-zA-Z]+/g)) {
      const lower = m[0].toLowerCase();
      if (NAMED_COLOR_RGB.has(lower)) bump(lower, m[0]);
    }
  };

  // Custom-property color defs become distinct `--name (var, ×uses)` entries;
  // their values are excluded from the literal scan so they aren't double-shown.
  const varEntries: Entry[] = [];
  const useCounts = new Map<string, number>();
  for (const [, name] of code.matchAll(/var\(\s*(--[\w-]+)\s*\)/g))
    useCounts.set(name, (useCounts.get(name) ?? 0) + 1);
  for (const m of code.matchAll(/(?<![\w-])(--[\w-]+)\s*:\s*([^;{}]*)/g)) {
    const name = m[1];
    const val = normalizeWs(m[2]);
    if (!isColorValue(val)) continue;
    const uses = useCounts.get(name) ?? 0;
    varEntries.push({
      text: `${name}: ${val} (var, ×${uses} uses)`,
      count: uses,
      order: order++,
    });
  }

  // Literal hex + rgb()/hsl() anywhere in code, minus custom-property def values.
  const literalText = code.replace(/(?<![\w-])--[\w-]+\s*:\s*[^;{}]*/g, " ");
  for (const m of literalText.matchAll(HEX_RE)) {
    const hex = m[0].toLowerCase();
    bump(hex, hex);
  }
  for (const m of literalText.matchAll(FN_RE)) {
    const canon = canonFn(m[1], m[2]);
    bump(canon, canon);
  }

  // Named colors only in color-bearing positions: the value of fill/stroke/
  // background, or the args of a gradient/drop-shadow anywhere else.
  for (const m of code.matchAll(/(?<![\w-])([\w-]+)\s*:\s*([^;{}]*)/g)) {
    const prop = m[1].toLowerCase();
    const val = m[2];
    if (COLOR_PROPS.has(prop)) {
      scanNamed(val);
    } else {
      for (const g of val.matchAll(
        /(?:linear-gradient|radial-gradient|drop-shadow)\(([^()]*)/gi,
      )) {
        scanNamed(g[1]);
      }
    }
  }

  const literalEntries = [...counts.values()].map((e) => ({
    text: `${e.text} ×${e.count}`,
    count: e.count,
    order: e.order,
  }));
  const all = [...literalEntries, ...varEntries];
  if (all.length === 0) return null;
  // Most-frequent first; stable sort keeps first-seen order for ties.
  all.sort((a, b) => b.count - a.count || a.order - b.order);
  const shown = all.slice(0, PALETTE_CAP);
  const omitted = all.length - shown.length;
  let line = `Palette: ${shown.map((e) => e.text).join(", ")}`;
  if (omitted > 0) line += ` (+${omitted} more)`;
  return line;
}

export function buildOutline(source: string): string {
  const totalLines = source === "" ? 0 : source.split("\n").length;
  const bytes = new TextEncoder().encode(source).length;
  const blocks = topBlocks(source);
  const lines = [
    `Scene: ${totalLines} lines, ${bytes} bytes, ${blocks.length} top-level rules`,
  ];
  for (const b of blocks) {
    lines.push(`${b.header}  L${b.startLine}–${b.endLine}  ${summarize(b)}`);
  }
  const palette = paletteLine(source);
  if (palette) lines.push(palette);
  return lines.join("\n");
}

// ----------------------------------------------------------------------------
// Line helpers
// ----------------------------------------------------------------------------

function numberLines(lines: string[], from1: number): string {
  return lines.map((l, idx) => `${from1 + idx}\t${l}`).join("\n");
}

// Per-line "has code" flags: false for blank lines and lines that are wholly
// inside /* */ comments (block-comment state carries across lines; strings do
// not, matching the DSL where quoted values stay on one line). Drives
// read_rules' leading-comment attachment. Kept line-oriented on purpose — the
// offset-based skipComment/stripNonCode collapse multi-line comments to one
// space, which would desync line numbers.
function codeLineFlags(source: string): boolean[] {
  const lines = source.split("\n");
  const flags = new Array<boolean>(lines.length).fill(false);
  let inComment = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let hasCode = false;
    let inStr: string | null = null;
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (inComment) {
        if (c === "*" && line[j + 1] === "/") {
          inComment = false;
          j++;
        }
        continue;
      }
      if (inStr) {
        if (c === "\\") j++;
        else if (c === inStr) inStr = null;
        continue;
      }
      if (c === "/" && line[j + 1] === "*") {
        inComment = true;
        j++;
        continue;
      }
      if (c === '"' || c === "'") {
        inStr = c;
        continue;
      }
      if (!/\s/.test(c)) hasCode = true;
    }
    flags[i] = hasCode;
  }
  return flags;
}

// ----------------------------------------------------------------------------
// Tool executors — every one returns a string, never throws.
// ----------------------------------------------------------------------------

const READ_LINES_CAP = 400;
const SEARCH_MATCH_CAP = 30;

function toolGetOutline(ctx: ToolContext): string {
  const target = ctx.getExportTarget?.() ?? "lottie";
  const targetLine =
    target === "lottie"
      ? "Export target: Lottie (avoid interactive states, transition, input(), images, emoji, conic gradients, box-shadow, non-blur/drop-shadow filters)"
      : "Export target: Popkorn player (all features supported)";
  const selected = ctx.getSelection?.();
  const selLine = selected
    ? `\nSelected: ${selected} (selected by the user on the canvas or timeline; "this one" refers to it)`
    : "";
  return `${buildOutline(ctx.getSource())}\n${targetLine}${selLine}`;
}

function toolReadRules(
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const selectors = args.selectors;
  if (
    !Array.isArray(selectors) ||
    selectors.some((s) => typeof s !== "string")
  ) {
    return "Error: read_rules needs { selectors: string[] }.";
  }
  const source = ctx.getSource();
  const blocks = topBlocks(source);
  const srcLines = source.split("\n");
  const codeLines = codeLineFlags(source);
  const out: string[] = [];
  const missing: string[] = [];
  for (const raw of selectors as string[]) {
    const want = normalizeWs(raw);
    const block = blocks.find((b) => b.header === want);
    if (!block) {
      const near = blocks
        .map((b) => b.header)
        .filter(
          (h) =>
            h.includes(want) ||
            want.includes(h) ||
            h.split(" ")[0] === want.split(" ")[0],
        );
      const hint = near.length
        ? `did you mean: ${near.join(", ")}`
        : `known rules: ${blocks.map((b) => b.header).join(", ")}`;
      missing.push(`Rule "${raw}" not found — ${hint}`);
      continue;
    }
    // Attach the doc comment: walk upward through the contiguous run of
    // comment/blank lines directly above the header, stopping at the previous
    // top-level rule's closing line (its brace stays with it) or any code.
    let floor = 0;
    for (const other of blocks) {
      if (other.endLine < block.startLine && other.endLine > floor) {
        floor = other.endLine;
      }
    }
    let start = block.startLine;
    for (let ln = block.startLine - 1; ln > floor && !codeLines[ln - 1]; ln--) {
      start = ln;
    }
    const body = srcLines.slice(start - 1, block.endLine);
    out.push(numberLines(body, start));
  }
  return [...out, ...missing].join("\n\n");
}

function toolReadLines(
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const start = args.start;
  const end = args.end;
  if (typeof start !== "number" || typeof end !== "number") {
    return "Error: read_lines needs { start: number, end: number }.";
  }
  const srcLines = ctx.getSource().split("\n");
  const total = srcLines.length;
  const from = Math.max(1, Math.floor(start));
  let to = Math.min(total, Math.floor(end));
  if (to < from)
    return `Error: read_lines end (${end}) is before start (${start}).`;
  if (to - from + 1 > READ_LINES_CAP) to = from + READ_LINES_CAP - 1;
  return numberLines(srcLines.slice(from - 1, to), from);
}

function toolSearch(args: Record<string, unknown>, ctx: ToolContext): string {
  const query = args.query;
  if (typeof query !== "string" || query === "") {
    return "Error: search needs a non-empty { query: string }.";
  }
  const isRegex = args.isRegex === true;
  let test: (line: string) => boolean;
  if (isRegex) {
    try {
      const re = new RegExp(query);
      test = (line) => re.test(line);
    } catch (e) {
      return `Error: invalid regex — ${e instanceof Error ? e.message : String(e)}`;
    }
  } else {
    test = (line) => line.includes(query);
  }
  const srcLines = ctx.getSource().split("\n");
  const hits: number[] = [];
  for (let i = 0; i < srcLines.length; i++) {
    if (test(srcLines[i])) hits.push(i);
  }
  if (hits.length === 0) return `No matches for ${JSON.stringify(query)}.`;

  const shown = hits.slice(0, SEARCH_MATCH_CAP);
  const omitted = hits.length - shown.length;

  // Merge ±2 context windows that overlap.
  const ranges: Array<[number, number]> = [];
  for (const i of shown) {
    const lo = Math.max(0, i - 2);
    const hi = Math.min(srcLines.length - 1, i + 2);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else ranges.push([lo, hi]);
  }
  const groups = ranges.map(([lo, hi]) =>
    numberLines(srcLines.slice(lo, hi + 1), lo + 1),
  );
  let result = groups.join("\n--\n");
  if (omitted > 0) {
    result += `\n\n(${hits.length} matches; showing first ${shown.length}, ${omitted} omitted)`;
  }
  return result;
}

// ----------------------------------------------------------------------------
// Render-truth feedback
//
// After a parse-valid edit, we compare each same-id node's WORLD placement
// before vs after so a silently-broken scene (e.g. a rect→path swap that drops
// the type-gated `x`, or a keyword transform-origin that collapses to (0,0) on
// a path) reports a warning instead of a false success.
//
// NOTE: compares BASE world placement (post-buildSceneGraph, pre-animation).
// Sampling t=0 animation state from outside the render loop is awkward, and the
// base pose is exactly what geometry / transform-origin bugs corrupt — so it's
// the honest, pure-math proxy. Ceiling: an edit that only misplaces a node
// mid-animation (base pose intact) won't be flagged.
// ----------------------------------------------------------------------------

type Pt = { x: number; y: number };

// A cheap per-shape reference point in LOCAL space. For paths we take the first
// M coordinate (pure math — avoids Path2D/canvas bounds, so it works in bun).
function localAnchor(node: SceneNode): Pt {
  const sd = node.shapeData;
  switch (sd.type) {
    case "rect":
    case "image":
      return { x: sd.x + sd.width / 2, y: sd.y + sd.height / 2 };
    case "circle":
    case "ellipse":
    case "star":
    case "polygon":
      return { x: sd.cx, y: sd.cy };
    case "text":
      return { x: sd.x, y: sd.y };
    case "path": {
      const m = sd.commands.find((c) => c.type === "M");
      return m ? { x: m.x, y: m.y } : { x: 0, y: 0 };
    }
    default:
      return { x: 0, y: 0 }; // group
  }
}

// Walk the tree, recording each identified node's world-space anchor point.
function collectPlacements(root: SceneNode): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const walk = (node: SceneNode, parentWorld: Matrix3x3) => {
    const world = computeWorldMatrix(node, parentWorld);
    if (node.id) {
      const a = localAnchor(node);
      out.set(node.id, transformPoint(world, a.x, a.y));
    }
    for (const child of node.children) walk(child, world);
  };
  // computeWorldMatrix defaults parentWorld to identity for the root call.
  walk(root, computeWorldMatrix(root));
  return out;
}

const MOVE_EPSILON = 0.5;
const MOVED_CAP = 8;
// A family of numbered ids larger than this is reported as one line.
const MOVED_FAMILY_MAX = 3;

/** `#dot-3`, `#dot-4` … share the family `dot-*`, as do their descendants' ids. */
const idFamily = (id: string): string => id.replace(/(?:-\d+)+(?=\.|$)/g, "-*");

// A warning line for same-id nodes whose base world placement moved, or "" when
// nothing moved (or a scene can't be built). Appended to an apply_edit success.
export function placementWarning(
  before: StyleSheet,
  after: StyleSheet,
  afterScene?: SceneNode,
): string {
  let a: Map<string, Pt>;
  let b: Map<string, Pt>;
  try {
    a = collectPlacements(buildSceneGraph(before));
    b = collectPlacements(afterScene ?? buildSceneGraph(after));
  } catch {
    return ""; // can't build one side — stay quiet rather than guess
  }
  const round = (n: number) => Math.round(n);
  const families = new Map<string, string[]>();
  for (const [id, pa] of a) {
    const pb = b.get(id);
    if (!pb) continue; // node removed by the edit — expected, not a move
    if (Math.hypot(pa.x - pb.x, pa.y - pb.y) > MOVE_EPSILON) {
      const key = idFamily(id);
      const line = `#${id} (${round(pa.x)},${round(pa.y)})->(${round(pb.x)},${round(pb.y)})`;
      const family = families.get(key);
      if (family) family.push(line);
      else families.set(key, [line]);
    }
  }
  if (families.size === 0) return "";
  const entries = [...families].flatMap(([key, lines]) =>
    lines.length > MOVED_FAMILY_MAX
      ? [`#${key} ×${lines.length}, e.g. ${lines[0]}`]
      : lines,
  );
  const moved = entries.slice(0, MOVED_CAP);
  if (entries.length > MOVED_CAP)
    moved.push(`…${entries.length - MOVED_CAP} more`);
  return `\nWarning: nodes moved: ${moved.join("; ")}. If unintended, the edit broke placement — check type-gated geometry props and transform-origin.`;
}

const DIAGNOSTIC_CAP = 8;

// Parser diagnostics the edit introduced (unknown/unsupported properties with
// did-you-mean, missing @keyframes/@define refs), line-numbered. Pre-existing
// ones are left out so an imported scene's noise doesn't drown the signal.
// NOTE: matched by code+message, so re-adding an identical mistake elsewhere
// in a scene that already has it goes unreported.
function newDiagnostics(
  before: Diagnostic[],
  after: Diagnostic[],
  next: string,
): string {
  const seen = new Map<string, number>();
  for (const d of before) {
    const k = `${d.code} ${d.message}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const fresh = after.filter((d) => {
    const k = `${d.code} ${d.message}`;
    const n = seen.get(k) ?? 0;
    if (n > 0) seen.set(k, n - 1);
    return n === 0;
  });
  if (fresh.length === 0) return "";
  const shown = fresh.slice(0, DIAGNOSTIC_CAP).map((d) => {
    const { line } = offsetToLineCol(next, d.start);
    return `- L${line} ${d.severity}: ${d.message}${d.hint ? ` ${d.hint}` : ""}`;
  });
  if (fresh.length > shown.length) {
    shown.push(`- …${fresh.length - shown.length} more`);
  }
  return `\nDiagnostics (these declarations do nothing as written; fix them):\n${shown.join("\n")}`;
}

function tryParse(source: string): StyleSheet | null {
  try {
    return parse(source);
  } catch {
    return null;
  }
}

/** What a Lottie export would drop, for a Lottie-target scene. */
async function lottieExportWarnings(ctx: ToolContext): Promise<string> {
  if (!ctx.lottieWarnings || (ctx.getExportTarget?.() ?? "lottie") !== "lottie")
    return "";
  try {
    const warnings = await ctx.lottieWarnings(ctx.getSource());
    if (warnings.length === 0) return "";
    const shown = warnings.slice(0, DIAGNOSTIC_CAP).map((w) => `- ${w}`);
    if (warnings.length > shown.length) {
      shown.push(`- …${warnings.length - shown.length} more`);
    }
    return `\nLottie export warnings (target is Lottie; these features work as-is on the Popkorn player):\n${shown.join("\n")}`;
  } catch {
    return "\nThe Lottie export check didn't finish, so export warnings are unknown.";
  }
}

// Problems only the scene build sees: one the player can't show at all, or
// keyframes the edit made it step through. Pre-existing ones are left out.
function buildReport(
  before: StyleSheet | null,
  after: StyleSheet,
): { scene?: SceneNode; text: string } {
  const warnings: string[] = [];
  let scene: SceneNode;
  try {
    scene = buildSceneGraph(after, (w) => warnings.push(w));
  } catch (e) {
    return {
      text: `\nError: the scene parses but does not build, so the player shows nothing: ${
        e instanceof Error ? e.message : String(e)
      }. Fix this next.`,
    };
  }
  if (warnings.length === 0) return { scene, text: "" };
  const old = new Set<string>();
  try {
    if (before) buildSceneGraph(before, (w) => old.add(w));
  } catch {
    // An unbuildable scene has no earlier warnings to leave out.
  }
  const fresh = warnings.filter((w) => !old.has(w));
  const shown = fresh.slice(0, DIAGNOSTIC_CAP).map((w) => `- ${w}`);
  if (fresh.length > shown.length)
    shown.push(`- …${fresh.length - shown.length} more`);
  return {
    scene,
    text: fresh.length ? `\nScene warnings:\n${shown.join("\n")}` : "",
  };
}

// Parses `next` once, commits it, and reports new diagnostics and moved nodes.
function commitValidated(
  next: string,
  ctx: ToolContext,
  verb: string,
  before: StyleSheet | null,
): string {
  let sheet: StyleSheet;
  try {
    sheet = parse(next);
  } catch (e) {
    return `Edit rejected — resulting scene failed to parse: ${
      e instanceof Error ? e.message : String(e)
    }`;
  }
  ctx.commit(next);
  const lines = next === "" ? 0 : next.split("\n").length;
  const diags = newDiagnostics(
    before?.diagnostics ?? [],
    sheet.diagnostics,
    next,
  );
  const { scene, text: built } = buildReport(before, sheet);
  const moved = before && scene ? placementWarning(before, sheet, scene) : "";
  return `${verb}. Scene is now ${lines} lines.${diags}${built}${moved}`;
}

function closestRegion(srcLines: string[], idx: number, span: number): string {
  const lo = Math.max(0, idx - span);
  const hi = Math.min(srcLines.length - 1, idx + span);
  const region = numberLines(srcLines.slice(lo, hi + 1), lo + 1);
  return `Search text didn't match exactly. Closest region (copy EXACTLY, including whitespace):\n${region}`;
}

// Line index whose whitespace-stripped run first contains `probe` (also
// whitespace-stripped). Concatenates stripped lines, remembering each char's
// origin line, so a match spanning a line break still resolves to a start line.
function looseProbeLine(probe: string, srcLines: string[]): number {
  let stripped = "";
  const originLine: number[] = [];
  for (let i = 0; i < srcLines.length; i++) {
    for (const ch of srcLines[i].replace(/\s+/g, "")) {
      stripped += ch;
      originLine.push(i);
    }
  }
  const at = stripped.indexOf(probe);
  return at === -1 ? -1 : originLine[at];
}

// A failed single/replace-all edit: instead of "didn't match", show the closest
// source region (verbatim, line-numbered) or, for a non-unique single match,
// how many hits and where. NOTE: cheap heuristics — a trimmed line-equality
// anchor, then a whitespace-insensitive first-40-char probe. It won't find a
// region whose first non-blank line was itself reworded; the agent should fall
// back to read_rules/search then.
function applyEditDiagnostic(
  search: string,
  source: string,
  replaceAll: boolean,
): string {
  const srcLines = source.split("\n");

  // Non-unique single-match: count hits and report their lines.
  if (!replaceAll && search !== "") {
    const positions: number[] = [];
    let at = source.indexOf(search);
    while (at !== -1) {
      positions.push(at);
      at = source.indexOf(search, at + search.length);
    }
    if (positions.length > 1) {
      const lines = positions.map((p) => offsetToLineCol(source, p).line);
      return `Search text matched ${positions.length} times (line${lines.length === 1 ? "" : "s"} ${lines.join(", ")}). Add surrounding context to make it unique, or set replace_all to change all ${positions.length}.`;
    }
  }

  // No match: anchor on the first non-blank line, trimmed.
  const searchLines = search.split("\n");
  const firstNonBlank = searchLines.find((l) => l.trim() !== "");
  const span = searchLines.length + 2;
  if (firstNonBlank !== undefined) {
    const anchor = firstNonBlank.trim();
    const idx = srcLines.findIndex((l) => l.trim() === anchor);
    if (idx !== -1) return closestRegion(srcLines, idx, span);
    const probe = search.replace(/\s+/g, "").slice(0, 40);
    if (probe) {
      const near = looseProbeLine(probe, srcLines);
      if (near !== -1) return closestRegion(srcLines, near, span);
    }
  }
  return "Search text didn't match, and no similar region was found. Read the current source with read_rules or search, then copy the target text verbatim.";
}

function toolApplyEdit(
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const batch = args.edits !== undefined;
  if (batch && (args.search !== undefined || args.replace !== undefined))
    return "Error: apply_edit takes either `edits` or a single search/replace, not both.";
  const list: unknown = batch ? args.edits : [args];
  const isEdit = (e: unknown): e is Record<string, unknown> =>
    typeof (e as Record<string, unknown> | null)?.search === "string" &&
    typeof (e as Record<string, unknown>).replace === "string";
  if (!Array.isArray(list) || list.length === 0 || !list.every(isEdit))
    return "Error: apply_edit needs { search: string, replace: string }, or { edits: [{ search, replace }, …] }.";

  const source = ctx.getSource();
  let next = source;
  let replaced = 0;
  for (const [i, e] of list.entries()) {
    const search = e.search as string;
    const replaceAll = e.replace_all === true;
    const res = applyEdits(next, [
      { search, replace: e.replace as string, replaceAll },
    ]);
    if (!res.ok) {
      const why = applyEditDiagnostic(search, next, replaceAll);
      if (!batch) return why;
      const shifted =
        i > 0 ? " Line numbers below count the edits before it." : "";
      return `Edit block ${i + 1} of ${list.length} failed, so none were applied.${shifted}\n${why}`;
    }
    next = res.result;
    replaced += res.counts[0];
  }
  const verb = batch
    ? `${list.length} edit${list.length === 1 ? "" : "s"} applied`
    : args.replace_all === true
      ? `Edit applied (${replaced} occurrence${replaced === 1 ? "" : "s"})`
      : "Edit applied";
  return commitValidated(next, ctx, verb, tryParse(source));
}

// Every gallery scene opens with an `/* Author: … */` line and then a header
// comment whose first line names the scene and the features it demonstrates
// ("Symbols — one @define, many stars; a comet rides a motion path"). That line
// IS the feature index the agent picks by, so a scene can be merged or renamed
// without stranding a lookup on its filename. Scenes are free to omit it — they
// just list bare.
function exampleSummary(source: string): string {
  for (const [, body] of source.matchAll(/\/\*([\s\S]*?)\*\//g)) {
    const line = body
      .split("\n")
      .map((l) => l.replace(/^\s*\*?\s*/, "").trim())
      .find(Boolean);
    if (!line || /^Author\b/i.test(line)) continue;
    return line.length > 120 ? `${line.slice(0, 117)}…` : line;
  }
  return "";
}

function exampleIndex(examples: { name: string; source: string }[]): string {
  return examples
    .map((e) => {
      const summary = exampleSummary(e.source);
      return summary ? `- ${e.name} — ${summary}` : `- ${e.name}`;
    })
    .join("\n");
}

function toolReadExample(
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const examples = ctx.examples ?? [];
  if (examples.length === 0) return "No examples available.";
  const name = args.name;
  if (typeof name !== "string" || name === "") {
    return `Available examples (name — what it demonstrates):\n${exampleIndex(examples)}\n\nCall read_example with a name to read one.`;
  }
  const hit = examples.find((e) => e.name === name);
  if (!hit) {
    return `Example "${name}" not found. Available examples:\n${exampleIndex(examples)}`;
  }
  return hit.source;
}

function toolRewriteScene(
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const css = args.css;
  if (typeof css !== "string") {
    return "Error: rewrite_scene needs { css: string }.";
  }
  // A rewrite owns every line, so all its diagnostics are new.
  return commitValidated(css, ctx, "Scene rewritten", null);
}

export function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  try {
    switch (name) {
      case "announce":
        if (args.request) ctx.startTurn?.();
        return "Shown in the workspace panel.";
      case "get_outline":
        return toolGetOutline(ctx);
      case "read_rules":
        return toolReadRules(args, ctx);
      case "read_lines":
        return toolReadLines(args, ctx);
      case "search":
        return toolSearch(args, ctx);
      case "read_docs":
        return readDocs(args);
      case "read_example":
        return toolReadExample(args, ctx);
      case "apply_edit":
        return toolApplyEdit(args, ctx);
      case "rewrite_scene":
        return toolRewriteScene(args, ctx);
      default:
        return `Error: unknown tool "${name}".`;
    }
  } catch (e) {
    return `Error running ${name}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** executeTool plus render_frames, the one async, image-returning tool. */
export async function executeToolAsync(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolOutput> {
  if (name !== "render_frames") return { text: executeTool(name, args, ctx) };
  if (!ctx.renderFrames) {
    return { text: "Error: render_frames isn't available in this session." };
  }
  const out = await ctx.renderFrames(ctx.getSource(), args);
  if (!out.images) return out;
  return { ...out, text: out.text + (await lottieExportWarnings(ctx)) };
}

export { TOOL_DEFS } from "./agent-defs";
