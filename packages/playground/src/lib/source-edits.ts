import {
  type Declaration,
  type KeyframeRule,
  parse,
  type Rule,
  type StateRule,
  type StyleSheet,
} from "@popkorn/parser";
import { buildSceneGraph } from "@popkorn/player";

// Span-based source edits. Each function re-parses the current source, locates
// the target node via AST spans, and splices the text in place, never
// regenerating unrelated regions. A result is only `ok` when the re-parse adds
// no error-severity diagnostic.

export type SourceEditResult =
  | { ok: true; source: string }
  | { ok: false; error: string };

// --- generic text-splice plumbing --------------------------------------------

export interface Splice {
  start: number;
  end: number;
  text: string;
}

/** Apply splices right-to-left so earlier offsets stay valid as we edit. */
export function applySplices(source: string, splices: Splice[]): string {
  let out = source;
  for (const s of [...splices].sort((a, b) => b.start - a.start))
    out = out.slice(0, s.start) + s.text + out.slice(s.end);
  return out;
}

export const fail = (error: string): SourceEditResult => ({ ok: false, error });

export const escapeRe = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

/** Start offset of the line containing `pos`. */
function lineStartOf(source: string, pos: number): number {
  let ls = pos;
  while (ls > 0 && source[ls - 1] !== "\n") ls--;
  return ls;
}

/** Leading whitespace of the line containing `pos`. */
export function indentAt(source: string, pos: number): string {
  return /^[ \t]*/.exec(source.slice(lineStartOf(source, pos)))![0];
}

// --- selector resolution -----------------------------------------------------

/** Canonical selector text for a rule, matching the timeline's node label. */
export function ruleSelText(rule: Rule): string {
  const s = rule.selector;
  if (s.type === "id") return `#${s.name}`;
  if (s.type === "class") return `.${s.name}`;
  return s.name; // root
}

export interface ParsedSelector {
  base: string;
  state?: { machine: string | null; name: string };
  pseudo?: "hover" | "active";
}

/** `#a`, `#a:state(m.s)`, `#a:hover` / `#a:active`; a base of `@name` is that `@define` block itself. */
export function parseSelectorArg(selector: string): ParsedSelector {
  const norm = selector.trim();
  const p = /^(.*?)\s*:(hover|active)$/.exec(norm);
  if (p)
    return {
      base: p[1].replace(/\s+/g, ""),
      pseudo: p[2] as "hover" | "active",
    };
  const idx = norm.indexOf(":state(");
  if (idx === -1) return { base: norm.replace(/\s+/g, "") };
  const base = norm.slice(0, idx).replace(/\s+/g, "");
  const inner = norm.slice(idx + 7, norm.lastIndexOf(")")).trim();
  const dot = inner.indexOf(".");
  const state =
    dot === -1
      ? { machine: null, name: inner }
      : { machine: inner.slice(0, dot), name: inner.slice(dot + 1) };
  return { base, state };
}

/** What the inspector edits: the base rule, its `:hover`/`:active` block, or one machine state's block. */
export type EditView =
  | { kind: "default" }
  | { kind: "hover" | "active"; key: string }
  | { kind: "machine"; machine: string; state: string };

/** The selector that edits `base` in `view`; a machine state is always written machine-qualified. */
export function viewSelector(base: string, view: EditView): string {
  if (view.kind === "hover" || view.kind === "active")
    return `${base}:${view.kind}`;
  if (view.kind === "machine")
    return `${base}:state(${view.machine}.${view.state})`;
  return base;
}

/** Depth-first search for the rule whose canonical selector equals `base`. */
export function findRule(rules: Rule[], base: string): Rule | null {
  for (const r of rules) {
    if (ruleSelText(r) === base) return r;
    const inChild = findRule(r.children, base);
    if (inChild) return inChild;
    for (const st of r.states) {
      const inState = findRule(st.children, base);
      if (inState) return inState;
    }
  }
  return null;
}

interface ResolvedBlock {
  rule: Rule;
  state: StateRule | null;
  declarations: Declaration[];
  inDefinition: boolean;
}

/** The state picker's name for a view. */
export function viewLabel(view: EditView): string {
  if (view.kind === "hover") return "Hover";
  if (view.kind === "active") return "Pressed";
  if (view.kind === "machine") return `${view.machine}: ${view.state}`;
  return "Default";
}

/** Every symbol part (a rule nested in a `@define`) with the selector `base`. */
const partRules = (defs: Rule[], base: string): Rule[] =>
  defs.flatMap((d) =>
    nodeRules(d.children)
      .map((p) => p.rule)
      .filter((r) => ruleSelText(r) === base),
  );

const ambiguousPart = (base: string): string =>
  `more than one element or symbol part is named ${base}, so it is ambiguous which one is meant; rename one in the source`;

/** `rule`'s block for the pseudo or machine state in `p`. */
function findState(rule: Rule, p: ParsedSelector): StateRule | undefined {
  const want = p.state;
  // An unqualified `:state(name)` block matches a qualified query, as the player resolves it.
  return rule.states.find((st) =>
    p.pseudo
      ? st.state === p.pseudo
      : st.state === "state" &&
        st.machineState &&
        st.machineState.name === want!.name &&
        (want!.machine === null ||
          st.machineState.machine === null ||
          st.machineState.machine === want!.machine),
  );
}

/** The rule and optional state block named by `selector`; `defs` holds `@define` roots, whose parts are searched after `rules`. */
function resolveBlock(
  rules: Rule[],
  selector: string,
  defs: Rule[] = [],
): ResolvedBlock | { error: string } {
  const parsed = parseSelectorArg(selector);
  const base = parsed.base === ":root" ? "root" : parsed.base;
  let rule: Rule | null = null;
  let inDefinition = false;
  if (base === "root") {
    // The last `:root` block wins, as in the parser's variable extraction.
    for (const r of rules) if (r.selector.type === "root") rule = r;
  } else if (base.startsWith("@")) {
    rule = defs.find((d) => d.selector.name === base.slice(1)) ?? null;
    inDefinition = true;
  } else {
    rule = findRule(rules, base);
    if (!rule) {
      const parts = partRules(defs, base);
      if (parts.length > 1) return { error: ambiguousPart(base) };
      rule = parts[0] ?? null;
      inDefinition = rule !== null;
    }
  }
  if (!rule) {
    // `ruleResolver` leaves a symbol part (`#koi-1.tail`) dotted only when its name is ambiguous.
    const dot = base.lastIndexOf(".");
    return {
      error:
        dot > 0
          ? ambiguousPart(`#${base.slice(dot + 1)}`)
          : `no rule matches selector '${parsed.base}'`,
    };
  }
  if (!parsed.state && !parsed.pseudo)
    return {
      rule,
      state: null,
      declarations: rule.declarations,
      inDefinition,
    };
  const sr = findState(rule, parsed);
  if (!sr)
    return {
      error: `no ${blockSuffix(parsed)} block on '${parsed.base}'`,
    };
  return { rule, state: sr, declarations: sr.declarations, inDefinition };
}

/** `:hover`, `:active` or `:state(m.s)` as written after `&`. */
function blockSuffix(p: ParsedSelector): string {
  if (p.pseudo) return `:${p.pseudo}`;
  const st = p.state!;
  return `:state(${st.machine ? `${st.machine}.` : ""}${st.name})`;
}

/** The declaration list of the rule/`:state()` block named by `selector`. */
export function resolveDeclarations(
  rules: Rule[],
  selector: string,
): { declarations: Declaration[] } | { error: string } {
  const r = resolveBlock(rules, selector);
  return "error" in r ? r : { declarations: r.declarations };
}

/** `resolveDeclarations` from source text, symbol parts included. */
export function ruleDeclarations(
  source: string,
  selector: string,
): { declarations: Declaration[] } | { error: string } {
  const loc = locate(source);
  if (typeof loc === "string") return { error: loc };
  const r = resolveBlock(loc.rules, selector, loc.defs);
  return "error" in r ? r : { declarations: r.declarations };
}

// --- validation gate ---------------------------------------------------------

type ParseMemo = { text: string; sheet: StyleSheet }[];
// The last two sources (and their `:root`-masked twins): a helper chain re-reads the same intermediate text.
const rawMemo: ParseMemo = [];
const maskedMemo: ParseMemo = [];

/** `parse(text)`, reusing one of the last two results; the AST is shared, so callers must not mutate it. */
function parseMemo(memo: ParseMemo, text: string): StyleSheet {
  const hit = memo.find((e) => e.text === text);
  if (hit) return hit.sheet;
  const sheet = parse(text);
  memo.unshift({ text, sheet });
  memo.length = Math.min(memo.length, 2);
  return sheet;
}

const errorCount = (sheet: StyleSheet): number =>
  sheet.diagnostics.filter((d) => d.severity === "error").length;

/** Parse the current source with its error count, or the failure message. */
export function parseCurrent(
  source: string,
): { sheet: StyleSheet; errs: number } | string {
  try {
    const sheet = parseMemo(rawMemo, source);
    return { sheet, errs: errorCount(sheet) };
  } catch (e) {
    return `current source does not parse: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Re-parse the edited source; accept only if it adds no error-severity diag. */
export function commitValidated(
  edited: string,
  errsBefore: number,
): SourceEditResult {
  let errsAfter: number;
  try {
    errsAfter = errorCount(parseMemo(rawMemo, edited));
  } catch (e) {
    return fail(
      `edit produced unparseable source: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (errsAfter > errsBefore)
    return fail("edit introduced a parse error; not applied");
  return { ok: true, source: edited };
}

// --- declaration editing -----------------------------------------------------

const ROOT_SEL = { type: "root", name: "root" } as const;

/**
 * Parse with every `:root` block kept as a rule (the parser folds `:root` into
 * canvas/variables and drops its spans). `#root` has the same length, so spans
 * stay valid against the original text.
 */
function locate(
  source: string,
): { rules: Rule[]; defs: Rule[]; keyframes: KeyframeRule[] } | string {
  const rootAt = new Set<number>();
  // NOTE: a `:root {` inside a comment or string is masked too; harmless unless it parses as a rule.
  const masked = source.replace(/:root(?=\s*\{)/g, (_m, off: number) => {
    rootAt.add(off);
    return "#root";
  });
  let sheet: StyleSheet;
  try {
    sheet = parseMemo(maskedMemo, masked);
  } catch (e) {
    return `source does not parse: ${e instanceof Error ? e.message : String(e)}`;
  }
  const rules = sheet.rules.map((r) =>
    rootAt.has(r.preludeSpan.start) ? { ...r, selector: ROOT_SEL } : r,
  );
  return {
    rules,
    defs: defineRoots(source, sheet),
    keyframes: sheet.keyframes,
  };
}

/** Each `@define` body as a rule named after the symbol, with spans found in the text (the AST keeps none). */
function defineRoots(source: string, sheet: StyleSheet): Rule[] {
  if (!sheet.definitions.length) return [];
  const code = codeOnly(source);
  return sheet.definitions.flatMap((d): Rule[] => {
    const m = new RegExp(
      `@define\\s+${escapeRe(d.name)}(?![\\w-])\\s*\\{`,
    ).exec(code);
    const open = m ? m.index + m[0].length - 1 : -1;
    const close = open === -1 ? -1 : matchBrace(source, open);
    if (!m || close === -1) return [];
    return [
      {
        type: "rule",
        selector: { type: "id", name: d.name },
        declarations: d.declarations,
        children: d.children,
        states: d.states,
        span: { start: m.index, end: close + 1 },
        preludeSpan: { start: m.index, end: open },
      },
    ];
  });
}

// Write-in aliases the parser maps 1:1 onto one canonical property.
const ONE_TO_ONE = new Set(["left", "top", "background", "color"]);

/** The property name as written in the source (differs from `d.property` for aliases). */
function written(source: string, d: Declaration): string {
  return /^[-\w]+/.exec(source.slice(d.span.start, d.span.end))?.[0] ?? "";
}

/** The declaration's value equals `prop`'s value (written as `prop` or a 1:1 alias of it). */
function isDirect(source: string, d: Declaration, prop: string): boolean {
  const w = written(source, d);
  return w === prop || (d.property === prop && ONE_TO_ONE.has(w));
}

/** The declaration sets `prop`, directly or as part of a shorthand. */
function covers(source: string, d: Declaration, prop: string): boolean {
  if (d.property === prop || written(source, d) === prop) return true;
  // `animation`/`transition` reset every one of their longhands.
  return (
    (prop.startsWith("animation-") && d.property === "animation") ||
    (prop.startsWith("transition-") && d.property === "transition")
  );
}

const valueText = (source: string, d: Declaration): string =>
  source.slice(d.valueSpan.start, d.valueSpan.end);

// Alias expansions share one span; synthesized declarations have a zero span.
function sourceDecls(decls: Declaration[]): Declaration[] {
  const seen = new Set<number>();
  return decls.filter((d) => {
    if (d.span.end === 0 || seen.has(d.span.start)) return false;
    seen.add(d.span.start);
    return true;
  });
}

/** Insert `prop: value;` after `anchor`, inline when the anchor shares its line, else on a new line. */
function insertAfter(
  source: string,
  anchor: Declaration,
  prop: string,
  value: string,
): Splice {
  let q = anchor.span.end;
  while (q < source.length && /\s/.test(source[q])) q++;
  const hasSemi = source[q] === ";";
  const p = hasSemi ? q + 1 : anchor.span.end;
  const semi = hasSemi ? "" : ";";
  const prefix = source.slice(
    lineStartOf(source, anchor.span.start),
    anchor.span.start,
  );
  const text =
    prefix.trim() !== ""
      ? `${semi} ${prop}: ${value};`
      : `${semi}\n${indentAt(source, anchor.span.start)}${prop}: ${value};`;
  return { start: p, end: p, text };
}

/** Index of the `}` matching the `{` at `open`. */
// NOTE: braces inside strings or comments are counted; fine for real scenes.
function matchBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Offset of the `{` opening the block (rule body, or one of its state blocks). */
function blockOpen(source: string, b: ResolvedBlock): number {
  const { rule, state } = b;
  if (!state) return source.indexOf("{", rule.preludeSpan.end);
  const ms = state.machineState;
  const re = new RegExp(
    ms
      ? `:state\\(\\s*${ms.machine ? `${escapeRe(ms.machine)}\\s*\\.\\s*` : ""}${escapeRe(ms.name)}\\s*\\)\\s*\\{`
      : `:${state.state}\\s*\\{`,
    "g",
  );
  const nested = [
    ...rule.children,
    ...rule.states.flatMap((s) => s.children),
  ].map((r) => r.span);
  const code = codeOnly(source);
  re.lastIndex = rule.preludeSpan.end;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (m.index >= rule.span.end) break;
    if (!nested.some((s) => m!.index >= s.start && m!.index < s.end))
      return m.index + m[0].length - 1;
  }
  return -1;
}

/** Insert into a block that has no declarations yet. */
function insertIntoEmpty(
  source: string,
  b: ResolvedBlock,
  prop: string,
  value: string,
): Splice | string {
  const open = blockOpen(source, b);
  const close = open === -1 ? -1 : matchBrace(source, open);
  if (close === -1) return "could not locate the block body";
  const interior = source.slice(open + 1, close);
  if (!interior.includes("\n"))
    return interior.trim() === ""
      ? { start: open + 1, end: close, text: ` ${prop}: ${value}; ` }
      : { start: open + 1, end: open + 1, text: ` ${prop}: ${value};` };
  // The closing `}` is included so a blank body still finds its line.
  const m = /\n([ \t]*)(\S)/.exec(source.slice(open + 1, close + 1))!;
  const indent = m[2] === "}" ? `${m[1]}  ` : m[1];
  return {
    start: open + 1,
    end: open + 1,
    text: `\n${indent}${prop}: ${value};`,
  };
}

/** Delete a declaration with its `;`, and its whole line when nothing else is on it. */
function removal(source: string, d: Declaration): Splice {
  let start = d.span.start;
  let end = d.span.end;
  let q = end;
  while (q < source.length && /\s/.test(source[q])) q++;
  if (source[q] === ";") end = q + 1;
  while (source[end] === " " || source[end] === "\t") end++;
  const ls = lineStartOf(source, start);
  const lineEnds = end === source.length || source[end] === "\n";
  if (lineEnds) {
    if (source.slice(ls, start).trim() === "")
      return { start: ls, end: end + 1, text: "" };
    while (
      start > ls &&
      (source[start - 1] === " " || source[start - 1] === "\t")
    )
      start--;
  }
  return { start, end, text: "" };
}

const lastOf = <T>(xs: T[]): T | undefined => xs[xs.length - 1];

const PROP_RE = /^-?-?[a-zA-Z_][\w-]*$/;

/** One unvalidated declaration edit; returns the new source or an error. */
function editOne(
  source: string,
  selector: string,
  prop: string,
  rawValue: string | null,
): { source: string } | { error: string } {
  if (!PROP_RE.test(prop)) return { error: `invalid property name '${prop}'` };
  const value = rawValue === null ? null : rawValue.trim();
  if (value === "") return { error: "empty value; pass null to remove" };
  const loc = locate(source);
  if (typeof loc === "string") return { error: loc };
  const b = resolveBlock(loc.rules, selector, loc.defs);
  if ("error" in b) return b;
  const decls = b.declarations.filter((d) => d.span.end > 0);
  const covering = decls.filter((d) => covers(source, d, prop));

  let splices: Splice[];
  if (value === null) {
    const shorthand = covering.find((d) => !isDirect(source, d, prop));
    if (shorthand)
      return {
        error: `'${prop}' is set by the '${written(source, shorthand)}' shorthand; edit that instead`,
      };
    splices = sourceDecls(covering).map((d) => removal(source, d));
  } else {
    const last = lastOf(covering);
    const anchor = last ?? lastOf(decls);
    if (last && isDirect(source, last, prop))
      splices = [
        { start: last.valueSpan.start, end: last.valueSpan.end, text: value },
      ];
    else if (anchor)
      // After a covering shorthand the longhand wins by source order.
      splices = [insertAfter(source, anchor, prop, value)];
    else {
      const s = insertIntoEmpty(source, b, prop, value);
      if (typeof s === "string") return { error: s };
      splices = [s];
    }
  }
  const edited = applySplices(source, splices);

  // The edit must land as the winning declaration, without bleeding into neighbours.
  const after = locate(edited);
  if (typeof after === "string")
    return { error: `edit produced unparseable source: ${after}` };
  const b2 = resolveBlock(after.rules, selector, after.defs);
  if ("error" in b2)
    return { error: "edit changed the rule structure; not applied" };
  const win = lastOf(
    b2.declarations.filter((d) => d.span.end > 0 && covers(edited, d, prop)),
  );
  const landed =
    value === null
      ? !win
      : !!win &&
        isDirect(edited, win, prop) &&
        valueText(edited, win) === value;
  if (!landed)
    return { error: `value for '${prop}' did not apply cleanly; not applied` };
  return { source: edited };
}

/** Set, add or (value === null) remove one declaration on the rule or `:state()` block named by `selector`. */
export function setDeclaration(
  source: string,
  selector: string,
  property: string,
  value: string | null,
): SourceEditResult {
  return setDeclarations(source, selector, { [property]: value });
}

/** Apply several declaration edits to one rule/state block as a single validated edit. */
export function setDeclarations(
  source: string,
  selector: string,
  entries: Record<string, string | null>,
): SourceEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const values = Object.values(entries);
  const parsed = parseSelectorArg(selector);
  // Resetting a value in a state block that doesn't exist yet changes nothing.
  if (
    (parsed.state || parsed.pseudo) &&
    values.every((v) => v === null) &&
    !blockExists(source, selector)
  )
    return { ok: true, source };
  const opened = values.some((v) => v !== null)
    ? openBlock(source, selector)
    : source;
  if (typeof opened !== "string") return fail(opened.error);
  let out = opened;
  for (const [prop, value] of Object.entries(entries)) {
    const r = editOne(out, selector, prop, value);
    if ("error" in r) return fail(r.error);
    out = r.source;
  }
  return commitValidated(closeEmptyBlock(out, selector), cur.errs);
}

function blockExists(source: string, selector: string): boolean {
  const loc = locate(source);
  return (
    typeof loc !== "string" &&
    !("error" in resolveBlock(loc.rules, selector, loc.defs))
  );
}

/** Add an empty state block (`&:hover`, `&:state(m.s)`) to its rule when `selector` names one that is missing. */
function openBlock(
  source: string,
  selector: string,
): string | { error: string } {
  const parsed = parseSelectorArg(selector);
  if ((!parsed.state && !parsed.pseudo) || blockExists(source, selector))
    return source;
  const loc = locate(source);
  if (typeof loc === "string") return { error: loc };
  const r = resolveBlock(loc.rules, parsed.base, loc.defs);
  if ("error" in r) return r;
  if (r.rule.selector.type === "root")
    return { error: "the stage has no state blocks" };
  const close = r.rule.span.end - 1;
  if (source[close] !== "}") return { error: "could not locate the rule body" };
  const indent = indentAt(source, r.rule.span.start);
  const inner = `${indent}  `;
  const head = `&${blockSuffix(parsed)} {`;
  const ls = lineStartOf(source, close);
  if (source.slice(ls, close).trim() === "")
    return applySplices(source, [
      { start: ls, end: ls, text: `${inner}${head}\n${inner}}\n` },
    ]);
  let s = close;
  while (source[s - 1] === " " || source[s - 1] === "\t") s--;
  return applySplices(source, [
    { start: s, end: close, text: `\n${inner}${head}\n${inner}}\n${indent}` },
  ]);
}

/** Remove the state block `selector` names once it holds nothing. */
function closeEmptyBlock(source: string, selector: string): string {
  const loc = locate(source);
  if (typeof loc === "string") return source;
  const b = resolveBlock(loc.rules, selector, loc.defs);
  if ("error" in b || !b.state) return source;
  if (b.state.declarations.length || b.state.children.length) return source;
  const open = blockOpen(source, b);
  const close = open === -1 ? -1 : matchBrace(source, open);
  const amp = open === -1 ? -1 : source.lastIndexOf("&", open);
  if (close === -1 || amp < b.rule.preludeSpan.end) return source;
  return applySplices(source, [cut(source, amp, close + 1)]);
}

/** Parsed declarations as the source writes them: 1:1 aliases under their canonical name, multi-property shorthands under their own. */
export function writtenDecls(
  source: string,
  decls: Declaration[],
): { property: string; value: string }[] {
  return sourceDecls(decls).map((d) => ({
    property: isDirect(source, d, d.property) ? d.property : written(source, d),
    value: valueText(source, d),
  }));
}

/** Raw value text of each declaration on that rule/state block, in source order; null when no rule matches. */
export function getDeclarations(
  source: string,
  selector: string,
): { property: string; value: string }[] | null {
  const loc = locate(source);
  if (typeof loc === "string") return null;
  const b = resolveBlock(loc.rules, selector, loc.defs);
  if ("error" in b) return null;
  return writtenDecls(source, b.declarations);
}

/** What a rule is, for the inspector's "shared rule" notice. */
export function describeRule(
  source: string,
  selector: string,
): {
  kind: "id" | "class" | "root";
  isSymbol: boolean;
  hasRepeat: boolean;
  customProps: string[];
} | null {
  const loc = locate(source);
  if (typeof loc === "string") return null;
  const b = resolveBlock(loc.rules, selector, loc.defs);
  if ("error" in b) return null;
  const has = (p: string) => b.rule.declarations.some((d) => d.property === p);
  const customProps = new Set<string>();
  for (const d of sourceDecls(b.declarations))
    for (const m of valueText(source, d).matchAll(/var\(\s*(--[\w-]+)/g))
      customProps.add(m[1]);
  return {
    kind: b.rule.selector.type,
    isSymbol: b.inDefinition || has("use"),
    hasRepeat: has("repeat"),
    customProps: [...customProps],
  };
}

// --- symbols, repeats and per-copy values ------------------------------------

/** Every rule in a tree, state-block children included. */
function* walkRules(rules: Rule[]): Generator<Rule> {
  for (const r of rules) {
    yield r;
    yield* walkRules(r.children);
    for (const st of r.states) yield* walkRules(st.children);
  }
}

/** Custom properties declared on any element or symbol, which can shadow a `:root` one of the same name. */
export function nodeCustomProps(source: string): Set<string> {
  const names = new Set<string>();
  const loc = locate(source);
  if (typeof loc === "string") return names;
  for (const r of walkRules([...loc.rules, ...loc.defs]))
    if (r.selector.type !== "root")
      for (const d of r.declarations)
        if (d.property.startsWith("--")) names.add(d.property);
  return names;
}

/** The rules that reach `rule` from elsewhere, weakest first: its `use:` chain, and for a `#x-2` override of a `repeat:` copy the repeated rule. */
function inheritedRules(
  source: string,
  rule: Rule,
  rules: Rule[],
  defs: Rule[],
  seen = new Set<Rule>(),
): Rule[] {
  if (seen.has(rule)) return [];
  seen.add(rule);
  const find = (p: string) => rule.declarations.find((d) => d.property === p);
  const from = (r: Rule): Rule[] => [
    ...inheritedRules(source, r, rules, defs, seen),
    r,
  ];
  const use = find("use");
  if (use) {
    const def = defs.find(
      (d) => d.selector.name === valueText(source, use).trim(),
    );
    return def ? from(def) : [];
  }
  const copy = /^(.+)-\d+$/.exec(rule.selector.name);
  if (!copy || rule.children.length || find("type")) return [];
  const base =
    findRule(rules, `#${copy[1]}`) ?? partRules(defs, `#${copy[1]}`)[0];
  return base?.declarations.some((d) => d.property === "repeat")
    ? from(base)
    : [];
}

/** The declarations the rule or state block `selector` names gets from its symbol or repeated rule; the block itself may be missing. */
export function inheritedDeclarations(
  source: string,
  selector: string,
): Declaration[] {
  const loc = locate(source);
  if (typeof loc === "string") return [];
  const parsed = parseSelectorArg(selector);
  const b = resolveBlock(loc.rules, parsed.base, loc.defs);
  if ("error" in b) return [];
  return inheritedRules(source, b.rule, loc.rules, loc.defs).flatMap((r) =>
    parsed.state || parsed.pseudo
      ? (findState(r, parsed)?.declarations ?? [])
      : r.declarations,
  );
}

/**
 * The source rule that draws a node's selector: itself, a `repeat` copy (`#ray-2` → `#ray`, nested
 * suffixes stripped), or a symbol part (`#koi-1.tail` → `#tail` inside its `@define`).
 */
// NOTE: a part name used by two @define blocks stays unresolved, since `#id` could edit either; an instance-qualified lookup would fix it.
export function ruleSelectorFor(source: string, selector: string): string {
  return ruleResolver(source)(selector);
}

/** `ruleSelectorFor` over one source, parsed once and cached per selector (a scene walk asks once per node). */
export function ruleResolver(source: string): (selector: string) => string {
  const loc = locate(source);
  const cache = new Map<string, string>();
  const resolve = (selector: string): string => {
    if (!selector.startsWith("#") || typeof loc === "string") return selector;
    const name = selector.slice(1);
    const dot = name.lastIndexOf(".");
    // A dotted id is always a namespaced part, so only @define bodies hold its rule.
    const count = [
      ...(dot === -1 ? [(n: string) => (findRule(loc.rules, n) ? 1 : 0)] : []),
      (n: string) => partRules(loc.defs, n).length,
    ];
    for (const hits of count)
      for (let n = name.slice(dot + 1); ; ) {
        const found = hits(`#${n}`);
        // NOTE: a part sharing its id with a top-level rule stays unresolved, since `#id` would edit that rule; a @define-scoped selector would fix it.
        if (found)
          return found > 1 || (dot !== -1 && findRule(loc.rules, `#${n}`))
            ? selector
            : `#${n}`;
        const m = /^(.+)-\d+$/.exec(n);
        if (!m) break;
        n = m[1];
      }
    return selector;
  };
  return (sel) => {
    const hit = cache.get(sel);
    if (hit !== undefined) return hit;
    const r = resolve(sel);
    cache.set(sel, r);
    return r;
  };
}

/** Selectors of every rule (definition parts included) that instances the symbol `name`, through other symbols too. */
export function symbolUsers(
  source: string,
  name: string,
  seen = new Set<string>(),
): string[] {
  const loc = locate(source);
  if (typeof loc === "string" || seen.has(name)) return [];
  seen.add(name);
  const uses = (r: Rule) =>
    sourceDecls(r.declarations).some(
      (d) => d.property === "use" && valueText(source, d).trim() === name,
    );
  return [
    ...[...walkRules([...loc.rules, ...loc.defs.flatMap((d) => d.children)])]
      .filter(uses)
      .map(ruleSelText),
    ...loc.defs
      .filter(uses)
      .flatMap((d) => symbolUsers(source, d.selector.name, seen)),
  ];
}

/** The declarations an instance of `name` inherits: its `use:` chain first, then the symbol's own. */
export function symbolDeclarations(
  source: string,
  name: string,
  seen = new Set<string>(),
): { property: string; value: string }[] {
  const own = seen.has(name) ? null : getDeclarations(source, `@${name}`);
  if (!own) return [];
  seen.add(name);
  const use = own
    .filter((d) => d.property === "use")
    .pop()
    ?.value.trim();
  return [
    ...(use ? symbolDeclarations(source, use, seen) : []),
    ...own.filter((d) => d.property !== "use"),
  ];
}

/** Whether a declaration of `prop` overrides one of `below` (shorthands cover their longhands both ways). */
function overrides(prop: string, below: Set<string>): boolean {
  if (below.has(prop)) return true;
  for (const sh of ["animation", "transition"]) {
    if (prop.startsWith(`${sh}-`) && below.has(sh)) return true;
    if (prop === sh && [...below].some((p) => p.startsWith(`${sh}-`)))
      return true;
  }
  return false;
}

/** Properties of `own` that override a declaration of `below` (`use` and `repeat` never do). */
export function overriddenProps(
  own: { property: string }[],
  below: { property: string }[],
): Set<string> {
  const under = new Set(below.map((d) => d.property));
  return new Set(
    own
      .map((d) => d.property)
      .filter((p) => p !== "use" && p !== "repeat" && overrides(p, under)),
  );
}

/** Remove every use-site declaration that overrides the symbol's, keeping `use:` and the instance's own additions. */
export function resetOverrides(
  source: string,
  selector: string,
): SourceEditResult {
  const own = getDeclarations(source, selector);
  if (!own) return fail(`no rule matches selector '${selector}'`);
  const use = own
    .filter((d) => d.property === "use")
    .pop()
    ?.value.trim();
  if (!use) return fail(`${selector} is not a symbol instance`);
  const props = overriddenProps(own, symbolDeclarations(source, use));
  if (!props.size) return { ok: true, source };
  return setDeclarations(
    source,
    selector,
    Object.fromEntries([...props].map((p) => [p, null])),
  );
}

/** A value each `repeat` copy computes for itself (`sibling-index()`, `sibling-count()`, `random()`). */
export const isPerCopy = (value: string | undefined): boolean =>
  !!value && /\b(?:sibling-index|sibling-count|random)\(/.test(value);

// --- direct manipulation -----------------------------------------------------

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A node's static transform as the player resolved it; the canvas builds one from the live node. */
export interface Frame {
  /** The translate channel, in the parent space. */
  t: Pt;
  /** Resolved transform-origin, in local space. */
  o: Pt;
  /** Linear part of the local matrix (rotate·scale·skew): x' = a·x + b·y, y' = c·x + d·y. */
  m: [number, number, number, number];
  rotate: number;
  scaleX: number;
  scaleY: number;
  /** Authored origin per axis; `%` is of the shape's own bounds. */
  originSpec: {
    x: { value: number; unit: string };
    y: { value: number; unit: string };
  };
  /** The node's own geometry box, in local space. */
  box: Box;
}

/** How one canvas gesture writes for an element. */
export type Handling =
  | { how: "geometry" }
  | { how: "transform" }
  /** Writes the translate of `selector`, the wrapper group around an animated element. */
  | { how: "wrapper"; selector: string }
  /** Not writable until wrapped; `refusal` says why `wrapInGroup` would refuse. */
  | { how: "wrap"; reason: string; refusal: string | null }
  | { how: "disabled"; reason: string };

export interface Movability {
  move: Handling;
  scale: Handling;
  rotate: Handling;
}

// Positional and size geometry, per shape type.
const POS: Record<string, [string, string]> = {
  rect: ["x", "y"],
  image: ["x", "y"],
  text: ["x", "y"],
  circle: ["cx", "cy"],
  ellipse: ["cx", "cy"],
  star: ["cx", "cy"],
  polygon: ["cx", "cy"],
};
const SIZE: Record<string, string[]> = {
  rect: ["x", "y", "width", "height"],
  image: ["x", "y", "width", "height"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
};
const BOX_POS: Record<string, string> = { cx: "x", cy: "y" };
const TRANSFORM_PROPS = ["transform", "translate", "rotate", "scale"];

const NUM_RE = /^(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)([a-z]*)$/i;

/** A plain number with an optional unit; null for var()/calc()/percentages. */
function plainNumber(v: string): { n: number; unit: string } | null {
  const m = NUM_RE.exec(v.trim());
  return m ? { n: Number(m[1]), unit: m[2] } : null;
}

export const round2 = (n: number): number => {
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
};
const num = (n: number, unit: string) => `${round2(n)}${unit}`;
// Scale is a factor of the whole size, so it keeps 4 decimals (2 would drift ~0.5% of the size).
const round4 = (n: number): number => {
  const r = Math.round(n * 10000) / 10000;
  return r === 0 ? 0 : r;
};

/** One function of a transform value, with its span inside the value text. */
interface TFn {
  name: string;
  args: string[];
  start: number;
  end: number;
}

/** The function list of a transform value; null unless every arg is a plain number. */
export function parseTransformList(value: string): TFn[] | null {
  const fns: TFn[] = [];
  if (value.trim() === "none") return fns;
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /\s/.test(value[i])) i++;
    if (i >= value.length) break;
    const m = /^[a-zA-Z][\w-]*\(/.exec(value.slice(i));
    if (!m) return null;
    const open = i + m[0].length - 1;
    const close = value.indexOf(")", open);
    // A nested paren means var()/calc(): not plain.
    if (close === -1 || value.slice(open + 1, close).includes("(")) return null;
    const args = value
      .slice(open + 1, close)
      .split(/\s*,\s*|\s+/)
      .filter((a) => a !== "");
    if (!args.every((a) => plainNumber(a))) return null;
    fns.push({ name: m[0].slice(0, -1), args, start: i, end: close + 1 });
    i = close + 1;
  }
  return fns;
}

export type Channel = "tx" | "ty" | "rotate" | "sx" | "sy";

// The engine reads transform args as raw numbers, so only these units mean what they say.
const FN_UNITS: Record<string, string[]> = {
  translate: ["", "px"],
  translateX: ["", "px"],
  translateY: ["", "px"],
  matrix: [""],
  rotate: ["", "deg"],
  scale: [""],
  scaleX: [""],
  scaleY: [""],
  skew: ["", "deg"],
  skewX: ["", "deg"],
  skewY: ["", "deg"],
};
const unitsOk = (f: TFn) =>
  !FN_UNITS[f.name] ||
  f.args.every((a) => FN_UNITS[f.name].includes(plainNumber(a)?.unit ?? "?"));

// Which arg of a function writes a channel; -1 = written as 0 (translate(a) zeroes y), -2 = same as arg 0 (scale(a)).
function argFor(fn: TFn, ch: Channel): number | null {
  const one = fn.args.length < 2;
  switch (fn.name) {
    case "translate":
      return ch === "tx" ? 0 : ch === "ty" ? (one ? -1 : 1) : null;
    case "translateX":
      return ch === "tx" ? 0 : null;
    case "translateY":
      return ch === "ty" ? 0 : null;
    case "rotate":
      return ch === "rotate" ? 0 : null;
    case "scale":
      return ch === "sx" ? 0 : ch === "sy" ? (one ? -2 : 1) : null;
    case "scaleX":
      return ch === "sx" ? 0 : null;
    case "scaleY":
      return ch === "sy" ? 0 : null;
    case "matrix":
      return ch === "tx"
        ? 4
        : ch === "ty"
          ? 5
          : ch === "rotate" || ch === "sx" || ch === "sy"
            ? 0
            : null;
  }
  return null;
}

/** Index of the function that wins `ch` (last writer), or -1. */
function lastWriter(fns: TFn[], ch: Channel): number {
  for (let i = fns.length - 1; i >= 0; i--)
    if (argFor(fns[i], ch) !== null) return i;
  return -1;
}

const DEFAULT: Record<Channel, number> = {
  tx: 0,
  ty: 0,
  rotate: 0,
  sx: 1,
  sy: 1,
};

/** The value a transform list gives `ch` (matrix channels other than translate are not read). */
function channelValue(fns: TFn[], ch: Channel): number {
  const i = lastWriter(fns, ch);
  if (i === -1) return DEFAULT[ch];
  const a = argFor(fns[i], ch)!;
  if (a === -1) return 0;
  return plainNumber(fns[i].args[a === -2 ? 0 : a])!.n;
}

/** The translate/rotate/scale channels of a plain transform list; null when it can't be read as numbers. */
export function transformChannels(
  value: string,
): Record<Channel, number> | null {
  const fns = parseTransformList(value);
  if (!fns || fns.some((f) => f.name === "matrix")) return null;
  return {
    tx: channelValue(fns, "tx"),
    ty: channelValue(fns, "ty"),
    rotate: channelValue(fns, "rotate"),
    sx: channelValue(fns, "sx"),
    sy: channelValue(fns, "sy"),
  };
}

const UNIT: Record<string, string> = { t: "px", r: "deg", s: "" };

/** Set transform channels by editing each winning function in place; other functions keep their order. */
export function setTransformChannels(
  value: string,
  set: Partial<Record<Channel, number>>,
): string | null {
  const fns = parseTransformList(value);
  if (!fns) return null;
  // matrix() packs rotate/scale/skew together; only its translate is editable.
  const linear =
    set.rotate !== undefined || set.sx !== undefined || set.sy !== undefined;
  if (linear && fns.some((f) => f.name === "matrix")) return null;
  const isNone = value.trim() === "none";
  const args = fns.map((f) => [...f.args]);
  const touched = new Set<number>();
  const prepend: string[] = [];
  const append: string[] = [];
  const fmt = (ch: Channel, n: number, prev?: string) => {
    const unit = prev !== undefined ? plainNumber(prev)!.unit : UNIT[ch[0]];
    return ch[0] === "s" ? `${round4(n)}${unit}` : num(n, unit);
  };

  const pair = (
    a: Channel,
    b: Channel,
    both: string,
    onlyA: string,
    onlyB: string,
  ) => {
    if (set[a] === undefined && set[b] === undefined) return;
    const va = set[a] ?? channelValue(fns, a);
    const vb = set[b] ?? channelValue(fns, b);
    const ia = lastWriter(fns, a);
    const ib = lastWriter(fns, b);
    if (ia === -1 && ib === -1) {
      const text =
        both === "scale" && round4(va) === round4(vb)
          ? `scale(${fmt(a, va)})`
          : `${both}(${fmt(a, va)}, ${fmt(b, vb)})`;
      (both === "translate" ? prepend : append).push(text);
      return;
    }
    for (const [ch, i, v, solo] of [
      [a, ia, va, onlyA],
      [b, ib, vb, onlyB],
    ] as const) {
      if (set[ch] === undefined && i !== -1) continue;
      if (i === -1) {
        append.push(`${solo}(${fmt(ch, v)})`);
        continue;
      }
      const arg = argFor(fns[i], ch)!;
      touched.add(i);
      const fa = args[i];
      if (arg >= 0) fa[arg] = fmt(ch, v, fns[i].args[arg]);
      else if (arg === -1) fa[1] = fmt(ch, v, fns[i].args[0]);
      else if (round4(v) !== plainNumber(fa[0])!.n) {
        // scale(a) splits into scale(a, b) once the axes differ.
        fa[1] = fmt(ch, v, fns[i].args[0]);
      }
    }
  };
  pair("tx", "ty", "translate", "translateX", "translateY");
  pair("sx", "sy", "scale", "scaleX", "scaleY");
  if (set.rotate !== undefined) {
    const i = lastWriter(fns, "rotate");
    if (i === -1) append.push(`rotate(${fmt("rotate", set.rotate)})`);
    else {
      touched.add(i);
      args[i][0] = fmt("rotate", set.rotate, fns[i].args[0]);
    }
  }

  let out = isNone ? "" : value;
  const splices: Splice[] = [...touched].map((i) => ({
    start: fns[i].start,
    end: fns[i].end,
    text: `${fns[i].name}(${args[i].join(", ")})`,
  }));
  out = applySplices(out, splices);
  const parts = [...prepend, out.trim(), ...append].filter((p) => p !== "");
  return parts.join(" ");
}

interface Analysis {
  rule: Rule;
  parent: Rule | null;
  inDefinition: boolean;
  /** Value text of the winning declaration of a canonical property, the symbol's included. */
  last: (prop: string) => string | undefined;
  has: (prop: string) => boolean;
  animated: Set<string>;
  /** Why the rule's own transform can't be written, or null. */
  tfBlock: string | null;
  tfAnimated: boolean;
  /** Animated by keyframes that auto-key must not key into: shared, or not a track Edit mode made for this rule. */
  foreign: Set<string>;
  /** Why the static transform can't be written, ignoring that it is animated. */
  staticBlock: string | null;
  fns: TFn[] | null;
  tfValue: string;
}

const ANIMATED_TRANSFORM = "its transform is animated by @keyframes";

/** The keyframes name auto-key gives a new track of `property` on the rule `base`, before de-duplication. */
export const editTrackStem = (base: string, property: string): string =>
  `${base.replace(/^[#.]/, "")}-${property}`;

/** Whether `name` is a track auto-key made for `property` on `base` (`<id>-<property>`, maybe `-N`). */
// NOTE: the test is by name only, so an agent-authored track with the same name is keyed too.
export const isEditTrack = (
  name: string,
  base: string,
  property: string,
): boolean =>
  new RegExp(`^${escapeRe(editTrackStem(base, property))}(?:-\\d+)?$`).test(
    name,
  );

/** Whether a keyed edit can write the animated transform in place (only Edit mode's own, unshared track animates it). */
const keyedTransform = (a: Analysis): boolean =>
  a.tfAnimated &&
  !a.staticBlock &&
  !TRANSFORM_PROPS.some((p) => a.foreign.has(p));

function findParent(rules: Rule[], target: Rule): Rule | null {
  for (const r of rules) {
    if (r.children.includes(target)) return r;
    for (const st of r.states) if (st.children.includes(target)) return r;
    const p =
      findParent(r.children, target) ??
      findParent(
        r.states.flatMap((s) => s.children),
        target,
      );
    if (p) return p;
  }
  return null;
}

function analyze(source: string, selector: string): Analysis | string {
  const loc = locate(source);
  if (typeof loc === "string") return loc;
  const b = resolveBlock(loc.rules, parseSelectorArg(selector).base, loc.defs);
  if ("error" in b) return b.error;
  const { rule } = b;
  const chain = [...inheritedRules(source, rule, loc.rules, loc.defs), rule];
  const states = chain.flatMap((r) => r.states);
  const decls = sourceDecls(chain.flatMap((r) => r.declarations));
  const last = (prop: string) => {
    const d = lastOf(decls.filter((x) => x.property === prop));
    return d && valueText(source, d);
  };
  const has = (prop: string) => decls.some((d) => d.property === prop);

  // Properties animated by any @keyframes the rule (or its :state() blocks) names.
  const names = new Set<string>();
  const namesAnimation = (d: Declaration) =>
    d.property === "animation" || d.property === "animation-name";
  const playing = lastOf(decls.filter(namesAnimation));
  for (const d of [
    ...(playing ? [playing] : []),
    ...sourceDecls(states.flatMap((s) => s.declarations)).filter(
      namesAnimation,
    ),
  ])
    for (const t of valueText(source, d).split(/[\s,]+/)) names.add(t);
  const animated = new Set<string>();
  const foreign = new Set<string>();
  for (const k of loc.keyframes)
    if (names.has(k.name)) {
      const uses = source.match(
        new RegExp(
          `animation(?:-name)?:[^;]*[\\s,:]${escapeRe(k.name)}(?![\\w-])`,
          "g",
        ),
      );
      for (const blk of k.blocks)
        for (const d of blk.declarations) {
          animated.add(d.property);
          if (
            (uses?.length ?? 0) > 1 ||
            ![d.property, written(source, d)].some((p) =>
              isEditTrack(k.name, ruleSelText(rule), p),
            )
          )
            foreign.add(d.property);
        }
    }

  const tfDecls = decls.filter((d) => d.property === "transform");
  // Transform declarations merge per channel in the player, so the resolved list is all of them in order.
  const tfValue = tfDecls
    .map((d) => valueText(source, d))
    .filter((v, _i, all) => all.length === 1 || v.trim() !== "none")
    .join(" ");
  const fns = parseTransformList(tfValue);
  const tfAnimated = TRANSFORM_PROPS.some((p) => animated.has(p));
  const inStates = states.some((st) =>
    st.declarations.some((d) => TRANSFORM_PROPS.includes(d.property)),
  );
  const staticBlock = ["translate", "rotate", "scale"].some(has)
    ? "it uses the translate/rotate/scale properties; edit them in the inspector"
    : sourceDecls(rule.declarations).filter((d) => d.property === "transform")
          .length > 1
      ? "it has several transform declarations"
      : !fns
        ? "its transform uses var(), input() or calc()"
        : !fns.every(unitsOk)
          ? "its transform uses units other than px and deg"
          : inStates
            ? "a :hover or :state() block also sets its transform"
            : null;
  const tfBlock = tfAnimated ? ANIMATED_TRANSFORM : staticBlock;
  return {
    rule,
    parent: b.inDefinition ? null : findParent(loc.rules, rule),
    inDefinition: b.inDefinition,
    last,
    has,
    animated,
    foreign,
    staticBlock,
    tfBlock,
    tfAnimated,
    fns,
    tfValue,
  };
}

const ORIGIN_TOKEN =
  /^(?:-?(?:\d+\.?\d*|\.\d+)(?:px)?|-?(?:\d+\.?\d*|\.\d+)%|left|right|top|bottom|center)$/;

/** transform-origin state: absent, all px, or keyword/percent (which follows the bounds). */
function originKind(a: Analysis): "absent" | "px" | "relative" | "bound" {
  const v = a.last("transform-origin");
  if (v === undefined) return "absent";
  const toks = v.trim().split(/\s+/);
  if (!toks.every((t) => ORIGIN_TOKEN.test(t))) return "bound";
  return toks.length === 2 && toks.every((t) => plainNumber(t))
    ? "px"
    : "relative";
}

/** The rule writes a numeric origin before scale/rotate: keyword/percent resolve to 0,0 on paths and groups. */
function needsNumericOrigin(a: Analysis, type: string): boolean {
  const k = originKind(a);
  return k === "absent" || (k === "relative" && !SIZE[type] && type !== "text");
}

function isGroupRule(a: Analysis): boolean {
  const t = a.last("type");
  return t === undefined || t.trim() === "group";
}

/** The property that places a shape on `p`'s axis: a circle or ellipse with no `cx` may be placed by its box's `x`. */
const placedBy = (a: Analysis, type: string, p: string): string => {
  const box = type === "circle" || type === "ellipse" ? BOX_POS[p] : undefined;
  return box && !a.has(p) && a.has(box) ? box : p;
};

function wrapRefusal(source: string, a: Analysis): string | null {
  if (a.inDefinition) return "it is inside a symbol definition";
  if (a.rule.selector.type !== "id")
    return "it is a class rule, which can draw several elements";
  if (a.has("repeat") || a.has("use"))
    return "it repeats or instances a symbol";
  if (
    /sibling-(?:index|count)\(/.test(
      source.slice(a.rule.span.start, a.rule.span.end),
    )
  )
    return "it uses sibling-index(), which wrapping would change";
  const sel = ruleSelText(a.rule);
  if (
    a.parent?.states.some((s) => s.children.some((c) => ruleSelText(c) === sel))
  )
    return "its parent's :hover or :state() block targets it directly";
  return null;
}

/** Why an element whose transform is animated can't be resized from the canvas. */
const resizeRefusal = (keyed: boolean): string =>
  keyed
    ? "its transform is animated by a shared or hand-written animation; change its size in the inspector"
    : "its transform is animated; turn on auto-key to resize it at the playhead, or change its size in the inspector";

/** A property's value at the playhead as source text, given its static value. */
type LiveValue = (property: string, staticValue: string) => string | null;

/** How move, scale and rotate write for an element (selector of its rule, its shape type). */
// `keyed`: the write becomes a keyframe at the playhead, so an animated position is written in place.
export function describeMovability(
  source: string,
  selector: string,
  type: string,
  keyed = false,
): Movability | null {
  const off = (reason: string): Movability => {
    const h = { how: "disabled", reason } as const;
    return { move: h, scale: h, rotate: h };
  };
  const a = analyze(source, selector);
  if (typeof a === "string")
    return parseSelectorArg(selector).base.lastIndexOf(".") > 0 ? off(a) : null;
  if (a.rule.selector.type === "root")
    return off("the stage itself does not move");
  if (a.has("offset-path"))
    return off(
      "it follows a motion path (offset-path); edit offset-distance instead",
    );

  const plainProp = (p: string): string | null => {
    const v = a.last(p);
    if (v === undefined || plainNumber(v)?.unit.match(/^(px)?$/)) return null;
    return isPerCopy(v)
      ? `its ${p} varies by copy (${v}); edit the formula in the inspector`
      : `${p} is ${v}, not a plain number`;
  };

  const inPlace = keyed && keyedTransform(a);
  // A keyed edit writes the animated transform as if it were static; autoKeyEdit keys it.
  const tfBlock = inPlace ? null : a.tfBlock;
  let move: Handling;
  if (inPlace) move = { how: "transform" };
  else if (a.tfAnimated) {
    const p = a.parent;
    const pa = p && analyze(source, ruleSelText(p));
    const wrapper =
      p &&
      pa &&
      typeof pa !== "string" &&
      p.children.length === 1 &&
      p.states.every((s) => s.children.length === 0) &&
      isGroupRule(pa) &&
      !pa.tfBlock &&
      !pa.has("offset-path");
    move = wrapper
      ? { how: "wrapper", selector: ruleSelText(p) }
      : {
          how: "wrap",
          reason: ANIMATED_TRANSFORM,
          refusal: wrapRefusal(source, a),
        };
  } else if (a.tfBlock) move = { how: "disabled", reason: a.tfBlock };
  else if (!a.has("transform") && POS[type]) {
    const [px, py] = POS[type];
    const bad =
      plainProp(placedBy(a, type, px)) ?? plainProp(placedBy(a, type, py));
    move = bad
      ? { how: "disabled", reason: bad }
      : (a.animated.has(px) || a.animated.has(py)) &&
          !(keyed && !a.foreign.has(px) && !a.foreign.has(py))
        ? { how: "transform" }
        : { how: "geometry" };
  } else move = { how: "transform" };

  const hasMatrix = !!a.fns?.some((f) => f.name === "matrix");
  const origin = originKind(a);
  const transformOnly = (): Handling =>
    tfBlock
      ? { how: "disabled", reason: tfBlock }
      : hasMatrix
        ? { how: "disabled", reason: "its transform uses matrix()" }
        : origin === "bound"
          ? {
              how: "disabled",
              reason: "its transform-origin is not a plain value",
            }
          : { how: "transform" };

  let scale: Handling;
  if (SIZE[type]) {
    const props = SIZE[type];
    const bad = props
      .map((p) => plainProp(placedBy(a, type, p)))
      .find((r) => r);
    const anim = props.find(
      (p) => a.animated.has(p) && !(keyed && !a.foreign.has(p)),
    );
    scale = bad
      ? { how: "disabled", reason: bad }
      : anim
        ? { how: "disabled", reason: `${anim} is animated by @keyframes` }
        : origin === "bound" || (origin === "relative" && tfBlock)
          ? {
              how: "disabled",
              reason:
                "its transform-origin follows the size and its transform can't be adjusted",
            }
          : hasMatrix && origin === "relative"
            ? { how: "disabled", reason: "its transform uses matrix()" }
            : { how: "geometry" };
  } else {
    scale =
      tfBlock === ANIMATED_TRANSFORM
        ? {
            how: "disabled",
            reason: resizeRefusal(
              keyed || TRANSFORM_PROPS.some((p) => a.foreign.has(p)),
            ),
          }
        : transformOnly();
    const fns = a.fns ?? [];
    if (scale.how === "transform") {
      if (
        fns.some(
          (f) =>
            /^skew/.test(f.name) && f.args.some((x) => plainNumber(x)!.n !== 0),
        )
      )
        scale = {
          how: "disabled",
          reason: "a skewed element can't be resized exactly",
        };
      else if (channelValue(fns, "sx") === 0 || channelValue(fns, "sy") === 0)
        scale = { how: "disabled", reason: "its scale is 0" };
    }
  }
  // Off auto-key, an animated element turns through its wrapper group, as it moves.
  const rotate =
    move.how === "wrapper" || move.how === "wrap" ? move : transformOnly();
  return { move, scale, rotate };
}

/** Move by (dx, dy), in the parent space of the rule that is written (the wrapper's for `wrapper`). */
// `live`: the edit will be keyed at the playhead, so it starts from the animated values there.
export function moveElement(
  source: string,
  selector: string,
  type: string,
  dx: number,
  dy: number,
  live?: LiveValue,
): SourceEditResult {
  const mv = describeMovability(source, selector, type, !!live);
  if (!mv) return fail(`no rule matches selector '${selector}'`);
  const h = mv.move;
  const base = parseSelectorArg(selector).base;
  if (h.how === "geometry") {
    const a = analyze(source, base) as Analysis;
    // Only the centre can be keyed, so a keyed write reads it live even when the box places the shape.
    const [px, py] = live
      ? POS[type]
      : POS[type].map((p) => placedBy(a, type, p));
    const unit = geometryUnit(a, [px, py]);
    const cur = (p: string) => {
      const v = a.last(p) ?? "0";
      const read = a.animated.has(p) || placedBy(a, type, p) !== p;
      return plainNumber((read && live?.(p, v)) || v)!;
    };
    const cx = cur(px);
    const cy = cur(py);
    return setDeclarations(source, base, {
      [px]: num(cx.n + dx, a.last(px) !== undefined ? cx.unit : unit),
      [py]: num(cy.n + dy, a.last(py) !== undefined ? cy.unit : unit),
    });
  }
  if (h.how === "transform" || h.how === "wrapper") {
    const target = h.how === "wrapper" ? h.selector : base;
    const a = analyze(source, target);
    if (typeof a === "string") return fail(a);
    const from = (a.tfAnimated && live?.("transform", a.tfValue)) || a.tfValue;
    const fns = parseTransformList(from) ?? [];
    const value = setTransformChannels(from, {
      tx: channelValue(fns, "tx") + dx,
      ty: channelValue(fns, "ty") + dy,
    });
    if (value === null) return fail("transform could not be edited");
    return setDeclarations(source, target, { transform: value });
  }
  // An animated transform can't hold a static position, so a wrapper group is made to carry it.
  if (h.how === "wrap" && !h.refusal) {
    const w = wrapInGroup(source, base);
    if (!w.ok) return w;
    if (describeMovability(w.source, selector, type)?.move.how !== "wrapper")
      return fail(h.reason);
    return moveElement(w.source, selector, type, dx, dy);
  }
  return fail(h.reason);
}

/** Move several elements as one edit; a refused one is skipped, a rule already moved is not moved twice. */
export function moveElements(
  source: string,
  items: { selector: string; type: string; dx: number; dy: number }[],
): SourceEditResult & { skipped?: { selector: string; reason: string }[] } {
  let src = source;
  const written = new Set<string>();
  const skipped: { selector: string; reason: string }[] = [];
  for (const it of items) {
    const base = parseSelectorArg(it.selector).base;
    const h = describeMovability(src, it.selector, it.type)?.move;
    const rule = h?.how === "wrapper" ? h.selector : base;
    if (written.has(rule)) continue;
    const r = moveElement(src, it.selector, it.type, it.dx, it.dy);
    if (!r.ok) {
      skipped.push({ selector: base, reason: r.error });
      continue;
    }
    written.add(rule);
    src = r.source;
  }
  if (!written.size)
    return fail(skipped.map((s) => `${s.selector}: ${s.reason}`).join("; "));
  return { ok: true, source: src, skipped };
}

/** The unit already used by the rule's geometry, else px. */
function geometryUnit(a: Analysis, props: string[]): string {
  for (const p of props) {
    const v = a.last(p);
    const n = v !== undefined ? plainNumber(v) : null;
    if (n) return n.unit;
  }
  return "px";
}

const lin = (m: Frame["m"], p: Pt): Pt => ({
  x: m[0] * p.x + m[1] * p.y,
  y: m[2] * p.x + m[3] * p.y,
});
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const centre = (b: Box): Pt => ({
  x: round2(b.x + b.width / 2),
  y: round2(b.y + b.height / 2),
});

/** Where a local point lands in the parent space: t + o + L(q - o). */
const placed = (f: Frame, q: Pt): Pt =>
  add(add(f.t, f.o), lin(f.m, sub(q, f.o)));

/** The local pivot rotation and transform-scale turn about (the origin, or the box centre when one is added). */
export function rotationPivot(
  source: string,
  selector: string,
  type: string,
  frame: Frame,
): Pt {
  const a = analyze(source, selector);
  return typeof a !== "string" && needsNumericOrigin(a, type)
    ? centre(frame.box)
    : frame.o;
}

/** The transform text a write starts from: the pose at the playhead when keyed in place, else the static value. */
function tfFrom(
  a: Analysis,
  live?: LiveValue,
): { value: string; block: string | null } {
  return live && keyedTransform(a)
    ? { value: live("transform", a.tfValue) || a.tfValue, block: null }
    : { value: a.tfValue, block: a.tfBlock };
}

/** Translate entry when it changes; the transform keeps every other function. */
function translateEntries(
  tf: { value: string; block: string | null },
  t: Pt,
  next: Pt,
  extra: Partial<Record<Channel, number>> = {},
): Record<string, string> | string {
  const set: Partial<Record<Channel, number>> = { ...extra };
  if (round2(next.x) !== round2(t.x) || round2(next.y) !== round2(t.y)) {
    set.tx = next.x;
    set.ty = next.y;
  }
  if (Object.keys(set).length === 0) return {};
  if (tf.block) return tf.block;
  const v = setTransformChannels(tf.value, set);
  return v === null ? "transform could not be edited" : { transform: v };
}

/** Resize by (fx, fy) about a local anchor that stays put: geometry for shape types, scale() otherwise. */
// `live`: keyed at the playhead, so the frame is the live pose and no origin is added (it would move every other key).
export function resizeElement(
  source: string,
  selector: string,
  type: string,
  frame: Frame,
  change: { fx: number; fy: number; anchor: Pt },
  live?: LiveValue,
): SourceEditResult {
  const mv = describeMovability(source, selector, type, !!live);
  if (!mv) return fail(`no rule matches selector '${selector}'`);
  if (mv.scale.how !== "geometry" && mv.scale.how !== "transform")
    return fail(
      mv.scale.how === "disabled" || mv.scale.how === "wrap"
        ? mv.scale.reason
        : "not resizable",
    );
  const base = parseSelectorArg(selector).base;
  const a = analyze(source, base) as Analysis;
  const from = tfFrom(a, live);
  const refused = (r: string) =>
    fail(
      r === ANIMATED_TRANSFORM
        ? resizeRefusal(!!live || TRANSFORM_PROPS.some((p) => a.foreign.has(p)))
        : r,
    );
  const { fx, fy, anchor: q } = change;
  if (!(fx > 0 && fy > 0)) return fail("flipping is not supported");
  const A = placed(frame, q);

  if (mv.scale.how === "geometry") {
    const b = frame.box;
    const nb: Box = {
      x: round2(q.x + (b.x - q.x) * fx),
      y: round2(q.y + (b.y - q.y) * fy),
      width: round2(b.width * fx),
      height: round2(b.height * fy),
    };
    const unit = geometryUnit(a, SIZE[type]);
    const u = (p: string) => {
      const v = a.last(p);
      return v !== undefined ? plainNumber(v)!.unit : unit;
    };
    const geo: Record<string, number> =
      type === "circle"
        ? { cx: nb.x + nb.width / 2, cy: nb.y + nb.width / 2, r: nb.width / 2 }
        : type === "ellipse"
          ? {
              cx: nb.x + nb.width / 2,
              cy: nb.y + nb.height / 2,
              rx: nb.width / 2,
              ry: nb.height / 2,
            }
          : { x: nb.x, y: nb.y, width: nb.width, height: nb.height };
    if (type === "circle") nb.height = nb.width;
    // A shape placed by its box keeps being placed by it; only the centre can be keyed.
    if (!live)
      for (const p of ["cx", "cy"])
        if (placedBy(a, type, p) !== p) {
          delete geo[p];
          geo[BOX_POS[p]] = p === "cx" ? nb.x : nb.y;
        }
    const entries: Record<string, string> = {};
    for (const [p, v] of Object.entries(geo)) entries[p] = num(v, u(p));
    // A percent origin follows the new box; keep the anchor fixed by shifting translate.
    const s = frame.originSpec;
    const o2: Pt = {
      x: s.x.unit === "%" ? nb.x + (s.x.value / 100) * nb.width : frame.o.x,
      y: s.y.unit === "%" ? nb.y + (s.y.value / 100) * nb.height : frame.o.y,
    };
    const t2 = sub(sub(A, o2), lin(frame.m, sub(q, o2)));
    const tf = translateEntries(from, frame.t, t2);
    if (typeof tf === "string") return refused(tf);
    return setDeclarations(source, base, { ...entries, ...tf });
  }

  const sx = round4(frame.scaleX * fx);
  const sy = round4(frame.scaleY * fy);
  if (sx === 0 || sy === 0) return fail("too small");
  const g = { x: sx / frame.scaleX, y: sy / frame.scaleY };
  const m2: Frame["m"] = [
    frame.m[0] * g.x,
    frame.m[1] * g.y,
    frame.m[2] * g.x,
    frame.m[3] * g.y,
  ];
  const addOrigin = !live && needsNumericOrigin(a, type);
  const o2 = addOrigin ? centre(frame.box) : frame.o;
  const t2 = sub(sub(A, o2), lin(m2, sub(q, o2)));
  const tf = translateEntries(from, frame.t, t2, { sx, sy });
  if (typeof tf === "string") return refused(tf);
  return setDeclarations(source, base, {
    ...tf,
    ...(addOrigin ? { "transform-origin": `${o2.x}px ${o2.y}px` } : {}),
  });
}

/** The frame of a group that has no transform yet (a wrapper `wrapInGroup` just made). */
const IDENTITY_FRAME: Frame = {
  t: { x: 0, y: 0 },
  o: { x: 0, y: 0 },
  m: [1, 0, 0, 1],
  rotate: 0,
  scaleX: 1,
  scaleY: 1,
  originSpec: { x: { value: 0, unit: "px" }, y: { value: 0, unit: "px" } },
  box: { x: 0, y: 0, width: 0, height: 0 },
};

/** Set `base`'s rotate to `degrees` so its local point `q` stays put; adds an origin at `q` when the rule needs a numeric one, else shifts translate. */
function turnAbout(
  source: string,
  base: string,
  type: string,
  frame: Frame,
  degrees: number,
  q: Pt,
  live?: LiveValue,
): SourceEditResult {
  const a = analyze(source, base);
  if (typeof a === "string") return fail(a);
  // NOTE: keyed, translate holds the pivot at the key only; keying a numeric origin too would hold it between keys.
  const addOrigin = !live && needsNumericOrigin(a, type);
  const o2 = addOrigin ? { x: round2(q.x), y: round2(q.y) } : frame.o;
  // Rotate is the outermost linear factor, so the new linear part is R(Δ)·L.
  const r = ((degrees - frame.rotate) * Math.PI) / 180;
  const [c, s] = [Math.cos(r), Math.sin(r)];
  const [m0, m1, m2, m3] = frame.m;
  const m: Frame["m"] = [
    c * m0 - s * m2,
    c * m1 - s * m3,
    s * m0 + c * m2,
    s * m1 + c * m3,
  ];
  const t2 = sub(sub(placed(frame, q), o2), lin(m, sub(q, o2)));
  const tf = translateEntries(tfFrom(a, live), frame.t, t2, {
    rotate: degrees,
  });
  if (typeof tf === "string") return fail(tf);
  return setDeclarations(source, base, {
    ...tf,
    ...(addOrigin ? { "transform-origin": `${o2.x}px ${o2.y}px` } : {}),
  });
}

/** Rotate about the pivot `rotationPivot` reports: the rule's rotate becomes `degrees`, or for `wrapper`/`wrap` the wrapper's (`wrapper`: its frame). */
// `live`: keyed at the playhead, so the frame is the live pose and no origin is added (it would move every other key).
export function rotateElement(
  source: string,
  selector: string,
  type: string,
  frame: Frame,
  degrees: number,
  live?: LiveValue,
  wrapper?: Frame,
): SourceEditResult {
  const mv = describeMovability(source, selector, type, !!live);
  if (!mv) return fail(`no rule matches selector '${selector}'`);
  const h = mv.rotate;
  const base = parseSelectorArg(selector).base;
  const pivot = rotationPivot(source, base, type, frame);
  if (h.how === "wrap" && !h.refusal) {
    const w = wrapInGroup(source, base);
    if (!w.ok) return w;
    if (describeMovability(w.source, selector, type)?.rotate.how !== "wrapper")
      return fail(h.reason);
    return rotateElement(
      w.source,
      selector,
      type,
      frame,
      degrees,
      undefined,
      IDENTITY_FRAME,
    );
  }
  if (h.how === "wrapper") {
    if (!wrapper) return fail("its wrapper group could not be measured");
    const [m0, m1, m2, m3] = wrapper.m;
    // The canvas previews the turn inside the wrapper; that matches only a wrapper without skew or uneven scale.
    if (Math.abs(m0 - m3) > 1e-6 || Math.abs(m1 + m2) > 1e-6)
      return fail(`${h.selector} is skewed or scaled unevenly`);
    return turnAbout(
      source,
      h.selector,
      "group",
      wrapper,
      degrees,
      placed(frame, pivot),
    );
  }
  if (h.how !== "transform")
    return fail(h.how === "disabled" ? h.reason : "not rotatable");
  return turnAbout(source, base, type, frame, degrees, pivot, live);
}

/** Wrap the rule in a group carrying an identity translate (and its z-index), for moving an animated element. */
export function wrapInGroup(
  source: string,
  selector: string,
  groupId?: string,
): SourceEditResult & { wrapper?: string } {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const a = analyze(source, selector);
  if (typeof a === "string") return fail(a);
  if (a.rule.selector.type === "root")
    return fail("the stage can't be wrapped");
  const refusal = wrapRefusal(source, a);
  if (refusal) return fail(`can't wrap: ${refusal}`);

  let name = groupId ?? `${a.rule.selector.name}-wrap`;
  for (
    let i = 2;
    !groupId && new RegExp(`#${escapeRe(name)}(?![\\w-])`).test(source);
    i++
  )
    name = `${a.rule.selector.name}-wrap-${i}`;

  // z-index orders siblings, so it moves up to the wrapper.
  const z = a.last("z-index");
  let inner = source;
  if (z !== undefined) {
    const r = setDeclaration(source, ruleSelText(a.rule), "z-index", null);
    if (!r.ok) return r;
    inner = r.source;
  }
  const a2 = analyze(inner, selector) as Analysis;
  const { start, end } = a2.rule.span;
  const ruleText = inner.slice(start, end);
  const indent = indentAt(inner, start);
  const inline = !/^\s*>?\s*$/.test(
    inner.slice(lineStartOf(inner, start), start),
  );
  const decls = `transform: translate(0px, 0px);${z !== undefined ? ` z-index: ${z};` : ""}`;
  // NOTE: a multi-line string value inside the rule gets the extra indent too.
  const text = inline
    ? `#${name} { ${decls} > ${ruleText} }`
    : `#${name} {\n${indent}  ${decls.replace("; ", `;\n${indent}  `)}\n\n${indent}  > ${ruleText.replace(/\n(?=.)/g, "\n  ")}\n${indent}}`;
  const out = applySplices(inner, [{ start, end, text }]);
  const r = commitValidated(out, cur.errs);
  if (!r.ok) return r;
  const loc = locate(out);
  const w = typeof loc !== "string" && findRule(loc.rules, `#${name}`);
  if (!w || !w.children.some((c) => ruleSelText(c) === ruleSelText(a.rule)))
    return fail("wrapping changed the rule structure; not applied");
  return { ...r, wrapper: `#${name}` };
}

// --- structure: add, delete, rename, reorder, group --------------------------

/** Comments and strings blanked to spaces (offsets kept), so token scans see only code. */
function codeOnly(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
    (m) => m.replace(/[^\n]/g, " "),
  );
}

/** `#name` / `.name` as a whole token. */
const tokenRe = (name: string, sigils = "#.") =>
  new RegExp(
    `(?<![\\w-])[${escapeRe(sigils)}]${escapeRe(name)}(?![\\w-])`,
    "g",
  );

const HEX_LIKE = /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const ID_RE = /^[A-Za-z_][\w-]*$/;

/** Whether the scene builds; the parse gate can't see dangling masks or id collisions. */
function buildError(source: string): string | null {
  try {
    buildSceneGraph(parseMemo(rawMemo, source));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Parse + build gate for structural edits: no new parse error, and no new build failure. */
function commitStructural(
  before: string,
  edited: string,
  errsBefore: number,
): SourceEditResult {
  const r = commitValidated(edited, errsBefore);
  if (!r.ok) return r;
  const err = buildError(edited);
  if (err && !buildError(before))
    return fail(`the scene would no longer build: ${err}`);
  return r;
}

interface Placed {
  rule: Rule;
  /** The node rules sharing its parent, in document order. */
  siblings: Rule[];
}

/** Every rule that draws a node (children, not `&:hover > #c` targets), with its siblings. */
function nodeRules(rules: Rule[], out: Placed[] = []): Placed[] {
  const siblings = rules.filter((r) => r.selector.type !== "root");
  for (const rule of siblings) {
    out.push({ rule, siblings });
    nodeRules(rule.children, out);
  }
  return out;
}

/** The one rule `selector` names, for a structural edit; refuses ambiguous and stage selectors. */
function structuralTarget(
  source: string,
  selector: string,
):
  | {
      placed: Placed | null;
      rule: Rule;
      loc: Exclude<ReturnType<typeof locate>, string>;
    }
  | string {
  const base = parseSelectorArg(selector).base;
  if (base === "root" || base === ":root")
    return "the stage itself can't be changed";
  const loc = locate(source);
  if (typeof loc === "string") return loc;
  const hits = nodeRules(loc.rules).filter((p) => ruleSelText(p.rule) === base);
  if (hits.length > 1)
    return `${hits.length} rules are named ${base}, so it is ambiguous which one is meant`;
  if (hits.length === 1) return { placed: hits[0], rule: hits[0].rule, loc };
  const parts = partRules(loc.defs, base);
  if (parts.length > 1) return ambiguousPart(base);
  return parts.length
    ? { placed: null, rule: parts[0], loc }
    : `no rule matches selector '${base}'`;
}

/** Start of a rule's text, including a `>` combinator in front of it. */
function blockStart(source: string, rule: Rule): number {
  let i = rule.span.start;
  while (i > 0 && /\s/.test(source[i - 1])) i--;
  return i > 0 && source[i - 1] === ">" ? i - 1 : rule.span.start;
}

const subtree = (rule: Rule): Rule[] => [
  rule,
  ...rule.children.flatMap(subtree),
];

const usesSiblingFns = (source: string, rules: Rule[]) =>
  rules.some((r) =>
    /sibling-(?:index|count)\(/.test(source.slice(r.span.start, r.span.end)),
  );

/** Names a new id must avoid: every `#x`/`.x` token, and the `-N` ids a `repeat:` derives. */
function takenNames(source: string): (name: string) => boolean {
  const code = codeOnly(source);
  const used = new Set(
    [...code.matchAll(/(?<![\w-])[#.]([A-Za-z_][\w-]*)/g)].map((m) => m[1]),
  );
  const repeated = new Map<string, number>();
  const loc = locate(source);
  // NOTE: ids a repeated `use:` instance derives from its symbol's children are left to the build gate.
  if (typeof loc !== "string")
    for (const { rule } of nodeRules(loc.rules)) {
      const d = rule.declarations.find((x) => x.property === "repeat");
      // A computed count is taken as large, so its copies stay clear.
      const n = d ? Number(valueText(source, d)) || 1000 : 0;
      if (n) for (const r of subtree(rule)) repeated.set(r.selector.name, n);
    }
  return (name) => {
    if (used.has(name) || name === "root") return true;
    const m = /^(.+)-(\d+)$/.exec(name);
    return !!m && Number(m[2]) <= (repeated.get(m[1]) ?? 0);
  };
}

/** `base-1`, `base-2`, … : the first id no rule, reference or repeat copy uses. */
export function uniqueId(source: string, base: string): string {
  const taken = takenNames(source);
  for (let i = 1; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

/** The file's indent unit, newline and whether it is written on one line. */
function styleOf(source: string) {
  return {
    nl: source.includes("\r\n") ? "\r\n" : "\n",
    unit: /^([ \t]+)\S/m.exec(source)?.[1] ?? "  ",
    oneLine: source.trim() !== "" && !source.trim().includes("\n"),
  };
}

/** Append `ruleText` (2-space indents) as the last top-level rule, or last child of group `opts.parent`, in the file's style. */
export function addRule(
  source: string,
  ruleText: string,
  opts: { parent?: string } = {},
): SourceEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const { nl, unit, oneLine } = styleOf(source);
  const lines = ruleText.trim().split(/\r?\n/);
  const flat = lines.map((l) => l.trim()).join(" ");
  const indented = (prefix: string) =>
    lines
      .map((l, i) => {
        const lead = /^ */.exec(l)![0].length;
        return `${i ? prefix : ""}${unit.repeat(Math.floor(lead / 2))}${l.trimStart()}`;
      })
      .join(nl);
  let out: string;
  if (!opts.parent) {
    const head = source.replace(/\s*$/, "");
    out = oneLine
      ? `${head} ${flat}`
      : `${head}${head ? nl + nl : ""}${indented("")}${nl}`;
  } else {
    const t = structuralTarget(source, opts.parent);
    if (typeof t === "string") return fail(t);
    const type = t.rule.declarations.find((d) => d.property === "type");
    if (type && valueText(source, type).trim() !== "group")
      return fail(`${opts.parent} is not a group`);
    const close = t.rule.span.end - 1;
    if (source[close] !== "}") return fail("could not locate the group body");
    const ls = lineStartOf(source, close);
    if (
      source.slice(ls, close).trim() !== "" ||
      !source.slice(t.rule.span.start, close).includes("\n")
    )
      out = applySplices(source, [
        { start: close, end: close, text: `> ${flat} ` },
      ]);
    else {
      const ind = indentAt(source, t.rule.span.start) + unit;
      out = applySplices(source, [
        { start: ls, end: ls, text: `${nl}${ind}> ${indented(ind)}${nl}` },
      ]);
    }
  }
  const r = commitStructural(source, out, cur.errs);
  if (!r.ok) return r;
  if (countNodeRules(out) <= countNodeRules(source))
    return fail("the new rule did not parse as an element; not applied");
  return r;
}

function countNodeRules(source: string): number {
  const loc = locate(source);
  return typeof loc === "string" ? 0 : nodeRules(loc.rules).length;
}

/** Line number (1-based) and trimmed text of the line holding `pos`. */
function lineAt(source: string, pos: number): string {
  const ls = lineStartOf(source, pos);
  const le = source.indexOf("\n", pos);
  const n = source.slice(0, pos).split("\n").length;
  return `line ${n}: ${source.slice(ls, le === -1 ? undefined : le).trim()}`;
}

/** Remove [start, end): whole lines when nothing else shares them, and one of the blank lines left around it. */
function cut(source: string, start: number, end: number): Splice {
  const ls = lineStartOf(source, start);
  let le = end;
  while (source[le] === " " || source[le] === "\t") le++;
  const lineEnds =
    le === source.length || source[le] === "\n" || source[le] === "\r";
  if (source.slice(ls, start).trim() !== "" || !lineEnds)
    return { start, end: le, text: "" };
  let e = le;
  if (source[e] === "\r") e++;
  if (source[e] === "\n") e++;
  let s = ls;
  const prevBlank = s > 0 && /(?:^|\n)[ \t]*\r?\n$/.test(source.slice(0, s));
  const nextBlank = /^(?:[ \t]*\r?\n|\s*$)/.test(source.slice(e));
  if (prevBlank && nextBlank) s = lineStartOf(source, s - 1);
  return { start: s, end: e, text: "" };
}

/** Remove the rule and its nested children; refuses when anything else refers to them. */
export function deleteRule(source: string, selector: string): SourceEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const t = structuralTarget(source, selector);
  if (typeof t === "string") return fail(t);
  if (!t.placed) return fail("it is inside a symbol definition (@define)");
  const { rule, siblings } = t.placed;
  const base = ruleSelText(rule);
  if (usesSiblingFns(source, siblings))
    return fail(
      "it or a sibling uses sibling-index()/sibling-count(), which deleting it would change",
    );
  const start = blockStart(source, rule);
  const end = rule.span.end;
  const code = codeOnly(source);
  const rest = code.slice(0, start) + " ".repeat(end - start) + code.slice(end);
  const repeats = /\brepeat\s*:/.test(code.slice(start, end));
  for (const r of subtree(rule)) {
    const name = r.selector.name;
    const re = repeats
      ? new RegExp(`(?<![\\w-])[#.]${escapeRe(name)}(?:-\\d+)?(?![\\w-])`, "g")
      : tokenRe(name);
    const m = re.exec(rest);
    if (m)
      return fail(
        `${r === rule ? base : `its child ${ruleSelText(r)}`} is referenced elsewhere (${lineAt(source, m.index)})${HEX_LIKE.test(name) ? ", or a colour reads the same" : ""}`,
      );
  }
  const out = applySplices(source, [cut(source, start, end)]);
  return commitStructural(source, out, cur.errs);
}

/** Rename an id rule and every reference to it: selectors, `mask:` sources, `@machine` triggers. */
export function renameRule(
  source: string,
  selector: string,
  newId: string,
): SourceEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const next = newId.trim().replace(/^#/, "");
  if (!ID_RE.test(next) || next === "root")
    return fail(
      `'${newId}' is not a valid id: use letters, digits, - and _, starting with a letter`,
    );
  const t = structuralTarget(source, selector);
  if (typeof t === "string") return fail(t);
  if (!t.placed) return fail("it is inside a symbol definition (@define)");
  if (t.rule.selector.type !== "id")
    return fail("only id rules can be renamed; a class names several elements");
  const old = t.rule.selector.name;
  if (next === old) return { ok: true, source };
  if (takenNames(source)(next)) return fail(`#${next} is already used`);
  const code = codeOnly(source);
  const refs = [...code.matchAll(tokenRe(old, "#"))];
  if (
    HEX_LIKE.test(old) &&
    refs.some((m) => !/^\s*\{/.test(code.slice(m.index + old.length + 1)))
  )
    return fail(
      `#${old} reads as a hex colour, so its references can't be told apart from colours`,
    );
  const copy = new RegExp(`(?<![\\w-])#${escapeRe(old)}-\\d+(?![\\w-])`).exec(
    code,
  );
  if (copy && /\brepeat\s*:/.test(code))
    return fail(
      `${lineAt(source, copy.index)} overrides a repeat copy of #${old}; rename those by hand`,
    );
  const out = applySplices(
    source,
    refs.map((m) => ({
      start: m.index,
      end: m.index + old.length + 1,
      text: `#${next}`,
    })),
  );
  return commitStructural(source, out, cur.errs);
}

export type ReorderDirection = "forward" | "backward" | "front" | "back";

/** Move the rule among its siblings (paint order is document order); refuses where z-index decides. */
export function reorderRule(
  source: string,
  selector: string,
  direction: ReorderDirection,
): SourceEditResult {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const t = structuralTarget(source, selector);
  if (typeof t === "string") return fail(t);
  if (!t.placed) return fail("it is inside a symbol definition (@define)");
  const { rule, siblings } = t.placed;
  const z = siblings.find((s) =>
    s.declarations.some((d) => d.property === "z-index"),
  );
  if (z)
    return fail(
      `${z === rule ? ruleSelText(rule) : `its sibling ${ruleSelText(z)}`} sets z-index, which decides paint order here; change z-index instead`,
    );
  const i = siblings.indexOf(rule);
  const last = siblings.length - 1;
  const j = {
    forward: Math.min(i + 1, last),
    backward: Math.max(i - 1, 0),
    front: last,
    back: 0,
  }[direction];
  if (i === j) return { ok: true, source };
  const lo = Math.min(i, j);
  const range = siblings.slice(lo, Math.max(i, j) + 1);
  if (usesSiblingFns(source, range))
    return fail(
      "it or a sibling uses sibling-index()/sibling-count(), which reordering would change",
    );
  const repeated = siblings
    .filter((s) => s.declarations.some((d) => d.property === "repeat"))
    .map((s) => s.selector.name);
  const copy = range.find((s) =>
    repeated.some((r) =>
      new RegExp(`^${escapeRe(r)}-\\d+$`).test(s.selector.name),
    ),
  );
  if (copy)
    return fail(
      `${ruleSelText(copy)} overrides a repeat copy and must stay after it`,
    );
  // Permute the sibling texts in place; separators, `>` prefixes and indents stay put.
  // NOTE: a comment above a rule stays at its position rather than travelling with the rule.
  const spans = range.map((r) => ({
    start: blockStart(source, r),
    end: r.span.end,
  }));
  const texts = spans.map((s) => source.slice(s.start, s.end));
  const [moved] = texts.splice(i - lo, 1);
  texts.splice(j - lo, 0, moved);
  const out = applySplices(
    source,
    spans.map((s, k) => ({ ...s, text: texts[k] })),
  );
  return commitStructural(source, out, cur.errs);
}

/** Copy the rule and its children right after it, every id renamed fresh; `ids` maps old id → new. */
export function duplicateRule(
  source: string,
  selector: string,
): SourceEditResult & { ids?: Map<string, string> } {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const t = structuralTarget(source, selector);
  if (typeof t === "string") return fail(t);
  if (!t.placed) return fail("it is inside a symbol definition (@define)");
  const a = analyze(source, selector);
  if (typeof a === "string") return fail(a);
  const refusal = wrapRefusal(source, a);
  if (refusal) return fail(refusal);
  const { rule, siblings } = t.placed;
  if (usesSiblingFns(source, siblings))
    return fail(
      "it or a sibling uses sibling-index()/sibling-count(), which a copy would change",
    );
  const rules = subtree(rule);
  const code = codeOnly(source);
  const start = blockStart(source, rule);
  const end = rule.span.end;
  const outside = code.slice(0, start) + code.slice(end);
  for (const r of rules) {
    const name = r.selector.name;
    if (r.selector.type !== "id")
      return fail(`its child ${ruleSelText(r)} is a class rule`);
    if (
      r.declarations.some(
        (d) => d.property === "repeat" || d.property === "use",
      )
    )
      return fail(`${ruleSelText(r)} repeats or instances a symbol`);
    if (HEX_LIKE.test(name))
      return fail(
        `#${name} reads as a hex colour, so it can't be renamed safely`,
      );
    if (
      new RegExp(`mask[\\w-]*\\s*:[^;}]*#${escapeRe(name)}(?![\\w-])`).test(
        outside,
      )
    )
      return fail(`#${name} is a mask source`);
  }
  // Fresh ids, kept clear of each other as well as of the file.
  const ids = new Map<string, string>();
  const taken = takenNames(source);
  const given = new Set<string>();
  for (const r of rules) {
    const base = r.selector.name.replace(/-\d+$/, "");
    let i = 1;
    while (taken(`${base}-${i}`) || given.has(`${base}-${i}`)) i++;
    given.add(`${base}-${i}`);
    ids.set(r.selector.name, `${base}-${i}`);
  }
  const text = source.slice(start, end);
  const textCode = code.slice(start, end);
  const refs = [...ids.keys()].flatMap((old) =>
    [...textCode.matchAll(tokenRe(old, "#"))].map((m) => ({
      start: m.index,
      end: m.index + old.length + 1,
      text: `#${ids.get(old)}`,
    })),
  );
  const copy = applySplices(text, refs);
  const ownLine =
    source.slice(lineStartOf(source, start), start).trim() === "" &&
    /^[ \t]*(?:\r?\n|$)/.test(source.slice(end));
  const { nl } = styleOf(source);
  const sep = ownLine
    ? `${nl}${findParent(t.loc.rules, rule) ? "" : nl}${indentAt(source, start)}`
    : " ";
  const out = applySplices(source, [{ start: end, end, text: sep + copy }]);
  const r = commitStructural(source, out, cur.errs);
  if (!r.ok) return r;
  if (countNodeRules(out) !== countNodeRules(source) + rules.length)
    return fail("the copy did not parse as elements; not applied");
  return { ...r, ids };
}

/** Wrap the rule in a new `group-N` (identity translate, so it moves like any group). */
export function groupRule(
  source: string,
  selector: string,
): SourceEditResult & { wrapper?: string } {
  const t = structuralTarget(source, selector);
  if (typeof t === "string") return fail(t);
  return wrapInGroup(source, selector, uniqueId(source, "group"));
}

/** Wrap adjacent sibling rules in one new `group-N` at their place, keeping their order. */
export function groupRules(
  source: string,
  selectors: string[],
): SourceEditResult & { wrapper?: string } {
  if (selectors.length === 1) return groupRule(source, selectors[0]);
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const placed: Placed[] = [];
  for (const sel of selectors) {
    const t = structuralTarget(source, sel);
    if (typeof t === "string") return fail(`${sel}: ${t}`);
    if (!t.placed)
      return fail(`${sel} is inside a symbol definition (@define)`);
    placed.push(t.placed);
  }
  const sibs = placed[0].siblings;
  // Each lookup parses afresh, so siblings are compared by position, not identity.
  if (placed.some((p) => p.siblings[0].span.start !== sibs[0].span.start))
    return fail("they don't share a parent; group elements that are siblings");
  const idx = [...new Set(placed.map((p) => p.siblings.indexOf(p.rule)))].sort(
    (a, b) => a - b,
  );
  if (idx[idx.length - 1] - idx[0] !== idx.length - 1)
    return fail(
      "they aren't next to each other in paint order; group adjacent layers",
    );
  const rules = idx.map((i) => sibs[i]);
  const z = rules.find((r) =>
    r.declarations.some((d) => d.property === "z-index"),
  );
  if (z) return fail(`${ruleSelText(z)} sets z-index`);
  if (usesSiblingFns(source, sibs))
    return fail(
      "a sibling uses sibling-index()/sibling-count(), which grouping would change",
    );
  for (const r of rules) {
    const a = analyze(source, ruleSelText(r));
    const refusal = typeof a === "string" ? a : wrapRefusal(source, a);
    if (refusal) return fail(`${ruleSelText(r)}: ${refusal}`);
  }
  // The last rule is wrapped in place; the earlier ones (offsets unchanged) move in ahead of it.
  const last = rules[rules.length - 1];
  const g = groupRule(source, ruleSelText(last));
  if (!g.ok || !g.wrapper) return g;
  const out = g.source;
  const loc = locate(out);
  const w = typeof loc === "string" ? null : findRule(loc.rules, g.wrapper);
  const inner = w?.children.find((c) => ruleSelText(c) === ruleSelText(last));
  if (!inner) return fail("could not locate the new group");
  const at = blockStart(out, inner);
  const ownLine = out.slice(lineStartOf(out, at), at).trim() === "";
  const sep = ownLine ? `${styleOf(out).nl}${indentAt(out, at)}` : " ";
  const moved = rules
    .slice(0, -1)
    .map(
      (r) =>
        `> ${source.slice(r.span.start, r.span.end).replace(/\n(?=.)/g, "\n  ")}${sep}`,
    )
    .join("");
  const from = blockStart(out, rules[0]);
  const to = blockStart(out, last);
  // Only whitespace between the moved rules: drop the whole run, else cut rule by rule so comments stay.
  const gaps = rules
    .slice(0, -1)
    .map((r, i) => out.slice(r.span.end, blockStart(out, rules[i + 1])));
  const final = applySplices(out, [
    ...(gaps.every((g) => g.trim() === "")
      ? [{ start: from, end: to, text: "" }]
      : rules
          .slice(0, -1)
          .map((r) => cut(out, blockStart(out, r), r.span.end))),
    { start: at, end: at, text: moved },
  ]);
  const r = commitStructural(source, final, cur.errs);
  if (!r.ok) return r;
  const loc2 = locate(final);
  const w2 = typeof loc2 !== "string" && findRule(loc2.rules, g.wrapper);
  const names = rules.map(ruleSelText);
  if (!w2 || !names.every((n) => w2.children.some((c) => ruleSelText(c) === n)))
    return fail("grouping changed the rule structure; not applied");
  return { ...r, wrapper: g.wrapper };
}

/** Take a plain group apart: its children move up to its place and keep where they are drawn. */
// NOTE: only a translate is pushed down; a scaled or rotated group is refused, since that needs the matrix split per child.
export function ungroupRule(
  source: string,
  selector: string,
): SourceEditResult & { children?: string[] } {
  const cur = parseCurrent(source);
  if (typeof cur === "string") return fail(cur);
  const t = structuralTarget(source, selector);
  if (typeof t === "string") return fail(t);
  if (!t.placed) return fail("it is inside a symbol definition (@define)");
  const { rule, siblings } = t.placed;
  const base = ruleSelText(rule);
  const a = analyze(source, base);
  if (typeof a === "string") return fail(a);
  if (rule.selector.type !== "id" || !isGroupRule(a) || a.has("use"))
    return fail("it isn't a group");
  if (!rule.children.length) return fail("it has no children");
  if (rule.states.length) return fail("it has :hover or :state() styles");
  const own = rule.declarations.find(
    (d) => !["type", "transform", "transform-origin"].includes(d.property),
  );
  if (own)
    return fail(
      `it sets ${own.property}, which would be lost; remove it first`,
    );
  if (usesSiblingFns(source, siblings))
    return fail(
      "an element here uses sibling-index()/sibling-count(), which ungrouping would change",
    );
  if (
    rule.children.some((c) =>
      c.declarations.some((d) => d.property === "z-index"),
    )
  )
    return fail("a child sets z-index, which only orders it inside the group");
  const code = codeOnly(source);
  const { start, end } = rule.preludeSpan;
  const ref = tokenRe(rule.selector.name).exec(
    code.slice(0, start) + " ".repeat(end - start) + code.slice(end),
  );
  if (ref)
    return fail(`it is referenced elsewhere (${lineAt(source, ref.index)})`);

  const fns = a.fns ?? [];
  if (a.tfBlock) return fail(a.tfBlock);
  if (
    fns.some((f) => !/^translate[XY]?$/i.test(f.name)) &&
    (channelValue(fns, "rotate") !== 0 ||
      channelValue(fns, "sx") !== 1 ||
      channelValue(fns, "sy") !== 1 ||
      fns.some((f) => /^(?:skew|matrix)/i.test(f.name)))
  )
    return fail("it is scaled, rotated or skewed; reset that first");
  const dx = channelValue(fns, "tx");
  const dy = channelValue(fns, "ty");

  const names = rule.children.map(ruleSelText);
  let moved = source;
  if (dx || dy)
    for (const [i, name] of names.entries()) {
      const c = structuralTarget(moved, name);
      if (typeof c === "string") return fail(`${name}: ${c}`);
      const type = lastOf(
        rule.children[i].declarations.filter((d) => d.property === "type"),
      );
      const shape = type ? valueText(source, type).trim() : "group";
      const how = describeMovability(moved, name, shape)?.move;
      // An animated child is moved through its parent, which is this group.
      if (how?.how === "wrap" || how?.how === "wrapper")
        return fail(
          `${name} needs the group to hold its position: ${ANIMATED_TRANSFORM}`,
        );
      const r = moveElement(moved, name, shape, dx, dy);
      if (!r.ok) return fail(`${name}: ${r.error}`);
      moved = r.source;
    }

  const at = structuralTarget(moved, base);
  if (typeof at === "string") return fail(at);
  const group = at.rule;
  const open = moved.indexOf("{", group.preludeSpan.end) + 1;
  const close = group.span.end - 1;
  const nested = blockStart(moved, group) !== group.span.start;
  // Its own declarations go, and at the top level the children's `>` too; comments stay.
  const splices: Splice[] = sourceDecls(group.declarations).map((d) => {
    const semi = /^\s*;/.exec(moved.slice(d.span.end));
    return cut(moved, d.span.start, d.span.end + (semi?.[0].length ?? 0));
  });
  if (!nested)
    for (const c of group.children)
      splices.push({
        start: blockStart(moved, c),
        end: c.span.start,
        text: "",
      });
  const body = applySplices(
    moved.slice(open, close),
    splices.map((s) => ({ ...s, start: s.start - open, end: s.end - open })),
  );
  const outer = indentAt(moved, group.span.start);
  const inner = indentAt(moved, blockStart(moved, group.children[0]));
  const extra = inner.startsWith(outer) ? inner.slice(outer.length) : "";
  const text = body
    .trim()
    .split("\n")
    .map((l) =>
      extra && l.startsWith(outer + extra) ? outer + l.slice(inner.length) : l,
    )
    .join("\n");
  const out = applySplices(moved, [
    { start: blockStart(moved, group), end: group.span.end, text },
  ]);
  const r = commitStructural(source, out, cur.errs);
  if (!r.ok) return r;
  if (countNodeRules(out) !== countNodeRules(source) - 1)
    return fail("ungrouping changed the rule structure; not applied");
  return { ...r, children: names };
}
