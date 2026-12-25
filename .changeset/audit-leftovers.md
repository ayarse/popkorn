---
"@popkorn/parser": patch
"@popkorn/player": patch
"@popkorn/converters": patch
---

Hover ends when the mouse leaves the player, and a tap no longer counts as a long press. A symbol copy's `:hover` or `:state()` block now adds to the symbol's own instead of replacing it. Scene length counts `time-offset`, `time-scale` and `time-remap`, and `box-shadow` blurs as sharply as in CSS. Numbers like `.5s` and `+2px` parse after a keyword. SVG import places masks correctly and clips by a `<use>` of a shape; Figma import places gradients, grouped layers and the stage correctly. Lottie import keeps similarly named images apart and accepts quotes in their names; Lottie export includes corner radii that start to change partway through.
