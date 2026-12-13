import type { ReactNode } from 'react';
import type { ZodType } from 'zod';
import type { ActionItem } from '../actions/template.js';

export type KeyHint = {
  key: string;
  label: string;
  /** Why the key does nothing here (for example "needs Rex or Herdr"); shown dimmed. */
  disabled?: string;
};

export type Size = { w: number; h: number };

/** What the grid gives every widget besides its options. */
export type WidgetCtx = {
  id: string;
  /** Refresh interval from the config, in milliseconds. */
  refreshMs?: number;
  /** Registers the function `r` calls while this widget has focus. Returns an unregister function. */
  registerRefresh: (reload: () => void) => () => void;
  /** Replaces this widget's key hints in the footer while it has focus. */
  setKeyHints: (hints: readonly KeyHint[]) => void;
  /**
   * Sets the item actions use for `{{placeholders}}`, such as the highlighted PR
   * (`{ number: 42, branch: 'fix' }`). Undefined when nothing is selected.
   */
  setSelection: (item: ActionItem | undefined) => void;
};

export type WidgetProps<O> = {
  options: O;
  focused: boolean;
  /** Inner size, inside the frame and below the title. */
  size: Size;
  ctx: WidgetCtx;
};

export type WidgetDef<O = unknown> = {
  type: string;
  defaultTitle: string;
  optionsSchema: ZodType<O>;
  Component: (props: WidgetProps<O>) => ReactNode;
  /** Key hints shown while the widget has focus (the widget can change them with ctx.setKeyHints). */
  keyHints?: readonly KeyHint[];
  /** The widget uses arrows and h/j/k/l itself; then only Tab / Shift+Tab move focus. */
  capturesArrows?: boolean;
  /** Smallest inner size the widget can draw in; below it the frame shows "too small". */
  minSize?: Size;
};

// oxlint-disable-next-line typescript/no-explicit-any -- the registry holds widgets with different option types
export type AnyWidgetDef = WidgetDef<any>;

export function defineWidget<O>(def: WidgetDef<O>): WidgetDef<O> {
  return def;
}
