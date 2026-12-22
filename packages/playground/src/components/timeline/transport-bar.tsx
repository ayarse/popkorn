import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Layers,
  Pause,
  Play,
  Redo2,
  Undo2,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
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
  playDisabled = disabled,
  onTogglePlay,
  clock,
  displayEnd,
  onSeek,
  onSetLength,
  editErr,
  zoom,
  onZoom,
  fitted,
  onToggleFit,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  autoKey,
  onAutoKeyChange,
  onion,
  onOnionChange,
}: {
  expanded: boolean;
  onToggleExpanded: () => void;
  paused: boolean;
  disabled: boolean;
  /** A still scene scrubs but has nothing to play. */
  playDisabled?: boolean;
  onTogglePlay: () => void;
  clock: Clock;
  displayEnd: number;
  onSeek: (ms: number) => void;
  /** Makes the total length editable (Edit mode). */
  onSetLength?: (ms: number) => void;
  editErr: string | null;
  zoom: number;
  onZoom: (zoom: number) => void;
  /** The zoom follows the scene length and panel width. */
  fitted: boolean;
  onToggleFit: () => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Undefined hides the auto-key toggle (outside edit mode). */
  autoKey?: boolean;
  onAutoKeyChange?: (on: boolean) => void;
  /** Undefined hides the onion skin toggle (outside edit mode). */
  onion?: boolean;
  onOnionChange?: (on: boolean) => void;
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

      <HistoryButton
        label="Undo"
        shortcut="⌘Z"
        onClick={onUndo}
        disabled={!canUndo}
      >
        <Undo2 className="size-3.5" />
      </HistoryButton>
      <HistoryButton
        label="Redo"
        shortcut="⇧⌘Z"
        onClick={onRedo}
        disabled={!canRedo}
      >
        <Redo2 className="size-3.5" />
      </HistoryButton>

      <div className="h-4 w-px bg-border/60" />

      <Button
        variant="ghost"
        size="icon"
        onClick={onTogglePlay}
        disabled={playDisabled}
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
        <TimeReadout
          clock={clock}
          displayEnd={displayEnd}
          onSetLength={disabled ? undefined : onSetLength}
        />
      </div>

      {autoKey !== undefined && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={autoKey}
              data-tour="autokey"
              onClick={() => onAutoKeyChange?.(!autoKey)}
              className={cn(
                "h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground",
                autoKey &&
                  "bg-destructive/15 text-destructive hover:text-destructive",
              )}
            >
              <KeyRound className="size-3.5" />
              <span>Auto-key</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {autoKey
              ? "Edits write keyframes at the playhead"
              : "Edits change static values"}
          </TooltipContent>
        </Tooltip>
      )}

      {onion !== undefined && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={onion}
              onClick={() => onOnionChange?.(!onion)}
              className={cn(
                "h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground",
                onion && "bg-secondary text-foreground",
              )}
            >
              <Layers className="size-3.5" />
              <span>Onion skin</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {onion
              ? "Red is just before the playhead, green just after"
              : "Show nearby poses while paused"}
          </TooltipContent>
        </Tooltip>
      )}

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
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={fitted}
              disabled={disabled}
              onClick={onToggleFit}
              className={cn(
                "h-7 px-2 text-xs text-muted-foreground hover:text-foreground",
                fitted && "bg-secondary text-foreground",
              )}
            >
              Fit
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {fitted
              ? "Back to the previous zoom"
              : "Fit the scene to the width"}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

function HistoryButton({
  label,
  shortcut,
  onClick,
  disabled,
  children,
}: {
  label: string;
  shortcut: string;
  onClick: () => void;
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          className="size-7"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label} <span className="text-muted-foreground">{shortcut}</span>
      </TooltipContent>
    </Tooltip>
  );
}
