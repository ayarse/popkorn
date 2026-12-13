import { Plus } from "lucide-react";
import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { KeyableProperty } from "@/lib/timeline-edits";
import type { KeyCtx } from "./geometry";

/** The layer label's + : a menu of properties to key at the playhead, built when it opens. */
export function AddKeyMenu({
  selector,
  keys,
}: {
  selector: string;
  keys: KeyCtx;
}) {
  const [menu, setMenu] = useState<{
    at: number;
    items: KeyableProperty[] | string;
  } | null>(null);
  const label = `Add keyframe to ${selector}`;
  return (
    <DropdownMenu
      onOpenChange={(open) =>
        setMenu(
          open
            ? { at: Math.round(keys.time()), items: keys.keyable(selector) }
            : null,
        )
      }
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={label}
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-secondary hover:text-foreground focus-visible:opacity-100 group-hover/layer:opacity-100 data-[state=open]:opacity-100"
            >
              <Plus className="size-3" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className="max-h-[min(60vh,var(--radix-dropdown-menu-content-available-height))] w-56 overflow-y-auto"
      >
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Keyframe at {menu?.at ?? 0}ms
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {typeof menu?.items === "string" ? (
          <p className="max-w-52 px-2 py-1.5 text-xs text-muted-foreground">
            Can't key here: {menu.items}.
          </p>
        ) : menu?.items.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Every property is already keyed.
          </p>
        ) : (
          menu?.items.map((k) => (
            <DropdownMenuItem
              key={k.property}
              disabled={!!k.disabled}
              title={k.disabled}
              onSelect={() =>
                keys.addKey(selector, k.property, k.value, menu.at)
              }
              className="text-xs"
            >
              <span className="font-mono">{k.property}</span>
              <span className="ml-auto max-w-24 truncate font-mono text-muted-foreground">
                {k.disabled ? "bound" : k.value}
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
