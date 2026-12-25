import type {
  CalcExpr,
  CalcNumeric,
  CalcValue,
  Value,
  VariableDefinition,
} from "@popkorn/parser";
import {
  calcNumericToValue,
  isCalcValue,
  isColorValue,
  isFunctionValue,
  isKeywordValue,
  isLengthValue,
  isNumberValue,
  isStringValue,
  isVariableRefValue,
  toCanonical,
} from "@popkorn/parser";
import { planCalcBatches, runCalcLane } from "./calc-batch.js";
import { type CompiledCalc, compileCalc, runCalc } from "./calc-compile.js";
import { type InputState, inputPathOf } from "./inputs.js";

// Keyed by AST identity; repeat copies carry distinct exprs, so only shared source dedups.
const compiledCalcCache = new WeakMap<CalcExpr, CompiledCalc>();

// Memoized "not defined", distinct from Map's undefined miss.
const VAR_UNDEFINED = Symbol("var-undefined");

/** Primitive a host reads/writes through the variable API. */
export type VariableValue = number | boolean | string;

export class VariableResolver {
  private staticVariables: Map<string, Value> = new Map();
  // `--x: input(path)` → path.
  private inputVariables: Map<string, string> = new Map();
  private hostOverrides: Map<string, VariableValue> = new Map();
  private triggers: Set<string> = new Set();
  private firedTriggers: Set<string> = new Set();

  // var() memo, valid for one epoch; every state change bumps the epoch.
  private frameEpoch = 0;
  private varMemo: Map<string, Value | typeof VAR_UNDEFINED> = new Map();
  private varMemoEpoch = -1;

  /** Called when a host sets or fires a variable. */
  onChange: (() => void) | null = null;
  /** `input(time)` was read since `beginFrame()`. */
  readsTime = false;

  // One stable object so compiled calc() runs allocate nothing to reach the resolver.
  private readonly calcCtx = {
    resolveCalcVar: (name: string, fallback?: Value): Value =>
      this.resolveVariable(name, fallback),
    resolveCalcInput: (path: string): number => this.resolveInput(path),
  };

  /** Invalidate the var() memo; called at the top of every draw. */
  beginFrame(): void {
    this.frameEpoch++;
    this.readsTime = false;
  }

  setVariables(variables: VariableDefinition[]): void {
    this.staticVariables.clear();
    this.inputVariables.clear();
    this.triggers.clear();

    for (const v of variables) {
      if (isFunctionValue(v.value) && v.value.name === "input") {
        const path = inputPathOf(v.value);
        if (path) this.inputVariables.set(v.name, path);
      } else if (isKeywordValue(v.value) && v.value.value === "trigger") {
        this.triggers.add(v.name);
      } else {
        this.staticVariables.set(v.name, v.value);
      }
    }
    this.onChange?.();
  }

  // Host API: author-declared `--variables` only; `input()` paths are read-only.

  /** Override the authored value; `--` prefix optional. */
  setVariable(name: string, value: VariableValue): void {
    this.hostOverrides.set(normalizeVarName(name), value);
    this.frameEpoch++;
    this.onChange?.();
  }

  /** Undefined for unknown names. */
  getVariable(name: string): VariableValue | undefined {
    const v = this.lookupDefinedVar(normalizeVarName(name));
    return v === VAR_UNDEFINED ? undefined : valueToPrimitive(v);
  }

  /** Reads `true` for exactly one frame, until `endFrame()`. */
  fire(name: string): void {
    this.firedTriggers.add(normalizeVarName(name));
    this.frameEpoch++;
    this.onChange?.();
  }

  /** Must run once per frame after the node walk, so triggers are momentary. */
  endFrame(): void {
    if (this.firedTriggers.size > 0) {
      this.firedTriggers.clear();
      this.frameEpoch++;
    }
  }

  private inputState: InputState = {
    cursor: { x: 0, y: 0, isDown: false, pressed: false },
    scroll: { x: 0, y: 0, progress: 0 },
    time: 0,
  };

  updateInputState(state: InputState): void {
    this.inputState = state;
    this.frameEpoch++;
  }

  resolveValue(value: Value): Value {
    if (isVariableRefValue(value)) {
      return this.resolveVariable(value.name, value.fallback);
    }
    if (isCalcValue(value)) {
      return this.resolveCalc(value);
    }
    return value;
  }

  /** Reactive calc() only; static calc is folded at build time. */
  private resolveCalc(value: CalcValue): Value {
    const n = this.runCalcValue(value);
    return n ? calcNumericToValue(n) : { type: "number", value: 0 };
  }

  /** Batched programs read their lane (calc-batch.ts); others run the scalar VM. */
  private runCalcValue(value: CalcValue): CalcNumeric | null {
    const p = this.compiledFor(value);
    if (p.lane) return runCalcLane(p.lane, this.calcCtx, this.frameEpoch);
    return runCalc(p, this.calcCtx);
  }

  /** Once per scene; a pure optimization. Returns how many values joined a batch. */
  planCalcBatches(values: Value[]): number {
    const programs: CompiledCalc[] = [];
    for (const v of values) {
      if (isCalcValue(v)) programs.push(this.compiledFor(v));
    }
    return planCalcBatches(programs);
  }

  private compiledFor(value: CalcValue): CompiledCalc {
    let compiled = compiledCalcCache.get(value.expr);
    if (!compiled) {
      compiled = compileCalc(value.expr);
      compiledCalcCache.set(value.expr, compiled);
    }
    return compiled;
  }

  /** Host override > trigger > input > static, memoized per epoch; `fallback` applies fresh. */
  resolveVariable(name: string, fallback?: Value): Value {
    const defined = this.lookupDefinedVar(name);
    if (defined !== VAR_UNDEFINED) return defined;
    if (fallback) return this.resolveValue(fallback);
    return { type: "number", value: 0 };
  }

  private lookupDefinedVar(name: string): Value | typeof VAR_UNDEFINED {
    if (this.varMemoEpoch !== this.frameEpoch) {
      this.varMemo.clear();
      this.varMemoEpoch = this.frameEpoch;
    }
    const hit = this.varMemo.get(name);
    if (hit !== undefined) return hit;
    // Undefined while it resolves, so a variable that reads itself ends here.
    this.varMemo.set(name, VAR_UNDEFINED);
    const v = this.computeDefinedVar(name);
    this.varMemo.set(name, v);
    return v;
  }

  private computeDefinedVar(name: string): Value | typeof VAR_UNDEFINED {
    if (this.hostOverrides.has(name)) {
      return primitiveToValue(this.hostOverrides.get(name)!);
    }
    if (this.triggers.has(name)) {
      return {
        type: "keyword",
        value: this.firedTriggers.has(name) ? "true" : "false",
      };
    }
    const path = this.inputVariables.get(name);
    if (path !== undefined) {
      return { type: "number", value: this.resolveInput(path) };
    }
    if (this.staticVariables.has(name)) {
      return this.resolveValue(this.staticVariables.get(name)!);
    }
    return VAR_UNDEFINED;
  }

  /** `resolveNumeric` for a 0..1 property, where 50% is 0.5. */
  resolveFraction(value: Value): number {
    return this.resolveNumeric(value, 0.01);
  }

  resolveNumeric(value: Value, percent = 1): number {
    // Hot path: skip boxing the calc result into a Value.
    if (isCalcValue(value)) {
      const n = this.runCalcValue(value);
      if (!n) return 0;
      return n.unit === "%" ? n.value * percent : toCanonical(n.value, n.unit);
    }
    const resolved = this.resolveValue(value);

    if (isNumberValue(resolved)) {
      return resolved.value;
    }
    if (isLengthValue(resolved)) {
      if (resolved.unit === "%") return resolved.value * percent;
      return toCanonical(resolved.value, resolved.unit);
    }
    // Booleans (host/trigger vars) coerce to 1/0 in a numeric binding.
    if (isKeywordValue(resolved)) {
      if (resolved.value === "true") return 1;
      if (resolved.value === "false") return 0;
    }
    return 0;
  }

  /** `resolveNumeric` with input(time) reading `time`, a node's own clock. */
  resolveNumericAt(value: Value, time: number): number {
    const { inputState } = this;
    const global = inputState.time;
    if (time === global) return this.resolveNumeric(value);
    inputState.time = time;
    this.frameEpoch++;
    const n = this.resolveNumeric(value);
    inputState.time = global;
    this.frameEpoch++;
    return n;
  }

  /** Unknown paths resolve to 0. */
  resolveInput(path: string): number {
    // Switch, not split(): runs per binding per frame.
    switch (path) {
      case "cursor.x":
        return this.inputState.cursor.x;
      case "cursor.y":
        return this.inputState.cursor.y;
      case "cursor.isDown":
        return this.inputState.cursor.isDown ? 1 : 0;
      case "scroll.x":
        return this.inputState.scroll.x;
      case "scroll.y":
        return this.inputState.scroll.y;
      // NOTE: headless stays at the InputState default (0).
      case "scroll.progress":
        return this.inputState.scroll.progress;
      case "time":
        this.readsTime = true;
        return this.inputState.time;
      default:
        if (path.startsWith("media.")) return resolveMedia(path);
        return 0;
    }
  }
}

/** Read per resolve, no subscription. NOTE: headless falls back to 0. */
function resolveMedia(path: string): number {
  const mm = typeof matchMedia !== "undefined" ? matchMedia : undefined;
  switch (path) {
    case "media.prefers-reduced-motion":
      return mm && mm("(prefers-reduced-motion: reduce)").matches ? 1 : 0;
    case "media.hover":
      return mm && mm("(hover: hover)").matches ? 1 : 0;
    case "media.width":
      return typeof window !== "undefined" ? window.innerWidth : 0;
    case "media.height":
      return typeof window !== "undefined" ? window.innerHeight : 0;
    default:
      return 0;
  }
}

function normalizeVarName(name: string): string {
  return name.startsWith("--") ? name : `--${name}`;
}

/** Booleans → keywords; strings stay untyped (text or color) and the binding slot decides. */
function primitiveToValue(v: VariableValue): Value {
  if (typeof v === "boolean")
    return { type: "keyword", value: v ? "true" : "false" };
  if (typeof v === "string") return { type: "string", value: v };
  return { type: "number", value: v };
}

/** A resolved Value as a host primitive (`true`/`false` keywords → booleans). */
function valueToPrimitive(v: Value): VariableValue {
  if (isNumberValue(v) || isLengthValue(v)) return v.value;
  if (isKeywordValue(v)) {
    if (v.value === "true") return true;
    if (v.value === "false") return false;
    return v.value;
  }
  if (isStringValue(v) || isColorValue(v)) return v.value;
  return 0;
}
