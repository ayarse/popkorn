// Figma-style paint row (swatch, value, alpha) and its colour picker popover.

import * as SliderPrimitive from "@radix-ui/react-slider";
import {
  Droplet,
  FlipHorizontal2,
  Minus,
  RotateCw,
  Unlink,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import {
  formatColor,
  type Hsva,
  hsvToRgb,
  isGradient,
  parseColor,
  rgbToHsv,
  toHex,
  withAlpha,
} from "@/components/edit/color";
import {
  type Commit,
  type FieldModel,
  NumberField,
  OverrideReset,
  TextField,
  useFrameCommit,
} from "@/components/edit/fields";
import {
  addStop,
  flipStops,
  formatGradient,
  fromSolid,
  GRADIENT_KINDS,
  type Gradient,
  type GradientKind,
  gradientAngle,
  gradientParams,
  gradientSummary,
  isStopColor,
  kindLabel,
  parseGradient,
  previewCss,
  removeStop,
  setGradientAngle,
  setPreludeToken,
  setStopColor,
  setStopPos,
  sortStops,
  stopPositions,
  switchKind,
} from "@/components/edit/gradient";
import { GradientBar } from "@/components/edit/gradient-field";
import { nextGesture } from "@/components/edit/values";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export interface Palette {
  vars: { name: string; value: string }[];
  literals: string[];
}

const CHECKER =
  "repeating-conic-gradient(#8a8a8a 0 25%, #c8c8c8 0 50%) 0 0 / 8px 8px";

/** The swatch paint: the value itself when the browser can draw it, else a neutral hatch. */
function swatchStyle(value: string | undefined, paint?: string): CSSProperties {
  if (paint) return { background: `${paint}, ${CHECKER}` };
  if (!value || value === "none" || /var\(|input\(|calc\(/.test(value))
    return {
      background:
        "repeating-linear-gradient(45deg, transparent 0 3px, var(--color-border) 3px 4px)",
    };
  return {
    background: `${isGradient(value) ? value : `linear-gradient(${value}, ${value})`}, ${CHECKER}`,
  };
}

function Swatch({
  value,
  paint,
  className,
}: {
  value: string | undefined;
  /** Browser CSS to draw instead of `value` (a gradient preview). */
  paint?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      style={swatchStyle(value, paint)}
      className={cn(
        "block size-4 shrink-0 rounded-sm border border-border",
        className,
      )}
    />
  );
}

/**
 * A fill/stroke (or colour custom property) row. `model` edits the shown value (the root variable
 * when bound); `commitRule` writes the rule's own declaration (rebind to another var, detach).
 */
export function PaintRow({
  model,
  label,
  bound,
  commitRule,
  palette,
  gradients,
}: {
  model: FieldModel;
  label: string;
  bound: string | null;
  commitRule: Commit;
  palette: Palette;
  /** Offer the gradient editor (fill/stroke). A bound value stays solid: the player ignores a gradient `var()`. */
  gradients?: boolean;
}) {
  const value = model.value;
  const color = value !== undefined ? parseColor(value) : null;
  const grad =
    gradients && !bound && value !== undefined ? parseGradient(value) : null;
  const alphaModel: FieldModel = {
    property: `${label} opacity`,
    value: color ? String(Math.round(color.a * 100)) : undefined,
    commit: (v, key) => {
      const next = value && v !== null && withAlpha(value, Number(v) / 100);
      if (next) model.commit(next, key);
    },
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Edit ${label} ${grad ? "gradient" : "colour"}`}
            className="flex size-7 shrink-0 items-center justify-center rounded-md border border-input bg-background/60 hover:border-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Swatch value={value} paint={grad ? previewCss(grad) : undefined} />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="left" className="w-64 p-3">
          <ColorPicker
            model={model}
            label={label}
            bound={bound}
            commitRule={commitRule}
            palette={palette}
            gradients={gradients}
          />
        </PopoverContent>
      </Popover>
      {grad ? (
        <span
          title={value}
          className="min-w-0 flex-1 truncate text-[11px] text-foreground"
        >
          {gradientSummary(grad)}
          {model.tag && (
            <span className="ml-1 rounded bg-secondary px-1 font-mono text-[10px] text-muted-foreground">
              {model.tag}
            </span>
          )}
        </span>
      ) : null}
      {grad ? (
        <OverrideReset model={model} />
      ) : (
        <TextField
          model={model}
          label={label}
          bare
          plain
          className="min-w-0 flex-1"
        />
      )}
      {color && (
        <div className="w-[68px] shrink-0">
          <NumberField
            model={alphaModel}
            label={<Droplet className="size-3" />}
            name={`${label} opacity (%)`}
            min={0}
            max={100}
            suffix="%"
          />
        </div>
      )}
    </div>
  );
}

type PaintType = "solid" | GradientKind;

function ColorPicker({
  model,
  label,
  bound,
  commitRule,
  palette,
  gradients,
}: {
  model: FieldModel;
  label: string;
  bound: string | null;
  commitRule: Commit;
  palette: Palette;
  gradients?: boolean;
}) {
  const value = model.value;
  const editable = gradients && !bound;
  const parsed = editable && value !== undefined ? parseGradient(value) : null;
  // The gradient as the running gesture last wrote it; the source trails by a frame.
  const [live, setLive] = useState<Gradient | null>(null);
  const g = parsed && (live ?? parsed);
  const [sel, setSel] = useState(0);
  const si = g ? Math.max(0, Math.min(sel, g.stops.length - 1)) : 0;
  // Once the source has caught up with the gesture, read it again (undo, Delete, typing show through).
  useEffect(() => {
    if (live && value === formatGradient(live)) setLive(null);
  }, [value, live]);
  const stop = g?.stops[si];
  // The colour the picker edits: the value, or the selected stop's.
  const colorValue = stop ? stop.color : value;
  const solid = value !== undefined && parseColor(value) !== null;
  const canSwitch = !!g || (editable && solid);

  const rgba = colorValue !== undefined ? parseColor(colorValue) : null;
  const [hsva, setHsva] = useState<Hsva | null>(rgba && rgbToHsv(rgba));
  // An outside change (typing, undo, another stop) re-seeds; our own writes keep the local hue at grey/black.
  useEffect(() => {
    const c = colorValue !== undefined ? parseColor(colorValue) : null;
    setHsva((cur) =>
      c && (!cur || toHex(hsvToRgb(cur)) !== toHex(c)) ? rgbToHsv(c) : c && cur,
    );
  }, [colorValue]);
  const { schedule, flush } = useFrameCommit(model.commit);
  // One key per gesture, minted when the previous one ends.
  const key = useRef(nextGesture());
  const end = () => {
    flush();
    setLive(null);
    key.current = nextGesture();
  };
  const liveWrite = (next: Gradient) => {
    setLive(next);
    schedule(formatGradient(next), key.current);
  };
  /** A one-step gradient edit: its own undo entry. */
  const commitGradient = (next: Gradient) => {
    end();
    model.commit(formatGradient(next));
  };
  const set = (next: Hsva) => {
    setHsva(next);
    const c = formatColor(hsvToRgb(next), colorValue);
    if (g) liveWrite(setStopColor(g, si, c));
    else schedule(c, key.current);
  };
  /** Use a swatch: the selected stop's colour in a gradient, else the whole value. */
  const use = (c: string, viaRule: boolean) => {
    if (g) commitGradient(setStopColor(g, si, c));
    else if (viaRule) commitRule(c);
    else model.commit(c);
  };
  const setType = (t: PaintType) => {
    if (!t || value === undefined) return;
    if (t === "solid") {
      if (stop) model.commit(stop.color);
      return;
    }
    setSel(0);
    commitGradient(g ? switchKind(g, t) : fromSolid(value, t));
  };

  const pcts = g ? stopPositions(g) : [];
  const angle = g ? gradientAngle(g) : 0;
  const posModel: FieldModel = {
    property: "stop position",
    value: g ? String(Number(pcts[si].toFixed(2))) : undefined,
    commit: (v, k) => {
      const n = Number(v);
      if (!g || v === null || !Number.isFinite(n)) return;
      const sorted = sortStops(setStopPos(g, si, n), si);
      setSel(sorted.index);
      model.commit(formatGradient(sorted.g), k);
    },
  };
  const stopColorModel: FieldModel = {
    property: "stop colour",
    value: stop?.color,
    commit: (v) => {
      if (g && v && isStopColor(v)) commitGradient(setStopColor(g, si, v));
    },
  };
  const angleModel: FieldModel = {
    property: g?.kind === "conic" ? "from angle" : "angle",
    value: g ? String(Number(angle.toFixed(2))) : undefined,
    commit: (v, k) => {
      const n = Number(v);
      if (g && v !== null && Number.isFinite(n))
        model.commit(formatGradient(setGradientAngle(g, n)), k);
    },
  };

  return (
    <div className="space-y-3 text-[11px]">
      {canSwitch && (
        <ToggleGroup
          type="single"
          aria-label={`${label} paint type`}
          value={g ? g.kind : "solid"}
          onValueChange={(t) => setType(t as PaintType)}
          className="gap-1"
        >
          {(["solid", ...GRADIENT_KINDS] as PaintType[]).map((t) => (
            <ToggleGroupItem
              key={t}
              value={t}
              className="h-6 flex-1 px-0 py-0 text-[11px]"
            >
              {t === "solid" ? "Solid" : kindLabel(t)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {bound && (
        <BoundBanner
          name={bound}
          what=", edits change it everywhere"
          onDetach={value ? () => commitRule(value) : undefined}
        />
      )}
      {g && (
        <GradientBar
          g={g}
          selected={si}
          onSelect={setSel}
          onMove={(i, pct) => liveWrite(setStopPos(g, i, pct))}
          onRelease={(i, remove) => {
            const next = remove ? removeStop(g, i) : null;
            const sorted = next ? { g: next, index: 0 } : sortStops(g, i);
            setSel(sorted.index);
            schedule(formatGradient(sorted.g), key.current);
            end();
          }}
          onAdd={(pct) => {
            const added = addStop(g, pct);
            setSel(added.index);
            commitGradient(added.g);
          }}
          onRemove={(i) => {
            const next = removeStop(g, i);
            if (!next) return;
            setSel(Math.max(0, i - 1));
            commitGradient(next);
          }}
        />
      )}
      {hsva ? (
        <>
          <SvArea hsva={hsva} onChange={set} onEnd={end} />
          <ChannelSlider
            label="Hue"
            max={360}
            value={hsva.h}
            track="linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)"
            onChange={(h) => set({ ...hsva, h })}
            onEnd={end}
          />
          <ChannelSlider
            label="Alpha"
            max={100}
            value={Math.round(hsva.a * 100)}
            track={`linear-gradient(to right, transparent, ${toHex({ ...hsvToRgb(hsva), a: 1 })}), ${CHECKER}`}
            onChange={(a) => set({ ...hsva, a: a / 100 })}
            onEnd={end}
          />
        </>
      ) : (
        !g &&
        value !== undefined &&
        isGradient(value) && (
          <p className="text-muted-foreground">
            Gradient: edit its stops as text.
          </p>
        )
      )}
      {g && (
        <div className="flex items-center gap-1">
          <TextField
            model={stopColorModel}
            label="Stop colour"
            bare
            plain
            className="min-w-0 flex-1"
          />
          <div className="w-[64px] shrink-0">
            <NumberField
              model={posModel}
              label="@"
              name="Stop position (%)"
              min={0}
              max={100}
              suffix="%"
            />
          </div>
          <IconAction
            label="Remove stop"
            disabled={g.stops.length <= 2}
            onClick={() => {
              const next = removeStop(g, si);
              if (!next) return;
              setSel(Math.max(0, si - 1));
              commitGradient(next);
            }}
          >
            <Minus className="size-3" />
          </IconAction>
        </div>
      )}
      {g && <GradientParams g={g} model={model} angleModel={angleModel} />}
      <TextField model={model} label={`${label} value`} bare plain />

      {!g && palette.vars.length > 0 && (
        <SwatchGroup title="Variables">
          {palette.vars.map((v) => (
            <SwatchButton
              key={v.name}
              value={v.value}
              label={`Use var(${v.name})`}
              selected={bound === v.name}
              onClick={() => use(`var(${v.name})`, true)}
            />
          ))}
        </SwatchGroup>
      )}
      {palette.literals.length > 0 && (
        <SwatchGroup title="In this scene">
          {palette.literals.map((c) => (
            <SwatchButton
              key={c}
              value={c}
              label={`Use ${c}`}
              selected={colorValue === c}
              onClick={() => use(c, false)}
            />
          ))}
        </SwatchGroup>
      )}
    </div>
  );
}

function BoundBanner({
  name,
  what,
  onDetach,
}: {
  name: string;
  what: string;
  onDetach?: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md bg-secondary/60 px-2 py-1.5">
      <span className="min-w-0 truncate text-muted-foreground">
        Bound to <span className="font-mono text-foreground">{name}</span>
        {what}
      </span>
      {onDetach && (
        <button
          type="button"
          title={`Detach: write this colour instead of ${name}`}
          onClick={onDetach}
          className="flex shrink-0 items-center gap-1 rounded px-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Unlink className="size-3" /> Detach
        </button>
      )}
    </div>
  );
}

function IconAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/** Angle (linear, conic `from`) plus the geometry tokens the player reads, edited in place. */
function GradientParams({
  g,
  model,
  angleModel,
}: {
  g: Gradient;
  model: FieldModel;
  angleModel: FieldModel;
}) {
  const params = gradientParams(g);
  const angle = Number(angleModel.value);
  // Linear `from`/`to` endpoints replace the angle; radial has none.
  const hasAngle =
    g.kind === "conic" ||
    (g.kind === "linear" && !params.some((p) => p.name.startsWith("start")));
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          {hasAngle ? (
            <NumberField
              model={angleModel}
              label={g.kind === "conic" ? "From" : "∠"}
              name={angleModel.property}
              suffix="°"
            />
          ) : (
            <span className="text-muted-foreground">
              {g.kind === "linear"
                ? "Angle set by from/to"
                : params.length === 0 && "Centred on the shape"}
            </span>
          )}
        </div>
        {hasAngle && (
          <IconAction
            label="Rotate 90°"
            onClick={() =>
              model.commit(
                formatGradient(setGradientAngle(g, (angle + 90) % 360)),
              )
            }
          >
            <RotateCw className="size-3" />
          </IconAction>
        )}
        <IconAction
          label="Flip stops"
          onClick={() => model.commit(formatGradient(flipStops(g)))}
        >
          <FlipHorizontal2 className="size-3" />
        </IconAction>
      </div>
      {params.length > 0 && (
        <div className="grid grid-cols-2 gap-1">
          {params.map((p) => (
            <NumberField
              key={p.index}
              model={{
                property: p.name,
                value: g.prelude[p.index],
                commit: (v, k) => {
                  if (v !== null)
                    model.commit(
                      formatGradient(setPreludeToken(g, p.index, v)),
                      k,
                    );
                },
              }}
              label={p.label}
              name={`Gradient ${p.name}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SwatchGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <fieldset className="m-0 space-y-1.5 border-0 p-0">
      <legend className="mb-1.5 text-[10px] text-muted-foreground">
        {title}
      </legend>
      <div className="flex flex-wrap gap-1">{children}</div>
    </fieldset>
  );
}

function SwatchButton({
  value,
  label,
  selected,
  onClick,
}: {
  value: string;
  label: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      title={label}
      onClick={onClick}
      className={cn(
        "rounded p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "ring-1 ring-foreground" : "hover:ring-1 hover:ring-border",
      )}
    >
      <Swatch value={value} />
    </button>
  );
}

/** Saturation (x) by brightness (y) plane; arrow keys move 1% (Shift 10%). */
function SvArea({
  hsva,
  onChange,
  onEnd,
}: {
  hsva: Hsva;
  onChange: (next: Hsva) => void;
  onEnd: () => void;
}) {
  const at = (el: HTMLElement, x: number, y: number): Hsva => {
    const r = el.getBoundingClientRect();
    const c = (n: number) => Math.min(1, Math.max(0, n));
    return {
      ...hsva,
      s: c((x - r.left) / r.width),
      v: 1 - c((y - r.top) / r.height),
    };
  };
  const pct = (n: number) => Math.round(n * 100);
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct(hsva.s)}
      aria-valuetext={`saturation ${pct(hsva.s)}%, brightness ${pct(hsva.v)}%`}
      onBlur={onEnd}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        onChange(at(el, e.clientX, e.clientY));
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          onChange(at(e.currentTarget, e.clientX, e.clientY));
      }}
      onPointerUp={onEnd}
      onKeyDown={(e) => {
        const d = (e.shiftKey ? 10 : 1) / 100;
        const c = (n: number) => Math.min(1, Math.max(0, n));
        const moves: Record<string, Partial<Hsva>> = {
          ArrowLeft: { s: c(hsva.s - d) },
          ArrowRight: { s: c(hsva.s + d) },
          ArrowUp: { v: c(hsva.v + d) },
          ArrowDown: { v: c(hsva.v - d) },
        };
        const m = moves[e.key];
        if (!m) return;
        e.preventDefault();
        onChange({ ...hsva, ...m });
      }}
      style={{
        background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsva.h} 100% 50%))`,
      }}
      className="relative h-36 w-full cursor-crosshair touch-none rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        aria-hidden
        className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
        style={{ left: `${hsva.s * 100}%`, top: `${(1 - hsva.v) * 100}%` }}
      />
    </div>
  );
}

function ChannelSlider({
  label,
  max,
  value,
  track,
  onChange,
  onEnd,
}: {
  label: string;
  max: number;
  value: number;
  track: string;
  onChange: (v: number) => void;
  onEnd: () => void;
}) {
  return (
    <SliderPrimitive.Root
      aria-label={label}
      min={0}
      max={max}
      step={1}
      value={[value]}
      onValueChange={([v]) => onChange(v)}
      onValueCommit={onEnd}
      className="relative flex h-3 w-full touch-none select-none items-center"
    >
      <SliderPrimitive.Track
        className="relative h-2.5 grow rounded-full"
        style={{ background: track }}
      />
      <SliderPrimitive.Thumb
        aria-label={label}
        className="block size-3.5 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </SliderPrimitive.Root>
  );
}
