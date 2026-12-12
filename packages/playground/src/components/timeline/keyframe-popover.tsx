import type { TimelineAnimation } from "@popkorn/player";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { TimelineCtx } from "./geometry";
import { fmtSeconds } from "./scale";

const PRESETS: [value: string, label: string][] = [
  ["linear", "Linear"],
  ["ease", "Ease"],
  ["ease-in", "In"],
  ["ease-out", "Out"],
  ["ease-in-out", "In-out"],
  ["step-end", "Hold"],
];

/** Value + easing editor for one selected keyframe stop. */
export function KeyframeEditor({
  anim,
  property,
  offset,
  ms,
  ctx,
}: {
  anim: TimelineAnimation;
  property: string;
  offset: number;
  ms: number;
  ctx: TimelineCtx;
}) {
  const src = ctx.readKf(anim.name, property, offset);
  const users = ctx.users.get(anim.name) ?? [];
  const id = useId();
  if (!src)
    return (
      <p className="text-xs text-muted-foreground">
        This keyframe isn't written in the source.
      </p>
    );
  const preset = PRESETS.some(([v]) => v === src.easing) ? src.easing : "";

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-mono text-foreground">
          {src.property}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {fmtSeconds(ms)} · {Math.round(offset * 10000) / 100}%
        </span>
      </div>

      {users.length > 1 && (
        <div className="space-y-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-amber-300">
          <p>
            Shared by {users.length} elements ({users.join(", ")}). Edits here
            change all of them.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => ctx.makeUnique(anim.ruleSelector, anim.name)}
          >
            Make unique for {anim.ruleSelector}
          </Button>
        </div>
      )}

      {/* Keyed by the source value so an outside edit resets the field. */}
      <TextField
        key={`v:${src.value}`}
        id={`${id}-value`}
        label="Value"
        initial={src.value}
        onApply={(v) => ctx.upsertKf(anim.name, src.property, offset, v)}
      />

      <div className="space-y-1.5">
        <span
          id={`${id}-easing`}
          className="block text-[11px] font-medium uppercase tracking-wider text-muted-foreground"
        >
          Easing to next keyframe
        </span>
        <ToggleGroup
          type="single"
          aria-labelledby={`${id}-easing`}
          value={preset ?? ""}
          onValueChange={(v) => v && ctx.easeKf(anim.name, offset, v)}
          className="flex-wrap gap-1"
        >
          {PRESETS.map(([v, label]) => (
            <ToggleGroupItem
              key={v}
              value={v}
              className="px-1.5 py-1 text-[11px]"
            >
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <TextField
          key={`e:${src.easing ?? ""}`}
          id={`${id}-bezier`}
          label="Custom"
          placeholder="cubic-bezier(0.2, 0, 0, 1)"
          initial={preset ? "" : (src.easing ?? "")}
          onApply={(v) => ctx.easeKf(anim.name, offset, v)}
        />
        {src.easing !== null && (
          <button
            type="button"
            onClick={() => ctx.easeKf(anim.name, offset, null)}
            className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Use the animation's easing
          </button>
        )}
      </div>

      <Button
        size="sm"
        variant="outline"
        className="w-full text-destructive"
        onClick={() => ctx.deleteKf(anim.name, property, offset)}
      >
        Delete keyframe
      </Button>
    </div>
  );
}

/** Raw text field applied on Enter or blur. */
function TextField({
  id,
  label,
  initial,
  placeholder,
  onApply,
}: {
  id: string;
  label: string;
  initial: string;
  placeholder?: string;
  onApply: (value: string) => void;
}) {
  const [text, setText] = useState(initial);
  const apply = () => {
    if (text.trim() && text !== initial) onApply(text);
  };
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
        }}
        className="h-7 px-2 py-1 font-mono text-xs"
      />
    </div>
  );
}
