// Path matching: gives every path a node morphs between one command structure, so a morph is a plain lerp.

import { holdsAtStart } from "../animation/easing.js";
import { pathsCompatible } from "../animation/registry.js";
import type { PathCommand } from "../renderer/types.js";
import { applyCommandsToPath, dropCollapsed } from "./path-parser.js";
import type { SceneNode, StateStyles } from "./types.js";
import { forEachNode } from "./walk.js";

interface Pt {
  x: number;
  y: number;
}
type Seg = [Pt, Pt, Pt]; // control 1, control 2, end
interface Sub {
  start: Pt;
  segs: Seg[];
  closed: boolean;
}

// Paths that already lerp pairwise share a group, so every step hits them alike and their authored pairing survives.
interface Group {
  /** Index of the group's first path. */
  first: number;
  members: number[];
  /** One entry per subpath, each holding that subpath of every member. */
  slots: Sub[][];
}

// NOTE: more detailed paths than this step instead of morphing (matching is quadratic in segments).
const MAX_SUBPATH_SEGMENTS = 4096;
const MAX_TOTAL_SEGMENTS = 100_000;
// Above this many anchors the start-point search samples.
const ALIGN_EXACT = 256;

const mix = (a: Pt, b: Pt, t: number): Pt => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
const line = (a: Pt, b: Pt): Seg => [mix(a, b, 1 / 3), mix(a, b, 2 / 3), b];
const startOf = (s: Sub, i: number): Pt => (i ? s.segs[i - 1][2] : s.start);

/** Drawn subpaths as cubics; every closed one ends with an explicit closing edge. */
function toSubs(commands: PathCommand[]): Sub[] {
  const out: Sub[] = [];
  let cur: Sub | null = null;
  let last: Pt = { x: 0, y: 0 };
  const push = (seg: Seg) => {
    if (!cur) {
      cur = { start: last, segs: [], closed: false };
      out.push(cur);
    }
    cur.segs.push(seg);
    last = seg[2];
  };
  applyCommandsToPath(
    {
      moveTo(x, y) {
        last = { x, y };
        cur = null;
      },
      lineTo: (x, y) => push(line(last, { x, y })),
      bezierCurveTo: (x1, y1, x2, y2, x, y) =>
        push([
          { x: x1, y: y1 },
          { x: x2, y: y2 },
          { x, y },
        ]),
      quadraticCurveTo(cx, cy, x, y) {
        const c = { x: cx, y: cy };
        const end = { x, y };
        push([mix(last, c, 2 / 3), mix(end, c, 2 / 3), end]);
      },
      // Always four cubics, so arcs of any sweep keep the same structure.
      ellipse(cx, cy, rx, ry, rotation, a0, a1) {
        const d = (a1 - a0) / 4;
        const k = (4 / 3) * Math.tan(d / 4);
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        const at = (u: number, v: number): Pt => ({
          x: cx + rx * u * cos - ry * v * sin,
          y: cy + rx * u * sin + ry * v * cos,
        });
        for (let i = 0; i < 4; i++) {
          const [p, q] = [a0 + i * d, a0 + (i + 1) * d];
          push([
            at(Math.cos(p) - k * Math.sin(p), Math.sin(p) + k * Math.cos(p)),
            at(Math.cos(q) + k * Math.sin(q), Math.sin(q) - k * Math.cos(q)),
            at(Math.cos(q), Math.sin(q)),
          ]);
        }
      },
      closePath() {
        if (!cur) return;
        const { start } = cur;
        push(line(last, start));
        (cur as Sub).closed = true;
        last = start;
        cur = null;
      },
    },
    commands,
    (x, y) => {
      last = { x, y };
      if (cur) cur.segs[cur.segs.length - 1][2] = last;
    },
  );
  return out;
}

/** Signed area of the anchor polygon: enough to compare sizes and windings. */
function area(s: Sub): number {
  let a = 0;
  let p = s.start;
  for (const [, , q] of s.segs) {
    a += p.x * q.y - q.x * p.y;
    p = q;
  }
  return (a + p.x * s.start.y - s.start.x * p.y) / 2;
}

function centre(s: Sub): Pt {
  let { x, y } = s.start;
  for (const [, , q] of s.segs) {
    x += q.x;
    y += q.y;
  }
  return { x: x / (s.segs.length + 1), y: y / (s.segs.length + 1) };
}

const reverse = (s: Sub): Sub => ({
  start: startOf(s, s.segs.length),
  segs: s.segs.map((g, i): Seg => [g[1], g[0], startOf(s, i)]).reverse(),
  closed: s.closed,
});

const rotate = (s: Sub, k: number): Sub => ({
  start: startOf(s, k),
  segs: [...s.segs.slice(k), ...s.segs.slice(0, k)],
  closed: s.closed,
});

/** Cut the longest segments until every member has `n`, at the same places in each. */
function subdivide(slot: Sub[], n: number): Sub[] {
  const len = slot[0].segs.map((_, i) =>
    slot.reduce((sum, s) => {
      const [b, c, d] = s.segs[i];
      return sum + dist(startOf(s, i), b) + dist(b, c) + dist(c, d);
    }, 0),
  );
  const pieces = len.map(() => 1);
  for (let extra = n - len.length; extra > 0; extra--) {
    let best = 0;
    for (let i = 1; i < len.length; i++)
      if (len[i] / pieces[i] > len[best] / pieces[best]) best = i;
    pieces[best]++;
  }
  return slot.map((s) => ({
    ...s,
    segs: s.segs.flatMap((seg, i) => {
      const out: Seg[] = [];
      let a = startOf(s, i);
      let [b, c, d] = seg;
      for (let left = pieces[i]; left > 1; left--) {
        const t = 1 / left; // de Casteljau
        const [ab, bc, cd] = [mix(a, b, t), mix(b, c, t), mix(c, d, t)];
        const [abc, bcd] = [mix(ab, bc, t), mix(bc, cd, t)];
        const m = mix(abc, bcd, t);
        out.push([ab, abc, m]);
        [a, b, c] = [m, bcd, cd];
      }
      out.push([b, c, d]);
      return out;
    }),
  }));
}

/** The rotation of closed `b` whose anchors sit closest to `a`'s. */
function bestStart(a: Sub, b: Sub): number {
  const n = b.segs.length;
  const step = Math.ceil(n / ALIGN_EXACT);
  let best = 0;
  let least = Infinity;
  for (let k = 0; k < n; k += step) {
    let cost = 0;
    for (let i = 0; i < n && cost < least; i += step) {
      const p = a.segs[i][2];
      const q = b.segs[(i + k) % n][2];
      cost += (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
    }
    if (cost < least) {
      least = cost;
      best = k;
    }
  }
  return best;
}

const sameShape = (a: Sub[], b: Sub[]): boolean =>
  a.length === b.length &&
  a.every(
    (s, i) => s.closed === b[i].closed && s.segs.length === b[i].segs.length,
  );

function groupPaths(paths: PathCommand[][]): Group[] {
  const groups: (Group & { subs: Sub[][] })[] = [];
  paths.forEach((commands, i) => {
    const subs = toSubs(commands);
    const g = groups.find(
      (g) =>
        pathsCompatible(paths[g.first], commands) && sameShape(g.subs[0], subs),
    );
    if (g) {
      g.members.push(i);
      g.subs.push(subs);
    } else groups.push({ first: i, members: [i], slots: [], subs: [subs] });
  });
  for (const g of groups) {
    g.slots = g.subs[0].map((_, j) => g.subs.map((subs) => subs[j]));
    for (const slot of g.slots) {
      // A path that already returned to its start needs no closing edge.
      const n = slot[0].segs.length;
      if (
        slot[0].closed &&
        n > 1 &&
        slot.every((s) => dist(startOf(s, n - 1), s.start) < 1e-6)
      )
        for (const s of slot) s.segs.pop();
    }
    g.slots.sort((a, b) => Math.abs(area(b[0])) - Math.abs(area(a[0])));
  }
  return groups;
}

/**
 * The same shapes with one command structure (all cubics), in order; null when a
 * path draws nothing or they are too detailed. Neighbours in the list are aligned.
 */
export function matchPaths(paths: PathCommand[][]): PathCommand[][] | null {
  const groups = groupPaths(paths);
  if (groups.some((g) => g.slots.length === 0)) return null;
  const slotCount = Math.max(...groups.map((g) => g.slots.length));
  const native = groups.map((g) => g.slots.length);
  // A subpath with no partner grows from, or shrinks to, its centre.
  groups.forEach((g, i) => {
    for (let j = native[i]; j < slotCount; j++) {
      let donor = -1;
      for (let k = 0; k < groups.length; k++)
        if (
          native[k] > j &&
          (donor < 0 || Math.abs(k - i) < Math.abs(donor - i))
        )
          donor = k;
      const from = groups[donor].slots[j][0];
      const p = centre(from);
      g.slots.push(
        g.members.map(() => ({
          start: p,
          segs: [[p, p, p] as Seg],
          closed: from.closed,
        })),
      );
    }
  });

  const counts = Array.from({ length: slotCount }, (_, j) =>
    Math.max(...groups.map((g) => g.slots[j][0].segs.length)),
  );
  const total = counts.reduce((a, b) => a + b, 0) * paths.length;
  if (Math.max(...counts) > MAX_SUBPATH_SEGMENTS || total > MAX_TOTAL_SEGMENTS)
    return null;

  const placed = new Array<Sub[]>(paths.length);
  groups.forEach((g, i) => {
    // The path just before a group's first one always belongs to an earlier group.
    const prev = i ? placed[g.first - 1] : null;
    if (prev) {
      const [a, b] = [prev[0], g.slots[0][0]];
      const end = (s: Sub) => startOf(s, s.segs.length);
      const flip =
        a.closed && b.closed
          ? area(a) * area(b) < 0
          : dist(a.start, end(b)) + dist(end(a), b.start) <
            dist(a.start, b.start) + dist(end(a), end(b));
      // The whole path turns, so holes keep their winding against the outline.
      if (flip) g.slots = g.slots.map((slot) => slot.map(reverse));
    }
    g.slots = g.slots.map((slot, j) => {
      const cut = subdivide(slot, counts[j]);
      const k = prev && cut[0].closed ? bestStart(prev[j], cut[0]) : 0;
      return k ? cut.map((s) => rotate(s, k)) : cut;
    });
    g.members.forEach((m, v) => {
      placed[m] = g.slots.map((slot) => slot[v]);
    });
  });

  // An open and a closed subpath blend as two open ones.
  const closed = counts.map((_, j) =>
    groups.every((g) => g.slots[j][0].closed),
  );
  return placed.map((subs) =>
    subs.flatMap((s, j): PathCommand[] => [
      { type: "M", x: s.start.x, y: s.start.y },
      ...s.segs.map(
        ([b, c, d]): PathCommand => ({
          type: "C",
          x1: b.x,
          y1: b.y,
          x2: c.x,
          y2: c.y,
          x: d.x,
          y: d.y,
        }),
      ),
      ...(closed[j] ? [{ type: "Z" } as PathCommand] : []),
    ]),
  );
}

interface PathRef {
  get: () => PathCommand[];
  set: (commands: PathCommand[]) => void;
}

const isPath = (v: unknown): v is PathCommand[] =>
  Array.isArray(v) && v.length > 0;

function baseRef(node: SceneNode, property: string): PathRef | null {
  if (property === "d") {
    const live = node.shapeData;
    const base = node.base.shapeData;
    if (live.type !== "path" || base.type !== "path" || !isPath(base.commands))
      return null;
    return {
      get: () => base.commands,
      set: (c) => {
        live.commands = base.commands = c;
        node.outlineLengthDirty = true;
      },
    };
  }
  const live = node.clipPath;
  const base = node.base.clipPath;
  if (live?.type !== "path" || base?.type !== "path" || !isPath(base.commands))
    return null;
  return {
    get: () => base.commands,
    set: (c) => {
      base.commands = c;
      live.commands = c.slice();
    },
  };
}

function matchProperty(
  node: SceneNode,
  property: string,
  warn: (message: string) => void,
): void {
  const base = baseRef(node, property);
  const refs = base ? [base] : [];
  let blends = false;
  let culprit = "";
  const clash = (a: PathRef | null, b: PathRef | null, name: string) => {
    if (!a || !b || pathsCompatible(a.get(), b.get())) return;
    blends = true;
    culprit ||= name;
  };

  const animations = [
    ...node.animations,
    ...node.stateStyles.flatMap((s) => s.animations),
  ];
  for (const anim of animations)
    for (const { property: p, stops } of anim.tracks) {
      if (p !== property) continue;
      const track = stops.map((stop): PathRef | null =>
        isPath(stop.value)
          ? {
              get: () => stop.value as PathCommand[],
              set: (c) => {
                stop.value = c;
              },
            }
          : null,
      );
      for (const r of track) if (r) refs.push(r);
      // Held pairs never blend, so authored drawing swaps stay exactly as written.
      const held = (i: number) =>
        holdsAtStart(stops[i].easing ?? anim.timingFunction);
      for (let i = 0; i < track.length - 1; i++)
        if (!held(i)) clash(track[i], track[i + 1], `@keyframes ${anim.name}`);
      const last = track.length - 1;
      if (stops[0].offset > 0 && !holdsAtStart(anim.timingFunction))
        clash(base, track[0], `@keyframes ${anim.name}`);
      if (stops[last].offset < 1 && !held(last))
        clash(track[last], base, `@keyframes ${anim.name}`);
    }

  const styles: (StateStyles | null)[] = [
    node.hoverStyles,
    node.activeStyles,
    ...node.stateStyles.map((s) => s.styles),
  ];
  for (const s of styles) {
    const overrides = s?.overrides;
    if (!overrides || !isPath(overrides[property])) continue;
    const ref: PathRef = {
      get: () => overrides[property] as PathCommand[],
      set: (c) => {
        overrides[property] = c;
      },
    };
    refs.push(ref);
    if (node.transitions.length || s.transitions?.length)
      clash(base, ref, `#${node.id}`);
  }

  if (!blends) return;
  const matched = matchPaths(refs.map((r) => r.get()));
  if (matched)
    refs.forEach((r, i) => {
      r.set(matched[i]);
      if (property === "d" && dropCollapsed(matched[i]) !== matched[i])
        node.growsSubpaths = true;
    });
  else
    warn(
      `${culprit}: ${property} paths can't be matched (empty or too detailed); the morph steps instead of interpolating.`,
    );
}

/** Rewrites each node's mismatched `d`/`clip-path` endpoints, base included, to one structure. */
export function matchNodePaths(
  root: SceneNode,
  warn: (message: string) => void,
): void {
  forEachNode(root, (node) => {
    if (
      !node.animations.length &&
      !node.stateStyles.length &&
      !node.hoverStyles &&
      !node.activeStyles
    )
      return;
    matchProperty(node, "d", warn);
    matchProperty(node, "clip-path", warn);
  });
}
