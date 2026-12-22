import type { DriveStep } from "driver.js";
import { track } from "@/lib/analytics";

const TOUR_SEEN_KEY = "popkorn-tour-seen";

/** Launch the onboarding tour over the current layout. Steps whose target
 *  isn't on screen are dropped (Edit-only targets in Prompt mode, the timeline
 *  on mobile), so no popover hangs over nothing. driver.js loads on first use. */
export async function startTour() {
  const [{ driver }] = await Promise.all([
    import("driver.js"),
    import("driver.js/dist/driver.css"),
  ]);
  // Last step reached, so the end event says how far the visitor got.
  let reached = 0;
  track("tour_start");
  driver({
    showProgress: true,
    onHighlighted: (_el, _step, { state }) => {
      reached = (state.activeIndex ?? 0) + 1;
    },
    popoverClass: "popkorn-tour",
    nextBtnText: "Next",
    doneBtnText: "Done",
    onDestroyed: (_el, _step, { config }) => {
      track("tour_end", { step: reached, of: config.steps?.length ?? 0 });
      try {
        localStorage.setItem(TOUR_SEEN_KEY, "1");
      } catch {
        // private mode / storage disabled — tour just won't be remembered.
      }
    },
    steps: (
      [
        {
          element: '[data-tour="player"]',
          popover: {
            title: "Canvas",
            description:
              "Your animation, playing live. Pick a background, or export to Lottie, MP4, GIF or the Popkorn player.",
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tour="mode"]',
          popover: {
            title: "Prompt and Edit",
            description:
              "Two ways to work. Prompt hands the scene to your AI agent. Edit lets you select things on the canvas and change them yourself.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="copilot"]',
          popover: {
            title: "Copilot",
            description:
              "Connect your own AI agent here, with no account or API key. Then describe a new animation, or ask for changes to the one on the canvas.",
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tour="menu"]',
          popover: {
            title: "How it works",
            description:
              "A short guide lives here, along with Copilot, which connects your own AI agent to make and change animations. That part is easiest on a computer.",
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tour="tools"]',
          popover: {
            title: "Edit tools",
            description:
              "Select, pan, draw shapes and paths, or add text. Click selects, double-click goes one level in, and dragging moves, resizes or rotates.",
            side: "bottom",
            align: "center",
          },
        },
        {
          element: '[data-tour="inspector"]',
          popover: {
            title: "Inspector",
            description:
              "Every property of the selected element: size, fill, stroke, effects and animation. The State picker shows and edits hover, pressed and state-machine looks.",
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tour="timeline"]',
          popover: {
            title: "Timeline",
            description:
              "Open it to scrub, drag keyframes and add new ones. The length field at the right of the time sets how long the scene runs.",
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tour="autokey"]',
          popover: {
            title: "Auto-key",
            description:
              "While this is on, changing an element on the canvas or in the Inspector records a keyframe at the playhead, so you animate by posing.",
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tour="import"]',
          popover: {
            title: "Import",
            description:
              "Bring in a Lottie JSON or SVG file, then edit it with your agent or by hand and export it again.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="examples"]',
          popover: {
            title: "Examples",
            description: "Ready-made scenes to open, take apart and remix.",
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tour="publish"]',
          popover: {
            title: "Publish",
            description: "Share your animation in the community gallery.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="source"]',
          popover: {
            title: "Scene code",
            description:
              "The readable code behind the animation. Every edit you or your agent make is written here, and you can edit it directly too.",
            side: "right",
            align: "start",
          },
        },
      ] satisfies DriveStep[]
    ).filter((s) => document.querySelector(s.element)?.getClientRects().length),
  }).drive();
}

/** First-run only: launch once, then never again (gated by a localStorage flag). */
export function maybeStartTour() {
  try {
    if (localStorage.getItem(TOUR_SEEN_KEY)) return;
  } catch {
    return; // storage blocked — don't nag on every load.
  }
  void startTour();
}
