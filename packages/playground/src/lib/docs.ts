// Docs section list and metadata. The markdown itself is only bundled on the
// server (`docs-render.ts`); the client receives rendered segments.

export const GITHUB_REPO = "https://github.com/ayarse/popkorn";

export const DOCS = [
  {
    key: "introduction",
    label: "Introduction",
    file: "introduction.md",
    group: "Get started",
    description:
      "Popkorn is a free, open-source workspace for making and editing vector animations with AI, backed by a readable intermediate language that compiles to Lottie, MP4, GIF, or the Popkorn player.",
  },
  {
    key: "getting-started",
    label: "Getting Started",
    file: "getting-started.md",
    group: "Get started",
    description:
      "Connect your AI agent to the Popkorn workspace, describe an animation or import an existing Lottie, refine it on the canvas and timeline, and export.",
  },
  {
    key: "prompting",
    label: "Prompting with AI",
    file: "prompting.md",
    group: "Get started",
    description:
      "The main guide to making and editing vector animations with your own AI agent over MCP: connecting, prompting well, picking an export target, and iterating with rendered frames.",
  },
  {
    key: "importing",
    label: "Editing a Lottie with AI",
    file: "importing.md",
    group: "Get started",
    description:
      "Import an existing Lottie JSON or SVG into readable source, prompt targeted changes with your AI agent, review export warnings, and export back to Lottie.",
  },
  {
    key: "edit-mode",
    label: "Edit Mode",
    file: "edit-mode.md",
    group: "Get started",
    description:
      "Tweak what your agent made by hand: select, move, resize and rotate on the canvas, edit properties and easing in the inspector, and set keyframes on the timeline. Every edit rewrites the scene source.",
  },
  {
    key: "exporting-to-lottie",
    label: "Exporting to Lottie",
    file: "exporting-to-lottie.md",
    group: "Export and embed",
    description:
      "How Popkorn compiles scenes to Lottie JSON, what survives export, what each warning means, and when to embed the Popkorn player instead.",
  },
  {
    key: "player-api",
    label: "Player API",
    file: "player-api.md",
    group: "Export and embed",
    description:
      "Embed a Popkorn scene directly in your app with the zero-dependency <popkorn-player> web component or React Native Skia component when you need interactivity or state machines.",
  },
  {
    key: "coming-from-lottie-and-rive",
    label: "Coming from Lottie or Rive",
    file: "coming-from-lottie-and-rive.md",
    group: "Export and embed",
    description:
      "How Popkorn fits into an existing Lottie pipeline as an AI-editable front end, how concepts map from Lottie and Rive, and how the runtimes and file sizes compare.",
  },
  {
    key: "reference",
    label: "Format Reference",
    file: "reference.md",
    group: "The Popkorn language",
    description:
      "The complete reference for the Popkorn intermediate language: canvas, selectors, shapes, text, transforms, gradients, masks, filters, animations and motion paths.",
  },
  {
    key: "state-machines",
    label: "State Machines",
    file: "state-machines.md",
    group: "The Popkorn language",
    description:
      "Interactions that need memory on the Popkorn player: a switch that stays on, an intro that settles into an idle loop, a long-press. Named states and transitions, declared in the scene.",
  },
  {
    key: "css-art-in-popkorn",
    label: "CSS art",
    file: "css-art-in-popkorn.md",
    group: "The Popkorn language",
    description:
      "Porting single-div CSS art (pseudo-elements, gradient stacks, box-shadow copies, border tricks) to Popkorn, where every shape is a real vector node.",
  },
  {
    key: "limitations",
    label: "Limitations",
    file: "limitations.md",
    group: "The Popkorn language",
    description:
      "Where the Popkorn language differs from browser CSS, what it leaves out on purpose, and where platforms and tooling stand today.",
  },
  {
    key: "architecture",
    label: "Architecture",
    file: "architecture.md",
    group: "The Popkorn language",
    description:
      "How the Popkorn pipeline fits together: parser, scene graph, animation, render loop, converters, and the Canvas2D, SVG and Skia backends.",
  },
] as const;

/** Sidebar sections, in first-appearance order. */
export const DOC_GROUPS = [...new Set(DOCS.map((d) => d.group))].map(
  (group) => ({
    group,
    docs: DOCS.filter((d) => d.group === group),
  }),
);

export function docNeighbors(key: string): { prev?: Doc; next?: Doc } {
  const i = DOCS.findIndex((d) => d.key === key);
  return { prev: DOCS[i - 1], next: DOCS[i + 1] };
}

export type Doc = (typeof DOCS)[number];

export function findDoc(section: string | undefined): Doc {
  return DOCS.find((d) => d.key === section) ?? DOCS[0];
}
