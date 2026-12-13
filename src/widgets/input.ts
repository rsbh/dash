import { useInput, type Key } from 'ink';
import { createContext, useContext } from 'react';

/** Set by the grid around each widget. */
export const WidgetInputContext = createContext({ focused: false, capturesArrows: false });

const ARROW_LETTERS = new Set(['h', 'j', 'k', 'l']);

/** Keys the app handles before any widget: quit, focus movement, refresh and reload. */
export function isGlobalKey(input: string, key: Key, capturesArrows: boolean): boolean {
  if (input === 'q' || input === 'r' || input === 'R' || key.escape || key.tab) return true;
  if (capturesArrows) return false;
  return (
    key.leftArrow || key.rightArrow || key.upArrow || key.downArrow || ARROW_LETTERS.has(input)
  );
}

/**
 * Like Ink's useInput, but only while the widget has focus, and never for
 * global keys. Widgets use this instead of useInput.
 */
export function useWidgetInput(handler: (input: string, key: Key) => void): void {
  const { focused, capturesArrows } = useContext(WidgetInputContext);
  useInput(
    (input, key) => {
      if (!isGlobalKey(input, key, capturesArrows)) handler(input, key);
    },
    { isActive: focused },
  );
}
