import type { PopkornPlayer } from "@popkorn/player";
import { toast } from "sonner";
import type { SourceEditResult } from "@/lib/source-edits";

/** Applies an edit; true when it restores the playhead itself. */
export type OnEdit = (next: string, coalesceKey?: string) => boolean | void;

/** Keep the play position across the rebuild an edit causes. */
function holdPlayback(player: PopkornPlayer | null) {
  if (!player) return;
  const time = player.currentTime;
  const paused = player.paused;
  player.addEventListener(
    "popkorn:ready",
    () => {
      player.seek(time);
      if (paused) player.pause();
    },
    { once: true },
  );
}

/** The single write path for canvas and inspector edits (auto-key hooks in here); true when the source changed. */
export function commitEdit(
  r: SourceEditResult,
  opts: {
    current: string;
    what: string;
    player: PopkornPlayer | null;
    onEdit: OnEdit;
    coalesceKey?: string;
  },
): boolean {
  if (!r.ok) {
    toast.error(`Couldn't change ${opts.what}`, { description: r.error });
    return false;
  }
  if (r.source === opts.current) return false;
  if (!opts.onEdit(r.source, opts.coalesceKey)) holdPlayback(opts.player);
  return true;
}
