# Introduction

Popkorn is a free, open-source (MIT) workspace for making and editing vector
animations with AI. You connect your own agent (Claude Code, Codex, Antigravity,
or any MCP client), describe what you want or drop in an existing Lottie file,
inspect and refine the result on the canvas and timeline, and export Lottie
JSON, MP4, or GIF.

You do not need an account, an API key, or a hosted prompt box. Everything runs
in the browser workspace, and your own agent drives it over MCP.

## Two workflows

1. **Generate an animation.** Describe what you want to your agent. It writes
   the animation into the live workspace, renders frames to check its own work,
   and iterates with you until you export Lottie, MP4, or GIF.
2. **Edit an existing Lottie.** Drop a `.json` Lottie file (or `.svg`) into the
   workspace. Popkorn converts the opaque JSON into readable source so your
   agent can recolor a palette, adjust timing, or swap a shape in a few lines,
   then export it straight back to Lottie.

## Why there is an intermediate language

Language models struggle to write or edit Lottie JSON directly. A typical Lottie
file is hundreds or thousands of lines of nested keyframe arrays with cryptic
one-letter keys (`ty`, `ks`, `bm`, `o`, `i`), inverted paint order, and separate
anchor/position math. One small mistake breaks the file or puts a shape in the
wrong place.

Popkorn solves that by putting a readable **intermediate language** between your
AI and the Lottie file. The language is a close dialect of CSS (`@keyframes`,
`transform`, `offset-path`, `z-index`, SVG-style shape properties). Models have
seen vast amounts of CSS, so they write and edit Popkorn reliably from a short
guide without fine-tuning.

When you export, Popkorn compiles that scene into standard Lottie JSON (or
renders it to MP4 or GIF). You never have to touch the code unless you want to:
the source editor starts collapsed to a rail on the left, one click away if you
want to inspect or tweak a value by hand, and [Edit mode](edit-mode.md) lets
you make the same tweaks on the canvas instead.

## How scenes run

Even though Popkorn looks like CSS, it does **not** render on the DOM or in a
WebView. Popkorn has its own zero-dependency parser and renderer: Canvas2D and
SVG on the web, and Skia on React Native.

Every scene runs on one deterministic clock. Seeking to 1.5 seconds always
produces the exact same frame, which is why scrubbing on the timeline, letting
your agent inspect rendered frames, and compiling to Lottie, MP4, or GIF all
match.

## When to stay with Lottie vs embed the Popkorn player

By default, the workspace targets **Lottie**. As you or your agent edit, Popkorn
checks the scene against the Lottie exporter and surfaces live warnings if
anything will not carry over (such as `:hover` states, `transition`, `@machine`
state machines, cursor `input()` bindings, or text).

If you want to keep shipping to `lottie-web`, `lottie-ios`, or `lottie-android`
without changing your app runtime, resolve those warnings and export Lottie. If
you want pointer reactivity, interactive states, or state machines, switch the
target to **Popkorn** and embed `<popkorn-player>` directly. See
[Exporting to Lottie](exporting-to-lottie.md).

## Where the language docs live

If you want to study or hand-write Popkorn scenes directly, the full language
specification sits in **The Popkorn language** group:

- [Format reference](reference.md): every shape, property, and animation rule.
- [State machines](state-machines.md): interactive `@machine` blocks for the
  Popkorn player.
- [CSS art in Popkorn](css-art-in-popkorn.md): translating CSS art techniques
  into a vector scene graph.
- [Limitations](limitations.md): where the dialect diverges from browser CSS.
- [Architecture](architecture.md): parser, scene graph, render loop, and
  backends.

## Next

- [Getting Started](getting-started.md): connect your agent and export your
  first animation.
- [Prompting with AI](prompting.md): how to get great results from your agent.
- [Editing a Lottie with AI](importing.md): round-tripping an existing Lottie.
