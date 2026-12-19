import { type RefObject, useMemo } from "react";
import { type EdgeScroll, edgeScrollStep, LABEL_W } from "./geometry";

/** Horizontal auto-scroll of the lanes viewport while a drag holds the pointer past its left or right edge. */
export function useEdgeScroll(
  scrollEl: RefObject<HTMLDivElement | null>,
): EdgeScroll {
  return useMemo(() => {
    let raf = 0;
    let x = 0;
    let apply = () => {};
    const step = () => {
      const el = scrollEl.current;
      if (!el) return 0;
      const left = el.getBoundingClientRect().left;
      // The sticky label column covers the lanes' left edge.
      return edgeScrollStep(x, left + LABEL_W, left + el.clientWidth);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
    };
    const tick = () => {
      const s = step();
      const el = scrollEl.current;
      if (!s || !el) return stop();
      el.scrollLeft += s;
      apply();
      raf = requestAnimationFrame(tick);
    };
    return {
      track(clientX, fn) {
        x = clientX;
        apply = fn;
        if (raf || !step()) return;
        // Capture phase: the drags' pointerup handlers stop propagation.
        window.addEventListener("pointerup", stop, true);
        window.addEventListener("pointercancel", stop, true);
        raf = requestAnimationFrame(tick);
      },
      scrollX: () => scrollEl.current?.scrollLeft ?? 0,
    };
  }, [scrollEl]);
}
