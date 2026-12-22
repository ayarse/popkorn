# Edit Mode

Your agent makes the first pass. Edit mode is where you finish it by hand:
select an element on the canvas, drag it into place, change a colour or an
easing curve, nudge a keyframe, and keep going. It is light direct editing for
inspecting and tweaking what an agent generated, not a full motion-design
suite.

Every edit in Edit mode rewrites the scene's readable source. The canvas, the
inspector, the timeline, the **Scene code** editor and your agent all change the
same text, so a hand edit and an agent edit are the same kind of thing: your
agent sees your changes on its next turn, undo covers both, and export keeps
working.

## Switching modes

The player toolbar has a **Prompt | Edit** toggle next to the Export menu.

- **Prompt** is the default. The scene stays interactive (hover states, state
  machines), and clicking an element selects it for your agent, so a prompt like
  *"make this one bigger"* knows what "this" is.
- **Edit** turns the canvas into an editing surface. The scene's own pointer
  interaction is paused so clicks select instead of triggering hover or click
  states, a tool dock appears on the canvas, and the right panel switches to the
  **Inspector**. The **Copilot** is still one tab away, and the selection is
  shared, so you can select something by hand and then ask your agent about it.

The workspace remembers the mode you last used. Edit mode is desktop only: on
narrow screens the toggle is hidden and the workspace stays in Prompt mode.

## Selecting and transforming

With the **Select** tool, click a shape to select it. A click within a few
pixels of an outline counts, so strokes and thin lines are easy to pick. The
inspector header shows
its parent groups as a breadcrumb; click one to select that group instead.
Click empty canvas or press **Escape** to clear the selection.

A click selects the top-level element under the pointer. If the shape you
click sits inside a group, the click selects the whole group. To reach inside:

- **Double-click** goes one level deeper, to the part of the selected group
  under the pointer. Double-click again to keep going.
- Once you are inside a group, a click selects other elements at that same
  level. A click outside the group goes back to the top level.
- **Cmd/Ctrl-click** selects the innermost shape under the pointer directly.
- The hover outline shows what a click would select.

In a scene without groups, every shape is top level, so a click selects the
shape itself.

### Selecting several elements

- **Shift-click** adds an element to the selection, or removes it if it's
  already selected.
- **Drag a box** from empty canvas to select every element the box touches. It
  doesn't have to cover them fully. Hold Cmd/Ctrl as you start the drag to box
  innermost shapes instead, or to start the box on top of an element. Hold
  Shift to add the boxed elements to the selection (a boxed element that was
  already selected is removed).
- In the timeline and in the inspector's list, Shift-click or Cmd/Ctrl-click a
  row to add or remove it.
- **Cmd/Ctrl+A** selects every element at the current level: the top level,
  or the elements inside the group you are working in.

Several selected elements share one box. Drag inside it or use the arrow keys
to move them all; Shift, Alt and snapping work as they do for one element, and
the whole move is one undo step. An element that can't be moved (for example,
one that follows a motion path) stays put, and a
message names it. Delete removes them all, and Cmd/Ctrl+G groups them when
they are next to each other under the same parent. Clicking one of the
selected elements without dragging selects just that one.

The inspector lines them up too: align their left, right, top or bottom edges
or their centres, or, with three or more, leave equal gaps between them. It
uses the elements as drawn at the playhead, and the outermost ones set the
edges.

A selected element gets a box with handles:

- **Move:** drag inside the box, or nudge with the arrow keys (1 unit, or 10
  with Shift). Hold Shift while dragging to move along one axis only. Hold Alt
  as you start the drag to move a copy instead; the copy becomes the selection.
- **Snapping:** while you move, the box's edges and centre snap to the edges
  and centres of its sibling elements and the stage, and pink guides show what
  it lined up with. Hold Cmd/Ctrl to move freely.
- **Resize:** drag a corner handle or anywhere along an edge. Hold Shift to
  keep the aspect ratio, and Alt to resize from the centre.
- **Rotate:** drag the rotate handle, or drag just outside any corner. Hold
  Shift to snap to 15° steps.

A straight horizontal or vertical line has no height or width, so it shows
only the handles at its ends: drag one to make the line longer or shorter.
Shift has no height to keep in proportion, so the line keeps its thickness.

The element itself follows a move, resize or rotate as you drag, and the change
is written to the source once when you let go. Escape cancels the drag and puts
it back. A held arrow key moves the element live and writes once when you
release the keys, so a whole nudge is one undo step. An Alt-drag copy shows as
an outline until you let go, because the copy only exists once it's written.
While you resize a shape whose size is written as geometry (a rectangle's
`width`, a circle's `r`), its stroke scales with it during the drag and returns
to its real width when you let go.

The handles' grab areas reach a little past the box, so small shapes stay easy
to grab. On a very small shape the handles move outside it, so you can still
drag the shape itself.

An Alt-drag copy gets fresh ids for the element and everything inside it.
Popkorn refuses to copy a class rule, a `repeat`, a symbol instance, a mask
source, or an element whose siblings use `sibling-index()`, and says why.

Popkorn writes each change where the element is placed in the source: its
geometry (`x`, `cx`, ...) or its `transform`. When an element's transform is
animated, a drag can't write a static position into the animated channel, so
Edit mode moves its wrapper group instead. If there is no wrapper yet, the
first drag adds one around the element. Rotate works the same way: the
wrapper turns, about the same point the element's handles turn around.
A path, group or text is resized through its transform's scale, so when that
transform is animated, resizing it on the canvas needs auto-key (see below);
with auto-key off, change its size in the inspector. Shapes with a size of
their own (a rectangle's `width`, a circle's `r`) resize as usual. An
element that follows a motion path (`offset-path`) can't be dragged; change its
`offset-distance` instead.

When a rule styles several elements (a class, a symbol, or a `repeat`), the
notice tells you how many elements an edit will change.

### Pan and zoom

Scroll to pan. Pinch on a trackpad, or hold Cmd/Ctrl and scroll, to zoom around
the pointer. Cmd/Ctrl and = or - zoom in or out around the centre of the view.
Shift+0 shows the scene at its actual size (100%), Shift+1 fits the stage, and
Shift+2 zooms to the selection. Zoom goes from 2% to 25,600%. Hold Space and
drag, drag with the middle mouse button, or pick the **Hand** tool to pan by
dragging. The zoom readout in the dock shows the zoom level; click it to fit
the stage again. Leaving Edit mode resets the view too.

## Tools

The tool dock sits on the canvas. Each tool has a single-key shortcut, which
works whenever you're not typing in a field.

- **Select (V)** selects and transforms elements.
- **Hand (H)** pans the view.
- **Rectangle (R)**, **Ellipse (O)** and **Line (L)** share a slot in the
  dock. Drag to draw (Shift for a square or circle, Alt to draw out from the
  centre), or click to place a 100-unit shape. New shapes get a visible fill so
  they never land invisible. A line is a stroked two-point path; hold Shift to
  keep it at 45° steps.
- **Pen (P)** draws a path. Click to place a corner point, drag to pull out a
  curve handle, click the first point to close the shape, and press Enter or
  double-click to finish an open path. Escape discards it. A dragged handle is
  mirrored on both sides of its point; hold Alt to move only the outgoing side.
  Hold Shift to keep the new segment, or the handle, at 15° steps. Two points
  close into a shape when a curve joins them. Click an existing path with the
  Pen to edit its points.
- **Text (T)** places a text element where you click and opens it for typing
  on the canvas. Click an existing text with the Text tool to edit it.

### Editing paths and text in place

With the Select tool, double-click a selected path to edit its points on the
canvas, or a selected text element to type its content where it sits. In a
scene without groups one double-click does it; inside a group, the first
double-click selects the shape and the next one opens it. While an element is open, its resize and
rotate handles are hidden and pan and zoom still work. Selecting something
else, switching to an unrelated tool or pressing Escape closes it.

Every new element is a new rule with a unique id, added to the source like
anything your agent writes.

## The inspector

The inspector shows the selected element's properties in sections, and only
the ones that apply to its shape type.

- **Header:** the selector, its type, and layer actions: rename (for `#id`
  rules), bring to front, bring forward, send backward, send to back, group,
  ungroup (for groups), and delete.
- **Several selected:** the inspector shows how many, lists them (click one to
  select only it), and offers group, duplicate, delete, align and equal gaps for
  all of them.
  Reordering and property fields work on one element at a time.
- **Text** (text elements): content, font, size, line height, weight, style,
  alignment and case.
- **Layout:** the shape's geometry, rotation, the raw `transform` and
  `transform-origin`, and the path data `d` for paths.
- **Appearance:** opacity, blend mode, display and `z-index`.
- **Fill** and **Stroke:** add or remove each with the section's button; stroke
  adds width, dash, cap, join and paint order.
- **Effects:** `filter` and `box-shadow` as text.
- **Animation:** for each animation on the element, its duration, delay and
  easing, plus shared direction, fill mode and iteration count.
- **Other:** any remaining declarations, as editable text.

Number fields work like a design tool's: type a value and press Enter, use the
up and down arrow keys (Shift for steps of 10), or drag the field's label left
and right to scrub. Properties with a fixed set of keywords (blend mode, line
cap, font weight, ...) are dropdowns. Fields keep the units you wrote.

### Colours

Click a colour swatch to open the colour picker: a saturation and brightness
area, hue and alpha sliders, and the value as text. Below it are swatches for
the scene's colour variables and every colour already used in the scene, so
staying on palette is one click. When a fill is bound to a variable such as
`var(--accent)`, the picker says so and edits change the variable everywhere;
**Detach** writes the colour on this rule instead. A gradient fill opens in the
same popover.

### Easing

An animation's easing field opens a curve editor: drag the two handles, or pick
a preset (Linear, the CSS eases, Expo out, Back in/out, Bounce out, Elastic out,
and the Hold and Jump steps). With a handle focused, the arrow keys move it in
small steps. Bounce and Elastic are written as `linear()` curves, which have no
handles to drag; edit them as text.

### Scene settings

With nothing selected, the inspector shows the **Scene** panel for `:root`: the
stage width and height, `duration`, clipping, background, and the scene's
custom properties. If the scene has no `:root` rule yet, the first edit adds
one.

## States, symbols and repeats

### States

The inspector's **State** section picks which look you see and edit.

- **Element** offers Default, Hover and Pressed for the selected element.
  Hover and Pressed show the element with its `&:hover` or `&:active` styles.
- Each `@machine` in the scene gets its own picker, listing Default and its
  states. Picking a state holds the whole canvas in it. It stays visible with
  nothing selected.

Only one state shows at a time. Default edits the element's own rule. In any
other state, edits go to that state's block on the rule (`&:hover`,
`&:active` or `&:state(machine.name)`), which is added on the first edit. Each
field shows the value in effect in that state. A value set in the state has a
violet dot; click the dot to remove it, and the default value shows again. A
block whose last value is removed is removed too. Options with a block already
on the rule say **styled**.

While a state other than Default is picked, the canvas refuses to move,
resize or rotate, and says why: set State back to Default to move an element.
Edits in a state stay static even with auto-key on.

The picked state goes back to Default when you select another element (for
Hover and Pressed), load another scene, or leave Edit mode.

### Symbols

An element whose rule has `use:` is an instance of a symbol (`@define`). The
inspector says **Instance of** the symbol, and its selection outline is
violet. Fields show the symbol's values unless the instance sets its own. An
edit writes an override on the instance, marked with the violet dot; click
the dot to go back to the symbol's value. **Reset overrides** removes every
override at once and keeps what the instance adds of its own.

**Go to symbol** edits the `@define` itself, so a change reaches every
instance. The header says how many elements use it, and the canvas keeps the
instance you started from selected. **Back to** returns to the instance.

### Repeats

Selecting any copy of a `repeat` rule edits the rule, so every copy changes.
The header says how many copies there are, and **Count** changes how many. The
inspector can't style one copy on its own; a rule for that copy's id (such as
`#tile-3 { fill: red; }`) written in the code does. A value each copy computes from its index
(`sibling-index()`, `sibling-count()` or `random()`) is marked **varies** and
stays editable as text, and dragging such an element on the canvas is refused
rather than flattening the formula.

## Timeline, keyframes and auto-key

The timeline at the bottom works in both modes. In Edit mode it lists every
layer in the scene, not only animated ones, and highlights the selected
elements' rows; clicking a row selects that element, and Shift- or
Cmd/Ctrl-clicking adds or removes it.

- Drag an animation's bar to shift it in time. Drag either end to make it
  shorter or longer; its keyframes stretch with it.
- Drag a keyframe diamond to move it.
- Click a diamond to open its editor: the value at that keyframe, the easing to
  the next keyframe (or the animation's own easing), and **Delete keyframe**.
  With a diamond focused, Delete or Backspace removes it.
- When one `@keyframes` block drives several elements, the editor warns you and
  offers **Make unique** to give this element its own copy.

You can also add keyframes from the timeline itself.

**Auto-key** is a toggle in the timeline bar, shown in Edit mode and off by
default. Off, an edit changes the element's resting value. On, the values you
change on the selected element (by dragging, or in the inspector) become
keyframes at the playhead, which is how you animate by hand: move the playhead,
change something, repeat. A move, resize or rotate starts from where the
element is at the playhead, so each one adds a keyframe there and the
element's resting values stay as they were.

On the canvas, auto-key only adds keyframes to animations it made itself. An
animation your agent wrote, such as a spin or a bounce, keeps its loop: a move
or rotate goes to the element's wrapper group instead, as with auto-key off,
and a resize through scale is refused. The same goes for an animation that
several elements share.

**Onion skin**, next to Auto-key, shows where things were and where they are
going: while the scene is paused, the three poses 0.1, 0.2 and 0.3 seconds
before the playhead appear in red and the three after it in green, fading with
distance. Elements that never move are left out. It only changes what you see;
nothing is written to the scene or exported.

A scene without `:root { duration }` is as long as its last animation. In Edit
mode you can make room past that: type a later time in the current-time box,
or type a new total in the length field next to it (`4s`, `4500ms`, or a
plain number of seconds). This only changes the view. Nothing is written to
the scene, and loading another scene resets it. A scene that does set a
duration keeps it as the limit, and editing the total rewrites it.

Keying past the end of an animation Edit mode made lengthens that animation
to end at the playhead. Its existing keyframes keep their times. Looping,
shared or agent-written animations can't be keyed past their end.

## Undo

Undo and redo cover every kind of change in one history: canvas and inspector
edits, timeline edits, typing in Scene code, and your agent's edits. A whole
drag, scrub or colour-picker gesture undoes as one step, and so does one agent
turn. Use the buttons in the timeline bar, Cmd/Ctrl+Z to undo, and
Shift+Cmd/Ctrl+Z (or Ctrl+Y) to redo. Inside a text field or the Scene code
editor, those keys undo your typing instead.

Loading an example, a community scene or an import starts a fresh history.

## Edits and your agent

Because everything lands in the source, there is no separate "design" state
for your agent to miss. Your agent reads the current scene at the start of each
request, so it picks up whatever you changed by hand. If an edit would leave
the source unparseable, Popkorn refuses it and shows why rather than writing a
broken scene.

A good rhythm: prompt for the animation, switch to Edit to fix the one shape
that's slightly off or the easing that feels too soft, then switch back and
keep prompting.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| V, H, R, O, L, P, T | Select, Hand, Rectangle, Ellipse, Line, Pen, Text tool |
| Shift-click | Add to or remove from the selection |
| Cmd/Ctrl + A | Select every element at the current level |
| Cmd/Ctrl-click | Select the innermost shape |
| Drag on empty canvas | Select everything the box touches |
| Double-click | Select one level deeper; on a selected path or text, edit it on the canvas |
| Arrow keys (Shift: ×10) | Nudge the selection by 1 unit |
| Delete or Backspace | Delete the selection |
| Cmd/Ctrl + ] | Bring forward |
| Cmd/Ctrl + [ | Send backward |
| Cmd/Ctrl + G | Group the selection |
| Shift + Cmd/Ctrl + G | Ungroup the selected group |
| Escape | Cancel the current drag, shape or pen path, or close an in-place editor; otherwise clear the selection |
| Enter | Finish an open pen path |
| Hold Space + drag | Pan |
| Cmd/Ctrl + scroll, or pinch | Zoom |
| Cmd/Ctrl + = / Cmd/Ctrl + - | Zoom in / out |
| Shift + 0 | Zoom to 100% |
| Shift + 1 | Fit the stage |
| Shift + 2 | Zoom to the selection |
| Shift while dragging | Move along one axis, square or circle when drawing, keep aspect when resizing, 15° steps when rotating or drawing with the Pen, 45° steps for a Line |
| Alt while dragging | Move a copy (hold it as the move starts), resize or draw from the centre, split a Pen handle |
| Cmd/Ctrl while moving | Turn snapping off (press it after the drag starts) |
| Cmd/Ctrl + Z | Undo |
| Shift + Cmd/Ctrl + Z, or Ctrl + Y | Redo |

In number fields, Up and Down step the value (Shift: ×10), Enter applies and
Escape cancels.

## What it doesn't do yet

Edit mode covers the everyday tweaks. Some things are still to come:

- **Several selected elements can't be resized or rotated together,** and
  their properties can't be edited at once. Select one to do that.
- **Ungroup takes apart plain groups only.** One that is scaled, rotated,
  animated, or has its own opacity, mask or states is refused, with the reason.
- **Auto-key keys the selected element's own rule.** Edits with several
  elements selected stay static. Auto-key tells its own animations apart by
  name (`<id>-<property>`, such as `rect-1-transform`), so an animation your
  agent gave the same name is keyed too.
- **A keyed rotate holds its pivot only at its keyframes.** Between two
  keyframes the element can drift a little off its centre, because the turn
  and the position animate separately.
- **The first Hover or Pressed edit on an instance replaces the symbol's.** An
  instance's own `&:hover` block takes the place of the symbol's instead of
  adding to it.
- **Desktop only.**
