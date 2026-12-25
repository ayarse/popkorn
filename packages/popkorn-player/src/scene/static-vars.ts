// Build-time folding of static :root var()s and calc().

import type {
  CalcValue,
  Value,
  VariableDefinition,
  VariableRefValue,
} from "@popkorn/parser";
import { evalCalcStatic, mapValue, someValue } from "@popkorn/parser";

const isReactive = (v: Value): boolean =>
  v.type === "variable" || (v.type === "function" && v.name === "input");

// var()/input() in the value, a list, or calc(); other function args and random() are build-time and never bind.
export function hasVariableReference(value: Value): boolean {
  if (isReactive(value)) return true;
  if (value.type === "list") return value.values.some(hasVariableReference);
  if (value.type === "calc") return someValue(value, isReactive);
  return false;
}

type ListValue = Extract<Value, { type: "list" }>;

// Values that :root vars may pull in through one another; doubling chains blow up exponentially.
const EXPANSION_CAP = 10_000;

/** The :root vars with the static var()s inside them folded; a cycle stays an unresolved var(). */
export function foldVariables(
  definitions: VariableDefinition[],
): Map<string, Value> {
  const raw = new Map(definitions.map((v) => [v.name, v.value]));
  const folded = new Map<string, Value>();
  const sizes = new Map<string, number>();
  let expanded = 0;
  const fold = (name: string, value: Value): number => {
    const known = sizes.get(name);
    if (known !== undefined) return known;
    // Until it is folded, a var reads as a reference to itself.
    sizes.set(name, 0);
    folded.set(name, { type: "variable", name });
    let own = 0;
    let pulled = 0;
    someValue(value, (x) => {
      const ref = x.type === "variable" ? raw.get(x.name) : undefined;
      if (x.type === "variable" && ref) pulled += fold(x.name, ref);
      else own++;
      return false;
    });
    expanded += pulled;
    if (expanded > EXPANSION_CAP)
      throw new Error(
        `custom properties expand to more than ${EXPANSION_CAP} values at '${name}'`,
      );
    folded.set(name, resolveStaticVars(value, folded));
    sizes.set(name, own + pulled);
    return own + pulled;
  };
  for (const [name, value] of raw) fold(name, value);
  return folded;
}

// Inline static var()s from foldVariables(); reactive/undefined ones stay for bindings.
export function resolveStaticVars(
  value: Value,
  variables: Map<string, Value>,
): Value {
  return mapValue(value, (v) => {
    if (v.type === "variable") return resolveVar(v, variables);
    if (v.type === "function" && v.name === "input") return v; // reactive; args left alone
    if (v.type === "calc") return foldCalc(v, variables);
    if (v.type === "function") {
      const args = resolveItems(v.args, variables, () => true);
      return args === v.args ? v : { ...v, args };
    }
    if (v.type === "list") {
      const { separator } = v;
      const values = resolveItems(
        v.values,
        variables,
        (list) => list.separator === separator,
      );
      return values === v.values ? v : { ...v, values };
    }
    return undefined;
  });
}

// A var() holding a list splices in where `splices` allows: `rgb(var(--rgb))`, `1s var(--rest)`.
function resolveItems(
  items: Value[],
  variables: Map<string, Value>,
  splices: (list: ListValue) => boolean,
): Value[] {
  const out = items.flatMap((item) => {
    const r = resolveStaticVars(item, variables);
    if (item.type !== "variable" || r.type !== "list" || !splices(r)) return r;
    // Function args are flat, so a comma list's groups flatten too.
    return r.values.flatMap((x) =>
      x.type === "list" && splices(x) ? x.values : x,
    );
  });
  return out.length === items.length && out.every((x, i) => x === items[i])
    ? items
    : out;
}

function resolveVar(v: VariableRefValue, variables: Map<string, Value>): Value {
  const resolved = variables.get(v.name);
  if (resolved) return hasVariableReference(resolved) ? v : resolved;
  // Undefined var: fall back to the authored fallback (if static).
  const fallback = v.fallback && resolveStaticVars(v.fallback, variables);
  return fallback && !hasVariableReference(fallback) ? fallback : v;
}

// Resolve the calc()'s leaves, then fold it to a literal unless still reactive.
function foldCalc(v: CalcValue, variables: Map<string, Value>): Value {
  const resolved = mapValue(v, (x) =>
    x === v ? undefined : resolveStaticVars(x, variables),
  );
  if (resolved.type !== "calc" || hasVariableReference(resolved))
    return resolved;
  return evalCalcStatic(resolved) ?? resolved;
}
