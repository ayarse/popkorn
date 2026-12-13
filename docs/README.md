# Popkorn Documentation

Popkorn is a free, open-source (MIT) workspace for making and editing vector
animations with AI. Connect your own agent over MCP, describe a new animation or
import an existing Lottie file, tweak the result on the canvas and timeline, and
export Lottie JSON, MP4, or GIF.

Under the hood, your agent writes Popkorn: a short, readable intermediate
language modeled on CSS that compiles to Lottie and other export targets, or
runs directly on the Popkorn player.

Start in the [live workspace](https://usepopkorn.dev), or use the guides below.

## Get started

- [Introduction](introduction.md): how the workspace works, the intermediate
  language model, and where everything lives.
- [Getting Started](getting-started.md): connect your agent, prompt, tweak, and
  export in a few minutes.
- [Prompting with AI](prompting.md): the main guide to connecting an MCP agent,
  writing strong prompts, choosing an export target, and iterating.
- [Editing a Lottie with AI](importing.md): import an existing Lottie or SVG,
  prompt targeted changes, check export warnings, and export back to Lottie.
- [Edit Mode](edit-mode.md): tweak what your agent made by hand on the canvas,
  inspector, and timeline; every edit rewrites the scene source.

## Export and embed

- [Exporting to Lottie](exporting-to-lottie.md): the compile step, what
  survives export, what each warning means, and when to embed the Popkorn
  player instead.
- [Player API](player-api.md): embedding a scene directly with the
  `<popkorn-player>` web component or React Native Skia player.
- [Coming from Lottie or Rive](coming-from-lottie-and-rive.md): fitting Popkorn
  into an existing Lottie pipeline, concept mapping, and runtime/size numbers.

## The Popkorn language

- [Format reference](reference.md): every shape, property, and value.
- [State machines](state-machines.md): named states and transitions for
  interactive scenes on the Popkorn player.
- [CSS art in Popkorn](css-art-in-popkorn.md): translating CSS art tricks into
  a vector scene graph.
- [Limitations](limitations.md): where the dialect differs from CSS and what it
  leaves out on purpose.
- [Architecture](architecture.md): how the parser, scene graph, renderers, and
  converters fit together.
