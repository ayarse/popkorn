# Player API

To put a Popkorn scene in your own project, you render it with a player. On the
web that's the `<popkorn-player>` web component (with a lower-level API
underneath); on mobile it's a React Native component. All of them play the same
scene file.

## The web component

The simplest way to render a scene is the custom element from `@popkorn/player`.

```html
<script type="module">
  import "@popkorn/player";
</script>

<popkorn-player width="400" height="400"></popkorn-player>

<script>
  const player = document.querySelector("popkorn-player");
  player.source = `
    #dot { type: circle; cx: 200px; cy: 200px; r: 40px; fill: #e94560; }
  `;
</script>
```

The order doesn't matter: a `.source` set before the module has loaded is picked
up when it does.

Give it a scene two ways: set the `.source` property to scene text (as above), or
point the `src` attribute at a file to fetch.

### Attributes

| Attribute    | Type    | Description                                          |
| ------------ | ------- | --------------------------------------------------- |
| `width`      | number  | Canvas width in pixels (default 400).               |
| `height`     | number  | Canvas height in pixels (default 300).              |
| `background` | string  | Background color (any CSS color value).             |
| `src`        | string  | URL to fetch scene source from. For inline scene text, use the `.source` property instead. |
| `loop`       | boolean | Whether the timeline loops.                          |
| `controls`   | boolean | Show the built-in play/pause/scrub bar.              |
| `autoplay`   | boolean | Whether playback auto-starts (default true; set `autoplay="false"` to opt out). |
| `fit`        | string  | How the scene fits the host: `contain` (default), `cover`, `fill`, or `none`. |
| `interactive` | boolean | Whether the pointer drives the scene (default true). With `interactive="false"` the scene holds still for editing. `:hover`, `:active` and cursor changes are off. Every `input()` reads its rest value: cursor and scroll read 0 and the cursor is up, while `input(time)` and `media.*` stay live. Every `@machine` goes back to its `initial` state and stays there, and machine events sent meanwhile are dropped. Hit-testing still works. Turning it back on resumes live input at the last real pointer and scroll position, and machines start from `initial` at the current time. |

### Properties

| Property      | Type            | Description                                             |
| ------------- | --------------- | ------------------------------------------------------ |
| `source`      | string          | Get/set the scene source text directly (the inline channel, not a URL). |
| `src`         | string \| null  | Get/set the `src` URL (fetched into `source`).         |
| `width`       | number          | Get/set canvas width.                                  |
| `height`      | number          | Get/set canvas height.                                 |
| `background`  | string \| null  | Get/set background color.                              |
| `loop`        | boolean         | Get/set whether the timeline loops.                     |
| `controls`    | boolean         | Get/set whether the controls bar is shown.              |
| `autoplay`    | boolean         | Get/set whether playback auto-starts.                   |
| `fit`         | string          | Get/set the fit mode.                                   |
| `interactive` | boolean         | Get/set whether the pointer drives the scene.           |
| `currentTime` | number (read-only) | Current timeline position in milliseconds.          |
| `duration`    | number (read-only) | Scene duration in milliseconds: `:root { duration }` if set, else the latest animation end. `Infinity` for an unbounded scene (one driven by a `@machine`, or built entirely from infinite loops with no `:root { duration }`). |
| `paused`      | boolean (read-only) | Whether the timeline is currently frozen.           |

### Methods

| Method                       | Description                                                   |
| ---------------------------- | -------------------------------------------------------------- |
| `play()`                     | Start playback, or resume it after `pause()`.                   |
| `stop()`                     | Stop playback.                                                  |
| `reset()`                    | Reset animations to their start.                                |
| `pause()`                    | Freeze the timeline (interaction stays live).                   |
| `resume()`                   | Resume the timeline from where it was paused.                   |
| `seek(ms)`                   | Jump to a timeline position in milliseconds and render it, even while paused. |
| `resize()`                   | Re-measure the element and resize the canvas backing store, e.g. after a CSS `transform: scale()` on an ancestor settles (a transform fires no resize). |
| `setVariable(name, value)`   | Set an author-declared `--variable` from the host.              |
| `getVariable(name)`          | Read an author-declared `--variable`'s current value.           |
| `fire(name)`                 | Fire a trigger variable or a machine event into the scene.      |
| `getTimelineTracks()`        | A serializable snapshot of every animated node's timing and keyframes, for building an external timeline UI. |
| `getNodeQuad(ref)`           | The node's four corners (top-left, top-right, bottom-right, bottom-left of its own box) in viewport client px, at the current frame, or `null`. `ref` is a node key or an id. |
| `pointToNodeParent(ref, clientX, clientY)` | A client point converted into the node's parent space, where its `translate` is expressed, or `null`. |
| `pointToNodeLocal(ref, clientX, clientY)` | A client point converted into the node's own local space, where its geometry (a path's `d`, a rect's `x`) is expressed, or `null`. |
| `getNodeKey(id)`             | The node key of the first node with that id, or `null`. |
| `hitTestAt(clientX, clientY, options?)` | The topmost shape under a client point as `{ id, key, selector, path }`, or `null`. `options.tolerance` (client px) also picks strokes and outlines. |
| `setPreviewTransform(ref, matrix)` | Draw the node moved by a 2D affine `[a, b, c, d, e, f]` in its parent space, without touching the scene; `null` clears it. Returns `false` for an unknown ref or a malformed matrix. |
| `clearPreviewTransforms()`   | Clear every preview transform. |
| `getMachines()`              | Every `@machine` as `{ machine, states, initial }`, in document order. `states` lists the state names in document order, without `*`. |
| `setPreviewState(machine, state)` | While `interactive` is false, hold a machine in `state`; `null` goes back to `initial`. Returns `false` for an unknown machine or state, or while interactive. |
| `setPreviewPointerState(ref, kind)` | While `interactive` is false, show a node with its `:hover` or `:active` styles (`kind` is `"hover"` or `"active"`); `null` clears. Returns `false` for an unknown ref or while interactive. |

### Events

All events are namespaced under `popkorn:`.

| Event               | Detail                     | Fires when                                        |
| ------------------- | -------------------------- | ------------------------------------------------- |
| `popkorn:ready`     | `{ sceneRoot, duration }`  | the scene is parsed and ready (`duration` in ms). |
| `popkorn:complete`  | none                       | a non-looping timeline reaches its end.           |
| `popkorn:error`     | `{ error }`                | a parse, load, or initialization error occurs.    |
| `popkorn:timeupdate`| `{ time, duration }`       | every drawn frame (drives external scrubbers).    |
| `popkorn:click`     | `{ id, selector, path, x, y }` | a click lands on a shape (see below).             |

`duration` is `Infinity` for an unbounded scene: one driven by a `@machine` or
built entirely from infinite loops, which free-runs with no natural end point.
Setting `:root { duration: 4s; }` gives an all-infinite scene a finite length
(it wraps there); a machine scene stays unbounded. For an unbounded scene the
web component hides its scrubber and time readout; if you drive your own
scrubber off `popkorn:timeupdate`, guard for a non-finite `duration`.

The player draws only when something can change. A paused, finished or static
scene stops drawing, and so does one scrolled off-screen, so
`popkorn:timeupdate` stops too. Input, a variable, a seek or a resize wakes it.
Off-screen time still counts: a scene scrolled back into view is where it would
have been, and a `popkorn:complete` that fell due meanwhile fires then.

`popkorn:click` needs no opt-in: it fires for any scene when a press and
release land on the same shape. `id` is the hit node's id (the nearest
`cursor: pointer` / interactive ancestor when one exists, else the topmost
shape) and `selector` is that node's selector in the source (`#id` or
`.class`); `path` is the ancestor ids from the root to that node (for
delegation-style matching); `x`/`y` are the click point in scene coordinates.

Use `path` to handle a click on anything inside a group (event delegation):

```js
player.addEventListener("popkorn:click", (e) => {
  if (e.detail.path.includes("menu")) openMenu();
});
```

Marking the group `cursor: pointer` retargets `detail.id` to the group itself,
so you can match `id` directly and `path` is only needed when the group isn't
marked. This one listener covers every click case, so there is no separate
per-shape click helper to learn.

### Editing hooks

`getNodeQuad`, `pointToNodeParent`, `getNodeKey`, `hitTestAt` and
`setPreviewTransform` let a host draw
a selection box over a scene element and drag it, with all transform math left
to the player. Points go in and come out in viewport client px, the space of
`getBoundingClientRect()` and pointer `clientX`/`clientY`. They account for the
fit mode, the device pixel ratio, the controls bar, every scene transform, and a
CSS scale or translate on an ancestor of the player (pan and zoom). A rotated or
skewed ancestor is not supported.

Each takes a `ref`: a node key or an id. Ids are not unique: two `.class` rules,
or the same nested `#id` under different parents, build nodes with the same id,
and an id ref picks the first in source order. A key names exactly one node.
It is `@` followed by the child-index path from the root (`@` is the root, `@0`
its first child, `@0.2` that child's third child). `hitTestAt` returns one and
`getNodeKey(id)` gives the key of an id's first match. A key is only valid until
the scene is rebuilt with a different structure, so look it up again after a
source change that adds, removes or reorders elements.

`getNodeQuad(ref)` returns corners rather than a rectangle, so a rotated element
gets a rotated box. The box is the shape's own geometry (no stroke or filter
spread); a group's box is the union of its visible descendants in the group's
own space. It is `null` for an unknown ref, a hidden element, or one with no
geometry.

`pointToNodeParent` turns a pointer drag into a translate delta: convert the
start and current pointer positions and subtract. Under an `offset-path` the
translate sits inside the path's frame, so the delta is not exact there.

`hitTestAt` returns `{ id, key, selector, path }` for the shape actually under
the point, not the interactive ancestor `popkorn:click` reports, and skips
`pointer-events: none` subtrees and anything outside the clipped artboard. It
works with `interactive="false"`, which an editor sets so a click selects rather
than triggers. `popkorn:click` still fires while interaction is suspended.

```js
player.interactive = false;
player.addEventListener("pointerdown", (e) => {
  const hit = player.hitTestAt(e.clientX, e.clientY);
  if (hit) drawBox(player.getNodeQuad(hit.key));
});
```

Without options, `hitTestAt` tests fill regions only, so a stroke-only shape is
picked only inside its outline and a thin line is hard to hit at all. Pass
`{ tolerance }` in client px and a shape is also hit within that distance of its
outline, plus half its `stroke-width` when it has a stroke. The distance stays a
screen distance whatever the scene scale or fit. Trim, dashes and line caps are
ignored, and under a non-uniform scale the tolerance is the average of the two
axes.

```js
const hit = player.hitTestAt(e.clientX, e.clientY, { tolerance: 4 });
```

`setPreviewTransform(ref, matrix)` shows a drag before you commit it to the
source. The matrix is in `DOMMatrix` order (`x' = a·x + c·y + e`,
`y' = b·x + d·y + f`) and in the node's parent space, the space
`pointToNodeParent` returns, and applies outside everything the node already
has: its animation, `transform` and `offset-path`. Rendering, `getNodeQuad` and
`hitTestAt` all see it, and it repaints at once while paused. It never changes
animated values or the timeline. A preview is editor state: clear it when the
drag ends and you write the new transform into the source. Setting `source`
drops every preview.

```js
const start = player.pointToNodeParent(key, down.clientX, down.clientY);
const now = player.pointToNodeParent(key, e.clientX, e.clientY);
player.setPreviewTransform(key, [1, 0, 0, 1, now.x - start.x, now.y - start.y]);
```

`setPreviewState` and `setPreviewPointerState` let an editor show other
states of an interactive scene while `interactive` is false. A previewed state
counts as entered at scene time 0, so `seek(t)` shows it `t` ms after entry,
the same frame every time. Its `:state()` styles and animations apply as usual.
A pointer preview snaps to the `:hover` or `:active` styles with no
transition. Both survive a new `source` while the machine, state or node still
exists, and are dropped when it doesn't. Setting `interactive` back to true
clears both. No `popkorn:statechange` fires for a preview.

```js
player.interactive = false;
for (const { machine, states } of player.getMachines()) console.log(machine, states);
player.setPreviewState("lamp", "on");
player.setPreviewPointerState("button", "hover");
```

For interactive scenes, the player also dispatches `popkorn:statechange` and
`popkorn:machine-event` (see [State machines](state-machines.md)).

## In React

The web component works in React; wrap it so you can pass a scene as a prop.
`source` is a property rather than an attribute. React 19 assigns props to
matching custom-element properties, but React 18 and earlier set attributes
only, so setting `.source` in an effect, as below, works in both.

```tsx
import { useRef, useEffect } from "react";
import "@popkorn/player";
import type { PopkornPlayer } from "@popkorn/player";

function Scene({ source, width = 400, height = 400 }) {
  const ref = useRef<PopkornPlayer>(null);
  useEffect(() => {
    if (ref.current) ref.current.source = source;
  }, [source]);
  return <popkorn-player ref={ref} width={width} height={height} />;
}
```

## Driving the renderer yourself

For full control, skip the component and drive the pieces directly. This is the
path when you manage your own canvas or render loop.

```ts
import {
  parse,
  buildSceneGraph,
  Canvas2DRenderer,
  RenderLoop,
} from "@popkorn/player";

const scene = buildSceneGraph(parse(source));
const loop = new RenderLoop(new Canvas2DRenderer(canvas));
loop.setScene(scene);
loop.start();
```

The parser, scene builder, renderer, animation scheduler, and input tracker are
all exported. The full export list is in the
[`@popkorn/player` README](../packages/popkorn-player/README.md).

## On mobile (React Native)

The same scene runs natively through `@popkorn/react-native`, a Skia renderer.

```tsx
import { PopkornView } from "@popkorn/react-native";

<PopkornView source={scene} width={300} height={300} loop />;
```

It needs `@shopify/react-native-skia` and works on the web too via
`react-native-web` and CanvasKit. Setup and props are in the
[`@popkorn/react-native` README](../packages/popkorn-react-native/README.md).
This renderer is an early proof of concept and still marked work-in-progress.

## See also

- [Getting Started](getting-started.md) to write a scene first.
- [Format reference](reference.md) for the scene syntax itself.
