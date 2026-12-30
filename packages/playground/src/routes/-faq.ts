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
  a: "Lottie JSON, MP4 and GIF, at any length. Scenes that use hover states, cursor input or state machines can also be embedded directly with the Popkorn player on the web or in React Native.",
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

const CHANGE_FIRST = {
  q: "Can I change the animation before exporting?",
  a: "Yes. Recolor or retime it on the canvas and timeline, or ask your AI agent to make the change, then export it. You can also export the edited animation back to Lottie JSON.",
};

export const MP4_FAQ: Faq = [
  {
    q: "How long can the MP4 be?",
    a: "There is no length limit. Every export runs at 30 frames per second. The video is built in your browser's memory, so a very long one at 3x size needs a computer with memory to spare.",
  },
  {
    q: "Does the MP4 keep a transparent background?",
    a: "No. H.264 video has no transparency, so a transparent Lottie is placed on white. Set a background color in the workspace first, or export a GIF, which keeps the transparency.",
  },
  UPLOAD,
  CHANGE_FIRST,
  FREE,
];

export const GIF_FAQ: Faq = [
  {
    q: "Does the GIF keep a transparent background?",
    a: "Yes. A Lottie without a background exports as a transparent GIF. GIF pixels are either fully visible or fully clear, so soft shadows and glows get a hard edge. Set a background color first if your animation has them.",
  },
  {
    q: "How long can the GIF be?",
    a: "There is no length limit. GIFs up to 24 seconds run at 50 frames per second. Longer ones use fewer frames per second to keep the file from growing out of hand, so choose MP4 for anything long.",
  },
  {
    q: "How do I make the GIF smaller?",
    a: "Export at 1x instead of 2x or 3x, shorten the animation, or use fewer colors and gradients. If the place you are posting to accepts video, an MP4 of the same animation is usually much smaller.",
  },
  UPLOAD,
  CHANGE_FIRST,
  FREE,
];

export const VIEWER_FAQ: Faq = [
  UPLOAD,
  {
    q: "Can I open .lottie files?",
    a: "Not directly. A .lottie file is a zip archive with the JSON inside. Rename it to .zip, extract it, and open the .json file from its animations folder.",
  },
  {
    q: "Will every Lottie file play?",
    a: "Nearly all of them. 153 of the 160 files in the LottieFiles conformance set import. The other 7 use rare shape modifiers, such as zig zag and pucker and bloat, that Popkorn doesn't draw. The import summary tells you when a file uses something it can't show.",
  },
  {
    q: "Can I edit the file too?",
    a: "Yes. Change colors, timing and shapes by hand or by prompting your own AI agent, then export the result as Lottie JSON, MP4 or GIF.",
  },
  FREE,
];

export const CLAUDE_FAQ: Faq = [
  {
    q: "Do I need Claude Code, or does the Claude app work?",
    a: "Both work. Claude Code connects with one terminal command. In the Claude desktop app or on claude.ai, you add your Popkorn link as a custom connector.",
  },
  {
    q: "Do I need an Anthropic API key?",
    a: "No. Popkorn uses the Claude plan you already have. There is no Popkorn account to create either.",
  },
  {
    q: "Can Claude see the animation it makes?",
    a: "Yes. Claude calls a tool that returns a sheet of rendered frames, so it can spot layout and timing problems and fix them before you export.",
  },
  WHY_CSS,
  FREE,
];
