---
"@popkorn/player": minor
"@popkorn/converters": patch
"@popkorn/react-native": patch
---

Custom properties now work on any element, not just `:root`. The element and its descendants see the value, so `--i: sibling-index()` gives a repeated copy's children its index, and a symbol can take parameters: `#b { use: petal; --len: 90px; }`. Out-of-scope and self-referencing properties are reported.
