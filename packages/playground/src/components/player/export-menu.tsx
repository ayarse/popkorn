import {
  AlertTriangle,
  ChevronDown,
  Code2,
  FileCode,
  FileJson,
  Film,
  Video,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { ExportTarget } from "@/lib/export-target";
import { humanBytes } from "@/lib/import-size";
import type { ExportFormat } from "./use-export";

/** Export dropdown (Lottie / MP4 / GIF / Popkorn player); trigger shows progress. */
export function ExportMenu({
  exporting,
  onExport,
  onDownloadScene,
  onEmbedPopkorn,
  onCancel,
  lottieBytes,
  popkornBytes,
  lottieWarningCount = 0,
  exportTarget,
  onExportTargetChange,
}: {
  exporting: { format: ExportFormat; progress: number } | null;
  onExport: (format: ExportFormat) => void;
  onDownloadScene: () => void;
  onEmbedPopkorn: () => void;
  onCancel: () => void;
  lottieBytes: number | null;
  popkornBytes: number;
  lottieWarningCount?: number;
  exportTarget: ExportTarget;
  onExportTargetChange: (target: ExportTarget) => void;
}) {
  // WebCodecs is required for MP4; hide that item where it's unavailable.
  const canExportMp4 = typeof VideoEncoder !== "undefined";
  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="gap-1.5"
                aria-label={exporting === null ? "Export" : undefined}
                disabled={exporting !== null}
              >
                <Film className="size-3.5" />
                {exporting !== null ? (
                  `Exporting ${exporting.format}… ${Math.round(exporting.progress * 100)}%`
                ) : (
                  <span className="hidden @3xl:inline">Export</span>
                )}
                {exporting === null && (
                  <ChevronDown className="size-3 opacity-60" />
                )}
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>Export animation</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem
            onSelect={() => onExport("Lottie")}
            className="justify-between"
          >
            <span className="flex items-center gap-2">
              <FileJson className="size-3.5" />
              Lottie (.json)
            </span>
            <span className="flex items-center gap-1.5">
              {lottieWarningCount > 0 && (
                <Badge variant="warning" shape="count" className="gap-0.5">
                  <AlertTriangle className="size-2.5" />
                  {lottieWarningCount}
                </Badge>
              )}
              {lottieBytes !== null && (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {humanBytes(lottieBytes)}
                </span>
              )}
            </span>
          </DropdownMenuItem>
          {canExportMp4 && (
            <DropdownMenuItem onSelect={() => onExport("MP4")}>
              <Video className="size-3.5" />
              MP4
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => onExport("GIF")}>
            <Film className="size-3.5" />
            GIF
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={onDownloadScene}
            className="justify-between"
          >
            <span className="flex items-center gap-2">
              <FileCode className="size-3.5" />
              Popkorn (.css)
            </span>
            <span className="whitespace-nowrap font-mono text-[11px] text-muted-foreground">
              {humanBytes(popkornBytes)}
            </span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onEmbedPopkorn}>
            <Code2 className="size-3.5" />
            Popkorn player (embed)
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <div className="space-y-1.5 px-2 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Target for AI &amp; warnings
              </span>
            </div>
            <ToggleGroup
              type="single"
              value={exportTarget}
              onValueChange={(v) =>
                v && onExportTargetChange(v as ExportTarget)
              }
              aria-label="Export target"
              className="grid w-full grid-cols-2 gap-1"
            >
              <ToggleGroupItem
                value="lottie"
                className="h-7 px-2 py-0 text-[11px]"
              >
                Lottie
              </ToggleGroupItem>
              <ToggleGroupItem
                value="popkorn"
                className="h-7 px-2 py-0 text-[11px]"
              >
                Popkorn player
              </ToggleGroupItem>
            </ToggleGroup>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {exportTarget === "lottie"
                ? "Warns when the scene uses features Lottie cannot export."
                : "Enables interactive states, machines, filters, and text."}
            </p>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      {exporting !== null && (
        <Button
          variant="ghost"
          size="icon"
          onClick={onCancel}
          aria-label="Cancel export"
          title="Cancel export"
        >
          <X className="size-3.5" />
        </Button>
      )}
    </>
  );
}
