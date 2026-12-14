import { useInput, type Key } from 'ink';
import { createContext, useContext } from 'react';

/** Set by the grid around each widget. */
export const WidgetInputContext = createContext<{
  focused: boolean;
  capturesArrows: boolean;
  /** Keys bound to actions in the config; the app runs those instead of the widget. */
  actionKeys?: ReadonlySet<string>;
  /** The widget is taking text (ctx.setTextEntry): it gets every key. */
  capturesText?: boolean;
  /** Whether it is taking text now, ahead of the next render. */
  takingText?: () => boolean;
}>({ focused: false, capturesArrows: false });

/** The name an action binding uses for a key press: `enter`, `space` or the character. */
export function keyName(input: string, key: Key): string | undefined {
  // Alt+Enter, Ctrl+Space and friends are other keys, not the bound one.
  if (key.ctrl || key.meta) return undefined;
  if (key.return) return 'enter';
  if (input === ' ') return 'space';
  return input.length === 1 ? input : undefined;
}

const ARROW_LETTERS = new Set(['h', 'j', 'k', 'l']);

/** Keys the app handles before any widget: quit, focus movement, refresh, reload and theme. */
export function isGlobalKey(input: string, key: Key, capturesArrows: boolean): boolean {
  if (['q', 'r', 'R', 'T'].includes(input) || key.escape || key.tab) return true;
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
  const { focused, capturesArrows, actionKeys, capturesText, takingText } =
    useContext(WidgetInputContext);
  useInput(
    (input, key) => {
      if (capturesText || takingText?.()) return handler(input, key);
      if (isGlobalKey(input, key, capturesArrows)) return;
      const name = keyName(input, key);
      if (name !== undefined && actionKeys?.has(name)) return;
      handler(input, key);
    },
    { isActive: focused },
  );
}
