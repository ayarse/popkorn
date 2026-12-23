# Coming from Lottie or Rive

If your team already ships Lottie in production, Popkorn does not ask you to
replace your player. Use the Popkorn workspace as an AI-editable front end in
front of your existing Lottie pipeline: generate new animations from a prompt
or import existing Lottie files to edit with AI, then export standard Lottie
JSON right back to `lottie-web`, `lottie-ios`, or `lottie-android`.

When you later want interactive states or state machines without switching to a
separate binary tool, you can also embed the Popkorn player directly.

## At a glance

| | Lottie | Rive | Popkorn |
| --- | --- | --- | --- |
| Primary workflow | Export from After Effects | Author in Rive editor | Generate or edit Lottie with AI in workspace, or author as CSS |
| Source file | Machine-generated JSON | Binary `.riv` | Readable CSS-dialect intermediate language |
| Edit after export | Back to After Effects | Back to Rive editor | Prompt your AI agent or edit the file directly |
| Export to Lottie | Native | No | Built-in (`convertPopkorn` + Export menu) |
| Interactivity | Player API, some expressions | State machines, listeners | `:hover`/`:active`, `@machine`, `input()` (on Popkorn player) |
| Runtimes | Web, iOS, Android, many more | Web, iOS, Android, many more | Web (Canvas2D, SVG), React Native (Skia) |
| License | Mixed tooling | Proprietary editor, open runtimes | Free and open source (MIT) |

## Fitting into an existing Lottie pipeline

### 1. Keep your current Lottie player

Nothing in your app has to change to start using Popkorn:

1. **Generate:** connect Claude Code, Codex, or any MCP agent to
   [usepopkorn.dev](https://usepopkorn.dev) and describe the animation. With
   the target set to **Lottie** (the default), Popkorn warns your agent on any
   feature Lottie cannot carry.
2. **Edit existing files:** drop any `.json` Lottie into the workspace (or
   [/ai-lottie-editor](/ai-lottie-editor)) to convert it into readable source,
   prompt edits, and export it back out.
3. **Ship:** open **Export -> Lottie (.json)** (or call `convertPopkorn` in
   `@popkorn/converters`) and hand the file to `lottie-web`, `lottie-ios`,
   `lottie-android`, or ThorVG.

All 160 files in the LottieFiles conformance corpus export back to Lottie with
zero errors. In a visual check of 73 of them, **69 of the 71 non-image files
(97.2%)** round-trip intact in `lottie-web`. See [Exporting to
Lottie](exporting-to-lottie.md) for the full compatibility breakdown.

### 2. How Lottie concepts map to Popkorn

| Lottie | Popkorn |
| --- | --- |
| Composition `w`, `h`, `fr` | `:root { width; height; }` (time is in seconds, not frames) |
| Shape layer, group | `type: group` with nested child rules |
| Keyframed property | `@keyframes` + `animation` |
| Keyframe in/out tangents | `animation-timing-function: cubic-bezier()` per keyframe |
| Hold keyframe | `step-end` |
| Anchor point + position | `transform-origin` + `translate` (anchor is folded in) |
| Layer parenting | Nesting (transform only; paint order kept with `z-index`) |
| Layer in/out points | `visible-from` / `visible-until` |
| Precomp | Nested group, or a `@define` symbol when reused |
| Time remap | `time-remap` |
| Trim paths | `trim-start`, `trim-end`, `trim-offset`, `trim-mode` |
| Track matte, mask | `mask` with alpha or luminance, plain or inverted |
| Mask modes (add, subtract, intersect) | `mask-composite` over a list of `mask` layers |
| Composition length (`ip`, `op`) | `:root { duration }` |
| Blend mode | `mix-blend-mode` (Add is `plus-lighter`) |

### 3. Measured file and player sizes

Measured December 2026 against minified Lottie JSON (reproduce with
`bun tools/measure-sizes.ts <dir>`):

- **LottieFiles conformance corpus (160 files):** Popkorn minified is **56.2%
  smaller raw** and **37.7% smaller gzipped** at the median (13 of 160 are
  larger raw, 1 gzipped).
- **Real-world animations (`examples/lottie/`, 17 files):** Popkorn minified
  is **53.8% smaller raw** at the median (0 of 17 larger). Once gzipped, sizes
  are closer (11.3% smaller at the median minified, 14.7% crushed; 2 of 17 run
  larger uncrushed, mostly complex baked paths).
- **Web runtime:** `@popkorn/player` (parser, Canvas2D, SVG, and state
  machines, zero dependencies) is **217.1 KB raw / 69.0 KB gzipped**, compared
  to `lottie.min.js` at **305.5 KB raw / 76.4 KB gzipped**
  (`lottie_canvas.min.js`: 67.9 KB gzipped; `lottie_light.min.js`: 46.6 KB
  gzipped).

### 4. Moving selectively to the Popkorn player

Lottie, MP4, and GIF exports are timeline-only. Whenever a surface needs
`:hover`/`:active`, pointer tracking (`input(cursor.x)`), host variables
(`setVariable`), or `@machine` state machines, switch the workspace target to
**Popkorn** and embed `<popkorn-player>` on web or `PopkornView` in React
Native. You can adopt it one component at a time while keeping Lottie
everywhere else.

## If you use Rive

There is no Rive importer, since `.riv` files are a binary format authored in
the Rive editor. What transfers is the mental model for interactive motion,
because Popkorn's state machine model maps cleanly onto Rive's:

| Rive | Popkorn (on Popkorn player) |
| --- | --- |
| State machine | `@machine` with named states |
| Timeline per state | `:state(machine.state)` rules that start animations |
| Listener (pointer down, etc.) | `click(#id)`, `pointerdown(#id)`, `hoverstart(#id)` triggers |
| Exit-time transition | `on complete` |
| Number / boolean input | `--variable` set from the host with `setVariable` |
| Trigger input | `event(name)`, fired from the host with `fire(name)` |
| Events reported to the app | `popkorn:statechange` DOM event / `onStateChange` prop |

A light switch, start to finish:

```css
@machine lamp {
  initial: off;
  state off { to: on  on click(#bulb); }
  state on  { to: off on click(#bulb); }
}

#bulb:state(lamp.on) { fill: #ffd873; }
```

The player handles pointer input on every platform, so a click-driven machine
needs no host code. [State machines](state-machines.md) covers guards,
timeouts, and several machines running at once.

Rive also has features Popkorn does not have: bones and skinning, meshes,
constraints, layout, and a dedicated visual rigging editor. If an animation
depends on those, Rive is the stronger fit today.

## Where to next

- [Editing a Lottie with AI](importing.md): walkthrough for importing, prompting
  changes, and exporting back to Lottie.
- [Exporting to Lottie](exporting-to-lottie.md): compile details and warnings.
- [Player API](player-api.md): embedding `<popkorn-player>` directly.
