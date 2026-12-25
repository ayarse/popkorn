# Editing a Lottie with AI

Changing an existing Lottie file usually means finding the original After
Effects project, editing it, and re-exporting. Handing raw Lottie JSON to an
AI model rarely works either: thousands of lines of unnamed keyframe arrays
make even a palette or timing tweak fragile.

Popkorn turns an imported Lottie JSON (or SVG) into a short, readable
intermediate file so your AI agent can make targeted edits in a few lines,
check its work visually on the canvas, and export the animation straight back
to Lottie.

## Walkthrough: import, prompt, check warnings, export

### 1. Import the file

Open [usepopkorn.dev](https://usepopkorn.dev) and click **Import Lottie/SVG**
in the header (or drop a `.json` file directly onto
[/ai-lottie-editor](/ai-lottie-editor)). Nothing is uploaded to a server; the
conversion runs in your browser.

Popkorn converts the Lottie into a readable scene, plays it on the canvas, and
shows an import summary chip in the header with any import warnings and the
before/after file size. The **Copilot** panel automatically switches its
suggested prompts to editing tasks.

### 2. Prompt the changes

Connect your AI agent from the Copilot panel (see [Prompting with
AI](prompting.md)) and ask for the edits you want:

- *"Recolor the palette to match our brand: `#6875f8` primary, `#0f172a` dark accent."*
- *"Make the loop 1.5x faster and give the landing a snappier overshoot."*
- *"Remove the background circle and keep the foreground icon centered."*
- *"Swap the checkmark for a star while keeping the pop-in animation."*

Your agent inspects the outline (which includes the scene's full color palette),
makes surgical `apply_edit` changes, and calls `render_frames` to verify the
updated poses. You can also scrub the **Timeline**, open **Scene code** on
the left rail, or switch to [Edit mode](edit-mode.md) to tweak values by hand.

### 3. Check the export warnings

The workspace defaults to the **Lottie** export target after an import. While
you and your agent work, Popkorn continuously checks the scene against the
Lottie exporter. If an edit introduces something Lottie cannot carry (such as
`:hover`, `transition`, text, or an unsupported filter), your agent's edit
response says so, and exporting to Lottie lists what won't carry over before you
download.

Fix those warnings if you plan to ship Lottie, or switch to the Popkorn player
if you intentionally added interactivity. See [Exporting to
Lottie](exporting-to-lottie.md) for what each warning means.

### 4. Export back to Lottie

Open **Export** in the player toolbar and choose **Lottie (.json)** to download
the updated file. All 160 files in the LottieFiles conformance corpus export
back to Lottie without errors. In a visual check of 73 of them, **69 of the 71
non-image files (97.2%)** round-trip intact in `lottie-web`.

## From the command line

For batch work or a build step, the importer ships as `popkorn-convert` in
`@popkorn/converters`:

```sh
popkorn-convert animation.json -o animation.css   # Lottie -> Popkorn
popkorn-convert logo.svg -o logo.css              # SVG -> Popkorn
popkorn-convert --validate animation.json         # report only: list what won't convert, write no CSS
popkorn-convert --batch ./animations              # report only: check every file in a folder, write no CSS
popkorn-convert --symbols animation.json          # Lottie: write large repeated parts once
```

`--symbols` turns repeated groups, such as a precomp used several times, into
[`@define` symbols](reference.md#symbols). The file gets smaller and plays the
same, but editing a symbol changes every copy.

It picks the converter by file extension, so the same command handles both
Lottie JSON and SVG.

## What comes across on import

**From Lottie:** vector shapes, fills and gradients (including gradient opacity
and even-odd fills), strokes and dashes (including animated stroke width and
animated polystar points and roundness), transforms (including baked anchor
points, layer parenting, skew, and auto-orient along a motion path), and
keyframe animation with easing and hold keyframes. Trim paths and precomp time
remapping come across, and the composition's length becomes
`:root { duration }`, so the converted scene loops and exports at the same
length. A composition whose in-point is not 0 keeps its delays, visibility
windows, and time-remap stops on one clock.

Masks and track mattes convert too. A layer whose masks are all additive keeps
the plain union as a `clip-path`; subtract, intersect, inverted, and partly
transparent masks become `mask` with `mask-composite` over hidden source
shapes. Layer blend modes map to `mix-blend-mode` (Add becomes `plus-lighter`).
Hidden layers paint nothing but still parent and matte.

Repeaters become [`repeat:`](reference.md#repeat--sibling-math) nodes, so the
copy count stays one number you can edit.

Static text layers come across (font, weight, italic, size, fill, stroke,
justification, and all-caps), though text exports back to Lottie as
shapes rather than text layers. Real-world files, including minified Bodymovin output, are
normalized on the way in (inferred animation flags, legacy keyframe forms,
split position, 0-255 color arrays). Converter changes are regression-tested
against the LottieFiles conformance corpus (144 clean, 9 warn, 7 blocked).

**From SVG:** all standard shapes and paths, fills, gradients, and strokes,
plus animation. CSS `@keyframes` from `<style>` blocks and basic SMIL
(`<animate>` / `<animateTransform>`) map into Popkorn keyframes and
`animation-*` properties. Simple filters map to `filter: blur()` and
`filter: drop-shadow()`. Optimizer output (svgo, Illustrator compact paths, CSS
units, `!important`) parses cleanly.

## What does not import, and what happens then

Some features have no equivalent in Popkorn and are skipped. The converter
emits a **warning naming what it dropped**, and everything that does map still
produces a working scene.

- **Lottie:** JavaScript expressions, a repeater whose copy count is animated,
  and the shape modifiers round corners, offset path, zig-zag, and pucker/bloat: the converter ignores the
  modifier and marks the file as blocked (merge-path union works; its subtract,
  intersect, and exclude modes are blocked too). Layer styles and the Hard Mix
  blend mode warn and are dropped, and a one-axis Gaussian blur warns and blurs
  both axes. Mask expansion is ignored with a warning, and community mask modes
  (lighter, darker, difference) are approximated as add, intersect, and
  exclude. Text animators, text on a path, small caps, and justified alignment
  are dropped with a warning. Text boxes wrap only when the file embeds glyph
  widths, and text always needs its font installed: embedded glyph outlines are
  not drawn. Trims on filled shapes trim the stroke only. Audio and unknown
  layer types warn and are skipped.
- **SVG:** `<marker>`, `<foreignObject>`, `<textPath>`, tiling or multi-child
  `<pattern>` fills (a single stretched image pattern converts as a clipped
  image), richer filter graphs than a single blur or drop shadow, `<use>`,
  `<g>`, or `<text>` inside a `<clipPath>`, the position and `viewBox` of a
  nested `<svg>`, `<use>` copies past 5,000 elements in total, and
  unmappable animation channels (gradient keyframes, `<set>`,
  `<animateMotion>`).

Run `--validate` first to see warnings before converting: it writes no CSS and
exits nonzero when validation fails.

## See also

- [Exporting to Lottie](exporting-to-lottie.md): how the compile step works and
  what survives export.
- [Prompting with AI](prompting.md): connecting your agent and iterating on
  imported scenes.
- [Format reference](reference.md): every property the imported CSS can use.
