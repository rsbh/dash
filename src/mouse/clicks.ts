/**
 * Clicks from presses and releases: a left press and release in one cell is a
 * click, and a second click in that cell soon after is a double-click (the
 * first still counts as a click).
 */
import type { MouseReport } from './parse.js';

export const DOUBLE_CLICK_MS = 400;

export type Click = { kind: 'click' | 'double'; x: number; y: number };

export function clickTracker(
  now: () => number = Date.now,
): (report: MouseReport) => Click | undefined {
  let pressed: { x: number; y: number } | undefined;
  let last: { x: number; y: number; at: number } | undefined;
  return (report) => {
    if (report.kind === 'wheel' || report.button !== 'left') return undefined;
    const { x, y } = report;
    if (report.kind === 'press') {
      pressed = { x, y };
      return undefined;
    }
    const same = pressed?.x === x && pressed.y === y;
    pressed = undefined;
    if (!same) return undefined;
    const at = now();
    if (last && last.x === x && last.y === y && at - last.at <= DOUBLE_CLICK_MS) {
      last = undefined;
      return { kind: 'double', x, y };
    }
    last = { x, y, at };
    return { kind: 'click', x, y };
  };
}
