import { ChevronDown, ChevronRight } from "lucide-react";
import { memo } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AddKeyMenu } from "./add-key-menu";
import { LABEL_W, type LayerRow, type TimelineCtx } from "./geometry";
import { Pill } from "./pill";
import { PropertyRow } from "./property-row";
import { layerHue } from "./scale";

/** Layer row → animation rows → property rows. */
export const LayerBlock = memo(function LayerBlock({
  index,
  track,
  ctx,
  laneW,
  layerOpen,
  openAnims,
  selected,
  onSelect,
  onToggleLayer,
  onToggleAnim,
}: {
  index: number;
  track: LayerRow;
  ctx: TimelineCtx;
  laneW: number;
  layerOpen: boolean;
  openAnims: Set<string>;
  selected: boolean;
  /** `toggle`: Shift or Cmd/Ctrl was held, so the row joins or leaves the selection. */
  onSelect: (index: number, toggle: boolean) => void;
  onToggleLayer: (nodeName: string) => void;
  onToggleAnim: (key: string) => void;
}) {
  const hue = layerHue(index);
  const animated = track.animations.length > 0;

  return (
    <div className="group/layer">
      <div data-key={track.key} className="flex scroll-mt-14 items-stretch">
        <div
          style={{ width: LABEL_W }}
          className={cn(
            "sticky left-0 z-10 flex h-7 shrink-0 items-center border-r border-border/40 bg-background pr-1 group-hover/layer:bg-secondary/20",
            // Opaque base under a tint: the sticky label covers lanes scrolled beneath it.
            selected &&
              "bg-linear-to-r from-primary/15 to-primary/15 shadow-[inset_2px_0_0_var(--color-primary)]",
          )}
        >
          <button
            type="button"
            aria-current={selected || undefined}
            title="Shift or Cmd/Ctrl-click adds to the selection"
            onClick={(e) => {
              const toggle = e.shiftKey || e.metaKey || e.ctrlKey;
              onSelect(index, toggle);
              if (!toggle) onToggleLayer(track.nodeName);
            }}
            className="flex h-full min-w-0 flex-1 items-center gap-1 px-1 text-xs text-foreground hover:bg-secondary/40"
          >
            {!animated ? (
              <span className="size-3 shrink-0" />
            ) : layerOpen ? (
              <ChevronDown className="size-3 shrink-0 opacity-60" />
            ) : (
              <ChevronRight className="size-3 shrink-0 opacity-60" />
            )}
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                !animated && "opacity-30",
              )}
              style={{ background: `hsl(${hue} 70% 60%)` }}
            />
            <span
              className={cn(
                "truncate font-mono",
                !animated && !selected && "text-muted-foreground",
              )}
            >
              {track.nodeName}
            </span>
          </button>
          {ctx.keys && track.nodeName !== "root" && (
            <AddKeyMenu selector={track.nodeName} keys={ctx.keys} />
          )}
        </div>
        <div
          onPointerDown={ctx.onLaneDown}
          onPointerMove={ctx.onLaneMove}
          className={cn(
            "h-7 cursor-pointer border-b border-border/20",
            selected ? "bg-primary/[0.08]" : "bg-secondary/[0.04]",
          )}
          style={{ width: laneW }}
        />
      </div>

      {layerOpen &&
        track.animations.map((a, ai) => {
          const animKey = `${track.nodeName}/${a.ruleSelector}/${a.name}`;
          const animOpen = openAnims.has(animKey);
          const users = ctx.users.get(a.name) ?? [];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: stable within a snapshot
            <div key={ai}>
              <div className="flex items-stretch">
                <div
                  style={{ width: LABEL_W }}
                  className="sticky left-0 z-10 flex h-7 shrink-0 items-center border-r border-border/40 bg-background pr-1 text-[11px] text-muted-foreground group-hover/layer:bg-secondary/20"
                >
                  <button
                    type="button"
                    onClick={() => onToggleAnim(animKey)}
                    className="flex h-full min-w-0 flex-1 items-center gap-1 pl-5 hover:bg-secondary/40"
                  >
                    {animOpen ? (
                      <ChevronDown className="size-3 shrink-0 opacity-50" />
                    ) : (
                      <ChevronRight className="size-3 shrink-0 opacity-50" />
                    )}
                    <span className="truncate font-mono">{a.name}</span>
                  </button>
                  {users.length > 1 && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() => ctx.makeUnique(a.ruleSelector, a.name)}
                          aria-label={`Shared by ${users.length} elements. Make unique for ${a.ruleSelector}`}
                          className="shrink-0 rounded bg-amber-500/15 px-1 text-[9px] text-amber-400 hover:bg-amber-500/25"
                        >
                          ×{users.length}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        Shared by {users.length} elements ({users.join(", ")}).
                        Click to make unique for {a.ruleSelector}.
                      </TooltipContent>
                    </Tooltip>
                  )}
                </div>
                <div
                  onPointerDown={ctx.onLaneDown}
                  onPointerMove={ctx.onLaneMove}
                  className="relative h-7 cursor-pointer border-b border-border/20"
                  style={{ width: laneW }}
                >
                  <Pill anim={a} ctx={ctx} hue={hue} />
                </div>
              </div>

              {animOpen &&
                a.properties.map((p, pi) => (
                  <PropertyRow
                    // biome-ignore lint/suspicious/noArrayIndexKey: stable within a snapshot
                    key={pi}
                    layer={index}
                    anim={a}
                    prop={p}
                    ctx={ctx}
                    laneW={laneW}
                  />
                ))}
            </div>
          );
        })}
    </div>
  );
});
