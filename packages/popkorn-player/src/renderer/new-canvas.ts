/** A detached canvas, on the page or in a worker; null where there is neither. */
export function newCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }
  return typeof OffscreenCanvas === "undefined"
    ? null
    : (new OffscreenCanvas(w, h) as unknown as HTMLCanvasElement);
}
