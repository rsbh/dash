/**
 * Renders one widget on its own, in a chosen state and size, with fixture
 * data: for widget tests, the contract checks and the playground.
 */
import { Box } from 'ink';
import { render } from 'ink-testing-library';
import { useMemo, useState } from 'react';
import { WidgetBoundary } from '../grid/widget-boundary.js';
import { useReleaseTextEntry } from '../grid/widget-body.js';
import { WidgetFrame } from '../grid/widget-frame.js';
import { builtinThemes } from '../theme/builtins.js';
import { ThemeProvider } from '../theme/context.js';
import {
  WidgetInputContext,
  type WidgetMouse,
  type WidgetMouseEvent,
  type WidgetMouseActions,
  type WidgetMouseHandler,
} from '../widgets/input.js';
import type { AnyWidgetDef, Size, WidgetCtx, WidgetProps } from '../widgets/types.js';
import type { ResourceState } from '../widgets/use-resource.js';
import type { WidgetFixture } from './fixtures.js';

/** The states every widget must render: its data, and loading, empty and error. */
export const PREVIEW_STATES = ['data', 'loading', 'empty', 'error'] as const;
export type PreviewState = (typeof PREVIEW_STATES)[number];

/** The error message the error state shows. */
export const PREVIEW_ERROR = 'Could not load: the fixture failed on purpose';

const noReload = () => {};

/** Changes with the options and the shown state, so a crash in one case doesn't stick to the next. */
function previewKey(options: unknown, data: ResourceState<unknown>): string {
  try {
    return JSON.stringify([options, data]);
  } catch {
    return data.status;
  }
}

/** A context that does nothing, for a widget shown on its own. */
export function previewCtx(id = 'preview'): WidgetCtx {
  return {
    id,
    registerRefresh: () => () => {},
    registerSelect: () => () => {},
    setKeyHints: () => {},
    setSelection: () => {},
    setTextEntry: () => {},
    // A preview opens and copies nothing.
    openUrl: () => Promise.resolve(),
    copy: () => Promise.resolve(),
    openTab: (tab) => Promise.resolve(`opened tab ${tab.name}`),
    tabsUnavailable: () => undefined,
    // A preview acts on no real tab.
    tabs: {
      focus: () => Promise.resolve(true),
      rename: () => Promise.resolve(),
      close: () => Promise.resolve(),
    },
    findProject: () => undefined,
    startWork: () => {},
  };
}

/** The widget's options for a fixture: the example's options with the fixture's on top, parsed. */
export function fixtureOptions(def: AnyWidgetDef, fixture?: WidgetFixture): unknown {
  const raw = { ...def.example.options, ...fixture?.options };
  const parsed = def.options.safeParse(raw);
  if (!parsed.success) {
    const where = fixture ? `fixture ${fixture.name}` : 'example';
    const issue = parsed.error.issues[0];
    throw new Error(
      `${def.type}: the options of the ${where} are invalid: ${issue?.path.join('.') || '(options)'}: ${issue?.message}`,
    );
  }
  return parsed.data;
}

/** The data state to hand the component. A widget without a data source is always ready. */
export function previewData(
  def: AnyWidgetDef,
  state: PreviewState,
  fixture?: WidgetFixture,
): ResourceState<unknown> {
  if (!def.data && state === 'data') return { status: 'ready', data: undefined, refreshing: false };
  switch (state) {
    case 'loading':
      return { status: 'loading' };
    case 'empty':
      return { status: 'empty', refreshing: false };
    case 'error':
      return { status: 'error', error: PREVIEW_ERROR, refreshing: false };
    case 'data':
      return { status: 'ready', data: fixture?.data, refreshing: false };
  }
}

export type PreviewProps = {
  def: AnyWidgetDef;
  options: unknown;
  data: ResourceState<unknown>;
  /** Outer size, frame included, in cells. */
  size: Size;
  focused?: boolean;
  ctx?: WidgetCtx;
  /** Called with what the widget threw while rendering. */
  onError?: (error: Error) => void;
};

/** The widget in its frame, at `size`, as the grid would draw it. */
/** The widget inside the boundary: like the grid's body, it lets go of text entry when it goes away. */
function PreviewBody({
  Component,
  ...props
}: Omit<WidgetProps<unknown, unknown>, 'reload'> & { Component: AnyWidgetDef['Component'] }) {
  useReleaseTextEntry(props.ctx);
  return <Component {...props} reload={noReload} />;
}

export function WidgetPreview({
  def,
  options,
  data,
  size,
  focused = true,
  ctx,
  onError,
}: PreviewProps) {
  const { Component } = def;
  const widgetCtx = ctx ?? previewCtx();
  return (
    <Box width={size.w} height={size.h} position="relative">
      <WidgetFrame
        title={def.title}
        focused={focused}
        rect={{ x: 0, y: 0, w: size.w, h: size.h }}
        minSize={def.minSize}
      >
        {(inner) => (
          <WidgetBoundary onError={onError} resetKey={previewKey(options, data)}>
            <PreviewBody
              Component={Component}
              options={options}
              focused={focused}
              size={inner}
              ctx={widgetCtx}
              data={data}
            />
          </WidgetBoundary>
        )}
      </WidgetFrame>
    </Box>
  );
}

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
