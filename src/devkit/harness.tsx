/**
 * Renders one widget on its own, in a chosen state and size, with fixture
 * data: for widget tests, the contract checks and the playground.
 */
import { Box } from 'ink';
import { render } from 'ink-testing-library';
import { WidgetBoundary } from '../grid/widget-boundary.js';
import { WidgetFrame } from '../grid/widget-frame.js';
import { builtinThemes } from '../theme/builtins.js';
import { ThemeProvider } from '../theme/context.js';
import { WidgetInputContext } from '../widgets/input.js';
import type { AnyWidgetDef, Size, WidgetCtx } from '../widgets/types.js';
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
    setKeyHints: () => {},
    setSelection: () => {},
    setTextEntry: () => {},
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
            <Component
              options={options}
              focused={focused}
              size={inner}
              ctx={widgetCtx}
              data={data}
              reload={noReload}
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
};

/** Renders a widget for a test: in its frame, with fixture options and data. */
export function renderWidget(def: AnyWidgetDef, options: RenderWidgetOptions = {}) {
  // Focused, as in the grid, so keys written to stdin reach useWidgetInput.
  const input = { focused: true, capturesArrows: def.capturesArrows ?? false };
  const {
    fixture,
    state = 'data',
    size = { w: 60, h: 12 },
    theme = 'default',
    monochrome,
  } = options;
  return render(
    <ThemeProvider name={theme} theme={builtinThemes.get(theme)!} monochrome={monochrome}>
      <WidgetInputContext.Provider value={input}>
        <WidgetPreview
          def={def}
          options={fixtureOptions(def, fixture)}
          data={previewData(def, state, fixture)}
          size={size}
        />
      </WidgetInputContext.Provider>
    </ThemeProvider>,
  );
}
