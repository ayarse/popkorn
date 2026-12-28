// Build-time folding of static :root var()s and calc(), and of node-scoped custom properties.

import type {
  CalcValue,
  Declaration,
  Value,
  VariableDefinition,
  VariableRefValue,
} from "@popkorn/parser";
import {
  evalCalcStatic,
  mapValue,
  someValue,
  substituteValue,
} from "@popkorn/parser";

const isReactive = (v: Value): boolean =>
  v.type === "variable" || (v.type === "function" && v.name === "input");

// var()/input() in the value, a list, or calc(); other function args and random() are build-time and never bind.
export function hasVariableReference(value: Value): boolean {
  if (isReactive(value)) return true;
  if (value.type === "list") return value.values.some(hasVariableReference);
  if (value.type === "calc") return someValue(value, isReactive);
  return false;
}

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
  return substituteValue(value, (v) => {
    if (v.type === "variable") return resolveVar(v, variables);
    if (v.type === "calc") return foldCalc(v, variables);
    return undefined;
  });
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

/** Custom properties a node sees from itself and its ancestors; `:root` ones stay out so they stay live. */
export type VarScope = ReadonlyMap<string, Value>;

export const isCustomProperty = (d: Declaration): boolean =>
  d.property.startsWith("--");

/** Replace the var()s that name a scoped property; every other var() is untouched. */
export function inlineScoped(value: Value, scope: VarScope): Value {
  if (scope.size === 0) return value;
  return substituteValue(value, (v) =>
    v.type === "variable" ? scope.get(v.name) : undefined,
  );
}

/** `parent` plus a node's own custom properties, each computed once here; a cyclic one stays undefined. */
export function extendScope(
  parent: VarScope,
  declarations: Declaration[],
  freeze: (d: Declaration) => Value,
  onCycle: (name: string) => void,
): VarScope {
  const own = new Map<string, Declaration>();
  for (const d of declarations) if (isCustomProperty(d)) own.set(d.property, d);
  if (own.size === 0) return parent;

  const scope = new Map(parent);
  for (const name of own.keys()) scope.delete(name);
  const visited = new Set<string>();
  const open = new Set<string>();
  const visit = (name: string, d: Declaration): void => {
    visited.add(name);
    open.add(name);
    let cyclic = false;
    someValue(d.value, (x) => {
      const ref = x.type === "variable" ? own.get(x.name) : undefined;
      if (ref && open.has(ref.property)) cyclic = true;
      else if (ref && !visited.has(ref.property)) visit(ref.property, ref);
      return false;
    });
    open.delete(name);
    if (cyclic) {
      onCycle(name);
      return;
    }
    const value = freeze({ ...d, value: inlineScoped(d.value, scope) });
    let size = 0;
    if (someValue(value, () => ++size > EXPANSION_CAP))
      throw new Error(
        `custom properties expand to more than ${EXPANSION_CAP} values at '${name}'`,
      );
    const readsVar = someValue(value, (x) => x.type === "variable");
    scope.set(name, readsVar ? value : resolveStaticVars(value, new Map()));
  };
  for (const [name, d] of own) if (!visited.has(name)) visit(name, d);
  return scope;
}
