# Getting Started

Open [usepopkorn.dev](https://usepopkorn.dev), connect your AI agent, prompt an
animation (or import a Lottie you already have), and export. Nothing needs to be
installed in your project to generate and export Lottie, MP4, or GIF files.

## 1. Open the workspace and connect your agent

Visit **[usepopkorn.dev](https://usepopkorn.dev)**. On desktop, the canvas sits
front and center, the timeline sits below, and the **Copilot** panel is open on
the right with a private MCP URL for your browser tab.

Pick your client in the Copilot panel (**Claude Code**, **Codex**,
**Antigravity**, or **Other**) and copy the setup command. For Claude Code:

```sh
claude mcp add --scope user --transport http popkorn <your-session-url>
```

Keep the workspace tab open while your agent works. Once your agent connects,
the Copilot status dot turns active and its tool calls stream into the Activity
log.

## 2. Prompt an animation (or import one)

You have two ways to start:

- **Generate from scratch:** describe the subject, motion, and mood in your
  agent. For example: *"Create a looping payment checkmark badge that pops in
  with overshoot, draws the checkmark smoothly, and bursts six ticks outward."*
- **Edit an existing Lottie or SVG:** click **Import Lottie/SVG** in the header
  (or drop a file on [/ai-lottie-editor](/ai-lottie-editor)). Popkorn converts
  it into readable source, and Copilot switches its suggested prompts to edit
  tasks like recoloring, retiming, or swapping an element.

As your agent edits, the canvas updates live. Your agent can also call
`render_frames` to view key poses and catch layout, paint-order, or timing
issues before finishing.

## 3. Tweak on the canvas and timeline

- **Scrub and time:** expand the **Timeline** at the bottom to inspect layers,
  scrub to any millisecond, and drag keyframe timing.
- **Edit by hand:** switch the player toolbar from **Prompt** to **Edit** to
  select elements on the canvas, drag them into place, and change colours,
  easing, and keyframes in the inspector and timeline. See
  [Edit Mode](edit-mode.md).
- **Check Lottie compatibility:** the workspace defaults to the **Lottie**
  target. If a scene uses a feature Lottie cannot carry (such as `:hover` or
  `text`), your agent is told in its edit results, and exporting to Lottie lists
  it before you download.
- **Inspect the code (optional):** click **Scene code** on the left rail any
  time to open the underlying Popkorn source and edit a color, coordinate, or
  easing curve by hand.

## 4. Export

Open the **Export** menu in the player toolbar:

- **Lottie (.json):** compiles the scene into standard Bodymovin Lottie JSON
  ready for `lottie-web`, `lottie-ios`, `lottie-android`, or ThorVG.
  If the scene uses something Lottie can't hold, Popkorn lists it first.
- **MP4 / GIF:** renders frame-accurate video or animated GIF in the browser.
- **Popkorn (.css):** downloads the scene's own source file.
- **Popkorn player (embed):** downloads `scene.css` and gives you the
  `<popkorn-player>` embed snippet if you want native interactivity, state
  machines, or the smaller raw source file directly in your app.

## Want to hand-write scenes or embed the player?

- [Prompting with AI](prompting.md): detailed guide to prompting, iterating,
  and choosing your export target.
- [Editing a Lottie with AI](importing.md): full walkthrough for importing,
  prompting edits, and exporting back to Lottie.
- [Edit Mode](edit-mode.md): tweaking a scene by hand on the canvas,
  inspector, and timeline.
- [Exporting to Lottie](exporting-to-lottie.md): what compiles cleanly and what
  warnings mean.
- [Player API](player-api.md): embedding `<popkorn-player>` on web or React
  Native.
- [Format reference](reference.md): hand-authoring the Popkorn language
  directly.
