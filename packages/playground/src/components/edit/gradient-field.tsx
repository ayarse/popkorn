// Gradient stop bar: click to add, drag to move, drag off or Delete to remove.

import { useEffect, useRef, useState } from "react";
import {
  barCss,
  type Gradient,
  stopPositions,
} from "@/components/edit/gradient";
import { cn } from "@/lib/utils";

const CHECKER =
  "repeating-conic-gradient(#8a8a8a 0 25%, #c8c8c8 0 50%) 0 0 / 8px 8px";
/** Vertical distance (px) past which a dragged stop is removed on release. */
const TEAR_OFF = 32;
/** Horizontal travel (px) before a press on a stop becomes a drag. */
const DRAG_SLOP = 3;

export function GradientBar({
  g,
  selected,
  onSelect,
  onMove,
  onRelease,
  onAdd,
  onRemove,
}: {
  g: Gradient;
  selected: number;
  onSelect: (i: number) => void;
  /** A live move, part of one gesture; the list is not re-sorted. */
  onMove: (i: number, pct: number) => void;
  /** The gesture ended: re-sort, or remove the stop when `remove`. */
  onRelease: (i: number, remove: boolean) => void;
  onAdd: (pct: number) => void;
  onRemove: (i: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const thumbs = useRef<(HTMLDivElement | null)[]>([]);
  const drag = useRef({ moved: false, off: false, x0: 0, p0: 0 });
  const keyMoved = useRef(false);
  const [off, setOff] = useState<number | null>(null);
  const pcts = stopPositions(g);
  const n = g.stops.length;
  // A re-sort moves the selected stop to another slot: keep focus on it.
  useEffect(() => {
    const el = thumbs.current[selected];
    if (el && thumbs.current.includes(document.activeElement as HTMLDivElement))
      el.focus();
  }, [selected]);
  const end = () => {
    setOff(null);
    const d = drag.current;
    if (d.moved || d.off) onRelease(selected, d.off);
    drag.current = { ...d, moved: false, off: false };
  };
  const pctAt = (x: number) => {
    const r = bar.current?.getBoundingClientRect();
    return r ? Math.min(100, Math.max(0, ((x - r.left) / r.width) * 100)) : 0;
  };

  return (
    <div className="px-1.5 pb-1">
      <div
        ref={bar}
        role="presentation"
        title="Click to add a stop"
        onPointerDown={(e) => {
          if (e.button === 0 && e.target === e.currentTarget)
            onAdd(pctAt(e.clientX));
        }}
        style={{ background: `${barCss(g)}, ${CHECKER}` }}
        className="relative h-5 cursor-copy rounded border border-border"
      >
        {g.stops.map((s, i) => {
          const paint = s.color;
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: stops are positional; focus must stay on the slot while moving
              key={i}
              ref={(el) => {
                thumbs.current[i] = el;
              }}
              role="slider"
              tabIndex={0}
              aria-label={`Stop ${i + 1} of ${n}, ${s.color}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(pcts[i])}
              aria-valuetext={`${Math.round(pcts[i])}%`}
              aria-keyshortcuts="Delete Backspace"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  moved: false,
                  off: false,
                  x0: e.clientX,
                  p0: pcts[i],
                };
                onSelect(i);
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const r = bar.current?.getBoundingClientRect();
                const away =
                  !!r &&
                  n > 2 &&
                  Math.abs(e.clientY - (r.top + r.height / 2)) > TEAR_OFF;
                drag.current.off = away;
                setOff(away ? i : null);
                const dx = e.clientX - drag.current.x0;
                if (
                  away ||
                  !r ||
                  (!drag.current.moved && Math.abs(dx) < DRAG_SLOP)
                )
                  return;
                drag.current.moved = true;
                onMove(i, drag.current.p0 + (dx / r.width) * 100);
              }}
              onPointerUp={end}
              onPointerCancel={end}
              onFocus={() => onSelect(i)}
              onBlur={() => {
                if (keyMoved.current) onRelease(i, false);
                keyMoved.current = false;
              }}
              onKeyDown={(e) => {
                if (e.key === "Delete" || e.key === "Backspace") {
                  e.preventDefault();
                  e.stopPropagation();
                  keyMoved.current = false;
                  if (n > 2) onRemove(i);
                  return;
                }
                const d =
                  { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[
                    e.key
                  ] ?? 0;
                if (!d) return;
                e.preventDefault();
                keyMoved.current = true;
                onMove(i, pcts[i] + d * (e.shiftKey ? 10 : 1));
              }}
              style={{ left: `${pcts[i]}%` }}
              className={cn(
                "absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-sm border-2 shadow-[0_0_0_1px_rgba(0,0,0,0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                i === selected ? "z-10 border-white" : "border-white/60",
                off === i && "opacity-40",
              )}
            >
              <span
                aria-hidden
                className="block size-full rounded-[1px]"
                style={{
                  background: `linear-gradient(${paint}, ${paint}), ${CHECKER}`,
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
