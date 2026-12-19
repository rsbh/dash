/**
 * SGR mouse reports (`ESC [ < b ; x ; y M` for a press, `m` for a release),
 * which terminals send with modes 1000 and 1006 on. Pure: the stdin wrapper
 * feeds it what it reads.
 */

export type MouseButton = 'left' | 'middle' | 'right';

export type MouseReport =
  | {
      kind: 'press' | 'release';
      button: MouseButton;
      /** The cell, from 0 at the top left. */
      x: number;
      y: number;
      shift: boolean;
      meta: boolean;
      ctrl: boolean;
    }
  | {
      kind: 'wheel';
      direction: 'up' | 'down' | 'left' | 'right';
      x: number;
      y: number;
      shift: boolean;
      meta: boolean;
      ctrl: boolean;
    };

const BUTTONS: readonly (MouseButton | undefined)[] = ['left', 'middle', 'right', undefined];
const WHEEL = ['up', 'down', 'left', 'right'] as const;

// eslint-disable-next-line no-control-regex -- the escape character starts every report
const REPORT = /\u001B\[<(\d+);(\d+);(\d+)([Mm])/g;
/** The start of a report that has not all arrived yet, at the very end of a read. */
// eslint-disable-next-line no-control-regex -- the escape character starts every report
const PARTIAL = /\u001B(?:\[(?:<[\d;]*)?)?$/;

/** One report from its parts, or undefined for one dash does not use (motion, extra buttons). */
export function toReport(
  code: number,
  x: number,
  y: number,
  final: string,
): MouseReport | undefined {
  const mods = { shift: (code & 4) !== 0, meta: (code & 8) !== 0, ctrl: (code & 16) !== 0 };
  const cell = { x: x - 1, y: y - 1 };
  if ((code & 32) !== 0) return undefined; // motion
  if ((code & 128) !== 0) return undefined; // buttons 8 to 11
  if ((code & 64) !== 0) {
    const direction = WHEEL[code & 3];
    return final === 'M' && direction ? { kind: 'wheel', direction, ...cell, ...mods } : undefined;
  }
  const button = BUTTONS[code & 3];
  if (!button) return undefined;
  return { kind: final === 'M' ? 'press' : 'release', button, ...cell, ...mods };
}

/** What was read, in order: text for Ink and mouse reports. */
export type InputPart = string | MouseReport;

/**
 * Splits what was read into text and mouse reports, in the order they came.
 * `rest` is the start of a report cut off at the end of the read: hold it and
 * put it in front of the next read.
 */
export function splitInput(input: string): { parts: InputPart[]; rest: string } {
  const parts: InputPart[] = [];
  const text = (t: string) => {
    if (!t) return;
    const last = parts.at(-1);
    if (typeof last === 'string') parts[parts.length - 1] = last + t;
    else parts.push(t);
  };
  let at = 0;
  for (const match of input.matchAll(REPORT)) {
    text(input.slice(at, match.index));
    at = match.index + match[0].length;
    const report = toReport(Number(match[1]), Number(match[2]), Number(match[3]), match[4]!);
    if (report) parts.push(report);
  }
  const tail = input.slice(at);
  const partial = PARTIAL.exec(tail);
  text(partial ? tail.slice(0, partial.index) : tail);
  return { parts, rest: partial ? partial[0] : '' };
}

/** splitInput with the text joined and the reports apart. */
export function splitReports(input: string): {
  text: string;
  reports: MouseReport[];
  rest: string;
} {
  const { parts, rest } = splitInput(input);
  return {
    text: parts.filter((p) => typeof p === 'string').join(''),
    reports: parts.filter((p) => typeof p !== 'string'),
    rest,
  };
}
