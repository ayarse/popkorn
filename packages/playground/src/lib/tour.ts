import type { DriveStep } from "driver.js";

const TOUR_SEEN_KEY = "popkorn-tour-seen";

/** Launch the onboarding tour over the current layout. Steps whose target
 *  isn't on screen are dropped — mobile has no timeline, so pointing at one
 *  would leave the popover hanging over nothing. driver.js loads on first use. */
export async function startTour() {
  const [{ driver }] = await Promise.all([
    import("driver.js"),
    import("driver.js/dist/driver.css"),
  ]);
  driver({
    showProgress: true,
    popoverClass: "popkorn-tour",
    nextBtnText: "Next",
    doneBtnText: "Done",
    onDestroyed: () => {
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
              "Your animation, rendered live. Play, scrub, or export to Lottie, MP4, GIF, or the Popkorn player.",
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tour="copilot"]',
          popover: {
            title: "Copilot",
            description:
              "Connect your AI agent to describe a new animation or ask for edits to one you imported.",
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tour="mode"]',
          popover: {
            title: "Prompt and Edit",
            description:
              "Prompt to let your agent make the animation; switch to Edit to select elements on the canvas and fine-tune them by hand.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="import"]',
          popover: {
            title: "Import",
            description:
              "Drop in an existing Lottie JSON or SVG to edit it with AI and export it back out.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="timeline"]',
          popover: {
            title: "Timeline",
            description:
              "An After Effects-style timeline. Expand it to scrub and tweak keyframes.",
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tour="examples"]',
          popover: {
            title: "Examples",
            description: "Browse ready-made scenes to start from or remix.",
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tour="publish"]',
          popover: {
            title: "Publish",
            description: "Share your animation with the community gallery.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="source"]',
          popover: {
            title: "Scene code (optional)",
            description:
              "The readable code behind this animation. Open it any time to inspect or hand-edit.",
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
