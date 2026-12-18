---
"@popkorn/player": patch
---

`<popkorn-player>` `hitTestAt()` takes an optional `{ tolerance }` in client px that also picks strokes and thin lines, and the new `setPreviewTransform()` and `clearPreviewTransforms()` show an editor drag on the real artwork without rewriting the scene source.
