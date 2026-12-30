---
"@popkorn/player": patch
---

Scenes take less work per frame: nodes that never change are no longer reset, and the canvas gets a transform or opacity only when something is drawn with it. A `stroke-width` of 0 no longer draws a thin line on canvas, and an unknown color name paints black instead of the parent's color.
