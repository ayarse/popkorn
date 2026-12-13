/** Splice that turns one state into its neighbour: replace `del` chars at `at` with `text`. */
type Entry = { at: number; del: number; text: string; minified: boolean };

// Copies a slice so it doesn't pin the whole old source (V8 sliced strings keep their parent).
const own = (s: string) => (s.length > 12 ? ` ${s}`.slice(1) : s);

/** Splice taking `from` to `to`, by trimming their common prefix and suffix. */
function diff(from: string, to: string, minified: boolean): Entry {
  const max = Math.min(from.length, to.length);
  let p = 0;
  while (p < max && from.charCodeAt(p) === to.charCodeAt(p)) p++;
  let s = 0;
  while (
    s < max - p &&
    from.charCodeAt(from.length - 1 - s) === to.charCodeAt(to.length - 1 - s)
  )
    s++;
  return {
    at: p,
    del: from.length - p - s,
    text: own(to.slice(p, to.length - s)),
    minified,
  };
}

const apply = (s: string, e: Entry) =>
  s.slice(0, e.at) + e.text + s.slice(e.at + e.del);

/** Undo/redo stack for the scene source and its minified flag, stored as splices. DOM-free. */
export class SourceHistory {
  // Each stack's top applies to `present`; each entry below applies to the result above it.
  private past: Entry[] = [];
  private future: Entry[] = [];
  private lastKey: string | null = null;
  /** Whether `present` is the minified form, restored with it on undo/redo. */
  minified = false;

  constructor(
    public present: string,
    private readonly maxEntries = 100,
    // Budget over `present` plus every stored splice's text.
    private readonly maxChars = 8_000_000,
  ) {}

  get canUndo() {
    return this.past.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  /** Records a new present; a change with the same `key` as the last one merges into it. */
  push(next: string, key?: string, minified = this.minified): void {
    if (next === this.present) {
      this.minified = minified;
      return;
    }
    const merge = key && key === this.lastKey && this.past.length;
    const top = merge ? (this.past.pop() as Entry) : null;
    const prev = top ? apply(this.present, top) : this.present;
    this.past.push(diff(next, prev, top ? top.minified : this.minified));
    this.present = next;
    this.minified = minified;
    this.future = [];
    this.lastKey = key ?? null;
    this.trim();
  }

  undo(): string | null {
    return this.move(this.past, this.future);
  }

  redo(): string | null {
    return this.move(this.future, this.past);
  }

  reset(present: string): void {
    this.past = [];
    this.future = [];
    this.present = present;
    this.minified = false;
    this.lastKey = null;
  }

  // Applies the top of `from` to the present, pushing its inverse onto `to`.
  private move(from: Entry[], to: Entry[]): string | null {
    const e = from.pop();
    if (e === undefined) return null;
    to.push({
      at: e.at,
      del: e.text.length,
      text: own(this.present.slice(e.at, e.at + e.del)),
      minified: this.minified,
    });
    this.present = apply(this.present, e);
    this.minified = e.minified;
    this.lastKey = null;
    return this.present;
  }

  // Drops the oldest undo entries past either bound.
  private trim() {
    let chars = this.present.length;
    for (const e of this.past) chars += e.text.length;
    while (
      this.past.length &&
      (this.past.length > this.maxEntries || chars > this.maxChars)
    )
      chars -= (this.past.shift() as Entry).text.length;
  }
}
