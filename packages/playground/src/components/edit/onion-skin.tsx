import type { PopkornPlayer } from "@popkorn/player";
import { useEffect, useRef } from "react";
import { createOnion } from "@/lib/onion";

/** Ghosts of the poses around the playhead, laid over the player while it is paused. */
export function OnionSkin({
  player,
  source,
  fit,
  controls,
}: {
  player: PopkornPlayer | null;
  source: string;
  fit: "contain" | "cover" | "fill" | "none";
  /** The player's controls bar shows, which shortens its stage area. */
  controls: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!player || !canvas) return;
    let stop = () => {};
    // A scrubbed field rewrites the source many times a second; rebuild once it rests.
    const timer = window.setTimeout(() => {
      let onion: ReturnType<typeof createOnion>;
      try {
        onion = createOnion(source, canvas, player.duration);
      } catch {
        return; // the player already shows the scene error
      }
      let shown = -1;
      const update = () => {
        canvas.style.visibility = player.paused ? "visible" : "hidden";
        if (!player.paused && shown !== -1) shown = -1;
        if (!player.paused || player.currentTime === shown) return;
        shown = player.currentTime;
        onion.draw(shown);
      };
      update();
      let live = true;
      void onion.settled?.then(() => {
        if (!live) return;
        shown = -1;
        update();
      });
      // Fires every frame, playing or not.
      player.addEventListener("popkorn:timeupdate", update);
      stop = () => {
        live = false;
        player.removeEventListener("popkorn:timeupdate", update);
      };
    }, 80);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [player, source]);

  return (
    <canvas
      ref={ref}
      className="pointer-events-none absolute inset-x-0 top-0 w-full"
      style={{
        objectFit: fit,
        height: controls ? "calc(100% - 32px)" : "100%",
      }}
    />
  );
}
