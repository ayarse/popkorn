<div align="center">

# Popkorn

**A free, open-source workspace for making and editing Lottie animations with AI.**

https://github.com/user-attachments/assets/7df900b1-42f8-4db8-8aec-5dd987ab1a42

[**Open workspace**](https://usepopkorn.dev) &nbsp;·&nbsp; [Docs](docs/README.md) &nbsp;·&nbsp; [Edit a Lottie with AI](docs/importing.md) &nbsp;·&nbsp; [Exporting to Lottie](docs/exporting-to-lottie.md) &nbsp;·&nbsp; MIT License

</div>

Popkorn is a free, open-source (MIT) browser workspace for creating and editing
vector animations with your own AI agent. Connect Claude Code, Codex,
Antigravity, or any MCP client, describe what you want or import an existing
Lottie file, tweak the result on the canvas and timeline, and export Lottie
JSON, MP4, or GIF.

No account, API key, or hosted prompt box is required. Your agent talks to your
open workspace tab over MCP, and files leave through the Export menu.

## Two workflows

### 1. Generate from a prompt

1. Open [usepopkorn.dev](https://usepopkorn.dev) and copy the one-line MCP
   command from the **Copilot** panel.
2. Describe the animation in your agent (for example: *"Animate a rocket
   launching through clouds"*).
3. Watch it render live on the canvas while your agent checks its own frames,
   then ask for tweaks or switch to [Edit mode](docs/edit-mode.md) to adjust
   positions, colours, easing, and keyframes by hand.
4. Export **Lottie (.json)**, **MP4**, or **GIF** from the Export menu.

### 2. Edit an existing Lottie with AI

Raw Lottie JSON is hard for a model to edit safely: thousands of lines of nested
keyframe arrays with cryptic short keys (`ty`, `ks`, `bm`, `o`, `i`). Popkorn
imports an existing Lottie JSON (or SVG) into a short, readable scene so your AI
can change a palette, timing, or element in a few lines and export it straight
back out.

Example prompt on an imported bouncing-ball Lottie:
*"Warm up the ball to an amber gradient, double the bounce speed, and add more
squash on impact."*

```diff
- fill: #64748b;
+ fill: linear-gradient(135deg, #fde68a, #f97316);
- animation: bounce 1.8s linear infinite;
+ animation: bounce 0.9s linear infinite;
```

All 160 files in the LottieFiles conformance corpus export back to Lottie
without errors. In a visual check of 73 of them, **69 of the 71 non-image files
(97.2%)** round-trip intact in `lottie-web` (`meanDelta <= 5.72 / 765`).

## How it works

Popkorn uses a readable **intermediate language** (a close dialect of CSS) under
the hood:

1. **Your AI writes Popkorn.** Instead of emitting raw Lottie JSON, your agent
   writes short CSS-shaped rules with `@keyframes`, `transform`, `offset-path`,
   and SVG-style geometry.
2. **The workspace plays it and checks frames.** Popkorn's own Canvas2D engine
   renders the scene live (never on the DOM or in a WebView) and exposes
   `render_frames` to your agent so it can inspect key poses and fix visual
   issues.
3. **Popkorn compiles to what you ship.** When you export Lottie, Popkorn
   samples the resolved animation and fits eased Lottie keyframes. In our
   harness tests across 8 AI-generated scenes, all 8 matched ThorVG within 1.5%
   mean pixel delta.

Here is a 12-line Popkorn scene (371 B):

```css
:root { width: 200px; height: 200px; }
@keyframes bounce {
  0%   { transform: translateY(0px); animation-timing-function: cubic-bezier(0.33, 0, 1, 1); }
  50%  { transform: translateY(90px); animation-timing-function: cubic-bezier(0, 0, 0.67, 1); }
  100% { transform: translateY(0px); }
}
#ball {
  type: circle;
  cx: 100px; cy: 55px; r: 28px;
  fill: #6875f8;
  animation: bounce 1.2s linear infinite;
}
```

And the Lottie JSON it compiles to (1.2 KB, shortened):

```json
{
  "v": "5.7.4", "fr": 30, "ip": 0, "op": 36, "w": 200, "h": 200,
  "layers": [{
    "ty": 4, "nm": "scene",
    "shapes": [{
      "ty": "gr", "nm": "ball",
      "it": [
        { "ty": "el", "p": { "a": 0, "k": [100, 55] }, "s": { "a": 0, "k": [56, 56] } },
        { "ty": "fl", "c": { "a": 0, "k": [0.408, 0.459, 0.973, 1] }, "o": { "a": 0, "k": 100 } },
        { "ty": "tr", "p": { "a": 1, "k": [
          { "t": 0,  "s": [0, 0],  "o": { "x": 0.33, "y": 0 }, "i": { "x": 1, "y": 1 } },
          { "t": 18, "s": [0, 90], "o": { "x": 0, "y": 0 },    "i": { "x": 0.67, "y": 1 } },
          { "t": 36, "s": [0, 0] }
        ]}}
      ]
    }]
  }]
}
```

### Why CSS

Popkorn follows one rule: **if CSS already has a way to say something, use it
with the same meaning.** Motion along a curve is `offset-path`. A hold is
`step-end`. A stagger is a negative `animation-delay`. Layering is `z-index`.
Easing is `cubic-bezier()`.

That single choice serves two readers at once. Language models have read a vast
amount of CSS, so they write valid Popkorn from a short guide without
fine-tuning. Humans already speak CSS too, so you can open the source panel to
read a scene, review it in a pull request, or tweak a number by hand. Because
files are `.css`, syntax highlighting in GitHub and editors comes for free.

The CSS is only the source format. Scenes never run on the DOM; Popkorn has its
own parser and renderer (Canvas2D and SVG on the web, Skia on React Native).
Gaps from standard CSS are listed in [Limitations](docs/limitations.md).

## Beyond Lottie

When your target is Lottie (the default in the workspace), Popkorn warns you and
your agent immediately if a scene uses something Lottie cannot carry, such as
`:hover`, `transition`, `@machine` state machines, `input()` cursor bindings, or
arbitrary filters.

When you do want interactivity or state machines without leaving the workspace,
switch the export target to **Popkorn** and embed the scene directly with
`@popkorn/player`:

```html
<script type="module">
  import "@popkorn/player";
</script>

<popkorn-player src="scene.css" width="400" height="400" loop></popkorn-player>
```

In React Native:

```tsx
import { PopkornView } from "@popkorn/react-native";

<PopkornView source={scene} width={300} height={300} loop />;
```

Measured sizes against minified Lottie JSON (December 2026, reproduce with
`bun tools/measure-sizes.ts <dir>`):

- **Converted files (LottieFiles corpus, 160 files):** Popkorn minified is
  **56.2% smaller raw** and **37.7% smaller gzipped** at the median (13 of 160
  are larger raw, 1 gzipped).
- **Real-world Lottie files (`examples/lottie/`, 17 animations):** Popkorn
  minified is **53.8% smaller raw** at the median (0 of 17 larger); gzipped
  sizes are closer (11.3% smaller at the median minified, 14.7% crushed, and 2
  of 17 are larger minified).
- **Web runtime:** `@popkorn/player` (parser, Canvas2D, SVG, and state machines,
  zero dependencies) is **217.1 KB raw / 69.0 KB gzipped**, compared to
  `lottie.min.js` at 305.5 KB raw / 76.4 KB gzipped (`lottie_canvas.min.js`:
  67.9 KB gzipped).

See [Exporting to Lottie](docs/exporting-to-lottie.md), [Player
API](docs/player-api.md), and [Coming from Lottie or
Rive](docs/coming-from-lottie-and-rive.md).

## What it can do

**Drawing.** Circles, rects, ellipses, polygons, stars, and full SVG paths.
Solid, linear and radial gradient fills. Strokes with dashes, caps and joins.
Text and images. CSS `filter`, `box-shadow`, and `mix-blend-mode`.

**Animation.** `@keyframes` with easing per keyframe, several animations stacked
on one node, motion paths, trim paths, and morphing between path shapes.
`calc()` and CSS math functions work in property values. The timeline depends
only on time, so scrubbing and exporting are deterministic.

**Structure.** Nested transforms, reusable `@define` symbols, `repeat:` for
generating fields of copies, clipping, masks and track mattes, visibility
windows, and per-subtree time scaling.

**Interaction (Popkorn player).** `:hover` and `:active` states with
`transition`, properties bound to the pointer with `input(cursor.x)`, and
`@machine` state machines for toggles, sequences, and timeouts
([State machines](docs/state-machines.md)).

## Status

Popkorn is in active early development. The web workspace, MCP server, Lottie
import/export, and Canvas2D/SVG renderers are the most mature parts; Lottie
import is regression-tested against the LottieFiles conformance corpus (145
clean, 8 warn, 7 blocked by rare shape modifiers `pb`/`op`/`zz`/`rd`). The React
Native Skia renderer plays the same scenes and is marked work in progress.

## Documentation

- **Get started:** [Introduction](docs/introduction.md), [Getting
  started](docs/getting-started.md), [Prompting with AI](docs/prompting.md),
  [Editing a Lottie with AI](docs/importing.md)
- **Export and embed:** [Exporting to Lottie](docs/exporting-to-lottie.md),
  [Player API](docs/player-api.md), [Coming from Lottie or
  Rive](docs/coming-from-lottie-and-rive.md)
- **The Popkorn language:** [Format reference](docs/reference.md), [State
  machines](docs/state-machines.md), [CSS art in
  Popkorn](docs/css-art-in-popkorn.md), [Limitations](docs/limitations.md),
  [Architecture](docs/architecture.md)

To run the workspace locally:

```bash
bun install
bun run dev        # http://localhost:5173
```

## Packages

| Package | What it is |
| --- | --- |
| [`@popkorn/parser`](packages/popkorn-parser) | Source to typed AST. Zero dependencies, no build step. |
| [`@popkorn/player`](packages/popkorn-player) | The `<popkorn-player>` web component, Canvas2D and SVG. |
| [`@popkorn/converters`](packages/popkorn-converters) | Lottie and SVG importers, Lottie exporter (CLI and library). |
| [`@popkorn/react-native`](packages/popkorn-react-native) | React Native renderer on Skia. |
| [`@popkorn/expo-demo`](packages/expo-demo) | Expo app demoing the native renderer. |
| [`@popkorn/playground`](packages/playground) | Browser workspace with timeline, Edit mode, import, export, and MCP Copilot. |

## License

MIT
