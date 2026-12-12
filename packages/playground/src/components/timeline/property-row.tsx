import type {
  TimelineAnimation,
  TimelineAnimationProperty,
} from "@popkorn/player";
import { ChevronLeft, ChevronRight, DiamondPlus } from "lucide-react";
import { memo, useRef, useState } from "react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { offsetAtTime } from "@/lib/timeline-edits";
import { cn } from "@/lib/utils";
import {
  animAnchor,
  easingLabel,
  isNonLinear,
  type Keyframe,
  type KfRef,
  LABEL_W,
  sameKf,
  type TimelineCtx,
} from "./geometry";
import { KeyframeEditor } from "./keyframe-popover";
import { fmtSeconds } from "./scale";

// A playhead this close (ms) to an existing stop selects it instead of adding one.
const SNAP_MS = 20;

/** Property row: keyframe diamonds + easing glyphs + prev/next nav. */
export const PropertyRow = memo(function PropertyRow({
  layer,
  anim,
  prop,
  ctx,
  laneW,
}: {
  layer: number;
  anim: TimelineAnimation;
  prop: TimelineAnimationProperty;
  ctx: TimelineCtx;
  laneW: number;
}) {
  const { entry } = animAnchor(anim, ctx.machineStates);
  const base = entry + anim.delay;
  const kfMs = (offset: number) => base + offset * anim.duration;

  const seekAdjacent = (dir: -1 | 1) => {
    const cur = ctx.clock.get();
    const eps = 0.5;
    const times = prop.keyframes.map((k) => kfMs(k.offset));
    const cands =
      dir < 0
        ? times.filter((t) => t < cur - eps)
        : times.filter((t) => t > cur + eps);
    if (!cands.length) return;
    ctx.seek(dir < 0 ? Math.max(...cands) : Math.min(...cands));
  };

  // NOTE: the new stop copies the previous stop's source value; the interpolated value has no source text.
  const addAtPlayhead = () => {
    const at = offsetAtTime(anim, ctx.clock.get() - entry);
    if ("error" in at) return ctx.report(`Add keyframe failed: ${at.error}`);
    const tol = anim.duration > 0 ? SNAP_MS / anim.duration : 0;
    const near = prop.keyframes.find(
      (k) => Math.abs(k.offset - at.offset) <= tol,
    );
    const offset = near ? near.offset : Math.round(at.offset * 10000) / 10000;
    const ref: KfRef = {
      layer,
      anim: anim.name,
      property: prop.property,
      offset,
    };
    if (near) return ctx.selectKf(ref);
    const prev =
      [...prop.keyframes].reverse().find((k) => k.offset <= offset) ??
      prop.keyframes[0];
    const src = prev && ctx.readKf(anim.name, prop.property, prev.offset);
    if (!src) return ctx.report("Add keyframe failed: no value to copy");
    if (ctx.upsertKf(anim.name, src.property, offset, src.value))
      ctx.selectKf(ref);
  };

  return (
    <div className="flex items-stretch">
      <div
        style={{ width: LABEL_W }}
        className="sticky left-0 z-10 flex h-6 shrink-0 items-center gap-0.5 border-r border-border/40 bg-background pl-8 pr-1 text-[11px] text-muted-foreground/80"
      >
        <button
          type="button"
          aria-label="Previous keyframe"
          onClick={() => seekAdjacent(-1)}
          className="rounded p-0.5 hover:bg-secondary/60 hover:text-foreground"
        >
          <ChevronLeft className="size-3" />
        </button>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`Add ${prop.property} keyframe at playhead`}
              onClick={addAtPlayhead}
              className="rounded p-0.5 hover:bg-secondary/60 hover:text-foreground"
            >
              <DiamondPlus className="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Add keyframe at playhead</TooltipContent>
        </Tooltip>
        <button
          type="button"
          aria-label="Next keyframe"
          onClick={() => seekAdjacent(1)}
          className="rounded p-0.5 hover:bg-secondary/60 hover:text-foreground"
        >
          <ChevronRight className="size-3" />
        </button>
        <span className="ml-0.5 truncate font-mono">{prop.property}</span>
      </div>
      <div
        onPointerDown={ctx.onLaneDown}
        onPointerMove={ctx.onLaneMove}
        className="relative h-6 cursor-pointer overflow-hidden border-b border-border/10 bg-secondary/[0.02]"
        style={{ width: laneW }}
      >
        {/* Connecting segments + per-segment easing glyphs. */}
        {prop.keyframes.map((k, ki) => {
          const nxt = prop.keyframes[ki + 1];
          if (!nxt) return null;
          const x0 = kfMs(k.offset) * ctx.ppm;
          const x1 = kfMs(nxt.offset) * ctx.ppm;
          const tf = k.easing ?? anim.timingFunction;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: stable within a snapshot
            <span key={`seg-${ki}`}>
              <span
                className="absolute top-1/2 h-px -translate-y-1/2 bg-border"
                style={{ left: x0, width: Math.max(0, x1 - x0) }}
              />
              {isNonLinear(tf) && x1 - x0 > 12 && (
                <span
                  className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 select-none text-[10px] leading-none text-primary/80"
                  style={{ left: (x0 + x1) / 2 }}
                  title={easingLabel(tf)}
                >
                  ⌒
                </span>
              )}
            </span>
          );
        })}
        {prop.keyframes.map((k, ki) => (
          <KfDiamond
            // biome-ignore lint/suspicious/noArrayIndexKey: stable within a snapshot
            key={ki}
            layer={layer}
            anim={anim}
            property={prop.property}
            kf={k}
            base={base}
            ctx={ctx}
          />
        ))}
      </div>
    </div>
  );
});

/** Keyframe diamond: drag to re-key; click selects (and seeks), opening its editor. */
const KfDiamond = memo(function KfDiamond({
  layer,
  anim,
  property,
  kf,
  base,
  ctx,
}: {
  layer: number;
  anim: TimelineAnimation;
  property: string;
  kf: Keyframe;
  base: number;
  ctx: TimelineCtx;
}) {
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const startX = useRef(0);
  // Keyboard-opened editors take focus; pointer-opened ones leave it on the diamond for Delete.
  const viaKeyboard = useRef(false);
  const btn = useRef<HTMLButtonElement>(null);
  const offset = dragOffset ?? kf.offset;
  const ms = base + offset * anim.duration;
  const ref: KfRef = { layer, anim: anim.name, property, offset: kf.offset };
  const selected = sameKf(ctx.selectedKf, ref);

  const select = (keyboard: boolean) => {
    viaKeyboard.current = keyboard;
    ctx.seek(ms);
    ctx.selectKf(ref);
  };
  const begin = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    startX.current = e.clientX;
    setDragOffset(kf.offset);
  };
  const move = (e: React.PointerEvent) => {
    if (dragOffset === null || anim.duration <= 0) return;
    e.stopPropagation();
    const dOff = (e.clientX - startX.current) / ctx.ppm / anim.duration;
    setDragOffset(Math.max(0, Math.min(1, kf.offset + dOff)));
  };
  const end = (e: React.PointerEvent) => {
    if (dragOffset === null) return;
    e.stopPropagation();
    const moved = Math.abs(dragOffset - kf.offset) > 0.0005;
    const next = dragOffset;
    setDragOffset(null);
    if (moved) ctx.commitKeyframe(anim.name, kf.offset, next);
    else select(false);
  };

  return (
    <Popover
      open={selected}
      onOpenChange={(open) => {
        if (!open) ctx.selectKf(null);
      }}
    >
      <PopoverAnchor asChild>
        <button
          ref={btn}
          type="button"
          title={`${property} = ${kf.value}  @ ${fmtSeconds(ms)}`}
          aria-label={`${property} keyframe at ${fmtSeconds(ms)}`}
          aria-expanded={selected}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onLostPointerCapture={() => setDragOffset(null)}
          // Pointer clicks select on pointer-up; detail 0 is Enter/Space.
          onClick={(e) => {
            if (e.detail === 0) select(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Delete" || e.key === "Backspace") {
              e.preventDefault();
              ctx.deleteKf(anim.name, property, kf.offset);
            }
          }}
          className={cn(
            "absolute top-1/2 z-10 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] border border-primary bg-primary/70 hover:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            selected && "bg-white ring-2 ring-primary",
          )}
          style={{ left: ms * ctx.ppm, cursor: "ew-resize" }}
        />
      </PopoverAnchor>
      <PopoverContent
        side="top"
        collisionPadding={8}
        className="max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto p-3"
        // The lane scrubs on pointerdown; React bubbles through the portal.
        onPointerDown={(e) => e.stopPropagation()}
        onOpenAutoFocus={(e) => {
          if (!viaKeyboard.current) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // Return focus only when it was lost with the editor, never stealing it from another diamond.
          if (
            !document.activeElement ||
            document.activeElement === document.body
          )
            btn.current?.focus();
        }}
      >
        <KeyframeEditor
          anim={anim}
          property={property}
          offset={kf.offset}
          ms={ms}
          ctx={ctx}
        />
      </PopoverContent>
    </Popover>
  );
});
