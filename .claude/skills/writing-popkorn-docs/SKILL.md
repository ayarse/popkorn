---
name: writing-popkorn-docs
description: >
  Use when writing or rewriting any public-facing Popkorn documentation — README,
  docs/*.md, package READMEs, or landing/marketing copy. Sets the voice, tone,
  and positioning for prose meant for humans discovering the project, NOT for
  CLAUDE.md dev-notes. Trigger whenever the task is "improve/rewrite the docs",
  "make this read for public consumption", "write the intro", or any doc that a
  newcomer or potential user will read. Also use to sanity-check existing doc
  prose against the house voice before committing.
---

# Writing Popkorn docs

Public docs are written for **humans discovering the project**, not as a log of
what we built. The failure mode we are fixing: docs that read like a changelog,
LLM dev-notes, or a compiler spec before the reader knows what the tool does for
them. Order everything **outcome -> workflow -> mechanics**. Nothing in the
existing docs is gospel; rewrite freely.

`CLAUDE.md` and other internal notes are exempt. This voice is only for prose a
newcomer or user reads.

## What Popkorn is (positioning: get this right first, everything flows from it)

- Popkorn is a **free, open-source (MIT) workspace for making vector animations
  with AI**. You connect your own agent (Claude Code, Codex, Antigravity, or any
  MCP client), describe what you want, tweak the result on the canvas and
  timeline, and export Lottie JSON, MP4, or GIF.
- **Two equal workflows:**
  1. **Generate:** connect your agent, describe an animation, refine it live on
     the canvas, and export.
  2. **Edit an existing Lottie:** import an existing Lottie JSON (or SVG), let
     Popkorn convert it into short, readable source your AI can change a few
     lines of, check the export warnings, and export it back out.
- **The Popkorn language is the means, not the pitch.** Models cannot reliably
  write or edit raw Lottie JSON; they write CSS-shaped Popkorn cleanly because
  they already know CSS.
  - **Vocabulary:** use **"intermediate language"** and **"compiles"** in docs;
    use plain wording on the landing page ("your AI writes a short readable
    file, Popkorn turns it into a Lottie"). Never use "motion harness".
  - Say early when discussing the language that it **does not render on the DOM**
    or in a WebView: Popkorn has its own parser and Canvas2D/SVG/Skia renderers.
  - It is a **close CSS dialect, not CSS.** Frame it as "close dialect of CSS",
    never "it is CSS".
- **Native Popkorn player is a gentle nudge only.** Mention state machines,
  interactivity (`:hover`, `input()`), and shipping one zero-dependency player
  on web and mobile at the export moment, in one low section of the landing
  page ("Beyond Lottie"), and in the Export & Embed / Language docs groups.
  Never in the headline.
- **Free and open source (MIT)** is a headline point. Users bring their own
  agent over MCP; there is no account, API key, or hosted prompt box required.
- Say **"workspace"** in copy, keep **"Copilot"** for the agent panel, and never
  rename package names (`@popkorn/*`), routes, or doc slugs.

## Tone

- **Plain and technical.** Show real scenes, prompts, and measured numbers; cut
  adjectives. No emoji, no "just works", no "genuinely", no "surprisingly
  capable", no "X wasn't a shortcut, it's the whole idea" reversals, no "buys
  something rare". Make each point once per page.
- **Confident about what works today, honest about maturity.** Frame maturity
  positively and concretely (what works today, what is still growing). Never
  write "not production-ready" or defensive "it's not X" caveats.
- **No self-deprecation.** Confident about the workflow, clear about its scope.

## Measured proof numbers (measured 2026-12-11, never round up or exaggerate)

Always cite real measured numbers rather than hand-waving:

- **LottieFiles conformance corpus (73 convertible of 80 `.json` files, 7 blocked by rare shape modifiers `pb`/`op`/`zz`/`rd`):**
  - **File size (raw):** Popkorn is **-68.4% median minified** (-55.0% pretty, -78.3% crushed), 0 of 73 larger than minified Lottie JSON.
  - **File size (gzip-9):** Popkorn is **-53.1% median minified** (-34.8% pretty, -60.4% crushed), 0 of 73 larger.
  - **Round trip (Lottie -> Popkorn -> Lottie):** 73/73 export with zero errors; **69/73 (94.5%, or 69/71 = 97.2% excluding 2 warned image layers)** render back visually identical or within subpixel anti-aliasing (`meanDelta <= 5.72 / 765`) in `lottie-web`.
- **Real-world Lottie files (`examples/lottie/`, 16 animations, 3.07 MB total):**
  - **Raw:** **-41.5% median minified** (-57.2% crushed), 0 of 16 larger.
  - **Gzip-9:** **-3.6% median minified** (7 of 16 slightly larger, up to +18.3%), **-14.1% median crushed** (2 of 16 slightly larger, max +2.1%). Never claim Popkorn is dramatically smaller gzipped on complex real-world Lotties.
- **Player bundle (`@popkorn/player` vs `lottie-web` 5.12.2):**
  - `@popkorn/player` full ESM (parser + Canvas2D + SVG + state machines, zero deps): **217.1 KB raw / 69.0 KB gzipped**.
  - `lottie.min.js` (full): 305.5 KB raw / 76.4 KB gzipped; `lottie_canvas.min.js`: 265.9 KB raw / 67.9 KB gzipped; `lottie_light.min.js`: 168.2 KB raw / 46.6 KB gzipped.
- **Export fidelity (8 zero-warning AI-generated scenes in `tools/harness/`):**
  - **8/8** match ThorVG within `< 1.5%` mean pixel delta (`1.83` to `10.84` out of `765`); **7/8** match `lottie-web` canvas within `< 2.7%` mean pixel delta.

## Capabilities and samples

Write capabilities as **grouped prose**, never a changelog. **Show, don't
assert:** include complete, verified-real scenes or real before/after prompts
inline. Verify every line of Popkorn syntax against `examples/popkorn/*.css` or
the parser before pasting.

## Mechanics

- **No em-dashes.** Use colons, commas, or periods instead. This is a hard rule
  enforced across every public doc and landing page: sweep for `—` before
  finishing and get the count to zero.
- Prose over lists where a paragraph reads better; reserve bullets for genuinely
  parallel items.
- Reference tables (packages, scripts, license) go at the end.

## Reference README spine

1. Opening: what Popkorn does (free, open-source MIT workspace for making and
   editing vector animations with AI, export to Lottie, MP4, GIF) + link to
   `usepopkorn.dev`, docs, GitHub.
2. Two workflows: **Generate** (connect agent, prompt, tweak, export) and
   **Edit an existing Lottie** (import, prompt changes, export).
3. How it works: your AI writes Popkorn (a short, readable CSS dialect), the
   workspace plays it and lets the AI inspect frames, and Popkorn compiles to
   Lottie JSON, MP4, or GIF. Show a short Popkorn scene next to the Lottie JSON
   it compiles to, plus the "Why CSS" thesis (CSS idiom rule + dual readership).
4. Beyond Lottie: optional native `<popkorn-player>` (web) and `<PopkornView>`
   (React Native/Skia) for `:hover`, `input()`, and `@machine` state machines,
   with the honest measured file/bundle numbers.
5. What it can do (grouped prose), Status, Documentation links, Packages, License.

## Self-check before finishing

- [ ] Zero em-dashes (`grep -c '—' <file>` returns 0).
- [ ] First-time reader knows what the product does and that it is free and open
      source before encountering the word "format" or "intermediate language".
- [ ] Both workflows (Generate and Edit an existing Lottie) get equal billing.
- [ ] Native player / interactivity is a gentle nudge, never in the headline.
- [ ] "Close dialect of CSS", never "it is CSS". Never uses "motion harness".
- [ ] Any sample syntax is verified-real and any quoted size/fidelity numbers
      match the measured Phase 3 figures.
- [ ] No "not production-ready" or negative maturity framing.
