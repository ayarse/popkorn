import { convertPopkorn, popkornExportWarnings } from "@popkorn/converters";
import { parse } from "@popkorn/parser";
import { buildSceneGraph, sceneExportLength } from "@popkorn/player";
import { type ExportOptions, runExportWorker } from "@/lib/export-common";

const jsonBytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value));

/** `source` as Lottie JSON bytes. */
export async function exportLottie(
  source: string,
  { durationMs }: ExportOptions = {},
): Promise<Uint8Array> {
  return jsonBytes(convertPopkorn(source, { durationMs }).lottie);
}

/** The export's warnings as a JSON array, in bytes like every export worker reply. */
export async function checkLottie(
  source: string,
  { durationMs }: ExportOptions = {},
): Promise<Uint8Array> {
  const ast = parse(source);
  // An open-ended scene is exported at a length the user picks, which captures input(time).
  const timed =
    durationMs !== undefined ||
    sceneExportLength(buildSceneGraph(ast), ast.variables)?.fixed === false;
  return jsonBytes(popkornExportWarnings(source, { timed }));
}

/** {@link exportLottie} in a Web Worker, falling back to inline where unsupported. */
export function exportLottieInWorker(
  source: string,
  options: ExportOptions = {},
): Promise<Uint8Array> {
  return runExportWorker("lottie", source, options, exportLottie);
}

/** What a Lottie export would warn about, worked out in a Web Worker. */
export async function lottieWarningsInWorker(
  source: string,
  options: ExportOptions = {},
): Promise<string[]> {
  const bytes = await runExportWorker(
    "lottie-check",
    source,
    options,
    checkLottie,
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}
