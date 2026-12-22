---
"@popkorn/converters": patch
"@popkorn/player": patch
---

Lottie export carries box-shadows, stacked blurs and oval rect corners, keeps drop shadows from being cut off, switches `steps()` on the right frame, keeps morphs smooth and gradients painting when they change type or colour count, and applies a blend, mask or blur to a split group once. Export warnings are faster to list and name only what is really lost.
