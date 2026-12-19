import type { MachineRule } from "@popkorn/parser";
import { memo, type Ref } from "react";
import { cn } from "@/lib/utils";
import {
  LABEL_W,
  type LaneHandler,
  type MachineState,
  type StateExit,
  type TimelinePick,
} from "./geometry";
import { PlayheadGrabber } from "./playhead";
import { fmtTick, tickStep, ticks } from "./scale";
import type { Clock } from "./use-player-timeline";

/** Sticky header: numbered ruler (scrub lane + grabber) over the machine strip. */
export const Ruler = memo(function Ruler({
  laneRef,
  laneW,
  durationPx,
  displayEnd,
  ppm,
  clock,
  machineStates,
  machines = [],
  exits,
  pick,
  onPick,
  onLaneDown,
  onLaneMove,
}: {
  laneRef: Ref<HTMLDivElement>;
  laneW: number;
  durationPx: number;
  displayEnd: number;
  ppm: number;
  clock: Clock;
  machineStates: MachineState[];
  machines?: readonly MachineRule[];
  /** The picked state's timed exits, marked on the ruler. */
  exits: StateExit[];
  pick: TimelinePick | null;
  /** Edit mode only: pick a machine state (the picked one again goes back to Default). */
  onPick?: (machine: string, state: string) => void;
  onLaneDown: LaneHandler;
  onLaneMove: LaneHandler;
}) {
  const step = tickStep(ppm);
  return (
    <div className="sticky top-0 z-30 bg-background">
      <div className="flex">
        <div
          style={{ width: LABEL_W }}
          className="sticky left-0 z-10 flex h-7 shrink-0 items-center border-r border-b border-border/40 bg-background px-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/50"
        >
          Layers
        </div>
        <div
          ref={laneRef}
          onPointerDown={onLaneDown}
          onPointerMove={onLaneMove}
          className="relative h-7 cursor-pointer overflow-hidden select-none border-b border-border/40"
          style={{ width: laneW }}
        >
          {/* Gray region past the content end. */}
          {laneW > durationPx && (
            <div
              className="absolute inset-y-0 bg-muted/20"
              style={{ left: durationPx, right: 0 }}
            />
          )}
          {ticks(displayEnd, step).map((t) => (
            <div
              key={t}
              className="absolute inset-y-0"
              style={{ left: t * ppm }}
            >
              <div className="absolute bottom-0 h-2 w-px bg-border" />
              <div className="absolute bottom-2 left-1 whitespace-nowrap text-[10px] tabular-nums text-muted-foreground/70">
                {fmtTick(t, step)}
              </div>
            </div>
          ))}
          {exits.map((e) => (
            <div
              key={`${e.to}@${e.at}`}
              className="pointer-events-none absolute inset-y-0 border-l border-amber-400/70"
              style={{ left: e.at * ppm }}
            >
              <span className="absolute top-0 left-0.5 whitespace-nowrap bg-background px-0.5 text-[9px] leading-3 text-amber-300">
                → {e.to}
              </span>
            </div>
          ))}
          <PlayheadGrabber clock={clock} ppm={ppm} />
        </div>
      </div>

      {/* Machine strip: every state per machine, the current one highlighted. */}
      {machines.length > 0 && (
        <div className="flex">
          <div
            style={{ width: LABEL_W }}
            className="sticky left-0 z-10 flex shrink-0 items-center border-r border-border/40 bg-background px-2 text-[10px] uppercase tracking-wide text-muted-foreground/50"
          >
            Machines
          </div>
          <div
            className="flex h-6 items-center gap-3 px-2"
            style={{ width: laneW }}
          >
            {machines.map((m) => {
              // Edit mode holds an unpicked machine in its initial state.
              const current = onPick
                ? pick?.machine.name === m.name
                  ? pick.state
                  : m.initial
                : machineStates.find((s) => s.machine === m.name)?.state;
              return (
                <div key={m.name} className="flex items-center gap-1">
                  <span className="font-mono text-[10px] text-muted-foreground/60">
                    {m.name}
                  </span>
                  {m.states
                    .filter((st) => st.name !== "*")
                    .map((st) => {
                      const cls = cn(
                        "rounded px-1.5 py-0.5 font-mono text-[10px]",
                        st.name === current
                          ? "bg-primary/25 text-foreground"
                          : "bg-secondary/40 text-muted-foreground",
                      );
                      return onPick ? (
                        <button
                          key={st.name}
                          type="button"
                          aria-pressed={st.name === current}
                          className={cn(
                            cls,
                            "cursor-pointer hover:bg-secondary",
                          )}
                          onClick={() => onPick(m.name, st.name)}
                        >
                          {st.name}
                        </button>
                      ) : (
                        <span key={st.name} className={cls}>
                          {st.name}
                        </span>
                      );
                    })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
