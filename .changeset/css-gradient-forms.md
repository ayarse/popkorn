---
"@popkorn/player": patch
---

Gradients take the usual CSS directions, positions and sizes: `to right`, `to top left`, `circle at 30% 30%`, `at top`, `closest-side` and the rest. Percentages in a gradient position are now relative to the shape's box instead of being read as pixels, `at` works without a radius, and an unknown word is skipped instead of stopping the scene from rendering.
