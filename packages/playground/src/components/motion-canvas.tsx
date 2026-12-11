import { useEffect, useEffectEvent, useRef } from "react";
import "@popkorn/player"; // This registers the web component
import type { PopkornPlayer } from "@popkorn/player";

export interface MotionCanvasProps {
  /** CSS-like scene definition */
  source: string;
  /** Background color */
  backgroundColor?: string;
  /** Show the playback controls bar */
  controls?: boolean;
  /** Loop the timeline */
  loop?: boolean;
  /** How the scene fits the container */
  fit?: "contain" | "cover" | "fill" | "none";
  /** Rendering backend. Read once at component init — change via a key remount. */
  renderer?: "canvas" | "svg";
  /** Called when scene is ready */
  onSceneReady?: () => void;
  /** Exposes the underlying player instance (fired on ready, null on unmount). */
  onPlayerReady?: (player: PopkornPlayer | null) => void;
  /** Called on error */
  onError?: (error: Error) => void;
  /** Additional class name */
  className?: string;
  /** Additional styles */
  style?: React.CSSProperties;
  /** Optional slotted controls (e.g. slot="controls-end") */
  children?: React.ReactNode;
}

/**
 * React wrapper for the <popkorn-player> web component
 */
export function MotionCanvas({
  source,
  backgroundColor,
  controls = true,
  loop = true,
  fit = "contain",
  renderer = "canvas",
  onSceneReady,
  onPlayerReady,
  onError,
  className,
  style,
  children,
}: MotionCanvasProps) {
  const playerRef = useRef<PopkornPlayer>(null);

  // Set source when it changes
  useEffect(() => {
    const player = playerRef.current;
    if (player) {
      player.source = source;
    }
  }, [source]);

  // Reflect playback options as attributes (robust across React's custom-element
  // prop handling).
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    if (controls) player.setAttribute("controls", "");
    else player.removeAttribute("controls");
    if (loop) player.setAttribute("loop", "");
    else player.removeAttribute("loop");
    player.setAttribute("fit", fit);
  }, [controls, loop, fit]);

  // Latest callbacks without resubscribing: listeners attach once per mount.
  const handleReady = useEffectEvent(() => onSceneReady?.());
  const handleError = useEffectEvent((e: Event) =>
    onError?.((e as CustomEvent<{ error: Error }>).detail.error),
  );
  const exposePlayer = useEffectEvent((p: PopkornPlayer | null) =>
    onPlayerReady?.(p),
  );

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const ready = () => handleReady();
    const error = (e: Event) => handleError(e);
    player.addEventListener("popkorn:ready", ready);
    player.addEventListener("popkorn:error", error);
    // Expose the element upward for the mount's lifetime.
    exposePlayer(player);
    return () => {
      player.removeEventListener("popkorn:ready", ready);
      player.removeEventListener("popkorn:error", error);
      exposePlayer(null);
    };
  }, []);

  return (
    <popkorn-player
      ref={playerRef}
      renderer={renderer}
      background={backgroundColor}
      className={className}
      style={{ width: "100%", ...style }}
    >
      {children}
    </popkorn-player>
  );
}

// TypeScript declarations for the custom element. React 19 dropped the global
// JSX namespace — intrinsic elements are augmented on `react` itself now.
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "popkorn-player": React.DetailedHTMLProps<
        React.HTMLAttributes<PopkornPlayer> & {
          src?: string;
          width?: number;
          height?: number;
          background?: string;
          renderer?: string;
        },
        PopkornPlayer
      >;
    }
  }
}
