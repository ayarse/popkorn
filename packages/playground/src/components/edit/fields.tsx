// Inspector building blocks: sections, text, number and dropdown fields over one declaration.

import { Check, ChevronDown, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { EnumSpec } from "@/components/edit/enums";
import {
  keepUnit,
  nextGesture,
  numberView,
  stepNumber,
  storeNumber,
  swapTimeUnit,
  unitStep,
} from "@/components/edit/values";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isPerCopy } from "@/lib/source-edits";
import { cn } from "@/lib/utils";

export type Commit = (value: string | null, coalesceKey?: string) => void;

/** One declaration as the inspector sees it; `commit(null)` removes it. */
export interface FieldModel {
  property: string;
  /** Shown value: the rule's own, or the root custom property it is bound to. */
  value: string | undefined;
  /** The root custom property this field edits through `var()`. */
  tag?: string;
  /** Where the value comes from when a shorthand sets it. */
  hint?: string;
  /** Set in the state or instance being edited; `reset` removes it so the value underneath shows. */
  override?: { label: string; reset: () => void };
  commit: Commit;
}

export const boxClass =
  "flex h-7 min-w-0 items-center rounded-md border border-input bg-background/60 text-[11px] text-foreground focus-within:ring-2 focus-within:ring-ring";
const inputClass =
  "h-full min-w-0 flex-1 bg-transparent font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/50";

/** Frame-aligned throttle: a new key commits next frame, then at most once per `ms`; `flush` sends the pending value now. */
export function throttleCommit(
  commit: Commit,
  ms = 50,
  raf: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  caf: (id: number) => void = (id) => cancelAnimationFrame(id),
  now: () => number = () => performance.now(),
) {
  let id = 0;
  let last = -Infinity;
  let value: string | null = null;
  let key: string | undefined;
  const send = () => {
    id = 0;
    last = now();
    commit(value, key);
  };
  const tick = () => {
    if (now() - last >= ms) send();
    else id = raf(tick);
  };
  const flush = () => {
    if (!id) return;
    caf(id);
    send();
  };
  const schedule = (v: string | null, k: string) => {
    if (k !== key) last = -Infinity;
    value = v;
    key = k;
    id ||= raf(tick);
  };
  return { schedule, flush };
}

/** Throttles a gesture's live commits (see `throttleCommit`); flushes the trailing value on unmount. */
export function useFrameCommit(commit: Commit) {
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const s = useRef<ReturnType<typeof throttleCommit>>(null);
  s.current ??= throttleCommit((v, k) => commitRef.current(v, k));
  const { schedule, flush } = s.current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: flush the trailing value on unmount only
  useEffect(() => flush, []);
  return { schedule, flush };
}

/** What a field writes on Enter or blur: null unless the person changed the text they `started` on, or if it already shows. */
export function typedChange(
  draft: string | null,
  started: string,
  current: string,
): string | null {
  const t = draft?.trim();
  return t === undefined || t === started.trim() || t === current.trim()
    ? null
    : t;
}

/** A field's typed text; until the person types, the field follows `current`. */
function useDraft(current: string) {
  const [draft, setDraft] = useState<string | null>(null);
  const started = useRef("");
  return {
    shown: draft ?? current,
    type: (text: string) => {
      if (draft === null) started.current = current;
      setDraft(text);
    },
    clear: () => setDraft(null),
    /** End the edit: the text to write, or null. */
    take: () => {
      setDraft(null);
      return typedChange(draft, started.current, current);
    },
  };
}

export function Section({
  title,
  action,
  children,
}: {
  title: string;
  /** Header controls (add/remove), right-aligned. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="space-y-2 border-b border-border px-3 py-2.5"
    >
      <div className="flex h-5 items-center justify-between">
        <h3 className="text-[11px] font-semibold text-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Two controls side by side. */
export const Row = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-2 gap-2">{children}</div>
);

/** The override marker: a dot that is also the per-field reset button. */
export function OverrideReset({ model }: { model: FieldModel }) {
  const o = model.override;
  if (!o) return null;
  const label = `Reset ${model.property} (${o.label})`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={o.reset}
      className="group/ov mr-1 flex size-4 shrink-0 items-center justify-center rounded text-violet-400 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="size-1.5 rounded-full bg-violet-400 group-hover/ov:hidden group-focus-visible/ov:hidden" />
      <RotateCcw className="hidden size-3 group-hover/ov:block group-focus-visible/ov:block" />
    </button>
  );
}

/** Marks a value each `repeat` copy computes for itself. */
function PerCopyChip({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span
      className="mr-1 shrink-0 rounded bg-secondary px-1 text-[10px] text-muted-foreground"
      title="Varies by index: each copy computes its own value from this formula. Edit it as text."
    >
      varies
    </span>
  );
}

function TagChip({ tag }: { tag?: string }) {
  if (!tag) return null;
  return (
    <span
      className="mr-1 shrink-0 rounded bg-secondary px-1 font-mono text-[10px] text-muted-foreground"
      title={`Bound to ${tag}: edits change the variable on root`}
    >
      {tag}
    </span>
  );
}

/** Free-text declaration row: commits on Enter or blur, Escape reverts, empty removes. */
export function TextField({
  model,
  label,
  plain,
  autoFocus,
  onAutoFocus,
  bare,
  className,
}: {
  model: FieldModel;
  label?: string;
  /** Just the input, no label column (the accessible name stays). */
  bare?: boolean;
  /** No unit carry-over and no arrow stepping. */
  plain?: boolean;
  autoFocus?: boolean;
  onAutoFocus?: () => void;
  className?: string;
}) {
  const { value, hint } = model;
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    onAutoFocus?.();
  }, []);
  const draft = useDraft(value ?? "");
  const { shown } = draft;
  const key = useRef("");
  const name = label ?? model.property;

  const commit = () => {
    const v = draft.take();
    if (v === null) return;
    model.commit(v === "" ? null : plain ? v : keepUnit(v, value));
  };

  return (
    <div
      className={cn(
        !bare && "grid grid-cols-[84px_1fr] items-center gap-2",
        className,
      )}
    >
      {!bare && (
        <label
          htmlFor={id}
          className="truncate text-[11px] text-muted-foreground"
          title={model.tag ? `${name} → ${model.tag}` : name}
        >
          {name}
        </label>
      )}
      <div className={cn(boxClass, "pl-2")}>
        <input
          ref={inputRef}
          id={id}
          aria-label={bare ? name : undefined}
          value={shown}
          placeholder={hint ?? "none"}
          title={hint ?? (shown.length > 30 ? shown : undefined)}
          spellCheck={false}
          onFocus={() => {
            key.current = nextGesture();
          }}
          onChange={(e) => draft.type(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              draft.clear();
            } else if (
              !plain &&
              (e.key === "ArrowUp" || e.key === "ArrowDown")
            ) {
              const step =
                (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
              const next = stepNumber(shown, step);
              if (!next) return;
              e.preventDefault();
              draft.clear();
              model.commit(next, key.current);
            }
          }}
          className={inputClass}
        />
        <PerCopyChip show={isPerCopy(value)} />
        <TagChip tag={model.tag} />
        <OverrideReset model={model} />
      </div>
    </div>
  );
}

/**
 * Figma-style number input: a short label inside the field that scrubs on drag, arrows step
 * by 1 (Shift 10), and the source unit is kept. A non-numeric value (var(), calc()) stays text.
 */
export function NumberField({
  model,
  label,
  name,
  unit = "",
  scale,
  min,
  max,
  suffix,
}: {
  model: FieldModel;
  /** Short in-field label (X, W, a glyph). */
  label: ReactNode;
  /** Accessible name; defaults to the property. */
  name?: string;
  /** Unit for a value typed into an empty field. */
  unit?: string;
  /** Display multiplier for unitless values (100 shows opacity as %). */
  scale?: number;
  min?: number;
  max?: number;
  /** Shown after the number instead of the unit. */
  suffix?: string;
}) {
  const id = useId();
  const view = numberView(model.value, { unit, scale });
  const key = useRef("");
  const { schedule, flush } = useFrameCommit(model.commit);
  const raw = model.value ?? "";
  const shownText = view
    ? view.shown === null
      ? ""
      : String(view.shown)
    : raw;
  const draft = useDraft(shownText);
  const { shown } = draft;
  const clamp = (n: number) =>
    Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? -Infinity, n));
  const step = view ? unitStep(view.unit) : 1;
  const unitLabel =
    suffix ?? (view && view.unit !== "px" && view.unit ? view.unit : "");

  const swapped = suffix ? null : swapTimeUnit(model.value);
  const perCopy = isPerCopy(model.value);

  const write = (n: number, coalesceKey?: string) =>
    view && model.commit(storeNumber(clamp(n), view), coalesceKey);

  const commitText = () => {
    const t = draft.take();
    if (t === null) return;
    if (t === "") return model.commit(null);
    const n = Number(t);
    if (view && Number.isFinite(n)) return write(n);
    model.commit(keepUnit(t, model.value));
  };

  const scrub = (e: React.PointerEvent<HTMLLabelElement>) => {
    if (!view || e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const n0 = view.shown ?? 0;
    const k = nextGesture();
    const move = (ev: PointerEvent) => {
      const n = clamp(
        n0 + Math.round(ev.clientX - x0) * step * (ev.shiftKey ? 10 : 1),
      );
      schedule(storeNumber(n, view), k);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      flush();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div
      className={boxClass}
      title={
        model.hint ??
        (model.tag ? `${name ?? model.property} → ${model.tag}` : undefined)
      }
    >
      <label
        htmlFor={id}
        onPointerDown={scrub}
        className={cn(
          "flex h-full w-7 shrink-0 select-none items-center justify-center text-[10px] text-muted-foreground",
          view && "cursor-ew-resize hover:text-foreground",
        )}
      >
        {label}
      </label>
      <input
        id={id}
        aria-label={`${name ?? model.property}${perCopy ? ", varies by index" : ""}`}
        inputMode={view ? "decimal" : undefined}
        value={shown}
        placeholder={model.hint ? "…" : "—"}
        spellCheck={false}
        onFocus={() => {
          key.current = nextGesture();
        }}
        onChange={(e) => draft.type(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitText();
          } else if (e.key === "Escape") {
            e.preventDefault();
            draft.clear();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            const dir = e.key === "ArrowUp" ? 1 : -1;
            const delta = dir * step * (e.shiftKey ? 10 : 1);
            if (view) {
              e.preventDefault();
              draft.clear();
              write((view.shown ?? 0) + delta, key.current);
              return;
            }
            const next = stepNumber(raw, delta);
            if (!next) return;
            e.preventDefault();
            draft.clear();
            model.commit(next, key.current);
          }
        }}
        className={inputClass}
      />
      {swapped ? (
        <button
          type="button"
          title={`Switch to ${swapped.replace(/^[-\d.]+/, "")}`}
          aria-label={`${name ?? model.property} unit: ${unitLabel}. Switch unit`}
          onClick={() => model.commit(swapped)}
          className="mr-1 rounded px-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {unitLabel}
        </button>
      ) : (
        unitLabel && (
          <span className="pr-1.5 text-[10px] text-muted-foreground">
            {unitLabel}
          </span>
        )
      )}
      <PerCopyChip show={perCopy} />
      <TagChip tag={model.tag} />
      <OverrideReset model={model} />
    </div>
  );
}

function EnumMenu({
  model,
  spec,
  name,
  children,
}: {
  model: FieldModel;
  spec: EnumSpec;
  name: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-72 min-w-[10rem] overflow-y-auto"
      >
        <DropdownMenuRadioGroup
          value={model.value ?? ""}
          onValueChange={(v) => model.commit(v)}
        >
          {spec.options.map((o) => (
            <DropdownMenuRadioItem key={o} value={o} className="text-[12px]">
              {o}
              {model.value === undefined && o === spec.fallback && (
                <span className="ml-auto text-[10px] text-muted-foreground">
                  default
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {model.value !== undefined && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-[12px]"
              onSelect={() => model.commit(null)}
            >
              <Check className="invisible" />
              Remove {name} ({spec.fallback})
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A keyword dropdown; an off-table value (var(), a list, a number) shows as text with the menu beside it. */
export function EnumField({
  model,
  spec,
  label,
}: {
  model: FieldModel;
  spec: EnumSpec;
  /** Short in-field label. */
  label: string;
}) {
  const v = model.value;
  const name = model.property;
  const onTable = v === undefined || spec.options.includes(v);
  if (!onTable)
    return (
      <div className="flex min-w-0 gap-1">
        <NumberField model={model} label={label} name={name} />
        <EnumMenu model={model} spec={spec} name={name}>
          <button
            type="button"
            aria-label={`Choose ${name}`}
            className="flex size-7 shrink-0 items-center justify-center rounded-md border border-input bg-background/60 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown className="size-3.5" />
          </button>
        </EnumMenu>
      </div>
    );
  const menu = (
    <EnumMenu model={model} spec={spec} name={name}>
      <button
        type="button"
        aria-label={`${name}: ${v ?? `${spec.fallback} (default)`}`}
        title={model.hint ?? (model.tag ? `${name} → ${model.tag}` : name)}
        className={cn(
          boxClass,
          "w-full gap-1 pr-1.5 text-left hover:border-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        <span className="w-7 shrink-0 text-center text-[10px] text-muted-foreground">
          {label}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            v === undefined && "text-muted-foreground",
          )}
        >
          {v ?? spec.fallback}
        </span>
        <TagChip tag={model.tag} />
        <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
      </button>
    </EnumMenu>
  );
  return model.override ? (
    <div className="flex min-w-0 items-center">
      {menu}
      <OverrideReset model={model} />
    </div>
  ) : (
    menu
  );
}
