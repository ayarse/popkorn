import { parse } from "@popkorn/parser";

/** Scene aspect ratio (width / height), or 1 when the canvas box isn't declared or the scene can't be read. */
export function sceneAspect(css: string): number {
  try {
    const { canvas } = parse(css);
    const ratio = canvas ? canvas.width / canvas.height : 1;
    return ratio > 0 && Number.isFinite(ratio) ? ratio : 1;
  } catch {
    return 1;
  }
}
