---
"@popkorn/parser": patch
"@popkorn/player": patch
"@popkorn/converters": patch
"@popkorn/react-native": patch
---

More of the CSS you already write now works: percentage opacity, `rgb(0 0 0 / 0.2)`, `transparent`, several `:root` blocks, and `var()` in gradients, filters, hover styles and timings. An easing that overshoots no longer blanks the player, `play()` resumes after `pause()`, and idle or off-screen players stop drawing. SVG import keeps horizontal and vertical lines, Figma text and `<use>` styling; Lottie export follows fast motion more closely. `popkorn-convert` and `popkorn-minify` run on plain Node, and `<PopkornView>` reports a broken scene through `onError`.
