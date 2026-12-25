import type { TimelineAnimation } from "@popkorn/player";
import { memo, useState } from "react";
import { cn } from "@/lib/utils";
import {
  animAnchor,
  animSpan,
  MIN_DURATION,
  retimeChanges,
  SNAP_PX,
  snapShift,
  stateBadge,
  type TimelineCtx,
  trimStart,
} from "./geometry";
import { fmtSeconds, snapMs } from "./scale";

type PillDrag = {
  mode: "move" | "left" | "right";
  startX: number;
  startScroll: number;
  targets: number[];
  /** The timing when the drag began. */
  from: { delay: number; duration: number };
  delay: number;
  duration: number;
};

/** Animation pill: drag body = move delay, drag caps = trim delay/duration. */
export const Pill = memo(function Pill({
  anim,
  ctx,
  hue,
}: {
  anim: TimelineAnimation;
  ctx: TimelineCtx;
  hue: number;
}) {
  const [drag, setDrag] = useState<PillDrag | null>(null);
  const { active, entry } = animAnchor(anim, ctx.machineStates);
  const span = animSpan(
    {
      delay: drag ? drag.delay : anim.delay,
      duration: drag ? drag.duration : anim.duration,
      iterationCount: anim.iterationCount,
    },
    entry,
    ctx.displayEnd,
  );
  const endMs = Math.min(span.end, ctx.displayEnd);
  const clampedStart = Math.max(0, span.start);
  const left = clampedStart * ctx.ppm;
  const width = Math.max(6, (endMs - clampedStart) * ctx.ppm);
  const clampedNeg = span.start < 0;
  const duration = drag ? drag.duration : anim.duration;
  // First cycle's end from the bar's left edge; repeats are drawn dimmed after it.
  const cycleEnd = (span.start + duration - clampedStart) * ctx.ppm;
  const cyclePx = duration * ctx.ppm;
  const repeats = anim.iterationCount !== 1 && cycleEnd < width - 1;
  const badge = stateBadge(anim);

  const begin = (mode: PillDrag["mode"]) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { delay, duration } = anim;
    const n = Number.isFinite(anim.iterationCount) ? anim.iterationCount : 1;
    const start = entry + delay;
    const edges = [start, start + duration, start + duration * n];
    setDrag({
      mode,
      startX: e.clientX,
      startScroll: ctx.edge.scrollX(),
      targets: [
        ctx.clock.get(),
        ...ctx.snapKeys.filter((k) => k.anim !== anim).map((k) => k.ms),
        // A target already under an edge would pull a short drag back to its start.
      ].filter((t) => edges.every((e) => Math.abs(e - t) >= 1)),
      from: { delay, duration },
      delay,
      duration,
    });
  };
  const apply = (d: PillDrag, clientX: number, noSnap: boolean) => {
    const dMs =
      (clientX - d.startX + ctx.edge.scrollX() - d.startScroll) / ctx.ppm;
    const { delay, duration } = d.from;
    const start = entry + delay + dMs;
    const n = Number.isFinite(anim.iterationCount) ? anim.iterationCount : 1;
    // Edges the drag moves: both for a move, the cap's own edge for a trim.
    const points =
      d.mode === "move"
        ? [start, start + duration * n]
        : d.mode === "left"
          ? [start]
          : [entry + delay + duration + dMs];
    const hit = noSnap ? null : snapShift(points, d.targets, SNAP_PX / ctx.ppm);
    ctx.showGuide(hit?.at ?? null);
    // A snapped edge lands exactly; otherwise the 10ms grid applies.
    const round = hit ? (ms: number) => ms : snapMs;
    const dSnap = dMs + (hit?.shift ?? 0);
    if (dSnap === 0) {
      setDrag({ ...d, ...d.from });
    } else if (d.mode === "move") {
      setDrag({ ...d, delay: round(delay + dSnap) });
    } else if (d.mode === "right") {
      setDrag({
        ...d,
        duration: Math.max(MIN_DURATION, round(duration + dSnap)),
      });
    } else {
      setDrag({ ...d, ...trimStart(delay, duration, dSnap, round) });
    }
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    e.stopPropagation();
    const { clientX, altKey } = e;
    apply(drag, clientX, altKey);
    ctx.edge.track(clientX, () => apply(drag, clientX, altKey));
  };
  const end = (e: React.PointerEvent) => {
    if (!drag) return;
    e.stopPropagation();
    ctx.showGuide(null);
    const changes = retimeChanges(drag.from, drag);
    setDrag(null);
    if (changes)
      ctx.commitRetime(anim.ruleSelector, anim.name, {
        ...changes,
        from: drag.from,
      });
  };

  const title = clampedNeg
    ? `${anim.name}: starts ${fmtSeconds(-span.start)} before 0 (clamped)`
    : anim.name;

  return (
    <div
      className={cn(
        "absolute top-1/2 flex h-4 -translate-y-1/2 items-center overflow-hidden rounded-md text-[10px]",
        !active && "opacity-40 saturate-50",
      )}
      style={{
        left,
        width,
        background: `hsl(${hue} 60% ${active ? 42 : 34}% / 0.85)`,
        border: `1px solid hsl(${hue} 70% 62% / 0.9)`,
      }}
      title={title}
      onPointerDown={begin("move")}
      onPointerMove={move}
      onPointerUp={end}
      onLostPointerCapture={() => {
        ctx.showGuide(null);
        setDrag(null);
      }}
    >
      {clampedNeg && (
        <span className="absolute inset-y-0 left-0 w-2 [background:repeating-linear-gradient(45deg,transparent,transparent_2px,rgba(255,255,255,0.35)_2px,rgba(255,255,255,0.35)_4px)]" />
      )}
      {span.cut && (
        <span className="absolute inset-y-0 right-0 w-2 [background:repeating-linear-gradient(45deg,transparent,transparent_2px,rgba(255,255,255,0.35)_2px,rgba(255,255,255,0.35)_4px)]" />
      )}
      {repeats && (
        <span
          className="pointer-events-none absolute inset-y-0 right-0 bg-black/40"
          style={{
            left: cycleEnd,
            // A divider at each loop point; cycles too narrow to tell apart merge.
            backgroundImage:
              cyclePx >= 6
                ? `repeating-linear-gradient(to right, rgba(255,255,255,0.5) 0 1px, transparent 1px ${cyclePx}px)`
                : undefined,
          }}
        />
      )}
      {/* Left trim cap. */}
      <span
        className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-white/30"
        onPointerDown={begin("left")}
        onPointerMove={move}
        onPointerUp={end}
      />
      <span className="pointer-events-none flex min-w-0 items-center gap-1 px-2 text-white/95">
        <span className="truncate">{anim.name}</span>
        {anim.iterationCount === Infinity && (
          <span className="shrink-0" title="Loops forever">
            ∞
          </span>
        )}
        {badge && (
          <span className="shrink-0 rounded-sm bg-black/25 px-1 text-[9px]">
            {badge}
          </span>
        )}
      </span>
      {/* Right trim cap, on the first cycle's end. */}
      <span
        className="absolute inset-y-0 w-1.5 cursor-ew-resize hover:bg-white/30"
        style={repeats && cycleEnd >= 6 ? { left: cycleEnd - 6 } : { right: 0 }}
        onPointerDown={begin("right")}
        onPointerMove={move}
        onPointerUp={end}
      />
    </div>
  );
});
