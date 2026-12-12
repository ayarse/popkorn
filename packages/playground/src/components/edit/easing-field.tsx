// Timing-function control: a compact trigger opening the shared bezier editor.

import { ChevronDown } from "lucide-react";
import { useRef } from "react";
import { BezierEditor } from "@/components/bezier-editor";
import { boxClass, useFrameCommit } from "@/components/edit/fields";
import { nextGesture } from "@/components/edit/values";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { easingPoints, matchPreset } from "@/lib/easing";
import { cn } from "@/lib/utils";

/** The curve of a bezier-shaped easing, in a 0..100 box; null for steps/linear(). */
function Glyph({ value }: { value: string }) {
  const p = easingPoints(value);
  if (!p) return null;
  const [x1, y1, x2, y2] = p;
  const y = (v: number) => 100 - v * 100;
  return (
    <svg
      viewBox="-8 -8 116 116"
      className="size-3.5 shrink-0"
      aria-hidden="true"
    >
      <path
        d={`M0 100C${x1 * 100} ${y(y1)} ${x2 * 100} ${y(y2)} 100 0`}
        fill="none"
        stroke="currentColor"
        strokeWidth={10}
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Edits one timing function; a drag is one coalesce key, live writes throttled to frames. */
export function EasingField({
  value,
  label,
  onCommit,
}: {
  value: string;
  /** Accessible name, e.g. "spin easing". */
  label: string;
  onCommit: (value: string | null, coalesceKey?: string) => void;
}) {
  const key = useRef(nextGesture());
  const dirty = useRef(false);
  const { schedule, flush } = useFrameCommit(onCommit);
  const shown = matchPreset(value)?.label ?? value;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${shown}`}
          title={value}
          className={cn(
            boxClass,
            "w-full gap-1.5 px-2 text-left hover:border-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <Glyph value={value} />
          <span className="min-w-0 flex-1 truncate">{shown}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="left" className="w-64 p-3">
        <BezierEditor
          value={value}
          onChange={(v, phase) => {
            // A commit that changes nothing (a raw field blurred as-is) writes nothing.
            if (
              phase === "commit" &&
              !dirty.current &&
              v.trim() === value.trim()
            )
              return;
            dirty.current = true;
            schedule(v, key.current);
            if (phase !== "commit") return;
            flush();
            dirty.current = false;
            key.current = nextGesture();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
