/**
 * Renders one widget on its own, in a chosen state and size, with fixture
 * data: for widget tests, the contract checks and the playground.
 */
import { render } from 'ink-testing-library';
import { useMemo, useState } from 'react';
import { builtinThemes } from '../theme/builtins.js';
import { ThemeProvider } from '../theme/context.js';
import {
  WidgetInputContext,
  type WidgetMouse,
  type WidgetMouseEvent,
  type WidgetMouseActions,
  type WidgetMouseHandler,
} from '../widgets/input.js';
import type { Size, WidgetCtx, AnyWidgetDef } from '../widgets/types.js';
import type { WidgetFixture } from './fixtures.js';
import {
  fixtureOptions,
  previewCtx,
  previewData,
  WidgetPreview,
  type PreviewState,
} from './preview.js';

export {
  fixtureOptions,
  PREVIEW_ERROR,
  PREVIEW_STATES,
  previewCtx,
  previewData,
  WidgetPreview,
  type PreviewProps,
  type PreviewState,
} from './preview.js';

export type RenderWidgetOptions = {
  fixture?: WidgetFixture;
  state?: PreviewState;
  size?: Size;
  /** A built-in theme name. Defaults to `default`. */
  theme?: string;
  monochrome?: boolean;
  /** Context methods to use instead of the do-nothing ones, such as a recording openTab. */
  ctx?: Partial<Omit<WidgetCtx, 'setTextEntry'>>;
  /** Whether the widget has focus, as in the grid. Defaults to true. */
  focused?: boolean;
};

/** Where a test's mouse events go: the widget's useWidgetMouse handler. */
function mouseLink(pressEnter: WidgetMouseActions['pressEnter']) {
  let handler: WidgetMouseHandler | undefined;
  return {
    pressEnter,
    attach: (next: WidgetMouseHandler) => {
      handler = next;
      return () => {
        if (handler === next) handler = undefined;
      };
    },
    send: (event: WidgetMouseEvent) => handler?.(event, { pressEnter }),
  };
}
type MouseLink = ReturnType<typeof mouseLink>;

/** Renders a widget for a test: in its frame, with fixture options and data. */
export function renderWidget(def: AnyWidgetDef, options: RenderWidgetOptions = {}) {
  let enters = 0;
  let stdin: { write: (data: string) => void } | undefined;
  // Enter from a click arrives as a key, as in dash.
  const link = mouseLink((still) => {
    if (still && !still()) return;
    enters += 1;
    stdin?.write('\r');
  });
  const instance = render(<RenderedWidget def={def} options={options} link={link} />);
  stdin = instance.stdin;
  return {
    ...instance,
    /** How often a mouse event pressed Enter (an unfocused widget does not get the key). */
    enters: () => enters,
    /** Plays a click, double-click or wheel turn at a cell of the widget's content. */
    mouse: link.send,
  };
}

/**
 * Focused, as in the grid, so keys written to stdin reach useWidgetInput; and
 * while the widget takes text it gets every key, as in dash.
 */
function RenderedWidget({
  def,
  options,
  link,
}: {
  def: AnyWidgetDef;
  options: RenderWidgetOptions;
  link: MouseLink;
}) {
  const {
    fixture,
    state = 'data',
    size = { w: 60, h: 12 },
    theme = 'default',
    monochrome,
    ctx: overrides,
    focused = true,
  } = options;
  const [typing, setTyping] = useState(false);
  const ctx = useMemo(
    () => ({ ...previewCtx(def.type), ...overrides, setTextEntry: setTyping }),
    [def.type, overrides],
  );
  const mouse = useMemo<WidgetMouse>(
    () => ({
      register: link.attach,
      pressEnter: link.pressEnter,
    }),
    [link],
  );
  const input = useMemo(
    () => ({
      focused,
      capturesArrows: def.capturesArrows ?? false,
      capturesText: focused && typing,
      mouse,
    }),
    [focused, def.capturesArrows, typing, mouse],
  );
  return (
    <ThemeProvider name={theme} theme={builtinThemes.get(theme)!} monochrome={monochrome}>
      <WidgetInputContext.Provider value={input}>
        <WidgetPreview
          def={def}
          options={fixtureOptions(def, fixture)}
          data={previewData(def, state, fixture)}
          size={size}
          ctx={ctx}
          focused={focused}
        />
      </WidgetInputContext.Provider>
    </ThemeProvider>
  );
}
