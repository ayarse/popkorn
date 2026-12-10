# lottie-web / thorvg vs popkorn comparison harness

## Purpose

Frame-accurate visual truth. Screenshots (and pixel diffs) catch rendering
bugs that unit tests can't — several real Popkorn bugs were only visible on
canvas. This harness loads a Lottie JSON in real lottie-web (5.12.2), and
optionally in ThorVG's `@thorvg/lottie-player` (1.0.9, a second, independent
Lottie renderer), side by side with the equivalent converted `.css` scene in
`<popkorn-player>`, and steps all of them to the same paused frame so you can
compare pixels directly. popkorn is always the subject under test; lottie-web
and thorvg are the two reference renderers.

**Roles: thorvg is the parity target, lottie-web canvas is the floor — but
neither is the ceiling.** When popkorn disagrees with a
reference, don't assume the reference is right — judge the mismatch against
AE semantics (what a real Lottie/AE file is supposed to look like). Shipping
Lottie players themselves skip some rare shape modifiers; matching a
reference byte-for-byte is not the goal, matching intended AE motion is.
lottie-web and thorvg can also disagree with *each other* (see `__refDiff`)
— that's a signal the two references' own parity is soft in that region, not
proof either one is wrong.

## Usage

One command, from the repo root:

```sh
bun tools/harness/serve.ts          # optional port argument or $PORT, default 4317
```

then open a Lottie by its path relative to the harness page:

```
http://127.0.0.1:4317/tools/harness/harness.html?json=../../examples/lottie/Shapes.json
```

`serve.ts` serves the whole repo root on `127.0.0.1` and builds the
popkorn-player bundle and the Lottie converter bundle from source on every
request, so the page always runs the current working tree. A build failure
comes back as a 500 whose body is the build error, and the page prints it in
its status log.

With only `?json=`, the page converts the Lottie itself (the same
`convertLottie` the playground's Import button uses) and loads the result
into `<popkorn-player>`; converter warnings go to the status log. Add
`&css=./scene.css` to test a hand-edited or CLI-converted scene instead; a
supplied CSS always wins over in-page conversion. The file pickers at the top
of the page do the same for files anywhere on disk (JSON alone converts;
picking a CSS overrides).

Other query params: `t` (initial time in seconds, default 0), `w`, `h`
(canvas size, default 500), `fps` (Lottie frame rate for frame↔second
conversion; defaults to the loaded file's own `fr`, pass it only to force a
value), `bundle` (popkorn-player bundle, default `./dist/popkorn.js`),
`converter` (converter bundle, default `./dist/converter.js`), `lottie` and
`thorvg` (script URLs for the two references; see "Working offline" and "Two
vs three players").

### Without serve.ts

Any static server works (the page needs a real origin; `file://` won't do),
with three differences:

1. Build the player bundle yourself, and rebuild it after every player
   change:

   ```sh
   bun build packages/popkorn-player/src/index.ts \
     --outfile=tools/harness/dist/popkorn.js \
     --format=esm --target=browser
   ```

2. There is no converter bundle, so `?css=` (or the CSS picker) is required;
   without it the status log says so.

3. `bun x serve` specifics:
   - **Clean URLs:** it 301s `/harness.html?...` to `/harness` and drops the
     query string, so your params silently vanish. Request the extensionless
     path directly: `http://localhost:3000/harness?json=...`.
   - **Serving scope:** `bun x serve tools/harness` cannot reach outside that
     directory, so `?json=../../examples/lottie/...` 404s. Serve the repo
     root instead and open
     `http://localhost:3000/tools/harness/harness?json=../../examples/...&css=...`.

## Comparing frames

In the page or via a devtools/console driver:

```js
seekBoth(1.25);     // pauses every player at t = 1.25s
__diff();           // { ref, meanDelta, maxDelta, samples, worstPx }
```

`seekBoth` calls lottie's `goToAndStop(sec * fps, true)`, popkorn's
`pc.seek(sec * 1000)`, and (when available) thorvg's `seek(sec * fps)`, so
all loaded players land on the same instant. `__diff` does a
per-pixel color-and-alpha delta between popkorn and a reference canvas
(default lottie-web; ignoring pixels transparent on both sides) — a quick numeric
signal to point you at the frame/region worth screenshotting and
eyeballing.

## Driving with an agent

All `window.__*` APIs return plain JSON — small, flat, and rounded to 2
decimals — designed to fit in a small-context agent turn without dumping raw
pixel buffers. The protocol:

```sh
bun tools/harness/serve.ts
```

```
http://127.0.0.1:4317/tools/harness/harness.html?json=../../examples/lottie/Shapes.json&w=300&h=300
```

Then, via browser-automation JS evaluation against that tab:

```js
__status()                   // poll until ready is true, or loading is false with errors
__scan()                     // fire without awaiting, then poll window.__lastScan
seekBoth(worstFrame.t)        // land on the worst frame
__inspectCell(cell.col, cell.row, cols, rows)   // zoom into the worst cell
// screenshot the page — the inspector panel (lottie crop / [thorvg crop] /
// popkorn crop / amplified diff heatmap) renders below the players
```

**If a call hangs**, the tab is likely backgrounded — Chrome throttles or
freezes timers (`requestAnimationFrame`, even `setTimeout`) in tabs that
aren't focused, and this harness's seek-then-settle steps depend on timers to
fire. Bring the tab to the foreground (e.g. a click) and retry.

**First paint can take several seconds** for a nontrivial scene (parsing +
first layout +, for thorvg, WASM init over the network) — poll `__status()`
for 20–30s before concluding something is broken, especially in a
backgrounded/automated tab where throttled timers slow everything down
further. A failed load does not need the wait: it shows up as
`loading: false` with a populated `errors`.

**Long async calls in browser-automation JS eval:** an awaited call can
exceed the eval timeout and lose its result even though the page finishes.
`__scan` therefore also leaves its result on `window.__lastScan` (`null`
while a scan is running): call `__scan()` without awaiting, then poll
`window.__lastScan` in short, separate evals until it is non-null.

### `__status()` → `{ ready, loading, thorvg, fps, totalFrames, duration, w, h, t, errors }`

One compact snapshot that tells "still loading" from "failed". `ready` is
`__ready()`. `loading` is `true` while the page bootstrap or any load is in
flight. `thorvg` is `'ready'`, `'loading'`, `'idle'` (script loaded, no
animation in it) or `'unavailable'`. `fps`, `totalFrames` and `duration`
(seconds) describe the loaded Lottie (`totalFrames`/`duration` are `null`
before one loads); `w`/`h` are the comparison size and `t` the current time
in seconds. `errors` holds every `error: …` and `warning: …` line the status
log has shown: failed fetches (with the HTTP status), a JSON that is not a
Lottie, a bundle or script that failed to load (a `serve.ts` build error
included verbatim), thorvg degradation, converter warnings, failed seeks.
`ready: false, loading: false` with a non-empty `errors` means the load
failed; with an empty `errors` nothing has been loaded yet.

### `__ready()` → `boolean`

`true` once every *available* player has a loaded animation/scene and is
paused on a frame — lottie-web and popkorn always; thorvg too, but only if
it loaded successfully (see "Two vs three players" below). It stays `false`
after a failed load; poll `__status()` to tell the two apart.

### `__diff(ref = 'lottie')` → `{ ref, meanDelta, maxDelta, samples, worstPx }`

Whole-canvas per-pixel delta between popkorn (always the subject) and
the reference named by `ref` — `'lottie'` (default) or `'thorvg'` — at the
current paused frame. `meanDelta` is a number rounded to 2 decimals (0 when
no pixel was compared); `samples` is the count of pixels compared and
`worstPx` the `[x, y]` of the first pixel with the largest delta (`null` when
nothing differs). Throws if `ref='thorvg'` and thorvg is unavailable (see
"Two vs three players" below).

The per-pixel delta runs 0–765: the larger of the summed R, G, B distance of
the alpha-premultiplied colors and 3 × the alpha distance. Two fully opaque
pixels score their plain RGB distance; ink against nothing scores 765
whatever its color.

### `__gridDiff(cols = 8, rows = 8, ref = 'lottie')` → `{ ref, meanDelta, maxDelta, cells }`

Tiles the current paused frame into a `cols`×`rows` grid and diffs each cell
between popkorn and `ref`. `cells` is sorted worst-first (by `hashDist`
descending, then `meanDelta` descending) — `cells[0]` is where to look. Each
cell:

```
{ col, row, x, y, w, h, meanDelta, maxDelta, coverage, hashDist }
```

`hashDist` (0–64) is an average-hash bit distance over luminance composited
on mid-gray (so missing ink on a transparent stage registers) — high values
mean the *content* of that cell differs (something's in the wrong place,
wrong shape, or missing), not just its brightness. `meanDelta`/`maxDelta` are
the per-cell 0–765 deltas `__diff` uses. `coverage` is the fraction of the
cell's pixels that weren't transparent on both sides (low coverage on a
"worst" cell means the delta comes from very few pixels — maybe a thin edge,
not a real mismatch). Throws under the same `ref='thorvg'`-unavailable
condition as `__diff`.

### `__refDiff(cols = 8, rows = 8)` → `{ meanDelta, maxDelta, cells }`

Same grid-diff math as `__gridDiff`, but between the two *references*
(lottie-web vs thorvg) — popkorn isn't involved. A nonzero `__refDiff` means
the two ground-truth renderers themselves disagree in that region, so
popkorn matching one exactly there doesn't mean much — cross-check a
suspicious `__diff`/`__gridDiff` result against `__refDiff` before chasing
it. Requires thorvg; throws if unavailable.

### `__scan(n = 12, cols = 8, rows = 8)` → `{ duration, frames }`

Samples `n` evenly-spaced times across the lottie animation's full duration
(`totalFrames / frameRate`, first sample at 0 and last at exactly the
duration), seeking every player and running a grid diff at each, and returns
`frames` sorted worst-first. The same object is left on `window.__lastScan`,
which is `null` while a scan runs (`{ error }` if it threw). The status log
gets one summary line per scan, and the players are left on the last sampled
time. The per-frame shape depends on whether
thorvg is available:

```
// thorvg unavailable:
{ t, meanDelta, maxDelta, worstCells: [{ col, row, x, y, w, h, meanDelta, maxDelta, hashDist }, ...up to 3] }

// thorvg available — both refs, each independently vs popkorn:
{ t, lottie: { meanDelta, maxDelta, worstCells }, thorvg: { meanDelta, maxDelta, worstCells } }
```

`worstCells` only includes cells that actually disagree (`hashDist > 0` or
`meanDelta` above a small epsilon) — a clean frame reports `worstCells: []`.
This is the entry point for "where in time and space do these players
disagree" — run it first, then drill into `frames[0].t` and its `worstCells`
(and, if the two-ref shape looks suspicious, `__refDiff` at that frame).

The last sample lands on `t = duration`. popkorn only wraps time while
playing and the harness keeps it paused, so this is not a loop wrap; on the
fixtures checked, all players agreed there.

### `__inspect(x, y, w, h, ref = 'lottie')` → `{ rect, ref, meanDelta, maxDelta, coverage, hashDist }`

Crops popkorn and `ref` to the given pixel rect and replaces the (single,
reused) inspector panel below the players: a lottie crop, a thorvg crop
(only when thorvg is available — shown regardless of which `ref` was
chosen, purely so you can eyeball all three), a popkorn crop, and a red
amplified (×8) diff heatmap of popkorn vs `ref`, all scaled up with
nearest-neighbor so a small cell is legible in a screenshot. Also logs and
returns the same compact stats `__gridDiff` cells carry, for this one rect.

### `__inspectCell(col, row, cols = 8, rows = 8, ref = 'lottie')` → same as `__inspect`

Convenience wrapper — maps a `__gridDiff`/`__scan` cell reference straight to
`__inspect`, so the typical flow is `__scan()` → pick a cell → `__inspectCell`
→ screenshot, with no manual rect math.

## Two vs three players

thorvg is a bonus reference, not a hard dependency — loading it is
best-effort and never blocks the lottie-web/popkorn flow:

1. If the `?thorvg=` CDN script fails to fetch, or the WASM engine it loads
   fails to initialize (bad `?thorvg=` override, offline, blocked CDN,
   corrupt/incompatible animation data), the harness logs a `warning: thorvg
   unavailable (...)` line (also in `__status().errors`), shows "thorvg unavailable
   (see log)" in its pane instead of a canvas, and continues in two-player
   mode. Nothing about the lottie-web/popkorn comparison changes.
2. `__ready()`, `seekBoth`, `__diff`, `__gridDiff`, `__inspect`, and
   `__inspectCell` all degrade transparently: with `ref` left at its default
   (`'lottie'`), or omitted, they compare popkorn against lottie-web only.
3. Passing `ref='thorvg'` (or calling `__refDiff`) when thorvg is
   unavailable **throws** an `Error` with a one-line message — that's a
   caller mistake (asking for a reference that isn't there), not a soft
   `{ error }` return like "canvas not ready".
4. `__scan()`'s per-frame shape depends on availability too — see its docs
   above.

## Working offline

By default the page loads lottie-web from a CDN
(`cdnjs.cloudflare.com/.../bodymovin/5.12.2/lottie.min.js`) and thorvg from
`unpkg.com/@thorvg/lottie-player@1.0.9/dist/lottie-player.js`, so nothing
binary is committed to the repo. For offline use, drop local copies at
`tools/harness/vendor/lottie.min.js` / `tools/harness/vendor/lottie-player.js`
(these vendor files aren't tracked — create them yourself, and don't `git add`
them) and pass
`?lottie=./vendor/lottie.min.js&thorvg=./vendor/lottie-player.js`. Note
thorvg's own WASM binary is fetched from a version-pinned unpkg URL baked
into its bundle at build time regardless of where you loaded the JS from —
true offline use needs thorvg's `wasmUrl` property pointed at a local
`thorvg.wasm` too (not currently wired up by this harness; two-player mode
works fully offline either way).

## Fixtures

This harness intentionally ships with no JSON/CSS fixtures of its own — pull
them from `examples/lottie/` (real-file smoke scenes) or a clone of the
LottieFiles conformance corpus (`LottieFiles/test-files` on GitHub), or use the
file pickers.
