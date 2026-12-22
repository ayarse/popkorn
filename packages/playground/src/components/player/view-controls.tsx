import { Settings } from "lucide-react";
import {
  BgSwatch,
  BgSwatchGrid,
  PLAYER_BACKGROUNDS,
  PlayerOptionsContent,
  type PlayerOptionsProps,
} from "@/components/bg-context-menu";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type { FitMode, RendererKind } from "@/components/bg-context-menu";

/** Player settings popover (playback, fit mode, renderer, background color),
 *  designed to sit inside the player controls bar (or float on hover when
 *  controls are hidden). */
export function PlayerSettings({
  triggerClassName,
  ...props
}: PlayerOptionsProps & { triggerClassName?: string }) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Player settings"
              className={cn(
                "size-6 rounded text-white/80 hover:bg-white/15 hover:text-white",
                triggerClassName,
              )}
            >
              <Settings className="size-3.5" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">Player settings</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="w-64 p-1.5"
      >
        <PlayerOptionsContent {...props} />
      </PopoverContent>
    </Popover>
  );
}

/** Background color popover. */
export function BgPicker({
  bgIndex,
  onSelect,
}: {
  bgIndex: number;
  onSelect: (i: number) => void;
}) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Background color">
              <BgSwatch
                bg={PLAYER_BACKGROUNDS[bgIndex]}
                className="size-4 border-border/60"
              />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Background color</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-64 p-1.5">
        <BgSwatchGrid bgIndex={bgIndex} onSelect={onSelect} />
      </PopoverContent>
    </Popover>
  );
}
