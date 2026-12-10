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
          element: '[data-tour="source"]',
          popover: {
            title: "Scene source",
            description:
              "Hand-editable CSS scene source. Every edit renders live.",
            side: "right",
            align: "start",
          },
        },
        {
          element: '[data-tour="player"]',
          popover: {
            title: "Player",
            description: "Your scene, rendered in real time on the canvas.",
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tour="examples"]',
          popover: {
            title: "Examples",
            description: "Browse ready-made scenes to start from.",
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tour="import"]',
          popover: {
            title: "Import",
            description:
              "Drop in a Lottie JSON or SVG and it converts to editable source.",
            side: "bottom",
            align: "end",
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
          element: '[data-tour="copilot"]',
          popover: {
            title: "Copilot",
            description:
              "Connect your own AI agent and have it write or edit the scene.",
            side: "bottom",
            align: "end",
          },
        },
        {
          element: '[data-tour="timeline"]',
          popover: {
            title: "Timeline",
            description:
              "An After Effects-style timeline. Expand it to scrub keyframes.",
            side: "top",
            align: "start",
          },
        },
      ] satisfies DriveStep[]
    ).filter((s) => document.querySelector(s.element)),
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
