import type { TodoItem } from './store.js';

/** A change to the list, as `changes` in the store makes them. */
export type Change = (list: TodoItem[]) => TodoItem[];

/**
 * The list keys act on, ahead of the screen: the last list known, with the
 * changes still being written applied on top. So a key right behind a delete
 * already sees the item gone. The store still applies each change under its
 * lock to the file as it is then.
 */
export class PendingList {
  private base: TodoItem[];
  private readonly writing: Change[] = [];

  constructor(base: TodoItem[]) {
    this.base = base;
  }

  /** The list now: the last one known with the writes in flight on top. */
  current(): TodoItem[] {
    return this.writing.reduce((list, change) => change(list), this.base);
  }

  /**
   * A list read from the file. Ignored while writes are in flight: it may
   * already hold some of them, and replaying one (an advance) would apply it
   * twice. Each write's result, then the reload after the last, take over.
   */
  loaded(list: TodoItem[]): void {
    if (this.writing.length === 0) this.base = list;
  }

  /** `change` is being written. */
  sent(change: Change): void {
    this.writing.push(change);
  }

  /** Its write ended: with the list as written, or without (it failed). */
  settled(change: Change, written?: TodoItem[]): void {
    if (written) this.base = written;
    const at = this.writing.indexOf(change);
    if (at !== -1) this.writing.splice(at, 1);
  }

  /** Without a file: applies `change` at once and returns the new list. */
  apply(change: Change): TodoItem[] {
    this.base = change(this.current());
    return this.base;
  }
}
