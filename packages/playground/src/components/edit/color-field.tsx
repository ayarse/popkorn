// Figma-style paint row (swatch, value, alpha) and its colour picker popover.

import * as SliderPrimitive from "@radix-ui/react-slider";
import { Droplet, Unlink } from "lucide-react";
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
  TextField,
  useFrameCommit,
} from "@/components/edit/fields";
import { nextGesture } from "@/components/edit/values";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface Palette {
  vars: { name: string; value: string }[];
  literals: string[];
}

const CHECKER =
  "repeating-conic-gradient(#8a8a8a 0 25%, #c8c8c8 0 50%) 0 0 / 8px 8px";

/** The swatch paint: the value itself when the browser can draw it, else a neutral hatch. */
function swatchStyle(value: string | undefined): CSSProperties {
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
  className,
}: {
  value: string | undefined;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      style={swatchStyle(value)}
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
}: {
  model: FieldModel;
  label: string;
  bound: string | null;
  commitRule: Commit;
  palette: Palette;
}) {
  const value = model.value;
  const color = value !== undefined ? parseColor(value) : null;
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
            aria-label={`Edit ${label} colour`}
            className="flex size-7 shrink-0 items-center justify-center rounded-md border border-input bg-background/60 hover:border-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Swatch value={value} />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="left" className="w-64 p-3">
          <ColorPicker
            model={model}
            label={label}
            bound={bound}
            commitRule={commitRule}
            palette={palette}
          />
        </PopoverContent>
      </Popover>
      <TextField
        model={model}
        label={label}
        bare
        plain
        className="min-w-0 flex-1"
      />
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

function ColorPicker({
  model,
  label,
  bound,
  commitRule,
  palette,
}: {
  model: FieldModel;
  label: string;
  bound: string | null;
  commitRule: Commit;
  palette: Palette;
}) {
  const value = model.value;
  const rgba = value !== undefined ? parseColor(value) : null;
  const [hsva, setHsva] = useState<Hsva | null>(rgba && rgbToHsv(rgba));
  // An outside change (typing, undo) re-seeds; our own writes keep the local hue at grey/black.
  useEffect(() => {
    const c = value !== undefined ? parseColor(value) : null;
    setHsva((cur) =>
      c && (!cur || toHex(hsvToRgb(cur)) !== toHex(c)) ? rgbToHsv(c) : cur,
    );
  }, [value]);
  const { schedule, flush } = useFrameCommit(model.commit);
  // One key per gesture, minted when the previous one ends.
  const key = useRef(nextGesture());
  const end = () => {
    flush();
    key.current = nextGesture();
  };
  const set = (next: Hsva) => {
    setHsva(next);
    schedule(formatColor(hsvToRgb(next), value), key.current);
  };

  return (
    <div className="space-y-3 text-[11px]">
      {bound && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-secondary/60 px-2 py-1.5">
          <span className="min-w-0 truncate text-muted-foreground">
            Bound to <span className="font-mono text-foreground">{bound}</span>
            {", edits change it everywhere"}
          </span>
          <button
            type="button"
            title={`Detach: write this colour on the rule instead of ${bound}`}
            onClick={() => value && commitRule(value)}
            className="flex shrink-0 items-center gap-1 rounded px-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Unlink className="size-3" /> Detach
          </button>
        </div>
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
        value !== undefined &&
        isGradient(value) && (
          <p className="text-muted-foreground">
            Gradient: edit its stops as text.
          </p>
        )
      )}
      <TextField model={model} label={`${label} value`} bare plain />

      {palette.vars.length > 0 && (
        <SwatchGroup title="Variables">
          {palette.vars.map((v) => (
            <SwatchButton
              key={v.name}
              value={v.value}
              label={`Use var(${v.name})`}
              selected={bound === v.name}
              onClick={() => commitRule(`var(${v.name})`)}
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
              selected={value === c}
              onClick={() => model.commit(c)}
            />
          ))}
        </SwatchGroup>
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
