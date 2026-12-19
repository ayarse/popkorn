---
"@popkorn/player": patch
---

A fading group reuses its cached raster while only its opacity changes, and the slower blend modes composite in a scratch canvas.
