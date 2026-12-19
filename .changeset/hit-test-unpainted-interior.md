---
"@popkorn/player": patch
---

`<popkorn-player>` `hitTestAt()` with a `tolerance` no longer picks the unpainted interior of a stroke-only shape, so what shows through it can be selected.
