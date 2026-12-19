---
"@popkorn/player": patch
---

`interactive="false"` now holds the scene still: `input()` sources read their rest values instead of tracking the pointer and scroll, and every `@machine` returns to its `initial` state and stays there until interactivity is back.

While non-interactive, `setPreviewState(machine, state)` and `setPreviewPointerState(ref, kind)` let an editor preview a machine state or a node's `:hover`/`:active` styles, and `getMachines()` lists every machine's states and initial state.
