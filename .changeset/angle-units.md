---
"@popkorn/parser": patch
"@popkorn/player": patch
---

`rad`, `grad` and `turn` angles now resolve to degrees in transforms, `offset-rotate`, `hue-rotate()`, `hsl()` hues and gradient angles, in static values, `@keyframes` and `var()` bindings. The player exports `getPropHandler`, and the parser exports `toCanonical`.
