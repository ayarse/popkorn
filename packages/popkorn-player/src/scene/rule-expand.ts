// Rule-level expansion: `use:` symbols, `repeat:` copies, declaration rewrites.

import type {
  Declaration,
  DefinitionRule,
  Rule,
  StateRule,
  Value,
} from "@popkorn/parser";
import {
  getStringValue,
  isNumberValue,
  mapValue,
  someValue,
} from "@popkorn/parser";
import type { VarScope } from "./static-vars.js";
import {
  hasVariableReference,
  inlineScoped,
  resolveStaticVars,
} from "./static-vars.js";

// `repeat:` copy cap — a typo'd count must not OOM. Above this is a diagnostic.
const REPEAT_CAP = 10000;

// An id, or a namespaced `@define` instance id ending in it.
export const idMatches = (nodeId: string, name: string): boolean =>
  nodeId === name || nodeId.endsWith(`.${name}`);

// The `repeat:` count or null; static only (the tree is fixed over time).
export function repeatCount(
  rule: Rule,
  variables: Map<string, Value>,
  scope: VarScope,
): number | null {
  const decl = rule.declarations.find((d) => d.property === "repeat");
  if (!decl) return null;
  const id = rule.selector.name;
  const resolved = resolveStaticVars(
    inlineScoped(decl.value, scope),
    variables,
  );
  if (hasVariableReference(resolved)) {
    throw new Error(
      `repeat on '#${id}' must be a static count, not a reactive input()/var() (node count is fixed over the timeline)`,
    );
  }
  if (!isNumberValue(resolved) || !Number.isInteger(resolved.value)) {
    throw new Error(
      `repeat on '#${id}' must be a positive integer (use display:none to hide a node)`,
    );
  }
  const value = resolved.value;
  if (value < 1) {
    throw new Error(
      `repeat on '#${id}' must be >= 1 (use display:none to hide a node), got ${value}`,
    );
  }
  if (value > REPEAT_CAP) {
    throw new Error(
      `repeat on '#${id}' is ${value}, over the cap of ${REPEAT_CAP}`,
    );
  }
  return value;
}

// Merge a `use:` definition into the use-site (which wins); detects cycles.
export function expandUse(
  rule: Rule,
  definitions: Map<string, DefinitionRule>,
  inProgress: Set<string> = new Set(),
): Rule {
  const useDecl = rule.declarations.find((d) => d.property === "use");
  if (!useDecl) return rule;

  const name = getStringValue(useDecl.value);
  const def = definitions.get(name);
  if (!def) {
    throw new Error(
      `unknown symbol '${name}' referenced by use: in rule '${rule.selector.name}'`,
    );
  }
  if (inProgress.has(name)) {
    throw new Error(
      `cyclic symbol definition: ${[...inProgress, name].join(" -> ")}`,
    );
  }
  inProgress.add(name);

  // Resolve the definition's own body first (it may `use:` another symbol).
  const resolvedDef = expandUse(
    {
      type: "rule",
      selector: { type: "id", name },
      declarations: def.declarations,
      children: def.children,
      states: def.states,
      // Synthetic wrapper around a @define body — no source span of its own.
      span: { start: 0, end: 0 },
      preludeSpan: { start: 0, end: 0 },
    },
    definitions,
    inProgress,
  );
  inProgress.delete(name);

  const instanceId = rule.selector.name;
  const paths = new Map<string, string>();
  const note = (r: Rule, prefix: string): void => {
    const path = `${prefix}.${r.selector.name}`;
    paths.set(r.selector.name, path);
    for (const c of r.children) note(c, path);
  };
  for (const c of resolvedDef.children) note(c, instanceId);
  const scoped = renameRefs(resolvedDef, paths);
  return {
    type: "rule",
    selector: rule.selector,
    // Def first so use-site declarations win; `use` itself is dropped.
    declarations: [
      ...scoped.declarations.filter((d) => d.property !== "use"),
      ...rule.declarations.filter((d) => d.property !== "use"),
    ],
    // Cloned+namespaced def children, then the use-site's own children.
    children: [
      ...scoped.children.map((c) => namespaceChild(c, instanceId)),
      ...rule.children,
    ],
    states: mergeStates(scoped.states, rule.states),
    span: rule.span,
    preludeSpan: rule.preludeSpan,
  };
}

// A rule minus its `repeat:` declaration.
export function stripRepeatDecl(rule: Rule): Rule {
  return {
    ...rule,
    declarations: rule.declarations.filter((d) => d.property !== "repeat"),
  };
}

// `mask: #id` and the like; a hex-shaped id lexes as a color, so only properties that take no color read those as ids.
const refName = (property: string, v: Value): string | null =>
  (v.type === "keyword" && v.value.startsWith("#")) ||
  (v.type === "color" && (property === "mask" || property === "emit-from"))
    ? v.value.slice(1)
    : null;

/** Point `#id` references in a rule tree at the new names of the nodes that move with it. */
function renameRefs(rule: Rule, names: ReadonlyMap<string, string>): Rule {
  if (names.size === 0) return rule;
  const map = (d: Declaration): Value =>
    mapValue(d.value, (v) => {
      const to = names.get(refName(d.property, v) ?? "");
      return to === undefined
        ? undefined
        : { type: "keyword", value: `#${to}` };
    });
  const decls = (list: Declaration[]): Declaration[] =>
    list.map((d) => {
      const value = map(d);
      return value === d.value ? d : { ...d, value };
    });
  return {
    ...rule,
    declarations: decls(rule.declarations),
    children: rule.children.map((c) => renameRefs(c, names)),
    states: rule.states.map((s) => ({
      ...s,
      declarations: decls(s.declarations),
    })),
  };
}

/** Ids in the tree that something in it refers to; usually none, which spares each copy the rewrite. */
function ownRefs(rule: Rule): string[] {
  const ids = new Set<string>();
  const refs = new Set<string>();
  const visit = (r: Rule): void => {
    if (r.selector.type === "id") ids.add(r.selector.name);
    for (const { declarations } of [r, ...r.states])
      for (const d of declarations)
        someValue(d.value, (v) => {
          const name = refName(d.property, v);
          if (name) refs.add(name);
          return false;
        });
    r.children.forEach(visit);
  };
  visit(rule);
  return [...refs].filter((name) => ids.has(name));
}

/** `n` copies of a rule with `-1`…`-n` on every id in it, and on its references to them. */
export function repeatCopies(rule: Rule, n: number): Rule[] {
  const refs = ownRefs(rule);
  return Array.from({ length: n }, (_, i) => {
    const suffix = `-${i + 1}`;
    const names = new Map(refs.map((name) => [name, name + suffix]));
    return suffixRuleIds(renameRefs(rule, names), suffix);
  });
}

// Suffix every id in a rule tree, state-block children included.
function suffixRuleIds(rule: Rule, suffix: string): Rule {
  const selector =
    rule.selector.type === "id"
      ? { ...rule.selector, name: rule.selector.name + suffix }
      : rule.selector;
  return {
    ...rule,
    selector,
    children: rule.children.map((c) => suffixRuleIds(c, suffix)),
    states: rule.states.map((s) => ({
      ...s,
      children: s.children.map((c) => suffixRuleIds(c, suffix)),
    })),
  };
}

// No type/use/children: a per-copy override rather than a new node.
export function isPureOverride(rule: Rule): boolean {
  return (
    rule.children.length === 0 &&
    !rule.declarations.some(
      (d) => d.property === "type" || d.property === "use",
    )
  );
}

// A symbol's children may repeat; the symbol itself is one node per `use:`.
export function assertSymbolNotRepeated(def: DefinitionRule): void {
  if (def.declarations.some((d) => d.property === "repeat"))
    throw new Error(
      `repeat: on @define '${def.name}' itself is not allowed — put it on a child, or on the node that use:s the symbol`,
    );
}

// Namespace a definition child's ids under the instance (`spark1.tail`).
function namespaceChild(rule: Rule, prefix: string): Rule {
  const name = `${prefix}.${rule.selector.name}`;
  return {
    type: "rule",
    selector: { ...rule.selector, name },
    declarations: rule.declarations, // values are read-only during build
    children: rule.children.map((c) => namespaceChild(c, name)),
    states: rule.states,
    span: rule.span,
    preludeSpan: rule.preludeSpan,
  };
}

// Rewrite matching values in a rule's own + state-block declarations; same rule if none match.
export function mapRuleDecls(
  rule: Rule,
  test: (v: Value) => boolean,
  map: (d: Declaration) => Value,
): Rule {
  let hit = false;
  const mapDecls = (decls: Declaration[]): Declaration[] =>
    decls.map((d) => {
      if (!test(d.value)) return d;
      hit = true;
      return { ...d, value: map(d) };
    });
  const declarations = mapDecls(rule.declarations);
  const states = rule.states.map((s) => ({
    ...s,
    declarations: mapDecls(s.declarations),
    children: s.children.map((c) => ({
      ...c,
      declarations: mapDecls(c.declarations),
    })),
  }));
  return hit ? { ...rule, declarations, states } : rule;
}

const stateKey = ({ state, machineState: m }: StateRule): string =>
  m ? `${state}(${m.machine ?? ""}.${m.name})` : state;

// One block per state: the definition's declarations first, so the use-site's win.
export function mergeStates(
  defStates: StateRule[],
  useStates: StateRule[],
): StateRule[] {
  const merged = new Map<string, StateRule>();
  for (const s of [...defStates, ...useStates]) {
    const key = stateKey(s);
    const was = merged.get(key);
    // Re-inserted, so a use-site block still applies after the definition's other states.
    merged.delete(key);
    merged.set(
      key,
      was
        ? {
            ...s,
            declarations: [...was.declarations, ...s.declarations],
            children: [...was.children, ...s.children],
          }
        : s,
    );
  }
  return [...merged.values()];
}
