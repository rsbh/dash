/**
 * The stdin Ink reads: the real one without its mouse reports. Ink drops
 * mouse reports itself and offers no way to read them, and a second reader on
 * the real stdin would starve Ink's, so dash reads it here and passes on the
 * rest.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { splitReports, type MouseReport } from './parse.js';

/** What dash needs from the real stdin: process.stdin in a terminal. */
export type SourceStdin = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  ref?: () => unknown;
  unref?: () => unknown;
};

/** How long a report cut off at the end of a read waits for its rest (else it is a key). */
export const PARTIAL_WAIT_MS = 15;

export class MouseStdin extends Readable {
  readonly isTTY: boolean;
  /** Emits `mouse` with each MouseReport. */
  readonly mouse = new EventEmitter();
  private held = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading = false;
  private readonly onData = (chunk: string | Buffer) => this.feed(chunk.toString());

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
    const { text, reports, rest } = splitReports(this.held + chunk);
    this.held = rest;
    if (text) this.push(text);
    for (const report of reports) this.mouse.emit('mouse', report);
    // A lone ESC is most likely the Escape key: it goes on if nothing follows soon.
    if (rest) this.timer = setTimeout(() => this.flush(), PARTIAL_WAIT_MS);
  }

  private flush(): void {
    clearTimeout(this.timer);
    if (this.held) this.push(this.held);
    this.held = '';
  }

  onMouse(listener: (report: MouseReport) => void): () => void {
    this.mouse.on('mouse', listener);
    return () => this.mouse.off('mouse', listener);
  }
}
