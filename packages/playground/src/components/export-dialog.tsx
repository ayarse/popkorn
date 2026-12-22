import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label, labelClass } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EXPORT_SCALES } from "@/lib/export-scale";
import { humanBytes } from "@/lib/import-size";
import type { LottieLoss } from "@/lib/lottie-loss";

export const MAX_EXPORT_SECONDS = 60;

export interface ExportChoice {
  scale?: number;
  durationMs?: number;
}

/** Export settings: output scale (raster formats), a length when the scene has no fixed end, and what Lottie would leave out. */
export function ExportDialog({
  format,
  stage,
  scale,
  lengthMs,
  losses,
  popkornBytes,
  lottieBytes,
  onSubmit,
  onCancel,
  onUsePlayer,
}: {
  format: string;
  stage: { width: number; height: number };
  /** Omitted for vector formats. `max` caps the offered scales. */
  scale?: { default: number; max: number };
  /** Suggested length; omitted when the scene has a fixed end. */
  lengthMs?: number;
  /** Features the export drops or changes; empty when it carries everything. */
  losses: LottieLoss[];
  popkornBytes: number;
  lottieBytes: number | null;
  onSubmit: (choice: ExportChoice) => void;
  onCancel: () => void;
  /** Switch to shipping the scene on the Popkorn player. */
  onUsePlayer: () => void;
}) {
  const id = useId();
  const [pickedScale, setPickedScale] = useState(scale?.default ?? 1);
  const [seconds, setSeconds] = useState(
    lengthMs === undefined
      ? ""
      : String(Math.min(MAX_EXPORT_SECONDS, Math.round(lengthMs / 100) / 10)),
  );
  const s = Number(seconds);
  const validLength =
    lengthMs === undefined || (s >= 0.1 && s <= MAX_EXPORT_SECONDS);

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Export {format}</DialogTitle>
          {lengthMs !== undefined && (
            <DialogDescription>
              This scene has no fixed end. Choose how much of it to export.
            </DialogDescription>
          )}
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!validLength) return;
            onSubmit({
              scale: scale ? pickedScale : undefined,
              durationMs: lengthMs === undefined ? undefined : s * 1000,
            });
          }}
        >
          {scale && (
            <div className="space-y-1.5">
              <span id={`${id}-size`} className={labelClass}>
                Size
              </span>
              <ToggleGroup
                type="single"
                aria-labelledby={`${id}-size`}
                value={String(pickedScale)}
                onValueChange={(v) => v && setPickedScale(Number(v))}
                className="grid grid-cols-3"
              >
                {EXPORT_SCALES.filter((n) => n <= scale.max).map((n) => (
                  <ToggleGroupItem
                    key={n}
                    value={String(n)}
                    className="flex-col"
                  >
                    <span className="font-medium">{n}×</span>
                    <span className="font-mono text-[11px]">
                      {Math.round(stage.width * n)}×
                      {Math.round(stage.height * n)}
                    </span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}
          {lengthMs !== undefined && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-length`}>Length (seconds)</Label>
              <Input
                id={`${id}-length`}
                type="number"
                min={0.1}
                max={MAX_EXPORT_SECONDS}
                step={0.1}
                value={seconds}
                onChange={(e) => setSeconds(e.target.value)}
                autoFocus
                aria-invalid={!validLength}
                className="h-9 rounded-lg py-0 font-mono text-[13px]"
              />
              {!validLength && (
                <p className="text-[12px] text-destructive">
                  Enter a length between 0.1 and {MAX_EXPORT_SECONDS} seconds.
                </p>
              )}
            </div>
          )}
          {losses.length > 0 && (
            <div className="space-y-2.5 text-[13px] leading-relaxed">
              <h3 className="font-medium text-foreground">
                Some parts won't carry over to Lottie
              </h3>
              <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-4 text-muted-foreground">
                {losses.map((l) => (
                  <li key={l.text + l.nodes}>{l.text}</li>
                ))}
              </ul>
              <p className="text-muted-foreground">
                The Popkorn player keeps all of it
                {lottieBytes !== null && popkornBytes < lottieBytes
                  ? `, in a ${humanBytes(popkornBytes)} scene file instead of ${humanBytes(lottieBytes)}.`
                  : "."}
              </p>
              <details className="text-[11px] text-muted-foreground">
                <summary className="cursor-pointer select-none hover:text-foreground">
                  Details
                </summary>
                <ul className="mt-1.5 max-h-32 space-y-1.5 overflow-y-auto">
                  {losses.map((l) => (
                    <li key={l.text + l.nodes}>
                      {l.text}
                      {l.nodes && (
                        <span className="block break-words font-mono">
                          {l.nodes}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {losses.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onUsePlayer}
              >
                Use Popkorn player
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCancel}
              >
                Cancel
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!validLength}>
              {losses.length > 0 ? "Export Lottie anyway" : "Export"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
