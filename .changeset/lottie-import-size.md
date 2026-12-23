---
"@popkorn/converters": patch
---

Imported Lottie scenes are about a quarter smaller: identical animations share one `@keyframes`, paths use compact notation, nested ids no longer repeat their parent's name, and holds and linear easings are written plainly. `convertLottie(json, { symbols: true })` and `popkorn-convert --symbols` also write large repeated parts once, as `@define` symbols.
