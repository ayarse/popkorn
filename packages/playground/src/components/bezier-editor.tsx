import { applyEasing } from "@popkorn/player";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type BezierPoints,
  EASING_PRESETS,
  easingPoints,
  fmtEasingNumber,
  formatBezier,
  matchPreset,
  toTimingFunction,
} from "@/lib/easing";
import { cn } from "@/lib/utils";

export type EasingChangePhase = "live" | "commit";

// Plot window in easing units; y is padded so overshoot handles stay reachable.
const X_MIN = -0.08;
const X_MAX = 1.08;
const Y_MIN = -0.7;
const Y_MAX = 1.7;
// Drag limits for a handle's y.
const Y_LO = -0.6;
const Y_HI = 1.6;

const sx = (x: number) => ((x - X_MIN) / (X_MAX - X_MIN)) * 100;
const sy = (y: number) => ((Y_MAX - y) / (Y_MAX - Y_MIN)) * 100;
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

/** Path through `fn` sampled across 0..1, in plot coordinates. */
function sampledPath(value: string): string | null {
  const fn = toTimingFunction(value);
  if (!fn) return null;
  const n = 240;
  let d = "";
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    d += `${i ? "L" : "M"}${sx(t).toFixed(2)} ${sy(applyEasing(t, fn)).toFixed(2)}`;
  }
  return d;
}

function curvePath([x1, y1, x2, y2]: BezierPoints): string {
  return `M${sx(0)} ${sy(0)}C${sx(x1)} ${sy(y1)} ${sx(x2)} ${sy(y2)} ${sx(1)} ${sy(1)}`;
}

/** Easing curve editor for one CSS timing function as written in the source. */
export function BezierEditor({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (value: string, phase: EasingChangePhase) => void;
  className?: string;
}) {
  const id = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const base = easingPoints(value);
  // Local points while dragging or nudging; dropped when `value` next changes at rest.
  const [draft, setDraft] = useState<BezierPoints | null>(null);
  const drag = useRef<{ handle: 0 | 1; pointer: number; moved: boolean }>(null);
  const latest = useRef<BezierPoints | null>(null);
  const frame = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resync from the source only when idle
  useEffect(() => {
    if (!drag.current) setDraft(null);
  }, [value]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const points = draft ?? base;
  const editable = base !== null;
  const shown = draft ? formatBezier(draft) : value;

  const emitLive = (p: BezierPoints) => {
    latest.current = p;
    setDraft(p);
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (latest.current) onChange(formatBezier(latest.current), "live");
    });
  };
  const emitCommit = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (latest.current) onChange(formatBezier(latest.current), "commit");
  };

  const pointAt = (e: PointerEvent): [number, number] => {
    const r = (svgRef.current as SVGSVGElement).getBoundingClientRect();
    const x = X_MIN + ((e.clientX - r.left) / r.width) * (X_MAX - X_MIN);
    const y = Y_MAX - ((e.clientY - r.top) / r.height) * (Y_MAX - Y_MIN);
    return [round2(clamp(x, 0, 1)), round2(clamp(y, Y_LO, Y_HI))];
  };

  const onDown = (handle: 0 | 1) => (e: PointerEvent<SVGCircleElement>) => {
    if (!points || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    drag.current = { handle, pointer: e.pointerId, moved: false };
    latest.current = points;
  };
  const onMove = (e: PointerEvent<SVGCircleElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId || !latest.current) return;
    const [x, y] = pointAt(e);
    const next = [...latest.current] as BezierPoints;
    next[d.handle * 2] = x;
    next[d.handle * 2 + 1] = y;
    d.moved = true;
    emitLive(next);
  };
  // Release, cancel and lost capture all end the gesture; only a moved drag commits.
  const onUp = (e: PointerEvent<SVGCircleElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (d.moved) emitCommit();
  };

  const onKey = (handle: 0 | 1) => (e: KeyboardEvent<SVGCircleElement>) => {
    const dir = ARROWS[e.key];
    if (!dir || !points) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.1 : 0.01;
    const next = [...points] as BezierPoints;
    next[handle * 2] = round2(clamp(next[handle * 2] + dir[0] * step, 0, 1));
    next[handle * 2 + 1] = round2(
      clamp(next[handle * 2 + 1] + dir[1] * step, Y_LO, Y_HI),
    );
    emitLive(next);
  };
  const onKeyUp = (e: KeyboardEvent<SVGCircleElement>) => {
    if (ARROWS[e.key] && draft) emitCommit();
  };

  const preset = matchPreset(shown);
  const stepPath = editable ? null : sampledPath(value);

  return (
    <div className={cn("space-y-2 text-xs", className)}>
      <svg
        ref={svgRef}
        viewBox="0 0 100 100"
        className={cn(
          "block aspect-square w-full touch-none select-none overflow-visible rounded-md border border-border bg-background",
          !editable && "opacity-60",
        )}
      >
        <title>Easing curve</title>
        <rect
          x={sx(0)}
          y={sy(1)}
          width={sx(1) - sx(0)}
          height={sy(0) - sy(1)}
          className="fill-muted/40"
        />
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} className="stroke-border" strokeWidth={0.4}>
            <line x1={sx(g)} y1={sy(0)} x2={sx(g)} y2={sy(1)} />
            <line x1={sx(0)} y1={sy(g)} x2={sx(1)} y2={sy(g)} />
          </g>
        ))}
        <line
          x1={sx(0)}
          y1={sy(0)}
          x2={sx(1)}
          y2={sy(1)}
          className="stroke-muted-foreground/40"
          strokeWidth={0.6}
          strokeDasharray="1.5 1.5"
        />
        {points ? (
          <>
            <g className="stroke-muted-foreground" strokeWidth={0.6}>
              <line
                x1={sx(0)}
                y1={sy(0)}
                x2={sx(points[0])}
                y2={sy(points[1])}
              />
              <line
                x1={sx(1)}
                y1={sy(1)}
                x2={sx(points[2])}
                y2={sy(points[3])}
              />
            </g>
            <path
              d={curvePath(points)}
              fill="none"
              className="stroke-foreground"
              strokeWidth={1.4}
            />
            {([0, 1] as const).map((h) => {
              const [x, y] = [points[h * 2], points[h * 2 + 1]];
              return (
                <circle
                  key={h}
                  cx={sx(x)}
                  cy={sy(clamp(y, Y_MIN, Y_MAX))}
                  r={3.6}
                  role="slider"
                  tabIndex={0}
                  aria-label={`Control point ${h + 1}`}
                  aria-valuemin={Y_LO}
                  aria-valuemax={Y_HI}
                  aria-valuenow={y}
                  aria-valuetext={`x ${fmtEasingNumber(x)}, y ${fmtEasingNumber(y)}`}
                  className="cursor-grab fill-background stroke-foreground outline-none focus-visible:fill-foreground active:cursor-grabbing"
                  strokeWidth={1.2}
                  onPointerDown={onDown(h)}
                  onPointerMove={onMove}
                  onPointerUp={onUp}
                  onPointerCancel={onUp}
                  onLostPointerCapture={onUp}
                  onKeyDown={onKey(h)}
                  onKeyUp={onKeyUp}
                />
              );
            })}
          </>
        ) : (
          stepPath && (
            <path
              d={stepPath}
              fill="none"
              className="stroke-foreground"
              strokeWidth={1.4}
            />
          )
        )}
      </svg>

      <Preview easing={shown} />

      {points ? (
        <div className="grid grid-cols-4 gap-1">
          {(["x1", "y1", "x2", "y2"] as const).map((name, i) => (
            <NumberField
              key={`${name}:${fmtEasingNumber(points[i])}`}
              id={`${id}-${name}`}
              label={name}
              value={points[i]}
              onApply={(n) => {
                const next = [...points] as BezierPoints;
                next[i] = i % 2 === 0 ? clamp(n, 0, 1) : n;
                const s = formatBezier(next);
                if (s !== formatBezier(points)) onChange(s, "commit");
              }}
            />
          ))}
        </div>
      ) : (
        <RawField
          key={value}
          id={`${id}-raw`}
          value={value}
          onApply={(v) => onChange(v, "commit")}
        />
      )}

      <fieldset className="m-0 flex flex-wrap gap-1 border-0 p-0">
        <legend className="sr-only">Easing presets</legend>
        {EASING_PRESETS.map((p) => (
          <button
            key={p.value}
            type="button"
            title={p.label}
            aria-label={p.label}
            aria-pressed={preset === p}
            onClick={() => {
              if (p.value !== value.trim()) onChange(p.value, "commit");
            }}
            className="flex size-6 items-center justify-center rounded border border-transparent text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:border-border aria-pressed:bg-accent aria-pressed:text-foreground"
          >
            <PresetGlyph value={p.value} />
          </button>
        ))}
      </fieldset>
    </div>
  );
}

/** Tiny curve icon for a preset button. */
function PresetGlyph({ value }: { value: string }) {
  const p = easingPoints(value);
  const d = p ? curvePath(p) : sampledPath(value);
  return (
    <svg viewBox="-6 -6 112 112" className="size-4" aria-hidden="true">
      <path
        d={d ?? ""}
        fill="none"
        stroke="currentColor"
        strokeWidth={9}
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A dot looping along a track with the current easing. */
function Preview({ easing }: { easing: string }) {
  const dot = useRef<HTMLSpanElement>(null);
  const anim = useRef<Animation | null>(null);
  const [ok, setOk] = useState(true);

  useEffect(() => {
    const el = dot.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    anim.current = el.animate(
      [
        { left: "0%", offset: 0 },
        { left: "100%", offset: 0.75 },
        { left: "100%", offset: 1 },
      ],
      { duration: 1600, iterations: Number.POSITIVE_INFINITY },
    );
    return () => anim.current?.cancel();
  }, []);

  // Swap keyframes in place so a drag doesn't restart the loop.
  useEffect(() => {
    const effect = anim.current?.effect;
    if (!(effect instanceof KeyframeEffect)) return;
    try {
      effect.setKeyframes([
        { left: "0%", offset: 0, easing },
        { left: "100%", offset: 0.75 },
        { left: "100%", offset: 1 },
      ]);
      setOk(true);
    } catch {
      setOk(false);
    }
  }, [easing]);

  return (
    <div className="relative mx-1.5 h-3" aria-hidden="true">
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
      <span
        ref={dot}
        className={cn(
          "absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground",
          !ok && "invisible",
        )}
      />
    </div>
  );
}

/** One control-point coordinate, applied on Enter or blur. */
function NumberField({
  id,
  label,
  value,
  onApply,
}: {
  id: string;
  label: string;
  value: number;
  onApply: (n: number) => void;
}) {
  const [text, setText] = useState(fmtEasingNumber(value));
  const apply = () => {
    const n = Number(text);
    if (text.trim() && Number.isFinite(n)) onApply(n);
    else setText(fmtEasingNumber(value));
  };
  return (
    <div className="space-y-0.5">
      <Label htmlFor={id} className="normal-case">
        {label}
      </Label>
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
        }}
        className="h-6 px-1.5 py-0.5 font-mono text-[11px] tabular-nums"
      />
    </div>
  );
}

/** The value as text, for easings the curve can't represent. */
function RawField({
  id,
  value,
  onApply,
}: {
  id: string;
  value: string;
  onApply: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  const apply = () => {
    if (text.trim() && text.trim() !== value.trim()) onApply(text.trim());
  };
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Timing function</Label>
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
