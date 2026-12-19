---
"@popkorn/converters": patch
"@popkorn/player": patch
---

`cubic-bezier()` easing falls back to bisection where the solver did not converge, and the Lottie importer floors layer in and out points to the millisecond.
