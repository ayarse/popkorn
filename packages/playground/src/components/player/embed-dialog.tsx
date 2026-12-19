import { Link } from "@tanstack/react-router";
import { Check, Copy, Download, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { track } from "@/lib/analytics";
import { downloadBytes } from "@/lib/export-common";
import { fmtPct, humanBytes, pct } from "@/lib/import-size";

const EMBED_SNIPPET = `<script type="module">
  import "@popkorn/player";
</script>

<popkorn-player src="./scene.css" loop></popkorn-player>`;

/** Embed dialog for shipping a scene directly on the Popkorn player. */
export function EmbedDialog({
  source,
  popkornBytes,
  lottieBytes,
  warnings,
  onClose,
}: {
  source: string;
  popkornBytes: number;
  lottieBytes: number | null;
  warnings: string[];
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(EMBED_SNIPPET);
      track("embed_copy");
      setCopied(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1200);
    } catch {}
  };

  const downloadCss = () => {
    downloadBytes(
      new TextEncoder().encode(source),
      "scene.css",
      "text/css;charset=utf-8",
    );
  };

  const delta =
    lottieBytes !== null && lottieBytes > 0
      ? pct(lottieBytes, popkornBytes)
      : null;

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Embed with Popkorn player</DialogTitle>
          <DialogDescription>
            Ship the Popkorn scene directly with{" "}
            <code className="font-mono text-foreground">@popkorn/player</code>{" "}
            (zero dependencies, web and React Native). Interactive states, state
            machines, filters, and text all work as-is.
          </DialogDescription>
        </DialogHeader>

        {/* Side-by-side file sizes */}
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-secondary/30 p-3 text-xs">
          <div>
            <div className="text-[11px] text-muted-foreground">
              Popkorn scene
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5 font-mono text-sm font-semibold text-foreground">
              {humanBytes(popkornBytes)}
              {delta !== null && (
                <span
                  className={
                    delta <= 0
                      ? "text-[11px] font-normal text-emerald-500"
                      : "text-[11px] font-normal text-amber-500"
                  }
                >
                  {fmtPct(delta)}
                </span>
              )}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">Lottie JSON</div>
            <div className="mt-0.5 font-mono text-sm font-semibold text-foreground">
              {lottieBytes !== null ? humanBytes(lottieBytes) : "—"}
            </div>
          </div>
        </div>

        {warnings.length > 0 && (
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            This scene has {warnings.length} Lottie export warning
            {warnings.length === 1 ? "" : "s"} — every feature runs natively on
            the Popkorn player without fallback.
          </p>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>
              Install:{" "}
              <code className="font-mono text-foreground">
                npm i @popkorn/player
              </code>
            </span>
            <Link
              to="/docs/{-$section}"
              params={{ section: "player-api" }}
              className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
            >
              Player API
              <ExternalLink className="size-3" />
            </Link>
          </div>
          <div className="relative rounded-lg border border-border bg-background">
            <pre className="overflow-x-auto py-2.5 pr-10 pl-3 font-mono text-[12px] leading-relaxed text-foreground">
              {EMBED_SNIPPET}
            </pre>
            <Button
              variant="ghost"
              size="icon"
              onClick={copySnippet}
              aria-label={copied ? "Copied" : "Copy embed snippet"}
              className="absolute top-1.5 right-1.5 size-7 text-muted-foreground hover:text-foreground"
            >
              {copied ? (
                <Check className="size-3.5 text-primary" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </Button>
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={downloadCss}
          >
            <Download className="size-3.5" />
            Download scene.css
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
