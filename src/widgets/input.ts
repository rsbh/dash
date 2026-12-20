import { useInput, type Key } from 'ink';
import { createContext, useContext, useEffect, useRef } from 'react';

/** A click, double-click or wheel turn on a widget, at a cell of its content area (0, 0 at the top left). */
export type WidgetMouseEvent =
  | { kind: 'click' | 'double'; x: number; y: number }
  | { kind: 'wheel'; direction: 'up' | 'down'; x: number; y: number };

/** What a widget can do from a mouse handler. */
export type WidgetMouseActions = {
  /**
   * Acts as if Enter was pressed on the widget: bound actions, menus and all. Enter comes a
   * moment later, as a key: `still` runs just before it is read, and false (say, the row it
   * was meant for is no longer selected) drops it.
   */
  pressEnter: (still?: () => boolean) => void;
};

export type WidgetMouseHandler = (event: WidgetMouseEvent, actions: WidgetMouseActions) => void;

/** How the grid reaches one widget's mouse handler. */
export type WidgetMouse = {
  register: (handler: WidgetMouseHandler) => () => void;
  pressEnter: WidgetMouseActions['pressEnter'];
};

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
  /** Mouse events for this widget; absent when dash does not read the mouse. */
  mouse?: WidgetMouse;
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

/**
 * Mouse events on this widget, focused or not. A click also focuses the
 * widget (the app does that); the handler gets the event after.
 */
export function useWidgetMouse(handler: WidgetMouseHandler): void {
  const { mouse } = useContext(WidgetInputContext);
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => mouse?.register((event, actions) => latest.current(event, actions)), [mouse]);
}

/**
 * How a list widget's rows answer the mouse; see useListMouse. A row is
 * whatever the widget selects by: an index, or an id.
 */
export type ListMouse<Row = number> = {
  /** The row drawn at content cell (`x`, `y`), or undefined (a header, a blank, past the end). */
  rowAt: (y: number, x: number) => Row | undefined;
  /** The selected row now. */
  selected: () => Row | undefined;
  /** Selects a row, as the arrow keys would have. */
  select: (row: Row) => void;
  /** One row down (1) or up (-1), as `j` and `k` do. */
  step: (by: 1 | -1) => void;
  /** Whether to leave the mouse alone now (taking text, a menu open). */
  ignore?: () => boolean;
  /**
   * What a row is, beyond where it sits (a project's id): Enter from a click is dropped
   * if, when it is read, the selected row is another item, even at the same place after
   * a refresh. Defaults to the row itself, which suits rows that are already ids.
   */
  idOf?: (row: Row) => unknown;
};

/**
 * Clicks and the wheel for a list: a click selects a row; a click on the row
 * already selected in the focused widget, or a double-click, also presses
 * Enter on it. The wheel moves the selection.
 */
const same = (row: unknown) => row;

export function useListMouse<Row = number>(list: ListMouse<Row>): void {
  const { focused } = useContext(WidgetInputContext);
  // The last click: a double-click is its second half, in the same cell.
  const lastClick = useRef<{ row: Row; x: number; y: number; acted: boolean } | undefined>(
    undefined,
  );
  // The list as last rendered: Enter is read after the click's render, maybe after a
  // refresh, so its check asks the newest list.
  const latest = useRef(list);
  useEffect(() => {
    latest.current = list;
  });
  /** Whether the item at `row` (in this render's list) is still the one selected. */
  const stillOn = (row: Row) => {
    const id = (list.idOf ?? same)(row);
    return () => {
      const now = latest.current;
      const at = now.selected();
      return at !== undefined && (now.idOf ?? same)(at) === id;
    };
  };
  useWidgetMouse((event, { pressEnter }) => {
    if (list.ignore?.()) return;
    if (event.kind === 'wheel') return list.step(event.direction === 'down' ? 1 : -1);
    const first = lastClick.current;
    lastClick.current = undefined;
    if (event.kind === 'click') {
      const row = list.rowAt(event.y, event.x);
      if (row === undefined) return;
      const act = focused && row === list.selected();
      list.select(row);
      lastClick.current = { row, x: event.x, y: event.y, acted: act };
      if (act) pressEnter(stillOn(row));
      return;
    }
    // The row the first click picked, even if the list scrolled since; Enter
    // once per double-click, so not again if that click already pressed it.
    const half = first && first.x === event.x && first.y === event.y ? first : undefined;
    const row = half ? half.row : list.rowAt(event.y, event.x);
    if (row === undefined) return;
    list.select(row);
    // Enter acts on the selection when it is read: drop it if a wheel turn, click or key
    // moved the selection off this row before then.
    if (!half?.acted) pressEnter(stillOn(row));
  });
}
