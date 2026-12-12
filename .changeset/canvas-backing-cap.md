---
"@popkorn/player": patch
---

`<popkorn-player>` caps its canvas backing store at 8192 px per side and 16 MP in area, lowering the effective pixel ratio when a CSS-scaled ancestor would otherwise push it past browser canvas limits.
