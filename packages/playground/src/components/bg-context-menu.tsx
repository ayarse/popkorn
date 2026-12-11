import { Check, PanelBottom, Repeat } from "lucide-react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export type FitMode = "contain" | "cover" | "fill" | "none";

const FIT_MODES: { value: FitMode; label: string }[] = [
  { value: "contain", label: "Contain" },
  { value: "cover", label: "Cover" },
  { value: "fill", label: "Fill" },
  { value: "none", label: "None" },
];

export type RendererKind = "canvas" | "svg";

const RENDERERS: { value: RendererKind; label: string }[] = [
  { value: "canvas", label: "Canvas" },
  { value: "svg", label: "SVG (WIP)" },
];

export const PLAYER_BACKGROUNDS = [
  { name: "Transparent", value: "transparent", swatch: "transparent" },
  { name: "White", value: "#ffffff", swatch: "#ffffff" },
  { name: "Paper", value: "#f4f4f5", swatch: "#f4f4f5" },
  { name: "Graphite", value: "#1f1f2e", swatch: "#1f1f2e" },
  { name: "Ink", value: "#0a0a12", swatch: "#0a0a12" },
  { name: "Crimson", value: "#5e1020", swatch: "#5e1020" },
  { name: "Forest", value: "#11241a", swatch: "#11241a" },
  { name: "Cobalt", value: "#1a1f4d", swatch: "#1a1f4d" },
];

type PlayerBackground = (typeof PLAYER_BACKGROUNDS)[number];

/** Round color dot; transparent renders as a struck-through circle. */
export function BgSwatch({
  bg,
  className,
}: {
  bg: PlayerBackground;
  className?: string;
}) {
  return (
    <span
      className={cn("shrink-0 rounded-full border", className)}
      style={
        bg.value === "transparent"
          ? {
              backgroundImage:
                "linear-gradient(135deg, transparent 47%, #888 47%, #888 53%, transparent 53%)",
              backgroundColor: "var(--background)",
            }
          : { backgroundColor: bg.swatch }
      }
    />
  );
}

/** Two-column background picker, shared by the toolbar popover and the menu. */
export function BgSwatchGrid({
  bgIndex,
  onSelect,
  showCheck = false,
}: {
  bgIndex: number;
  onSelect: (i: number) => void;
  showCheck?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-0.5">
      {PLAYER_BACKGROUNDS.map((bg, i) => (
        <button
          type="button"
          key={bg.name}
          onClick={() => onSelect(i)}
          className={cn(
            "flex items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60",
            bgIndex === i && "bg-secondary/60",
          )}
        >
          <BgSwatch bg={bg} className="size-3.5 border-border/40" />
          <span className="truncate">{bg.name}</span>
          {showCheck && bgIndex === i && (
            <Check className="ml-auto size-3.5 text-foreground" />
          )}
        </button>
      ))}
    </div>
  );
}

export interface PlayerOptionsProps {
  fit: FitMode;
  onFit: (v: FitMode) => void;
  renderer: RendererKind;
  onRenderer: (v: RendererKind) => void;
  loop: boolean;
  onToggleLoop: () => void;
  controls: boolean;
  onToggleControls: () => void;
  bgIndex: number;
  onSelectBg: (i: number) => void;
}

/** Playback, fit mode, renderer, and background options shared by the
 *  right-click menu and the player settings popover. */
export function PlayerOptionsContent({
  fit,
  onFit,
  renderer,
  onRenderer,
  loop,
  onToggleLoop,
  controls,
  onToggleControls,
  bgIndex,
  onSelectBg,
}: PlayerOptionsProps) {
  return (
    <>
      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
        Playback
      </div>
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={loop}
          onClick={onToggleLoop}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
        >
          <Repeat className="size-3.5 text-muted-foreground" />
          <span>Loop playback</span>
          {loop && <Check className="ml-auto size-3.5 text-foreground" />}
        </button>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={controls}
          onClick={onToggleControls}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
        >
          <PanelBottom className="size-3.5 text-muted-foreground" />
          <span>Show playback controls</span>
          {controls && <Check className="ml-auto size-3.5 text-foreground" />}
        </button>
      </div>
      <div className="-mx-1.5 my-1.5 h-px bg-border" />
      <div className="space-y-2 px-1 py-1">
        <div className="space-y-1">
          <div className="px-1 text-xs font-medium text-muted-foreground">
            Fit mode
          </div>
          <ToggleGroup
            type="single"
            value={fit}
            onValueChange={(v) => v && onFit(v as FitMode)}
            aria-label="Fit mode"
            className="grid w-full grid-cols-4 gap-1"
          >
            {FIT_MODES.map((o) => (
              <ToggleGroupItem
                key={o.value}
                value={o.value}
                className="h-6 px-1.5 py-0 text-[11px]"
              >
                {o.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="space-y-1">
          <div className="px-1 text-xs font-medium text-muted-foreground">
            Renderer
          </div>
          <ToggleGroup
            type="single"
            value={renderer}
            onValueChange={(v) => v && onRenderer(v as RendererKind)}
            aria-label="Renderer backend"
            className="grid w-full grid-cols-2 gap-1"
          >
            {RENDERERS.map((o) => (
              <ToggleGroupItem
                key={o.value}
                value={o.value}
                className="h-6 px-2 py-0 text-[11px]"
              >
                {o.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
      <div className="-mx-1.5 my-1.5 h-px bg-border" />
      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
        Background color
      </div>
      <BgSwatchGrid bgIndex={bgIndex} showCheck onSelect={onSelectBg} />
    </>
  );
}

/** Right-click player menu, anchored at the pointer; Radix handles
 *  collision clamping, dismissal and focus. */
export function BgContextMenu({
  position,
  onClose,
  onSelectBg,
  ...options
}: Omit<PlayerOptionsProps, "onSelectBg"> & {
  position: { x: number; y: number };
  onClose: () => void;
  onSelectBg: (i: number) => void;
}) {
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span
          className="pointer-events-none fixed size-0"
          style={{ left: position.x, top: position.y }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={0}
        collisionPadding={4}
        className="w-64 p-1.5"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <PlayerOptionsContent
          {...options}
          onSelectBg={(i) => {
            onSelectBg(i);
            onClose();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
