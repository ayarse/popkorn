---
"@popkorn/player": patch
---

`<popkorn-player>` adds `resize()`, which re-measures the element and resizes the canvas backing store, so a host that zooms it with a CSS transform can re-render it sharply once the zoom settles.
