import { useRef, useState } from "react";
import { toast } from "sonner";
import type { ExportChoice } from "@/components/export-dialog";
import type { LottieCompat } from "@/hooks/use-lottie-compat";
import { track } from "@/lib/analytics";
import { downloadBytes } from "@/lib/export-common";
import { type LottieLoss, lottieLosses } from "@/lib/lottie-loss";
import { loadChunk } from "@/lib/stale";

export type ExportFormat = "GIF" | "MP4" | "Lottie";

/** Saves the scene itself. */
export function downloadScene(source: string) {
  downloadBytes(
    new TextEncoder().encode(source),
    "scene.css",
    "text/css;charset=utf-8",
  );
  track("export", { format: "Popkorn", ok: 1 });
}

export interface ExportPrompt {
  format: ExportFormat;
  stage: { width: number; height: number };
  scale?: { default: number; max: number };
  lengthMs?: number;
  /** What a Lottie export would leave out. */
  losses: LottieLoss[];
  resolve: (choice: ExportChoice | null) => void;
}

type RunExport = (
  source: string,
  opts: ExportChoice & {
    onProgress: (p: number) => void;
    signal: AbortSignal;
  },
) => Promise<Uint8Array>;

// Encoders load on demand so the worker plumbing stays out of the main chunk.
const EXPORTERS: Record<
  ExportFormat,
  { load: () => Promise<RunExport>; filename: string; mime: string }
> = {
  GIF: {
    load: () => import("@/lib/gif").then((m) => m.exportGifInWorker),
    filename: "scene.gif",
    mime: "image/gif",
  },
  MP4: {
    load: () => import("@/lib/mp4").then((m) => m.exportMp4InWorker),
    filename: "scene.mp4",
    mime: "video/mp4",
  },
  Lottie: {
    load: () =>
      import("@/lib/lottie-export").then((m) => m.exportLottieInWorker),
    filename: "scene.json",
    mime: "application/json",
  },
};

/** Export state + the settings-dialog promise; `runExport` drives any format. */
export function useExport(source: string, compat: LottieCompat) {
  // null = idle; otherwise the in-flight export's format + 0..1 progress.
  const [exporting, setExporting] = useState<{
    format: ExportFormat;
    progress: number;
  } | null>(null);
  // Pending settings dialog; resolve(null) = cancelled.
  const [prompt, setPrompt] = useState<ExportPrompt | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  /** What a Lottie export would lose; the live check's answer unless it is behind the source or the picked length changes it. */
  async function findLosses(
    durationMs: number | undefined,
    signal: AbortSignal,
  ): Promise<LottieLoss[]> {
    const fresh = compat.checked === source;
    const timed = durationMs !== undefined;
    if (fresh && !(timed && compat.warnings.some((w) => w.includes("input()"))))
      return lottieLosses(compat.warnings);
    const { lottieWarningsInWorker } = await loadChunk(
      import("@/lib/lottie-export"),
    );
    // Slow on heavy scenes, so it shows as an export that can be cancelled.
    setExporting({ format: "Lottie", progress: 0 });
    const warnings = await lottieWarningsInWorker(source, {
      durationMs,
      signal,
    });
    setExporting(null);
    return lottieLosses(warnings);
  }

  /** Asks for settings: raster formats always (scale), any format needing a length, Lottie when it would lose something. */
  async function askSettings(
    format: ExportFormat,
    signal: AbortSignal,
  ): Promise<ExportChoice | null> {
    const [{ parse }, { buildSceneGraph, sceneExportLength }, { maxMp4Scale }] =
      await loadChunk(
        Promise.all([
          import("@popkorn/parser"),
          import("@popkorn/player"),
          import("@/lib/mp4-plan"),
        ]),
      );
    const ast = parse(source);
    const length = sceneExportLength(buildSceneGraph(ast), ast.variables);
    const lengthMs = length && !length.fixed ? length.suggestedMs : undefined;
    const stage = {
      width: ast.canvas?.width ?? 400,
      height: ast.canvas?.height ?? 300,
    };
    const mp4Max = maxMp4Scale(stage.width, stage.height);
    const scale = {
      GIF: { default: 1, max: 3 },
      MP4: { default: Math.min(2, mp4Max), max: mp4Max },
      Lottie: undefined,
    }[format];
    const losses =
      format === "Lottie" ? await findLosses(lengthMs, signal) : [];
    if (!scale && lengthMs === undefined && !losses.length) return {};
    return new Promise((resolve) =>
      setPrompt({ format, stage, scale, lengthMs, losses, resolve }),
    );
  }

  function closePrompt(choice: ExportChoice | null) {
    prompt?.resolve(choice);
    setPrompt(null);
  }

  async function runExport(format: ExportFormat) {
    if (exporting !== null) return;
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const choice = await askSettings(format, ac.signal);
      if (!choice) return;
      setExporting({ format, progress: 0 });
      const { load, filename, mime } = EXPORTERS[format];
      const run = await loadChunk(load());
      const bytes = await run(source, {
        ...choice,
        onProgress: (progress) => setExporting({ format, progress }),
        signal: ac.signal,
      });
      downloadBytes(bytes, filename, mime);
      track("export", { format, ok: 1 });
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        track("export", { format, ok: 0 });
        toast.error(`${format} export failed`, { description: e?.message });
      }
    } finally {
      abortRef.current = null;
      setExporting(null);
    }
  }

  const cancelExport = () => abortRef.current?.abort();

  return { exporting, prompt, closePrompt, runExport, cancelExport };
}
