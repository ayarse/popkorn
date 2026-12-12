import type { TimelineAnimation } from "@popkorn/player";
import { useId, useRef, useState } from "react";
import { BezierEditor } from "@/components/bezier-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatTimingFunction } from "@/lib/easing";
import type { TimelineCtx } from "./geometry";
import { fmtSeconds } from "./scale";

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
  const gesture = useRef(0);
  if (!src)
    return (
      <p className="text-xs text-muted-foreground">
        This keyframe isn't written in the source.
      </p>
    );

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
          Easing to next keyframe{src.easing === null && " (from animation)"}
        </span>
        {/* NOTE: commits only; a live write per frame rebuilds the whole scene, too heavy for large ones. */}
        <BezierEditor
          value={src.easing ?? formatTimingFunction(anim.timingFunction)}
          onChange={(v, phase) => {
            if (phase !== "commit") return;
            ctx.easeKf(
              anim.name,
              offset,
              v,
              `ease:${anim.name}:${gesture.current++}`,
            );
          }}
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
  onApply,
}: {
  id: string;
  label: string;
  initial: string;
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
