/**
 * Asking the terminal for mouse reports, and the source the app reads them
 * from. Reports come in SGR form (1006) for presses, releases and the wheel
 * (1000); motion is left off.
 */
import type { MouseReport } from './parse.js';
import type { MouseStdin } from './stdin.js';

export const REPORTING_ON = '\u001B[?1000h\u001B[?1006h';
export const REPORTING_OFF = '\u001B[?1000l\u001B[?1006l';

/** Where the app gets mouse reports, and how it acts on the terminal. */
export type MouseSource = {
  /** Calls `listener` with each report; returns how to stop. */
  onMouse: (listener: (report: MouseReport) => void) => () => void;
  /** Turns the terminal's mouse reporting on or off. */
  setReporting: (on: boolean) => void;
  /**
   * Sends keys to the app as if they were typed (a click on a hint, or Enter on a row).
   * `still` runs just before the app reads them: false drops them.
   */
  press: (keys: string, still?: () => boolean) => void;
};

/** The real terminal: reports from `stdin`, escape codes to `write`. */
export function terminalMouse(
  stdin: MouseStdin,
  write: (text: string) => void,
): MouseSource & { stop: () => void } {
  let on = false;
  const setReporting = (next: boolean) => {
    if (next === on) return;
    on = next;
    write(next ? REPORTING_ON : REPORTING_OFF);
  };
  return {
    onMouse: (listener) => stdin.onMouse(listener),
    setReporting,
    press: (keys, still) => stdin.type(keys, still),
    /** Leaves the terminal as it was: for exit paths the app's own cleanup may miss. */
    stop: () => setReporting(false),
  };
}
