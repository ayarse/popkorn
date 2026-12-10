# Claude Code Notes

## Vision

Popkorn is a portable **format** for motion graphics and a small **runtime**
that plays it: a hand-authored CSS-subset format, played by a zero-dependency
Canvas2D engine (with SVG and React Native/Skia backends). Its capability target
is parity with Lottie players in *rendering and animation*, not After Effects
tooling. The differentiator is that the format is hand-authorable, diffable, and
LLM-friendly, where Lottie JSON is machine-generated and opaque. Every feature
decision flows from that:

- **CSS idiom first.** When adding a capability, use the existing CSS
  property/semantics if one exists: motion paths are `offset-path`/
  `offset-distance`/`offset-rotate`, holds are `step-end`, staggering is
  negative `animation-delay`, layering is `z-index`. Never invent syntax CSS
  already has.
- **Zero runtime dependencies.** Hand-rolled parser, no build step, Canvas2D.
  A tree-sitter version existed and was deleted as overkill; don't reintroduce
  heavyweight machinery.
- **Declarative reactivity over scripting.** `var()`/`input(cursor.x)`
  bindings instead of JS expressions. If a use case demands more, extend the
  binding vocabulary (e.g. a `wiggle()` primitive), don't add a script engine.

## Architecture (and its load-bearing invariants)

Pipeline: `@popkorn/parser` `parse(source)` → typed-CSS AST (flat, knows no
shape semantics) → `@popkorn/player` `buildSceneGraph` → scene tree →
`RenderLoop` → `Renderer` interface → `Canvas2DRenderer`. The playground is a
TanStack Start app on Cloudflare Workers (usepopkorn.dev) wrapping the
`<popkorn-player>` web component.

Packages: `popkorn-parser` (`parser.ts`, `ast.ts`, AST-contract tests in
`parser.test.ts`), `popkorn-player` (`scene/`, `animation/`, `runtime/`,
`renderer/`, `component.ts`), `popkorn-converters` (Lottie/SVG/Figma import,
Lottie export, CLI), `popkorn-react-native` (Skia backend) + `expo-demo`,
`popkorn-figma-plugin`, `playground`, `config` (shared tsconfig).

A DSL feature is a pipeline change: a new AST node kind ripples through the
AST types, parser, scene builder and renderer together, so name every layer it
lands in before editing. The render loop is a hot path — no per-frame
allocation.

Invariants that keep the system correct — violating any of these is how bugs
have actually happened here:

1. **`scene/transform.ts` is the single source of truth for transform math.**
   Render walk and hit-testing both consume `computeLocalMatrix`/
   `computeWorldMatrix` (motion-path placement and transform-origin included).
   Never reimplement transform composition elsewhere; there were once three
   divergent copies and the hit-boxes were wrong.
2. **Per-frame value resolution order is fixed:** reset to `node.base`
   snapshot → `var()`/`input()` bindings → `:state()` machine styles →
   animation sampling (global timeline) → `:hover`/`:active` overrides last
   (`RenderLoop.resolveNode`). Nothing may write animated state outside this
   walk; base snapshots are immutable and deep-copied (gradients, shape data).
3. **`animation/registry.ts` is the only path to animatability.** A property
   animates iff it has a registry entry (number/color/gradient/path kinds).
   Geometry entries must set the relevant dirty flags (outline length, text
   bounds) — the caches (`cachedOutlineLength`, `cachedTextBounds`,
   polystar commands) trust them.
4. **Timeline is a pure function of time.** One global clock, `seek(t)` twice
   gives identical frames; per-subtree `time-offset`/`time-scale` transform
   inherited time during the walk. Never store per-animation wall-clock state.
5. **Paint order = document order among siblings, modified only by
   `z-index`** (stable sibling sort); hit-testing uses the same order
   reversed. Visibility windows (`visible-from`/`visible-until`) gate both.
6–7. **Renderer invariants** (device-space clear and filter/mask composite
   regions; no hand-copied paint semantics across the Canvas2D/SVG/Skia
   backends, enforced by `renderer/conformance.ts`) are spelled out in
   `packages/popkorn-player/CLAUDE.md`. Read it before touching any renderer
   or backend, the Skia one in `popkorn-react-native` included.

## Converters

`packages/popkorn-converters` (Lottie/SVG/Figma import, Lottie export, CLI);
mapping facts and per-format gates are in its own `CLAUDE.md`.

**Regression gate:** the LottieFiles conformance corpus (clone of
`LottieFiles/test-files`, 160 .json files upstream as of 2026-07-17). Run
`--batch <corpus>/data` before and after converter/player changes — the
clean/warn/blocked counts are the scoreboard (baseline: 145/8/7/0 as of
2026-11-22; only rare shape modifiers pb/op/zz/rd remain blocked,
deliberately — shipping players skip them too). Real-file smoke
checks live in the sticker/demo files under `examples/lottie/`.

## Deliberate skips (don't "helpfully" add these)

JS expressions, text animators, merge-path subtract/intersect (union is
supported), offset/zig-zag/pucker/round-corner modifiers, 3D/camera, effects
beyond what Canvas2D gives nearly free. These match what shipping Lottie
players actually support; revisit only with real files that need them.

## Workflow

- **bun**, not npm/pnpm: `bun install`, `bun run test`, `bun run build`,
  `bun run dev`, `bun --filter <pkg> <cmd>`. A stray `pnpm-lock.yaml` is
  always an accident. Root `build` builds only the playground (packages:
  `build:packages`); `bun run lint` is biome, `bun run typecheck` is tsc.
  The pre-commit hook biome-formats staged files and blocks on errors.
- Tests are bun-native and DOM-free by design (headless fallbacks are marked
  `NOTE:`); a few Path2D-dependent tests skip under bun — that's expected.
  Non-trivial parser/transform/interpolation logic leaves one runnable check;
  extend the existing suite (e.g. the parser's AST-contract tests) rather than
  adding a harness.
- Comments: one short line, saying what the code is or a constraint it can't
  show. No blocks, no provenance narration ("converted from", "now", "then
  reworked"). This covers example scenes and `NOTE:` markers too.
- Deliberate-simplification / known-ceiling comments use the `NOTE:` prefix
  (e.g. `// NOTE: adaptive subdivision would be tighter here`) — name the
  ceiling and the upgrade path. Never use a tool/plugin brand as the prefix
  (no `ponytail:`, etc.); the marker must read as project intent.
- Verification bar for any player/converter change: `bun run test` green,
  `bun run build` green, corpus batch unchanged-or-better, and a browser
  eyeball of an affected demo scene (screenshots lie less than tests here —
  several real bugs were only visible on canvas). For frame-accurate visual
  truth, use the comparison harness at `tools/harness/` (see its README) —
  **thorvg is the parity target; lottie-web canvas is the floor** and the
  sanity cross-check (thorvg fails some things too: when JSON intent and
  lottie-web agree against thorvg, don't chase thorvg).
- Demo gallery scenes live in `examples/popkorn/*.css` (the source of truth,
  also test-globbed by the parser). The demo loads them dynamically via
  `import.meta.glob` in `packages/playground/src/examples.ts` — filename
  `NN-kebab-name.css` sets order + label; drop a file in to add a scene.
  Use the `creating-popkorn-animations` skill when authoring scenes.
  The expo demo can't glob or import raw `.css` (Metro drops `.css` module
  bodies on native), so it inlines the gallery into
  `packages/expo-demo/examples.gen.ts` — never hand-edit that file; run
  `bun --filter @popkorn/expo-demo gen` after touching `examples/popkorn/`.
- Commits: straight to main, short conventional messages, no attribution
  trailers. Parallel agents get disjoint file fences, each runs the corpus
  gate, and only the coordinator commits: the pre-commit hook re-stages whole
  working-tree files, so one agent's commit would swallow another's hunks.

## Releasing

Use the `releasing-popkorn` skill — npm publishing is changesets-driven and
`scripts/publish.ts` has non-obvious constraints.
