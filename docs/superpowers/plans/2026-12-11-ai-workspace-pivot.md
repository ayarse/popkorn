# Pivot plan: Popkorn as a workspace for AI-generated animation

Date: 2026-12-11. Status: proposed, nothing implemented.

## Positioning

Popkorn is a free, open-source workspace for making vector animations with AI.
You connect your own agent, describe what you want, tweak the result on the
canvas and timeline, and export Lottie, MP4 or GIF.

The Popkorn language becomes the means, not the pitch. It is the readable
intermediate language the AI writes and the exporter compiles from. It stays
fully documented for anyone who wants to study or hand-write it.

### Two workflows

1. **Generate.** Prompt, tweak, export.
2. **Edit an existing Lottie.** Import, prompt the edits, export. Importing
   turns an opaque Lottie into readable source the AI can change a few lines
   of, which nothing else does well. Many current users do not know this
   exists. It gets equal billing with generating, and it reaches people who
   already have Lottie files.

### Settled

- The front door is MCP-first: the user's own agent (Claude, Cursor) drives the
  workspace. No hosted prompt box for now.
- People work in it the way they would in Figma. Files leave through the Export
  menu, so there is no export tool in the MCP.
- Lottie generation is the hook. Models cannot reliably write Lottie JSON; they
  can write Popkorn.
- Free and open source (MIT) is a headline point.
- Native Popkorn (state machines, interactivity, smaller files, one player on
  web and mobile) is a gentle nudge only: at the export moment, in one low
  section of the landing page, and in a docs group. Never in the headline.
- The name stays Popkorn. "Motion harness" is not used.
- Vocabulary: "intermediate language" and "compiles" in the docs; plain wording
  on the landing page ("your AI writes a short readable file, Popkorn turns it
  into a Lottie").
- Package names, the `@popkorn/*` scope and every existing URL stay.

### Open decisions

| # | Decision | Recommendation |
|---|---|---|
| D1 | What `/` shows in the editor on first visit: the preloaded default example (today) or an empty "describe an animation" canvas | Keep the example playing. A live canvas sells better than a blank one. Put the "describe an animation" prompt in the Copilot panel's empty state |
| D2 | Where the per-scene export target (Lottie or Popkorn player) lives | Workspace state saved with the scene, not new format syntax. The CSS-idiom rule in `CLAUDE.md` rules out inventing a property for it |
| D3 | Whether "playground" and "Copilot" get renamed in the UI | Say "workspace" in copy, keep "Copilot", change no routes |

## Phases

```
1 Workspace defaults ──┐
2 Lottie target ───────┼──> 4 Landing + README ──> 6 SEO + discovery ──> 8 Assets
3 Proof (measure) ─────┘            │
                                    └──> 5 Docs ──> 7 Agent-facing text
9 Selection to agent (independent, can trail)
```

Phases 1, 2 and 3 are independent of each other. Phase 4 waits on 3 because
its claims need numbers, and on 1 and 2 because it describes them.

### Phase 1: Workspace defaults

Make the canvas the default view, with the source one click away.

- `packages/playground/src/app.tsx`: `sourceCollapsed` defaults to `true` on
  desktop and is remembered in `localStorage`, using the pattern already there
  for `COPILOT_OPEN_KEY`. Copilot already opens by default at 1280px and wider,
  so that part needs no change.
- Mobile keeps its current layout (player on top, editor below) unless D3
  says otherwise. State the choice in the commit.
- `components/source-panel.tsx`: relabel the collapsed rail so it reads as "the
  code behind this animation". Check the rail still carries the tour target.
- `lib/tour.ts`: the first step is "Scene source". Reorder so the tour starts
  on the canvas and Copilot, and reword the source step as optional.
- `components/agent/agent-panel.tsx`, `connect-agent.tsx`: the not-connected
  state becomes the first-run message: what to connect, the one command, and
  example prompts.
- The same first-run message offers the second way in: "or import a Lottie or
  SVG and ask for changes". After an import, the Copilot panel suggests edit
  prompts (recolour, retime, swap an element) in place of the generate ones.
- Apply D1.

Done when: `bun run test` and `bun run build` are green, and one browser look
confirms a first visit shows canvas, timeline and Copilot with source collapsed,
and that the choice survives a reload.

### Phase 2: Lottie target and export warnings

The exporter already knows what Lottie cannot carry. `skip()` in
`packages/popkorn-converters/src/popkorn2lottie.ts` reports interactive states,
`input()` bindings, filters, conic gradients, nested masks and more, and
`convertPopkorn` returns them as `warnings`. Today they surface only as a toast
after export (`components/player/use-export.ts`). This phase is plumbing.

- Add the export target per D2, defaulting to Lottie.
- `lib/agent-tools.ts`: when the target is Lottie, append the `convertPopkorn`
  warnings to edit results, next to the diagnostics already returned. Extend
  `lib/agent-tools.test.ts` with one case.
- `lib/agent-defs.ts`: tell the agent to stay within what exports cleanly when
  the target is Lottie, and to offer interactivity only when asked or when the
  target is the Popkorn player.
- Workspace UI: show the same warnings while working, not only on export.
- Export menu (`components/player/export-menu.tsx`): list "Popkorn player
  (embed)" as a peer of Lottie, MP4 and GIF. Show the Lottie and Popkorn file
  sizes side by side. Each warning says the feature works as is on the player.
- Audit: confirm `:state()` machines and `transition` produce a warning. Add
  the `skip()` call if they do not, with a test in `popkorn2lottie.test.ts`.

Done when: an agent that adds `:hover` to a Lottie-target scene sees the
warning in its edit result, and the corpus batch counts are unchanged.

### Phase 3: Proof

Nothing below ships in copy until it is measured.

- **File size.** For each file in the Lottie corpus, compare the Lottie size
  with its Popkorn conversion, raw and gzipped. Report the median and the cases
  where Popkorn is larger. Also report the player bundle next to lottie-web.
- **Export fidelity.** Take a set of AI-generated scenes, export them, and
  play the result in lottie-web and thorvg through `tools/harness/`. The corpus
  scoreboard only measures import; this is the direction the pitch depends on.
- **Round trip.** Import each corpus file and export it straight back, then
  compare original and round-tripped output in the harness. This is the floor
  for the edit workflow: an untouched file must come back looking the same.
  Report how many do.
- **Generation comparison.** The same prompts through the Popkorn workspace
  and as direct Lottie JSON generation by the same model. Keep the outputs for
  the landing page.

Done when: there is one size number, one fidelity result, one round-trip count
and one side-by-side that the landing page can quote.

### Phase 4: Landing page and README

- `packages/playground/src/routes/-playground.tsx` (hero at about lines
  133 to 141): replace "A format and a runtime for motion graphics" and "What
  if a CSS animation could leave the browser?" with the outcome pitch. Free and
  open source sits next to the primary button, with the GitHub link.
- "How it works" section in three steps: your AI writes Popkorn, the workspace
  plays it and the AI checks its frames, Popkorn compiles to what you ship.
- One visual: the same animation as about a dozen lines of Popkorn next to the
  Lottie JSON it exports to.
- A second, equal block for the edit workflow: drop in a Lottie, ask for a
  change, export. Show one real before and after with the prompt that did it.
- One low section, "Beyond Lottie": an interactive scene the visitor can poke,
  with the size number from Phase 3.
- `README.md`: same order. The current format pitch and "Why CSS" move under
  "How it works". Follow the `writing-popkorn-docs` skill once Phase 7 has
  updated it, or update the skill first.

Done when: a first-time reader can say what the product does and that it is
free before they meet the word "format".

### Phase 5: Docs

Keep every slug. Only groups, order, labels, descriptions and intros change.

- `packages/playground/src/lib/docs.ts`: regroup the sidebar and rewrite each
  entry's `description`, which feeds the meta tags through `-docs-head.ts`.

| Group | Pages |
|---|---|
| Get started | Introduction, Getting Started, Prompting with AI, Editing a Lottie with AI (today's Importing page, same slug) |
| Export and embed | Exporting to Lottie (new), Player API, Coming from Lottie or Rive |
| The Popkorn language | Format Reference, State Machines, CSS art, Limitations, Architecture |

- `docs/introduction.md`, `docs/README.md`: workspace first, then the
  intermediate-language mental model, then where the language docs are.
- `docs/getting-started.md`: connect your agent, prompt, tweak, export.
  Hand-writing a scene moves to the language group.
- `docs/prompting.md`: becomes the main guide. Connecting, prompting well,
  choosing the export target, iterating.
- New `docs/exporting-to-lottie.md`: the compile step, what survives, what the
  warnings mean, and when to embed the player instead. Register it in
  `lib/docs.ts` and the sitemap.
- `docs/importing.md`: reframe from "you don't have to start from a blank
  file" to editing an existing Lottie with AI, as a full walkthrough: import,
  prompt, check the export warnings, export. Relabel it in the sidebar and
  move it up into Get started.
- `docs/coming-from-lottie-and-rive.md`: reframe toward fitting an existing
  Lottie pipeline.
- Unchanged in content: `reference.md`, `state-machines.md`,
  `architecture.md`, `player-api.md`, `css-art-in-popkorn.md`,
  `limitations.md`.

Done when: the sidebar reads as workflow first and language last, and no
existing docs URL returns a different page.

### Phase 6: SEO and discovery

- `routes/__root.tsx`: rewrite `DESCRIPTION` to lead with the outcome and
  mention free and open source. In the structured data, add `license` and
  `isAccessibleForFree` and trim the keyword list.
- `routes/s.$id.tsx`: the share description says "read the CSS that draws
  it". Change to made-with-AI, remix, export.
- `routes/examples.$key.tsx`: already close; align wording.
- New keyword page for the edit workflow, for example `/ai-lottie-editor`,
  with a file drop that hands off to the workspace the way `/svg-to-lottie`
  already does.
- New keyword page at `/lottie-mcp`, using the `-landing.tsx` template. Do not
  use `/mcp`: `robots.txt` disallows `/mcp/` and the endpoint lives there.
- `server/entry.ts`: add the new page and the new doc to the hand-written
  sitemap. Add an `llms.txt`.
- Off-site, owner's task: GitHub repo description and topics, MCP directory
  listings.
- npm `description` fields stay developer-facing.

Done when: every route's title and description match the new pitch and the
sitemap lists the new URLs.

### Phase 7: Agent-facing text

- `packages/playground/src/lib/agent-defs.ts` (wired at
  `server/copilot-session.ts:141`): replace "embedded in the Popkorn demo
  editor" with the workspace framing. The target guidance lands in Phase 2.
- `CLAUDE.md` Vision: state that feature decisions serve AI generation first,
  with the format's hand-authorability as the reason it works.
- `.claude/skills/writing-popkorn-docs`: update the voice and positioning so
  later doc edits do not drift back.
- `.claude/skills/creating-popkorn-animations`: update the description only.

### Phase 8: Assets

- Retake `packages/playground/public/screenshot.png` after Phase 1. It is the
  social preview image.
- Replace the README video with one that shows prompt, result, export.
- Build the "How it works" pipeline diagram as a Popkorn scene.

### Phase 9: Selection to the agent

New work; nothing passes selection to the agent today. Selecting an element on
the canvas or a layer in the timeline should give the agent that element's
selector, so a prompt can say "this one". Scope it separately once Phases 1 to
4 are out.

## Not doing

- A hosted prompt box or any paid generation.
- An export tool in the MCP, or a headless MCP with no workspace tab.
- New format syntax for the export target.
- Renaming packages, routes or doc slugs.

## Verification for every code phase

`bun run test`, `bun run build`, corpus batch unchanged or better where the
converter or player is touched, and one browser look at the affected screen.
