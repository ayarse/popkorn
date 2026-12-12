type Entry = { text: string; minified: boolean };

/** Snapshot undo/redo stack for the scene source and its minified flag. DOM-free. */
export class SourceHistory {
  private past: Entry[] = [];
  private future: Entry[] = [];
  private lastKey: string | null = null;
  /** Whether `present` is the minified form, restored with it on undo/redo. */
  minified = false;

  constructor(
    public present: string,
    // NOTE: whole-text snapshots; a diff store would fit far more 200KB imports.
    private readonly maxEntries = 100,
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
    if (!(key && key === this.lastKey && this.past.length))
      this.past.push(this.entry());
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

  private entry(): Entry {
    return { text: this.present, minified: this.minified };
  }

  // Pops `from` into the present, pushing the old present onto `to`.
  private move(from: Entry[], to: Entry[]): string | null {
    const e = from.pop();
    if (e === undefined) return null;
    to.push(this.entry());
    this.present = e.text;
    this.minified = e.minified;
    this.lastKey = null;
    return e.text;
  }

  // Drops the oldest undo entries past either bound.
  private trim() {
    let chars = this.present.length;
    for (const s of this.past) chars += s.text.length;
    while (
      this.past.length &&
      (this.past.length > this.maxEntries || chars > this.maxChars)
    )
      chars -= (this.past.shift() as Entry).text.length;
  }
}
