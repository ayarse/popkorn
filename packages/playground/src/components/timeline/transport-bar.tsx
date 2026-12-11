import { AlertCircle, ChevronDown, ChevronUp, Pause, Play } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { InlineScrubber, TimeInput, TimeReadout } from "./playhead";
import { ZOOM_MAX, ZOOM_MIN } from "./scale";
import type { Clock } from "./use-player-timeline";

/** Always-visible bar: collapse, transport, current time, scrub/zoom, edit error. */
export function TransportBar({
  expanded,
  onToggleExpanded,
  paused,
  disabled,
  onTogglePlay,
  clock,
  displayEnd,
  onSeek,
  editErr,
  zoom,
  onZoom,
}: {
  expanded: boolean;
  onToggleExpanded: () => void;
  paused: boolean;
  disabled: boolean;
  onTogglePlay: () => void;
  clock: Clock;
  displayEnd: number;
  onSeek: (ms: number) => void;
  editErr: string | null;
  zoom: number;
  onZoom: (zoom: number) => void;
}) {
  return (
    <div
      className={cn(
        "flex h-9 items-center gap-1.5 px-2",
        expanded && "border-b border-border/60",
      )}
    >
      <Button
        variant="ghost"
        size="sm"
        onClick={onToggleExpanded}
        aria-label={expanded ? "Collapse timeline" : "Expand timeline"}
        className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
      >
        {expanded ? (
          <ChevronDown className="size-3.5" />
        ) : (
          <ChevronUp className="size-3.5" />
        )}
        <span>Timeline</span>
      </Button>

      <div className="h-4 w-px bg-border/60" />

      <Button
        variant="ghost"
        size="icon"
        onClick={onTogglePlay}
        disabled={disabled}
        aria-label={paused ? "Play" : "Pause"}
        className="size-7"
      >
        {paused ? (
          <Play className="size-3.5" />
        ) : (
          <Pause className="size-3.5" />
        )}
      </Button>

      <div className="flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums text-muted-foreground">
        <TimeInput clock={clock} disabled={disabled} onSeek={onSeek} />
        <span>ms</span>
        <TimeReadout clock={clock} displayEnd={displayEnd} />
      </div>

      {!expanded && !disabled && (
        <InlineScrubber
          clock={clock}
          displayEnd={displayEnd}
          disabled={disabled}
          onSeek={onSeek}
        />
      )}

      {editErr && (
        <Alert
          variant="destructive"
          className="ml-2 min-w-0 items-center py-0.5 text-[11px]"
          title={editErr}
        >
          <AlertCircle />
          <span className="truncate">{editErr}</span>
        </Alert>
      )}

      {/* Zoom slider — hidden while collapsed so it can't read as artboard zoom. */}
      <div
        className={cn(
          "ml-auto flex items-center gap-2 text-muted-foreground",
          !expanded && "hidden",
        )}
      >
        <span className="text-[11px]">Zoom</span>
        <Slider
          aria-label="Timeline zoom"
          min={ZOOM_MIN}
          max={ZOOM_MAX}
          step={0.05}
          value={[zoom]}
          disabled={disabled}
          onValueChange={([z]) => onZoom(z)}
          className="w-24"
        />
      </div>
    </div>
  );
}
