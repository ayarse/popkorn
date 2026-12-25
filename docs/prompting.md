# Prompting with AI

This is the main guide to making and editing vector animations in the Popkorn
workspace with your own AI agent.

Popkorn uses a close dialect of CSS as its intermediate language (`@keyframes`,
`transform`, `offset-path`, `z-index`). Because models already know CSS, your
agent can write and edit scenes reliably from a short built-in guide without
fine-tuning, and Popkorn compiles the result to Lottie JSON, MP4, or GIF.

## 1. Connect your agent over MCP

Open [usepopkorn.dev](https://usepopkorn.dev). On desktop, the **Copilot**
panel is already open on the right and displays a private MCP URL tied to your
browser tab. No account or API key is needed.

1. Select your client (**Claude Code**, **Codex**, **Antigravity**, or **Other**
   for any streamable-HTTP MCP client).
2. Run or paste the command shown in the panel.
3. Keep the Popkorn workspace tab open while your agent works.

If you sign in, your MCP session URL syncs to your account so you do not have
to reconfigure your client across browsers. You can rotate the link at any time
with **New link**.

## 2. Choose your export target

In the **Export** menu, the **Your agent builds for** toggle (**Lottie** or
**Popkorn player**) sets what your agent is building for. It is saved per scene
in workspace storage and defaults to **Lottie**.

- **Lottie (default):** every edit your agent makes (`apply_edit` or
  `rewrite_scene`) automatically runs the Lottie exporter and appends any
  compatibility warnings right into the tool response. Your agent sees
  immediately if it accidentally used `:hover`, `transition`, text, or an
  unsupported filter, and keeps the scene Lottie-clean.
- **Popkorn:** tells your agent that the scene will ship on `@popkorn/player`,
  unlocking `:hover`/`:active`, `transition`, `input()` pointer/scroll bindings,
  and `@machine` state machines without Lottie warnings.

## 3. Prompting well

The workspace gives your agent tools to inspect the scene (`get_outline`,
`read_rules`, `search`), make surgical edits (`apply_edit`) or full scenes
(`rewrite_scene`), consult the Popkorn reference (`read_docs`, `read_example`),
and visually inspect its own output (`render_frames`).

Tips that reliably produce better animations:

- **Name the beats and duration.** Instead of *"make a bell animation"*, say
  *"a 2s looping notification bell that swings with a lagging clapper, settles
  for a beat, and pulses a red badge"*.
- **Specify transparent vs backdrop.** The agent keeps the stage transparent by
  default so exports drop cleanly onto any UI. Say explicitly if you want a
  background scene (a sky, a card, a dark stage).
- **Ask for motion craft.** Ask for overshoot easing, squash-and-stretch,
  staggered timing, or trim-path reveals. Popkorn supports per-keyframe
  `cubic-bezier()` handles (including overshoot curves), path `d` morphs, and
  `trim-end`.
- **Keep edits focused.** For an existing or imported scene, ask for concrete
  changes: *"warm up the palette"*, *"make the bounce 1.5x faster"*, *"remove
  the background rectangle"*, *"swap the circle icon for a star and keep its
  motion"*.

## 4. Creating a scene from scratch

<div style="position:relative;padding-bottom:56.25%;height:0;max-width:720px;margin:1rem 0;">
  <iframe style="position:absolute;top:0;left:0;width:100%;height:100%;border:0;border-radius:8px;" src="https://www.youtube-nocookie.com/embed/12PuMy19l1s" title="Building a Popkorn scene from a prompt" allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture" allowfullscreen></iframe>
</div>

<p style="margin:0.5rem 0 0;padding:0.6rem 0.9rem;border-left:3px solid #7c5cff;background:rgba(124,92,255,0.09);border-radius:0 6px 6px 0;font-size:0.92rem;">
  <strong>Prompt</strong> · "Create a solar system animation from scratch"
</p>

When you ask for a new scene, your agent calls `rewrite_scene` to stage the
canvas, define custom `--color` variables, place shapes, and attach `@keyframes`.
It then calls `render_frames` to view a contact sheet of key poses and fix any
misplaced shapes or paint-order bugs before telling you it is done.

## 5. Iterating and editing an existing Lottie

<div style="position:relative;padding-bottom:56.25%;height:0;max-width:720px;margin:1rem 0;">
  <iframe style="position:absolute;top:0;left:0;width:100%;height:100%;border:0;border-radius:8px;" src="https://www.youtube-nocookie.com/embed/XcvsOkNNqtw" title="Prompting edits on an imported animation" allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture" allowfullscreen></iframe>
</div>

<p style="margin:0.5rem 0 0;padding:0.6rem 0.9rem;border-left:3px solid #7c5cff;background:rgba(124,92,255,0.09);border-radius:0 6px 6px 0;font-size:0.92rem;">
  <strong>Imported Lottie</strong>, then two prompts · "Remove the airpods" → "Make him white and his hat red"
</p>

Because the imported scene is readable Popkorn text, your agent starts with
`get_outline` (which lists every rule and the scene's color palette), reads
only the rules it needs, and applies surgical `apply_edit` replacements, several at once when they belong together. Edit
results also report if a shape accidentally shifted position or introduced a
Lottie warning, so the agent can correct itself on the spot.

See [Editing a Lottie with AI](importing.md) for the complete round-trip
walkthrough, and [Exporting to Lottie](exporting-to-lottie.md) for what
compiles cleanly to Lottie JSON.

## 6. Exporting your result

Once the animation looks right on the canvas and timeline, open **Export** in
the player toolbar to download **Lottie (.json)**, **MP4**, or **GIF**, or
choose **Popkorn player (embed)** to ship the scene directly. Files always leave
through the Export menu in the workspace (the MCP server intentionally exposes
no export tool).
