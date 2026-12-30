import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import { buildSceneGraph } from "@popkorn/player";
import { livePose } from "../components/edit/live-values";
import { moveElement, setDeclaration } from "./source-edits";
import {
  addAnimation,
  addKeyframe,
  autoKeyEdit,
  declarationsAt,
  deleteKeyframe,
  findAnimationFor,
  freePct,
  isAnimatableProperty,
  keyableProperties,
  keyframesUsers,
  makeKeyframesUnique,
  moveKeyframe,
  offsetAtTime,
  propertyEdit,
  readAnimationTimingFunction,
  readKeyframe,
  retimeAnimation,
  setAnimationTimingFunction,
  setKeyframeEasing,
  setSceneDuration,
  upsertKeyframe,
  upsertKeyframeAt,
} from "./timeline-edits";

// Helper: assert ok and return the new source.
function ok(r: ReturnType<typeof retimeAnimation>): string {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.source;
}

// --- retimeAnimation: shorthand ----------------------------------------------

test("retime shorthand: duration + delay, preserving units", () => {
  const src = "#d { animation: spin 2s linear infinite; }";
  const out = ok(
    retimeAnimation(src, "#d", "spin", { duration: 3000, delay: 500 }),
  );
  // duration replaces `2s` in seconds; delay inserted after it (fresh → ms).
  expect(out).toBe("#d { animation: spin 3s 500ms linear infinite; }");
});

test("retime shorthand: replaces existing delay in its own unit", () => {
  const src = "#d { animation: fade 1s 250ms ease; }";
  const out = ok(retimeAnimation(src, "#d", "fade", { delay: 400 }));
  expect(out).toBe("#d { animation: fade 1s 400ms ease; }");
});

test("retime shorthand: targets the matching item in a comma list", () => {
  const src = "#d { animation: spin 2s linear, fade 1s ease; }";
  const out = ok(retimeAnimation(src, "#d", "fade", { duration: 1500 }));
  expect(out).toBe("#d { animation: spin 2s linear, fade 1.5s ease; }");
});

// --- retimeAnimation: longhand -----------------------------------------------

test("retime longhand: rewrites animation-duration in ms", () => {
  const src =
    "#d { animation-name: pulse; animation-duration: 800ms; animation-delay: 0ms; }";
  const out = ok(retimeAnimation(src, "#d", "pulse", { duration: 1200 }));
  expect(out).toContain("animation-duration: 1200ms;");
  expect(out).toContain("animation-name: pulse;");
});

test("retime longhand: inserts an absent property as a new declaration", () => {
  const src = "#d {\n  animation-name: pulse;\n  animation-duration: 800ms;\n}";
  const out = ok(retimeAnimation(src, "#d", "pulse", { delay: 300 }));
  expect(out).toContain("animation-delay: 300ms;");
  // Inserted on its own line, indented like its siblings.
  expect(out).toMatch(/\n {2}animation-delay: 300ms;/);
});

// --- retimeAnimation: :state() rules -----------------------------------------

const stateScene = `#btn {
  type: rect; x: 0; y: 0; width: 40px; height: 40px; fill: #333;
  &:state(door.open) { animation: swing 600ms ease-out; }
  &:state(door.shut) { animation-name: snap; animation-duration: 200ms; }
}`;

test("retime shorthand inside a :state() block", () => {
  const out = ok(
    retimeAnimation(stateScene, "#btn:state(door.open)", "swing", {
      duration: 900,
    }),
  );
  expect(out).toContain("animation: swing 900ms ease-out;");
});

test("retime longhand inside a :state() block", () => {
  const out = ok(
    retimeAnimation(stateScene, "#btn:state(door.shut)", "snap", {
      duration: 350,
    }),
  );
  expect(out).toContain("animation-duration: 350ms;");
});

test("retime: unknown state name errors", () => {
  const r = retimeAnimation(stateScene, "#btn:state(door.ajar)", "swing", {
    duration: 100,
  });
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("ajar");
});

test("retime: selector not found errors", () => {
  const r = retimeAnimation("#a { fill: #f00; }", "#missing", "x", {
    delay: 10,
  });
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("missing");
});

test("retime: a longhand after the shorthand is the one rewritten", () => {
  const src =
    "#d { animation: spin 2s linear, fade 1s; animation-delay: -1s; }";
  const out = ok(retimeAnimation(src, "#d", "fade", { delay: 500 }));
  expect(out).toContain("animation-delay: -1s, 0.5s;");
  expect(out).toContain("animation: spin 2s linear, fade 1s;");
});

test("retime: dragging a repeat copy shifts the shared formula", () => {
  const src = `${KF}#ray { repeat: 3; type: rect; animation: spin 2s; animation-delay: calc(sibling-index() * -0.5s - 1s); }`;
  const drag = (delay: number) =>
    ok(
      retimeAnimation(src, "#ray-2", "spin", {
        delay,
        from: { delay: -2000, duration: 2000 },
      }),
    );
  expect(drag(-1700)).toContain("calc(sibling-index() * -0.5s - 0.7s)");
  expect(drag(-1000)).toContain("calc(sibling-index() * -0.5s)");
  expect(drag(-500)).toContain("calc(sibling-index() * -0.5s + 0.5s)");
  const inline = `${KF}#ray { repeat: 3; type: rect; animation: spin 2s calc(sibling-index() * 100ms) linear; }`;
  expect(
    ok(
      retimeAnimation(inline, "#ray-1", "spin", {
        delay: 300,
        from: { delay: 100, duration: 2000 },
      }),
    ),
  ).toContain("spin 2s calc(sibling-index() * 100ms + 0.2s) linear");
});

test("retime: an instance is retimed on its own rule, a symbol part in its symbol", () => {
  const src = `${KF}@define koi { type: group; animation: spin 2s, fade 1s 200ms; > #tail { type: rect; animation: spin 3s; } }
#koi-1 { use: koi; }`;
  const own = ok(retimeAnimation(src, "#koi-1", "spin", { delay: 500 }));
  expect(own).toContain("animation-delay: 500ms, 200ms;");
  expect(own).toContain("animation: spin 2s, fade 1s 200ms;");
  const node = buildSceneGraph(parse(own)).children[0];
  expect(node.animations.map((a) => a.delay)).toEqual([500, 200]);
  expect(
    ok(retimeAnimation(src, "#koi-1.tail", "spin", { duration: 4000 })),
  ).toContain("animation: spin 4s;");
});

test("retime: an easing or count held in a variable is not taken for a time", () => {
  const src = (animation: string) =>
    `:root { --e0: cubic-bezier(0.1, 0, 0.2, 1); --n: 3; --d: 300ms; }\n${KF}#a { type: rect; animation: ${animation}; }`;
  const drag = (animation: string) =>
    retimeAnimation(src(animation), "#a", "spin", {
      delay: 500,
      from: { delay: 0, duration: 2000 },
    });
  expect(ok(drag("spin 2s var(--e0) 1"))).toContain(
    "spin 2s 500ms var(--e0) 1;",
  );
  expect(ok(drag("spin 2s var(--e0) var(--n) 300ms"))).toContain(
    "spin 2s var(--e0) var(--n) 500ms;",
  );
  expect(ok(drag("spin var(--e0) 2s"))).toContain("spin var(--e0) 2s 500ms;");
  expect(drag("spin 2s var(--d)").ok).toBe(false);
  // On an instance the easing stays out of the delay list.
  const inst = `:root { --e0: ease-in; }\n${KF}@define s { type: rect; animation: spin 2s var(--e0), fade 1s; }\n#i { use: s; }`;
  expect(ok(retimeAnimation(inst, "#i", "fade", { delay: 500 }))).toContain(
    "animation-delay: 0ms, 500ms;",
  );
});

test("a first key on an element with its own clock is refused, not misplaced", () => {
  const r = addAnimation(
    "#g { time-offset: 1s; > #a { type: rect; opacity: 1; } }",
    "#a",
    "opacity",
    1000,
    "0",
  );
  expect(r).toMatchObject({
    ok: false,
    error: expect.stringContaining("time"),
  });
});

test("auto-key: a second path edit starts from the first one's shape", () => {
  const src = "#p { type: path; d: 'M 0 0 L 10 0'; }";
  const edit = (from: string, d: string) => {
    const next = setDeclaration(from, "#p", "d", d);
    if (!next.ok) throw new Error(next.error);
    const r = autoKeyEdit(from, next.source, "#p", { timeMs: 1000 });
    if (!r?.ok) throw new Error("not keyed");
    return r.source;
  };
  const once = edit(src, "'M 0 0 L 50 0'");
  expect(
    declarationsAt(once, "#p", 1000)?.find((x) => x.property === "d")?.value,
  ).toBe("'M 0 0 L 50 0'");
  // Between keys the shape on the canvas is read.
  const node = buildSceneGraph(
    parse("#p { type: path; d: 'M 0 0 L 30 0 A 5 6 0 1 0 9 9 Z'; }"),
  ).children[0];
  expect(
    declarationsAt(once, "#p", 500, livePose(node))?.find(
      (x) => x.property === "d",
    )?.value,
  ).toBe("'M0 0 L30 0 A5 6 0 1 0 9 9 Z'");
});

test("auto-key: writing the static value again still moves the key", () => {
  const src = `#p { type: path; d: 'M0 0L10 0'; animation: p-d 3s linear; }
@keyframes p-d { 0% { d: 'M0 0L10 0'; } 33.33%, 100% { d: 'M0 0L11 0'; } }`;
  const r = autoKeyEdit(src, src, "#p", { timeMs: 1000, wrote: ["d"] });
  if (!r?.ok) throw new Error("not keyed");
  expect(readKeyframe(r.source, "p-d", "d", 0.3333)?.value).toBe("'M0 0L10 0'");
  // Nothing animates it, so nothing changes.
  const still = "#p { type: path; d: 'M0 0L10 0'; }";
  expect(
    autoKeyEdit(still, still, "#p", { timeMs: 1000, wrote: ["d"] }),
  ).toBeNull();
});

// --- moveKeyframe ------------------------------------------------------------

test("moveKeyframe: rewrites a single-selector block", () => {
  const src =
    "@keyframes k { 0% { opacity: 0; } 50% { opacity: 1; } 100% { opacity: 0; } }";
  const out = ok(moveKeyframe(src, "k", 0.5, 0.7));
  expect(out).toContain("70% { opacity: 1; }");
  expect(out).not.toContain("50% { opacity: 1; }");
});

test("moveKeyframe: splits a multi-selector block, rewriting only the match", () => {
  const src = "@keyframes k { 0%, 50% { opacity: 1; } 100% { opacity: 0; } }";
  const out = ok(moveKeyframe(src, "k", 0.5, 0.6));
  expect(out).toContain("0%, 60% { opacity: 1; }");
});

test("moveKeyframe: a drop on another stop lands beside it, on the side it came from", () => {
  const src =
    "@keyframes k { 0% { opacity: 0; } 50% { opacity: 1; } 100% { opacity: 0; } }";
  expect(ok(moveKeyframe(src, "k", 0.5, 1.0))).toContain(
    "99.99% { opacity: 1; }",
  );
  expect(ok(moveKeyframe(src, "k", 0.5, 0))).toContain("0.01% { opacity: 1; }");
});

test("freePct: steps past a run of taken stops toward the origin", () => {
  expect(freePct(50, 20, [50, 49, 48], 0)).toBe(47);
  expect(freePct(50, 80, [50, 51], 0)).toBe(52);
  expect(freePct(40, 20, [50], 0)).toBe(40);
  expect(freePct(50, 49, [50], 0)).toBe(49);
});

test("moveKeyframe: rounds to at most 2 decimals", () => {
  const src = "@keyframes k { 0% { opacity: 0; } 50% { opacity: 1; } }";
  const out = ok(moveKeyframe(src, "k", 0.5, 1 / 3));
  expect(out).toContain("33.33% { opacity: 1; }");
});

test("moveKeyframe: unknown @keyframes errors", () => {
  const r = moveKeyframe("@keyframes k { 0% { opacity: 0; } }", "nope", 0, 0.5);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("nope");
});

// --- offsetAtTime ------------------------------------------------------------

const timing = (o: Partial<Parameters<typeof offsetAtTime>[0]> = {}) => ({
  delay: 0,
  duration: 1000,
  iterationCount: 1,
  direction: "normal" as const,
  ...o,
});
const off = (t: Parameters<typeof offsetAtTime>[0], ms: number) => {
  const r = offsetAtTime(t, ms);
  if ("error" in r) throw new Error(r.error);
  return r.offset;
};

test("offsetAtTime: delay, iterations, direction, end", () => {
  expect(off(timing({ delay: 500 }), 750)).toBeCloseTo(0.25);
  expect(off(timing({ iterationCount: 3 }), 2250)).toBeCloseTo(0.25);
  expect(off(timing({ iterationCount: 2 }), 2000)).toBe(1);
  expect(off(timing({ direction: "reverse" }), 250)).toBeCloseTo(0.75);
  expect(
    off(timing({ iterationCount: 2, direction: "alternate" }), 1250),
  ).toBeCloseTo(0.75);
  expect(
    off(timing({ iterationCount: 2, direction: "alternate-reverse" }), 250),
  ).toBeCloseTo(0.75);
  expect(off(timing({ iterationCount: Infinity }), 5500)).toBeCloseTo(0.5);
  expect(off(timing({ delay: -500 }), 0)).toBeCloseTo(0.5);
});

test("offsetAtTime: rejects outside the active span", () => {
  expect("error" in offsetAtTime(timing({ delay: 500 }), 100)).toBe(true);
  expect("error" in offsetAtTime(timing(), 1500)).toBe(true);
  expect("error" in offsetAtTime(timing({ duration: 0 }), 0)).toBe(true);
});

// --- upsertKeyframe ----------------------------------------------------------

const scene = (anim: string, kf: string) =>
  `#b { type: rect; width: 10px; height: 10px; opacity: 1; animation: ${anim}; }\n${kf}`;

test("upsert: reuses the stop near the time, keeps its other properties", () => {
  const src = scene(
    "f 1s linear",
    "@keyframes f { 0% { opacity: 0; } 50% { opacity: 1; x: 5; } 100% { opacity: 0; } }",
  );
  const out = ok(upsertKeyframe(src, "#b", "f", "opacity", 510, "0.4"));
  expect(out).toContain("50% { opacity: 0.4; x: 5; }");
});

test("upsert: inserts a new stop in sorted position", () => {
  const src = scene(
    "f 1s",
    "@keyframes f {\n  from { opacity: 0; }\n  to { opacity: 1; }\n}",
  );
  const out = ok(upsertKeyframe(src, "#b", "f", "opacity", 250, "0.8"));
  expect(out).toContain(
    "  from { opacity: 0; }\n  25% { opacity: 0.8; }\n  to { opacity: 1; }",
  );
});

test("upsert: adds a property to an existing stop written as `to`", () => {
  const src = scene(
    "f 1s",
    "@keyframes f { from { opacity: 0 } to { opacity: 1 } }",
  );
  const out = ok(upsertKeyframe(src, "#b", "f", "x", 1000, "40"));
  expect(out).toContain("to { opacity: 1; x: 40; }");
});

test("upsert: splits a comma-list stop before editing it", () => {
  const src = scene(
    "f 1s",
    "@keyframes f { 0%, 100% { opacity: 0; } 50% { opacity: 1; } }",
  );
  const out = ok(upsertKeyframe(src, "#b", "f", "opacity", 1000, "0.5"));
  expect(ok(upsertKeyframe(src, "#b", "f", "opacity", 0, "0.5"))).toContain(
    "{ 0% { opacity: 0.5; } 100% { opacity: 0; }",
  );
  expect(out).toContain(
    "@keyframes f { 0% { opacity: 0; } 100% { opacity: 0.5; } 50%",
  );
  expect(out).not.toContain("0%, 100%");
});

test("upsert: maps through delay and alternate iterations", () => {
  const src = scene(
    "f 1s 500ms 2 alternate",
    "@keyframes f { 0% { opacity: 0; } 100% { opacity: 1; } }",
  );
  // 1750ms → 2nd iteration (reversed), 25% in → offset 75%.
  const out = ok(upsertKeyframe(src, "#b", "f", "opacity", 1750, "0.3"));
  expect(out).toContain("75% { opacity: 0.3; }");
});

test("upsert: rejects a time outside the active span", () => {
  const src = scene("f 1s 500ms", "@keyframes f { 0% { opacity: 0; } }");
  const r = upsertKeyframe(src, "#b", "f", "opacity", 200, "1");
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("before");
});

test("upsert: rejects a time-scaled subtree", () => {
  const src = `#g { type: group; time-scale: 2; > #b { type: rect; width: 1px; height: 1px; animation: f 1s; } }
@keyframes f { 0% { opacity: 0; } 100% { opacity: 1; } }`;
  const r = upsertKeyframe(src, "#b", "f", "opacity", 200, "1");
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("scaled");
});

test("upsert: rejects values that would break out of the declaration", () => {
  const src = scene("f 1s", "@keyframes f { 0% { opacity: 0; } }");
  expect(upsertKeyframeAt(src, "f", "opacity", 0, "1; fill: red").ok).toBe(
    false,
  );
});

test("readKeyframe: a transform channel row reads its source declaration", () => {
  const src = scene(
    "f 1s",
    "@keyframes f { 0% { transform: translate(0px, 0px); } 100% { transform: translate(10px, 0px) rotate(5deg); } }",
  );
  expect(readKeyframe(src, "f", "translateX", 1)).toEqual({
    property: "transform",
    value: "translate(10px, 0px) rotate(5deg)",
    easing: null,
  });
});

// --- deleteKeyframe ----------------------------------------------------------

test("delete: removes one property, keeping the stop", () => {
  const src = scene(
    "f 1s",
    "@keyframes f { 0% { opacity: 0; } 50% { opacity: 1; x: 5; } }",
  );
  const out = ok(deleteKeyframe(src, "f", "x", 0.5));
  expect(out).toContain("50% { opacity: 1; }");
});

test("delete: removes a stop that empties, with its easing", () => {
  const src = scene(
    "f 1s",
    "@keyframes f {\n  0% { opacity: 0; }\n  50% {\n    opacity: 1;\n    animation-timing-function: ease-in;\n  }\n  100% { opacity: 0; }\n}",
  );
  const out = ok(deleteKeyframe(src, "f", "opacity", 0.5));
  expect(out).toContain(
    "@keyframes f {\n  0% { opacity: 0; }\n  100% { opacity: 0; }\n}",
  );
});

test("delete: drops one selector of a comma list", () => {
  const src = scene(
    "f 1s",
    "@keyframes f { 0%, 100% { opacity: 0; } 50% { opacity: 1; } }",
  );
  const out = ok(deleteKeyframe(src, "f", "opacity", 1));
  expect(out).toContain(
    "@keyframes f { 0% { opacity: 0; } 50% { opacity: 1; } }",
  );
});

test("delete: refuses to empty the @keyframes", () => {
  const src = scene("f 1s", "@keyframes f { 50% { opacity: 1; } }");
  const r = deleteKeyframe(src, "f", "opacity", 0.5);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("last keyframe");
});

// --- setKeyframeEasing -------------------------------------------------------

test("easing: adds, replaces, holds and removes a per-stop easing", () => {
  const src = scene(
    "f 1s",
    "@keyframes f { 0% { opacity: 0; } 100% { opacity: 1; } }",
  );
  const a = ok(setKeyframeEasing(src, "f", 0, "ease-out"));
  expect(a).toContain(
    "0% { opacity: 0; animation-timing-function: ease-out; }",
  );
  const b = ok(setKeyframeEasing(a, "f", 0, "step-end"));
  expect(b).toContain("animation-timing-function: step-end;");
  expect(readKeyframe(b, "f", "opacity", 0)?.easing).toBe("step-end");
  const c = ok(setKeyframeEasing(b, "f", 0, "cubic-bezier(0.2, 0, 0, 1)"));
  expect(c).toContain("cubic-bezier(0.2, 0, 0, 1)");
  const d = ok(setKeyframeEasing(c, "f", 0, null));
  expect(d).toContain("0% { opacity: 0; }");
});

test("easing: rejects a non-easing and an out-of-range bezier", () => {
  const src = scene("f 1s", "@keyframes f { 0% { opacity: 0; } }");
  expect(setKeyframeEasing(src, "f", 0, "bouncy").ok).toBe(false);
  expect(setKeyframeEasing(src, "f", 0, "cubic-bezier(2, 0, 0, 1)").ok).toBe(
    false,
  );
});

// --- shared @keyframes -------------------------------------------------------

const shared = `#a { type: rect; width: 1px; height: 1px; animation: f 1s; }
#b { type: rect; width: 1px; height: 1px; animation: spin 2s, f 1s; }
@keyframes f { 0% { opacity: 0; } 100% { opacity: 1; } }
@keyframes spin { to { rotate: 90deg; } }`;

test("keyframesUsers lists every rule playing a @keyframes", () => {
  expect(keyframesUsers(shared, "f")).toEqual(["#a", "#b"]);
});

test("makeKeyframesUnique clones and repoints only that rule", () => {
  const out = ok(makeKeyframesUnique(shared, "#b", "f"));
  expect(out).toContain("animation: spin 2s, f-2 1s;");
  expect(out).toContain(
    "#a { type: rect; width: 1px; height: 1px; animation: f 1s; }",
  );
  expect(out).toContain(
    "@keyframes f-2 { 0% { opacity: 0; } 100% { opacity: 1; } }",
  );
  expect(keyframesUsers(out, "f")).toEqual(["#a"]);
  expect(makeKeyframesUnique(out, "#a", "f").ok).toBe(false);
});

// --- addAnimation ------------------------------------------------------------

test("isAnimatableProperty follows the player registry", () => {
  expect(isAnimatableProperty("opacity")).toBe(true);
  expect(isAnimatableProperty("transform")).toBe(true);
  expect(isAnimatableProperty("left")).toBe(true);
  expect(isAnimatableProperty("type")).toBe(false);
  expect(isAnimatableProperty("translateX")).toBe(false);
});

test("addAnimation: start at the static value, hold after, scene duration", () => {
  const src = `:root { width: 100px; height: 100px; duration: 2s; }
#b { type: rect; x: 10; width: 10px; height: 10px; }`;
  const out = ok(addAnimation(src, "#b", "x", 500, "80"));
  expect(out).toContain("animation: b-x 2s linear;");
  expect(out).toContain(
    "@keyframes b-x {\n  0% { x: 10; }\n  25%, 100% { x: 80; }\n}",
  );
});

test("addAnimation: appends to an existing animation list", () => {
  const out = ok(addAnimation(shared, "#a", "x", 400, "5"));
  expect(out).toContain("animation: f 1s, a-x 3s linear;");
  expect(out).toContain("13.33%, 100% { x: 5; }");
});

test("addAnimation: rejects non-animatable and already-animated properties", () => {
  expect(addAnimation(shared, "#a", "type", 400, "circle").ok).toBe(false);
  const r = addAnimation(shared, "#a", "opacity", 400, "0.5");
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("'f'");
});

// --- propertyEdit (auto-key) -------------------------------------------------

test("propertyEdit: auto-key off writes the static declaration", () => {
  const out = ok(
    propertyEdit(shared, "#a", "opacity", "0.5", {
      autoKey: false,
      timeMs: 500,
    }),
  );
  expect(out).toContain("animation: f 1s; opacity: 0.5;");
});

test("propertyEdit: auto-key keys the animation that drives the property", () => {
  expect(findAnimationFor(shared, "#b", "rotate")).toBe("spin");
  expect(findAnimationFor(shared, "#b", "transform")).toBe("spin");
  const out = ok(
    propertyEdit(shared, "#a", "opacity", "0.5", {
      autoKey: true,
      timeMs: 500,
    }),
  );
  expect(out).toContain("50% { opacity: 0.5; }");
});

test("propertyEdit: auto-key starts an animation, or edits statically at 0", () => {
  const a = ok(
    propertyEdit(shared, "#a", "x", "9", { autoKey: true, timeMs: 500 }),
  );
  expect(a).toContain("a-x 3s linear");
  const b = ok(
    propertyEdit(shared, "#a", "x", "9", { autoKey: true, timeMs: 0 }),
  );
  expect(b).toContain("x: 9;");
  expect(b).not.toContain("@keyframes a-x");
});

test("addAnimation: a first animation spans the scene's current length", () => {
  const src = "#r { type: rect; width: 10px; height: 10px; }";
  // Still scene: the working length, so a key at 2s isn't the animation's end.
  expect(ok(addAnimation(src, "#r", "opacity", 2000, "0"))).toContain(
    "animation: r-opacity 3s linear;",
  );
  expect(
    ok(addAnimation(src, "#r", "opacity", 500, "0", { lengthMs: 5000 })),
  ).toContain("10%, 100% { opacity: 0; }");
  expect(
    ok(
      propertyEdit(src, "#r", "opacity", "0", {
        autoKey: true,
        timeMs: 4000,
        lengthMs: 3000,
      }),
    ),
  ).toContain("animation: r-opacity 4s linear;");
});

// --- add keyframe from a layer row -------------------------------------------

const still = `:root { width: 200px; height: 200px; }
#box { type: rect; x: 20; y: 20; width: 50px; height: 50px; fill: #f80; }`;

test("keyableProperties: current values, implicit defaults, keyed ones dropped", () => {
  const list = keyableProperties(still, "#box");
  if (typeof list === "string") throw new Error(list);
  expect(list.map((k) => k.property)).toEqual([
    "translate",
    "x",
    "y",
    "scale",
    "rotate",
    "opacity",
    "fill",
    "width",
    "height",
  ]);
  expect(list.find((k) => k.property === "fill")?.value).toBe("#f80");
  const keyed = ok(addKeyframe(still, "#box", "opacity", "1", 1200));
  const after = keyableProperties(keyed, "#box");
  if (typeof after === "string") throw new Error(after);
  expect(after.some((k) => k.property === "opacity")).toBe(false);
  const bound = keyableProperties(
    "#a { type: rect; width: 1px; height: 1px; opacity: var(--o); }",
    "#a",
  );
  if (typeof bound === "string") throw new Error(bound);
  expect(bound.find((k) => k.property === "opacity")?.disabled).toContain(
    "var()",
  );
});

test("addKeyframe: first key holds the current value from an explicit 0%", () => {
  const out = ok(addKeyframe(still, "#box", "opacity", "1", 1200));
  expect(
    out,
  ).toBe(`${still.replace("fill: #f80;", "fill: #f80; animation: box-opacity 3s linear;")}

@keyframes box-opacity {
  0% { opacity: 1; }
  40%, 100% { opacity: 1; }
}`);
  // At t = 0 it is one stop held over the whole run.
  expect(ok(addKeyframe(still, "#box", "opacity", "1", 0))).toContain(
    "0%, 100% { opacity: 1; }",
  );
  // A second property of the transform family keys into the same animation.
  const rot = ok(addKeyframe(still, "#box", "rotate", "0deg", 600));
  const both = ok(addKeyframe(rot, "#box", "scale", "1", 1500));
  expect(both).toContain("0% { rotate: 0deg; scale: 1; }");
  expect(both).toContain("50%, 100% { scale: 1; }");
  expect(both).not.toContain("@keyframes box-scale");
  // A @keyframes shared with another rule is refused, not silently edited.
  const r = addKeyframe(shared, "#b", "opacity", "1", 500);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("shared");
});

// --- trailing hold ---------------------------------------------------------------

const keyed = (src: string) =>
  ok(addKeyframe(src, "#box", "opacity", "1", 1200));

test("hold: a later key takes over the trailing 100%", () => {
  const out = ok(
    propertyEdit(keyed(still), "#box", "opacity", "0", {
      autoKey: true,
      timeMs: 2000,
    }),
  );
  expect(out).toContain(`@keyframes box-opacity {
  0% { opacity: 1; }
  40% { opacity: 1; }
  66.67%, 100% { opacity: 0; }
}`);
});

test("hold: a key before the last key leaves the hold alone", () => {
  const out = ok(
    propertyEdit(keyed(still), "#box", "opacity", "0.5", {
      autoKey: true,
      timeMs: 600,
    }),
  );
  expect(out).toContain("20% { opacity: 0.5; }");
  expect(out).toContain("40%, 100% { opacity: 1; }");
});

test("hold: an authored 100% in its own block is never moved", () => {
  const src = `#a { type: rect; width: 1px; height: 1px; animation: k 1s; }
@keyframes k { 0% { opacity: 0; } 40% { opacity: 1; } 100% { opacity: 0.2; } }`;
  const out = ok(upsertKeyframeAt(src, "k", "opacity", 0.7, "0.5"));
  expect(out).toContain(
    "40% { opacity: 1; } 70% { opacity: 0.5; } 100% { opacity: 0.2; }",
  );
});

test("hold: deleting the last key hands the hold to the new last key", () => {
  const two = ok(
    upsertKeyframeAt(keyed(still), "box-opacity", "opacity", 0.8, "0"),
  );
  expect(two).toContain("80%, 100% { opacity: 0; }");
  const out = ok(deleteKeyframe(two, "box-opacity", "opacity", 0.8));
  expect(out).toContain(`@keyframes box-opacity {
  0% { opacity: 1; }
  40%, 100% { opacity: 1; }
}`);
});

test("hold: moving a key past the last key moves the hold with it", () => {
  const two = ok(
    upsertKeyframeAt(keyed(still), "box-opacity", "opacity", 0.2, "0"),
  );
  const out = ok(moveKeyframe(two, "box-opacity", 0.2, 0.9));
  expect(out).toContain("40% { opacity: 1; }");
  expect(out).toContain("90%, 100% { opacity: 0; }");
});

test("hold: two properties in one animation hold independently", () => {
  const rot = ok(addKeyframe(still, "#box", "rotate", "0deg", 600));
  const both = ok(addKeyframe(rot, "#box", "scale", "1", 1500));
  expect(both).toContain("20%, 100% { rotate: 0deg; }");
  expect(both).toContain("50%, 100% { scale: 1; }");
  const out = ok(
    propertyEdit(both, "#box", "scale", "2", { autoKey: true, timeMs: 2400 }),
  );
  expect(out).toContain("20%, 100% { rotate: 0deg; }");
  expect(out).toContain("50% { scale: 1; }");
  expect(out).toContain("80%, 100% { scale: 2; }");
  // A hold block shared by two properties splits so only the keyed one moves.
  const shared2 = `#a { type: rect; width: 1px; height: 1px; animation: k 1s; }
@keyframes k { 0% { rotate: 0deg; scale: 1; } 40%, 100% { rotate: 10deg; scale: 1.5; } }`;
  const split = ok(upsertKeyframeAt(shared2, "k", "scale", 0.6, "2"));
  expect(
    split,
  ).toBe(`#a { type: rect; width: 1px; height: 1px; animation: k 1s; }
@keyframes k { 0% { rotate: 0deg; scale: 1; } 40% { scale: 1.5; } 40%, 100% { rotate: 10deg; } 60%, 100% { scale: 2; } }`);
  expect(readKeyframe(split, "k", "rotate", 0.4)?.value).toBe("10deg");
  expect(readKeyframe(split, "k", "scale", 0.4)?.value).toBe("1.5");
});

// --- parser-expanded shorthands ---------------------------------------------

test("border-radius: read, upsert and auto-key through the written shorthand", () => {
  const src = `#b { type: rect; width: 10px; height: 10px; border-radius: 2px; animation: r 1s; }
@keyframes r { 0% { border-radius: 2px; } 100% { border-radius: 8px; } }`;
  expect(readKeyframe(src, "r", "rx", 1)?.property).toBe("border-radius");
  expect(ok(upsertKeyframeAt(src, "r", "border-radius", 1, "6px"))).toContain(
    "100% { border-radius: 6px; }",
  );
  expect(findAnimationFor(src, "#b", "border-radius")).toBe("r");
  expect(isAnimatableProperty("border-radius", "4px")).toBe(true);
  const out = ok(
    propertyEdit(src, "#b", "border-radius", "5px", {
      autoKey: true,
      timeMs: 500,
    }),
  );
  expect(out).toContain("50% { border-radius: 5px; }");
});

// --- animation timing function -----------------------------------------------

const KF =
  "@keyframes spin { to { opacity: 0; } } @keyframes fade { to { opacity: 1; } }\n";

test("timing: shorthand item replaced in place, other items untouched", () => {
  const src = `${KF}#d { animation: spin 2s linear, fade 1s ease-in; }`;
  expect(readAnimationTimingFunction(src, "#d", "fade")).toBe("ease-in");
  const out = ok(
    setAnimationTimingFunction(src, "#d", "fade", "cubic-bezier(0.2, 0, 0, 1)"),
  );
  expect(out).toBe(
    `${KF}#d { animation: spin 2s linear, fade 1s cubic-bezier(0.2, 0, 0, 1); }`,
  );
  expect(readAnimationTimingFunction(out, "#d", "fade")).toBe(
    "cubic-bezier(0.2, 0, 0, 1)",
  );
});

test("timing: shorthand without one gets it after the name", () => {
  const src = `${KF}#d { animation: spin 2s infinite; }`;
  expect(readAnimationTimingFunction(src, "#d", "spin")).toBeNull();
  expect(ok(setAnimationTimingFunction(src, "#d", "spin", "ease-out"))).toBe(
    `${KF}#d { animation: spin ease-out 2s infinite; }`,
  );
});

test("timing: a later longhand wins and expands per animation", () => {
  const src = `${KF}#d { animation: spin 2s, fade 1s; animation-timing-function: linear; }`;
  expect(readAnimationTimingFunction(src, "#d", "fade")).toBe("linear");
  expect(ok(setAnimationTimingFunction(src, "#d", "fade", "ease"))).toBe(
    `${KF}#d { animation: spin 2s, fade 1s; animation-timing-function: linear, ease; }`,
  );
});

test("timing: longhand-only rule gets a longhand inserted", () => {
  const src = `${KF}#d {\n  animation-name: spin, fade;\n  animation-duration: 1s;\n}`;
  expect(ok(setAnimationTimingFunction(src, "#d", "fade", "step-end"))).toBe(
    `${KF}#d {\n  animation-name: spin, fade;\n  animation-timing-function: ease, step-end;\n  animation-duration: 1s;\n}`,
  );
});

test("timing: rejects non-easings and unknown animations", () => {
  const src = `${KF}#d { animation: spin 2s; }`;
  expect(setAnimationTimingFunction(src, "#d", "spin", "bogus").ok).toBe(false);
  expect(setAnimationTimingFunction(src, "#d", "nope", "ease").ok).toBe(false);
});

test("auto-key snaps to the millisecond and the inspector reads the stop at the playhead", () => {
  const src = "#a { type: rect; opacity: 1; }";
  const r = propertyEdit(src, "#a", "opacity", "0.5", {
    autoKey: true,
    timeMs: 1200.2,
  });
  if (!r.ok) throw new Error(r.error);
  expect(r.source).toContain("40%");
  expect(r.source).not.toContain("40.01%");
  const at = (t: number) =>
    declarationsAt(r.source, "#a", t)?.find((d) => d.property === "opacity")
      ?.value;
  expect(at(1200.2)).toBe("0.5");
  expect(at(600)).toBe("1");
});

test("a keyed property between stops reads the live value", () => {
  const src = `#a { type: rect; x: 0px; animation: m 2s linear; }
@keyframes m { 0% { x: 0px; } 100% { x: 100px; } }`;
  const at = (t: number) =>
    declarationsAt(src, "#a", t, () => "50px")?.find((d) => d.property === "x")
      ?.value;
  expect(at(1000)).toBe("50px");
  expect(at(2000)).toBe("100px");
});

test("auto-key: moves at two times key the same rule, no wrapper and no mixed channels", () => {
  const at = (
    src: string,
    sel: string,
    type: string,
    d: [number, number],
    timeMs: number,
    live: Record<string, string>,
  ) => {
    const m = moveElement(src, sel, type, d[0], d[1], (p) => live[p] ?? null);
    if (!m.ok) throw new Error(m.error);
    const r = autoKeyEdit(src, m.source, sel, { timeMs, lengthMs: 5000 });
    if (!r?.ok) throw new Error("not keyed");
    return r.source;
  };
  const head = ":root { width: 800px; height: 600px; duration: 5s; }\n";
  let a = `${head}#p { type: path; d: 'M0 0 L10 10'; transform: translate(100px, 100px) scale(2); }`;
  a = at(a, "#p", "path", [50, 0], 1000, {});
  a = at(a, "#p", "path", [0, 80], 3000, {
    transform: "translate(150px, 100px) scale(2)",
  });
  expect(a).not.toContain("-wrap");
  expect(a).toMatch(
    /20% \{ transform: translate\(150px, 100px\) scale\(2\); \}/,
  );
  expect(a).toMatch(
    /60%[^{]*\{ transform: translate\(150px, 180px\) scale\(2\); \}/,
  );
  expect(a).toContain(
    "#p { type: path; d: 'M0 0 L10 10'; transform: translate(100px, 100px) scale(2);",
  );

  let b = `${head}#r { type: rect; x: 10px; y: 10px; width: 5px; height: 5px; }`;
  b = at(b, "#r", "rect", [50, 0], 1000, {});
  b = at(b, "#r", "rect", [0, 80], 3000, { x: "60px" });
  expect(b).not.toContain("transform");
  expect(b).toMatch(/60%[^{]*\{ y: 90px; \}/);

  // Keyframes another rule plays are left alone: the move goes to a wrapper.
  const c = `${head}@keyframes spin { to { transform: rotate(360deg); } }
#s { type: rect; width: 5px; height: 5px; animation: spin 5s linear infinite; }
#t { type: rect; width: 5px; height: 5px; animation: spin 5s linear infinite; }`;
  const m = moveElement(c, "#s", "rect", 5, 0, () => "rotate(72deg)");
  expect(m.ok && m.source).toContain(
    "#s-wrap {\n  transform: translate(5px, 0px);",
  );
  expect(m.ok && m.source).toContain(
    "@keyframes spin { to { transform: rotate(360deg); } }",
  );
});

// --- keying past a track's end -------------------------------------------------

// Absolute time (ms) of `property`'s key at each stop of `@keyframes name`, given its duration.
function keyTimes(src: string, name: string, durMs: number): number[] {
  const body = src.slice(src.indexOf(`@keyframes ${name}`));
  return [...body.matchAll(/([\d.]+)%/g)]
    .map((m) => (Number(m[1]) / 100) * durMs)
    .filter((t, i, a) => a.indexOf(t) === i);
}

const plain = "#r { type: rect; width: 10px; height: 10px; }";

test("keying past an own track's end stretches it; old keys keep their times", () => {
  let s = ok(
    addAnimation(plain, "#r", "opacity", 1000, "0.5", { lengthMs: 2000 }),
  );
  s = ok(upsertKeyframe(s, "#r", "r-opacity", "opacity", 1500, "0.2"));
  s = ok(upsertKeyframe(s, "#r", "r-opacity", "opacity", 3400, "0.9"));
  expect(s).toContain("animation: r-opacity 3.4s linear;");
  for (const t of [1000, 1500, 3400])
    expect(
      keyTimes(s, "r-opacity", 3400).some((x) => Math.abs(x - t) <= 1),
    ).toBe(true);
  expect(readKeyframe(s, "r-opacity", "opacity", 1)?.value).toBe("0.9");
  s = ok(upsertKeyframe(s, "#r", "r-opacity", "opacity", 5000, "0.1"));
  expect(s).toContain("animation: r-opacity 5s linear;");
  const times = keyTimes(s, "r-opacity", 5000);
  for (const t of [1000, 1500, 3400, 5000])
    expect(times.some((x) => Math.abs(x - t) <= 1)).toBe(true);
  expect(readKeyframe(s, "r-opacity", "opacity", 0.3)?.value).toBe("0.2");
  expect(readKeyframe(s, "r-opacity", "opacity", 0.68)?.value).toBe("0.9");
  expect(readKeyframe(s, "r-opacity", "opacity", 1)?.value).toBe("0.1");
});

test("keying past the end of a shared or looping track is refused", () => {
  const shared = `#a { type: rect; animation: a-x 1s linear; }
#b { type: rect; animation: a-x 1s linear; }
@keyframes a-x { 0% { x: 0; } 100% { x: 10; } }`;
  const r = upsertKeyframe(shared, "#a", "a-x", "x", 2000, "20");
  expect(!r.ok && r.error).toBe("the playhead is past this animation's end");
  const loop = `#a { type: rect; animation: a-x 1s linear 2; }
@keyframes a-x { 0% { x: 0; } 100% { x: 10; } }`;
  const l = upsertKeyframe(loop, "#a", "a-x", "x", 2500, "20");
  expect(!l.ok && l.error).toBe("the playhead is past this animation's end");
  const authored = `#a { type: rect; animation: slide 1s linear; }
@keyframes slide { 0% { x: 0; } 100% { x: 10; } }`;
  expect(upsertKeyframe(authored, "#a", "slide", "x", 2000, "20").ok).toBe(
    false,
  );
});

test("an infinite own track keys any time inside its cycle, never stretches", () => {
  const src = `#a { type: rect; animation: a-x 1s linear infinite; }
@keyframes a-x { 0% { x: 0; } 100% { x: 10; } }`;
  const s = ok(upsertKeyframe(src, "#a", "a-x", "x", 2500, "20"));
  expect(s).toContain("a-x 1s linear infinite");
  expect(s).toContain("50% { x: 20; }");
});

test("auto-key past an own track's end stretches it in one edit", () => {
  let s = ok(
    addAnimation(plain, "#r", "opacity", 1000, "0.5", { lengthMs: 2000 }),
  );
  const next = s.replace("height: 10px;", "height: 10px; opacity: 0.3;");
  const r = autoKeyEdit(s, next, "#r", { timeMs: 4000, lengthMs: 4000 });
  if (!r?.ok) throw new Error("not keyed");
  s = r.source;
  expect(s).toContain("animation: r-opacity 4s linear;");
  expect(readKeyframe(s, "r-opacity", "opacity", 0.25)?.value).toBe("0.5");
  expect(readKeyframe(s, "r-opacity", "opacity", 1)?.value).toBe("0.3");
  // The timeline's add-keyframe menu takes the same path.
  s = ok(addKeyframe(s, "#r", "opacity", "0.7", 6000));
  expect(s).toContain("animation: r-opacity 6s linear;");
  expect(readKeyframe(s, "r-opacity", "opacity", 4 / 6)?.value).toBe("0.3");
});

test("with an authored duration, a track stretches up to it but not past it", () => {
  const src = `:root { width: 100px; height: 100px; duration: 4s; }
#r { type: rect; width: 10px; height: 10px; animation: r-opacity 2s linear; }
@keyframes r-opacity { 50%, 100% { opacity: 0.5; } }`;
  const s = ok(upsertKeyframe(src, "#r", "r-opacity", "opacity", 3000, "0"));
  expect(s).toContain("animation: r-opacity 3s linear;");
  expect(readKeyframe(s, "r-opacity", "opacity", 1 / 3)?.value).toBe("0.5");
  const r = upsertKeyframe(src, "#r", "r-opacity", "opacity", 4500, "0");
  expect(!r.ok && r.error).toBe("the playhead is past the scene's duration");
  expect(ok(setSceneDuration(src, 6500))).toContain("duration: 6.5s;");
  expect(setSceneDuration(plain, 1000).ok).toBe(false);
});

test("a linear() easing goes in and out of the shorthand whole", () => {
  const src = `@keyframes a { 100% { opacity: 0; } }
@keyframes b { 100% { r: 2px; } }
#d { type: circle; animation: a 1s linear(0 0%, 1.1 40%, 1 100%), b 2s ease; }`;
  const out = ok(
    setAnimationTimingFunction(src, "#d", "b", "linear(0 0%, 0.5 20%, 1 100%)"),
  );
  expect(out).toContain(
    "a 1s linear(0 0%, 1.1 40%, 1 100%), b 2s linear(0 0%, 0.5 20%, 1 100%)",
  );
  expect(ok(setAnimationTimingFunction(out, "#d", "b", "ease"))).toBe(src);
});

test("a new track on a symbol instance keeps the symbol's animation", () => {
  const src = `:root { duration: 4s; }
@keyframes spin { to { transform: rotate(360deg); } }
@define s { type: rect; opacity: 0.5; animation: spin 1s linear infinite; }
@define late { type: rect; animation: spin 1s; animation-delay: -1s; }
#i { use: s; }
#j { use: late; }`;
  const r = addAnimation(src, "#i", "opacity", 1000, "1");
  if (!r.ok) throw new Error(r.error);
  expect(r.source).toContain(
    "#i { use: s; animation: spin 1s linear infinite, i-opacity 4s linear; }",
  );
  // The symbol already drives transform, and a longhand can't be copied into a list.
  expect(addAnimation(src, "#i", "transform", 1000, "rotate(5deg)")).toEqual({
    ok: false,
    error:
      "'transform' is already animated by 'spin', which comes from its symbol",
  });
  expect(addAnimation(src, "#j", "opacity", 1000, "1").ok).toBe(false);
});
