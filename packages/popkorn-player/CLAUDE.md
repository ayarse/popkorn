# @popkorn/player

Repo-root `CLAUDE.md` holds the pipeline and invariants 1–5. These two are
the renderer ones (paths relative to `src/`).

6. **The renderer clears the full device-space backing buffer before the
   viewport (fit/DPR) transform is applied**; pointer input maps CSS px →
   device px → scene coords through the inverse viewport in `InputTracker`.
   Filter/mask composites are the exception: they clear, clip and blit only
   the device region `scene/bounds.ts` computes for the subtree (buffers stay
   full-size and shared, so per-composite cost tracks the *element*, not the
   viewport — this is what makes filter-heavy scenes viable off Chrome, where
   canvas filters aren't GPU-backed). `subtreeDeviceBounds` MUST stay a
   superset of what the walk paints: it mirrors the walk's `hidden`/
   `displayNone`/`isMaskSource` gating, adds each node's own filter bleed on
   the way OUT of the recursion (a blurred descendant widens its ancestor),
   and pads for stroke, antialiasing and text ink. Under-report and content
   gets clipped. A mask region is the CONTENT's box — intersect with the mask
   layers only when NO layer is inverted, since an inverted layer preserves
   content by being transparent.
7. **The three renderer backends (Canvas2D, SVG, Skia) must never hand-copy
   paint semantics from each other** — Skia drifted this way once. Rendering
   *decisions* live in the shared walk (`runtime/loop.ts renderNode`) or the
   shared helpers (`renderer/gradient-geometry.ts`, `paint-state.ts`,
   `stroke.ts`); backends keep only platform realization. Keep the `Renderer`
   interface primitive-level — don't raise it to `renderNode(node)` (SVG's
   retained diffing and Skia's per-frame RN canvas need the primitive seam).
   Any per-backend rendering fix or new backend capability gets a case in the
   cross-backend conformance suite (`renderer/conformance.ts`, one spec table
   run against all three); deliberate divergences (Skia luma·alpha limit,
   text/image no-ops, SVG text-measure approximation) are pinned there as
   expected-divergence tests — extend that table, don't silently change them.
   The wrapper order is group → mask → clip → filter → node, as in CSS: a
   filtered node's own clip goes around its filter composite, any other clip
   stays inline. A mask met inside its own drawing (a cycle), or nested past
   the walk's limits, draws unmasked. `Renderer.compositeGroup`
   is optional (absent or `false` = draw inline) and the shared walk decides
   when a group composites (`needsGroup`: opacity strictly in (0,1) or a blend
   set, and the subtree has at least two paints); backends only realize the
   blit. Masks are an ordered list of layers folded by `mask-composite`; the
   fold is built in the shared walk from nested `compositeMask` calls, so a
   backend never makes a mask decision. `drawText` carries `fontStyle`.
8. **The rAF loop idles** once nothing can change (paused, finished, static)
   and while off-screen. Anything that changes the picture from outside must
   end in `RenderLoop.wake()`; anything that changes by itself must count in
   `stillChanging()`. The wake paths are listed in `runtime/idle.test.ts`; add
   new ones there.
