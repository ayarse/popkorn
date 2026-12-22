import type { Faq } from "@/routes/-landing";

const FREE = {
  q: "Is Popkorn free?",
  a: "Yes. Popkorn is free and open source under the MIT license. You don't need an account or an API key to make, edit or export animations; signing in is only needed to publish a scene to the community gallery.",
};

const AGENTS = {
  q: "Which AI agents work with Popkorn?",
  a: "Claude Code, Codex, Antigravity, or any MCP client that speaks streamable HTTP. You connect it from the Copilot panel in the workspace with one command, and it runs on your own agent subscription.",
};

const EXPORTS = {
  q: "What can I export?",
  a: "Lottie JSON, MP4 and GIF, up to 60 seconds. Scenes that use hover states, cursor input or state machines can also be embedded directly with the Popkorn player on the web or in React Native.",
};

const WHY_CSS = {
  q: "Why doesn't the AI write Lottie JSON directly?",
  a: "Lottie JSON is thousands of lines of unnamed, nested keyframe arrays, and models lose track of it. Popkorn gives your agent a short source file in a close dialect of CSS, which models already write well, and compiles it to Lottie for you.",
};

const UPLOAD = {
  q: "Is my file uploaded anywhere?",
  a: "No. Imported Lottie and SVG files are converted in your browser and stay in your workspace tab. Nothing leaves it until you export or choose to publish.",
};

export const HOME_FAQ: Faq = [FREE, AGENTS, EXPORTS, WHY_CSS, UPLOAD];

export const GENERATOR_FAQ: Faq = [
  {
    q: "How does text to Lottie work in Popkorn?",
    a: "You describe the animation to your own AI agent. It writes a short Popkorn scene, the workspace plays it live and hands rendered frames back so the agent can check its work, and you export the result as Lottie JSON.",
  },
  WHY_CSS,
  AGENTS,
  FREE,
  EXPORTS,
];

export const EDITOR_FAQ: Faq = [
  UPLOAD,
  {
    q: "Will the exported Lottie match my original?",
    a: "In a visual check of the LottieFiles conformance corpus, 69 of 73 files round-trip from Lottie to Popkorn and back to Lottie visually identical or within subpixel anti-aliasing. Exporting to Lottie lists anything that won't carry over before you download.",
  },
  {
    q: "What kind of changes can I ask for?",
    a: "Recolor the palette, change the speed or easing, remove or rename layers, swap an element, or retime a sequence. You can also make the same changes by hand on the canvas, inspector and timeline.",
  },
  FREE,
];

export const MCP_FAQ: Faq = [
  {
    q: "Do I need an API key or an account?",
    a: "No. The workspace mints a private MCP URL tied to your browser tab. Paste the one-line connect command into your agent and it can read and edit the scene you have open.",
  },
  AGENTS,
  {
    q: "Can my agent see the animation it makes?",
    a: "Yes. The render_frames tool returns a contact sheet of rendered frames, so the agent can spot layout and timing problems and fix them before you export.",
  },
  EXPORTS,
];

export const SVG_FAQ: Faq = [
  {
    q: "Which SVG animations are converted?",
    a: "CSS @keyframes and SMIL <animate> animations come along with the shapes, gradients, masks, clip paths and filters. A static SVG converts too, and your AI agent can animate it for you.",
  },
  UPLOAD,
  {
    q: "Where does the exported Lottie play?",
    a: "The JSON plays in lottie-web, lottie-ios, lottie-android and other Lottie players.",
  },
  FREE,
];

export const MP4_FAQ: Faq = [
  {
    q: "How long can the MP4 or GIF be?",
    a: "Up to 60 seconds per export. Pick the output scale in the export dialog; encoding runs in your browser.",
  },
  UPLOAD,
  {
    q: "Can I change the animation before exporting?",
    a: "Yes. Recolor or retime it on the canvas and timeline, or ask your AI agent to make the change, then export the video or export back to Lottie JSON.",
  },
  FREE,
];
