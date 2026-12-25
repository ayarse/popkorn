import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { LABEL_W } from "./geometry";
import { fmtSeconds, parseTimeMs } from "./scale";
import type { Clock } from "./use-player-timeline";

// The only per-frame subscribers: each writes the DOM through a ref on every
// clock tick instead of re-rendering.

function useClockEffect(clock: Clock, apply: (ms: number) => void) {
  const applyRef = useRef(apply);
  useLayoutEffect(() => {
    applyRef.current = apply;
    apply(clock.get());
  });
  useEffect(
    () => clock.subscribe(() => applyRef.current(clock.get())),
    [clock],
  );
}

/** Triangle on the ruler; pointer input falls through to the ruler lane. */
export const PlayheadGrabber = memo(function PlayheadGrabber({
  clock,
  ppm,
}: {
  clock: Clock;
  ppm: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useClockEffect(clock, (ms) => {
    if (ref.current)
      ref.current.style.transform = `translateX(calc(${ms * ppm}px - 50%))`;
  });
  return (
    <div ref={ref} className="absolute top-0 left-0 z-10">
      <div className="size-0 border-x-4 border-t-[6px] border-x-transparent border-t-primary" />
    </div>
  );
});

/** Vertical line spanning the rows. */
export const PlayheadLine = memo(function PlayheadLine({
  clock,
  ppm,
}: {
  clock: Clock;
  ppm: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useClockEffect(clock, (ms) => {
    if (ref.current)
      ref.current.style.transform = `translateX(${LABEL_W + ms * ppm}px)`;
  });
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute top-0 bottom-0 left-0 z-10 w-px bg-primary"
    />
  );
});

/** `1.24s / 3.00s` readout; with `onSetLength` the total is an editable field. */
export const TimeReadout = memo(function TimeReadout({
  clock,
  displayEnd,
  onSetLength,
}: {
  clock: Clock;
  displayEnd: number;
  onSetLength?: (ms: number) => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useClockEffect(clock, (ms) => {
    if (ref.current)
      ref.current.textContent = onSetLength
        ? `${fmtSeconds(ms)} /`
        : `${fmtSeconds(ms)} / ${fmtSeconds(displayEnd)}`;
  });
  return (
    <>
      <span ref={ref} className="ml-1 text-muted-foreground/60" />
      {onSetLength && (
        <LengthInput displayEnd={displayEnd} onSetLength={onSetLength} />
      )}
    </>
  );
});

/** Editable timeline length (`4s`, `4500ms`, or bare seconds); Enter commits, Escape cancels. */
function LengthInput({
  displayEnd,
  onSetLength,
}: {
  displayEnd: number;
  onSetLength: (ms: number) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  const started = useRef("");
  const show = () => {
    if (ref.current && !editing.current)
      ref.current.value = fmtSeconds(displayEnd);
  };
  useLayoutEffect(show);
  return (
    <input
      ref={ref}
      aria-label="Timeline length (s or ms)"
      title="Timeline length"
      defaultValue={fmtSeconds(displayEnd)}
      onFocus={(e) => {
        editing.current = true;
        started.current = e.currentTarget.value;
      }}
      onBlur={(e) => {
        if (!editing.current) return;
        editing.current = false;
        const ms = parseTimeMs(e.currentTarget.value, "s");
        if (ms !== null && ms > 0 && e.currentTarget.value !== started.current)
          onSetLength(ms);
        show();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          editing.current = false;
          show();
          e.currentTarget.blur();
        }
      }}
      className="w-14 rounded border border-border/60 bg-secondary/30 px-1 py-0.5 text-right focus:border-primary focus:outline-none"
    />
  );
}

/** Editable current time (ms, or `1.5s`); follows the clock unless focused. */
export const TimeInput = memo(function TimeInput({
  clock,
  disabled,
  onSeek,
}: {
  clock: Clock;
  disabled: boolean;
  onSeek: (ms: number) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  const show = (ms: number) => {
    if (ref.current && !editing.current)
      ref.current.value = String(Math.round(ms));
  };
  useClockEffect(clock, show);
  return (
    <input
      ref={ref}
      aria-label="Current time (ms)"
      defaultValue="0"
      disabled={disabled}
      onFocus={() => {
        editing.current = true;
      }}
      onBlur={(e) => {
        if (!editing.current) return;
        editing.current = false;
        const ms = parseTimeMs(e.currentTarget.value, "ms");
        if (ms !== null) onSeek(ms);
        show(clock.get());
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          editing.current = false;
          show(clock.get());
          e.currentTarget.blur();
        }
      }}
      className="w-14 rounded border border-border/60 bg-secondary/30 px-1 py-0.5 text-right focus:border-primary focus:outline-none"
    />
  );
});

/** Compact inline scrub track for the collapsed transport bar; updates via ref
 *  at 60fps without React re-renders. */
export const InlineScrubber = memo(function InlineScrubber({
  clock,
  displayEnd,
  disabled,
  onSeek,
}: {
  clock: Clock;
  displayEnd: number;
  disabled: boolean;
  onSeek: (ms: number) => void;
}) {
  const sliderRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  useClockEffect(clock, (ms) => {
    const pct =
      displayEnd > 0 ? Math.max(0, Math.min(100, (ms / displayEnd) * 100)) : 0;
    if (sliderRef.current)
      sliderRef.current.setAttribute("aria-valuenow", String(Math.round(ms)));
    if (fillRef.current) fillRef.current.style.width = `${pct}%`;
    if (thumbRef.current) thumbRef.current.style.left = `${pct}%`;
  });

  const seekFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || displayEnd <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(frac * displayEnd);
  };

  return (
    <div
      ref={sliderRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Timeline scrub"
      aria-valuemin={0}
      aria-valuemax={Math.round(displayEnd)}
      aria-valuenow={0}
      aria-disabled={disabled}
      onPointerDown={(e) => {
        if (disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        seekFromEvent(e);
      }}
      onPointerMove={(e) => {
        if (disabled || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        seekFromEvent(e);
      }}
      onKeyDown={(e) => {
        if (disabled || displayEnd <= 0) return;
        const step = e.shiftKey ? 100 : 16;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          onSeek(Math.min(displayEnd, clock.get() + step));
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          onSeek(Math.max(0, clock.get() - step));
        }
      }}
      className="group relative mx-2 flex h-5 flex-1 cursor-pointer items-center select-none focus-visible:outline-none"
    >
      <div className="relative h-1 w-full rounded-full bg-secondary">
        <div
          ref={fillRef}
          className="absolute inset-y-0 left-0 rounded-full bg-primary/80"
        />
        <div
          ref={thumbRef}
          className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary shadow-sm transition-transform group-hover:scale-125 group-focus-visible:ring-2 group-focus-visible:ring-ring"
        />
      </div>
    </div>
  );
});
