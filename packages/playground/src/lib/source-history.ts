/** Snapshot undo/redo stack for the scene source. DOM-free. */
export class SourceHistory {
  private past: string[] = [];
  private future: string[] = [];
  private lastKey: string | null = null;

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
  push(next: string, key?: string): void {
    if (next === this.present) return;
    if (!(key && key === this.lastKey && this.past.length))
      this.past.push(this.present);
    this.present = next;
    this.future = [];
    this.lastKey = key ?? null;
    this.trim();
  }

  undo(): string | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(this.present);
    this.present = prev;
    this.lastKey = null;
    return prev;
  }

  redo(): string | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.present);
    this.present = next;
    this.lastKey = null;
    return next;
  }

  reset(present: string): void {
    this.past = [];
    this.future = [];
    this.present = present;
    this.lastKey = null;
  }

  // Drops the oldest undo entries past either bound.
  private trim() {
    let chars = this.present.length;
    for (const s of this.past) chars += s.length;
    while (
      this.past.length &&
      (this.past.length > this.maxEntries || chars > this.maxChars)
    )
      chars -= (this.past.shift() as string).length;
  }
}
