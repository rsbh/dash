/**
 * The stdin Ink reads: the real one without its mouse reports. Ink drops
 * mouse reports itself and offers no way to read them, and a second reader on
 * the real stdin would starve Ink's, so dash reads it here and passes on the
 * rest.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { splitInput, type InputPart, type MouseReport } from './parse.js';

/** What dash needs from the real stdin: process.stdin in a terminal. */
export type SourceStdin = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  ref?: () => unknown;
  unref?: () => unknown;
};

/** How long a lone ESC (or ESC [) waits for more before it goes on as the Escape key. */
export const PARTIAL_WAIT_MS = 15;
/**
 * How long the start of a mouse report (ESC [ <) waits for the rest. Nothing
 * else starts that way, so it can wait longer; past this it goes on as text.
 */
export const REPORT_WAIT_MS = 500;

/** Keys the app typed, with the check that must still pass when Ink is about to read them. */
type Typed = { keys: string; still: () => boolean };

export class MouseStdin extends Readable {
  readonly isTTY: boolean;
  /** Emits `mouse` with each MouseReport. */
  readonly mouse = new EventEmitter();
  private held = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading = false;
  /** One decoder for every read, so a character split across two reads stays whole. */
  private readonly decoder = new StringDecoder('utf8');
  private readonly onData = (chunk: string | Buffer) =>
    this.feed(typeof chunk === 'string' ? chunk : this.decoder.write(chunk));
  /** Text and reports not yet delivered, in the order they came. */
  private readonly queue: (InputPart | Typed)[] = [];
  private draining: ReturnType<typeof setImmediate> | undefined;

  constructor(private readonly source: SourceStdin) {
    super({ encoding: 'utf8' });
    this.isTTY = source.isTTY === true;
  }

  override _read(): void {}

  /** Raw mode on the real stdin; dash reads it only while Ink wants keys. */
  setRawMode(mode: boolean): this {
    this.source.setRawMode?.(mode);
    if (mode && !this.reading) {
      this.reading = true;
      this.source.on('data', this.onData);
      this.source.resume();
    } else if (!mode && this.reading) {
      this.reading = false;
      this.source.off('data', this.onData);
      this.source.pause();
      this.flush();
    }
    return this;
  }

  ref(): this {
    this.source.ref?.();
    return this;
  }

  unref(): this {
    this.source.unref?.();
    return this;
  }

  /** Called with each read of the real stdin. Exposed for tests. */
  feed(chunk: string): void {
    clearTimeout(this.timer);
    const { parts, rest } = splitInput(this.held + chunk);
    this.held = rest;
    this.queue.push(...parts);
    this.drain();
    // A lone ESC is most likely the Escape key: it goes on if nothing follows soon.
    if (rest) {
      const wait = rest.startsWith('\u001B[<') ? REPORT_WAIT_MS : PARTIAL_WAIT_MS;
      this.timer = setTimeout(() => this.flush(), wait);
    }
  }

  /**
   * Keys for Ink as if typed, after everything already in the queue. A mouse report whose
   * first half has come but not the rest is not in the queue yet, so it comes after them.
   * `still` runs when the keys reach Ink, after everything before them: false drops them.
   */
  type(keys: string, still?: () => boolean): void {
    this.queue.push(still ? { keys, still } : keys);
    this.drain();
  }

  /**
   * Delivers the queue in order. Ink reads pushed text on the next tick, so a
   * report that follows text waits for that read: a key and a click in one read
   * reach the app in the order they were made.
   */
  private drain(): void {
    if (this.draining) return;
    while (this.queue.length > 0) {
      const part = this.queue.shift()!;
      // Nothing runs between this push and Ink's read (on the next tick), so a check here
      // sees what the keys will act on.
      if (typeof part !== 'string' && 'still' in part) {
        if (!part.still()) continue;
        this.push(part.keys);
      } else if (typeof part !== 'string') {
        this.mouse.emit('mouse', part);
        continue;
      } else this.push(part);
      if (this.queue.length > 0) {
        this.draining = setImmediate(() => {
          this.draining = undefined;
          this.drain();
        });
        return;
      }
    }
  }

  private flush(): void {
    clearTimeout(this.timer);
    const held = this.held;
    this.held = '';
    if (held) this.type(held);
  }

  onMouse(listener: (report: MouseReport) => void): () => void {
    this.mouse.on('mouse', listener);
    return () => this.mouse.off('mouse', listener);
  }
}
