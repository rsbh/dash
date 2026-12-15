import { Box } from 'ink';
import { memo, useCallback, useEffect, useMemo, type ReactNode } from 'react';
import type { Story } from '../start-work/story.js';
import type { DashConfig, WidgetConfig } from '../config/schema.js';
import { ThemeOverride } from '../theme/context.js';
import { WidgetInputContext } from '../widgets/input.js';
import { openTab, tabsUnavailable } from '../actions/run.js';
import { projectForRepo } from '../projects/load.js';
import type { ActionItem } from '../actions/template.js';
import { missingRequirements, type Host } from '../widgets/requirements.js';
import type { WidgetSystem } from '../system/system.js';
import type { AnyWidgetDef, DataContext, KeyHint, WidgetCtx } from '../widgets/types.js';
import { computeLayout, type Rect } from './layout.js';
import { WidgetBody, type WidgetState } from './widget-body.js';
import { WidgetBoundary } from './widget-boundary.js';
import { WidgetFrame } from './widget-frame.js';

export type GridProps = {
  config: DashConfig;
  width: number;
  height: number;
  focusedId: string | undefined;
  widgetTypes: readonly AnyWidgetDef[];
  /** The machine, for checking each widget's requirements. */
  host: Host;
  /** How widgets load data: programs, the network, the terminal. */
  dataContext: DataContext;
  /** Opening links and copying, for widgets. */
  system: WidgetSystem;
  registerRefresh: (id: string, reload: () => void) => () => void;
  /** How `dash ctl select` reaches a widget's rows; see WidgetCtx.registerSelect. */
  registerSelect?: (id: string, select: (key: string) => boolean) => () => void;
  /** Told what each widget shows (loading, ready, …), for `dash ctl status`. */
  reportState?: (id: string, state: WidgetState) => void;
  /** The widget shown alone over the whole body; the others stay loaded, hidden. */
  zoomedId?: string;
  setKeyHints: (id: string, hints: readonly KeyHint[]) => void;
  setSelection: (id: string, item: ActionItem | undefined) => void;
  /** The widget taking text, which gets every key; undefined when none is. */
  textEntryId: string | undefined;
  /** The widget taking text now, ahead of the next render (keys can come faster). */
  textEntryNow?: () => string | undefined;
  setTextEntry: (id: string, active: boolean) => void;
  /** Starts work on a story from a widget. */
  startWork?: (story: Story) => void;
  /** Drawn over the widgets, centered (a dialog). */
  overlay?: { node: ReactNode; width: number };
  /** No widget gets keys (a dialog has them). */
  inputBlocked?: boolean;
};

const noStartWork = () => {};
const noRegister = () => () => {};
const noReport = () => {};

type CellProps = {
  widget: WidgetConfig;
  def: AnyWidgetDef;
  rect: Rect;
  focused: boolean;
  host: Host;
  dataContext: DataContext;
  system: WidgetSystem;
  registerRefresh: GridProps['registerRefresh'];
  registerSelect: NonNullable<GridProps['registerSelect']>;
  reportState: NonNullable<GridProps['reportState']>;
  /** Hidden behind a zoomed widget: still mounted, so it keeps its data and selection. */
  hidden: boolean;
  setKeyHints: GridProps['setKeyHints'];
  setSelection: GridProps['setSelection'];
  capturesText: boolean;
  textEntryNow?: GridProps['textEntryNow'];
  setTextEntry: GridProps['setTextEntry'];
  startWork: (story: Story) => void;
  inputBlocked: boolean;
};

/** One widget. Memoized, so a refresh in one widget does not redraw the others. */
const Cell = memo(function Cell({
  widget,
  def,
  rect,
  focused,
  host,
  dataContext,
  system,
  registerRefresh,
  registerSelect,
  reportState,
  hidden,
  setKeyHints,
  setSelection,
  capturesText,
  textEntryNow,
  setTextEntry,
  startWork,
  inputBlocked,
}: CellProps) {
  const missing = useMemo(
    () =>
      missingRequirements(
        def.requiresFor ? { ...def, requires: def.requiresFor(widget.options) } : def,
        host,
      ),
    [def, host, widget.options],
  );
  // A crashed widget gets another try with a new type or options (a config
  // save). By identity, not JSON: options may hold a bigint.
  const resetKey = useMemo(
    () => ({ type: def.type, options: widget.options }),
    [def.type, widget.options],
  );
  // Stable while the cell lives (a new refresh interval makes a new ctx), so
  // the body releases text entry only when its view really goes away.
  const textEntry = useCallback(
    (active: boolean) => setTextEntry(widget.id, active),
    [widget.id, setTextEntry],
  );
  const ctx = useMemo<WidgetCtx>(
    () => ({
      id: widget.id,
      refreshMs: widget.refreshMs,
      registerRefresh: (reload) => registerRefresh(widget.id, reload),
      registerSelect: (select) => registerSelect(widget.id, select),
      setKeyHints: (hints) => setKeyHints(widget.id, hints),
      setSelection: (item) => setSelection(widget.id, item),
      setTextEntry: textEntry,
      openUrl: system.openUrl,
      copy: system.copy,
      openTab: (tab) => openTab(dataContext.adapter, tab),
      tabsUnavailable: () => tabsUnavailable(dataContext.adapter),
      tabs: {
        focus: (ref) => dataContext.adapter.focus(ref),
        rename: (ref, name) => dataContext.adapter.renameTab(ref, name),
        close: (ref) => dataContext.adapter.closeTab(ref),
      },
      findProject: ({ repo }) => projectForRepo(dataContext.projects.projects(), repo),
      startWork,
    }),
    [
      widget.id,
      widget.refreshMs,
      registerRefresh,
      registerSelect,
      setKeyHints,
      setSelection,
      textEntry,
      system,
      dataContext.adapter,
      dataContext.projects,
      startWork,
    ],
  );
  const onState = useCallback(
    (state: WidgetState) => reportState(widget.id, state),
    [widget.id, reportState],
  );
  const onCrash = useCallback(() => reportState(widget.id, 'error'), [widget.id, reportState]);
  const onTooSmall = useCallback(
    () => reportState(widget.id, 'too_small'),
    [widget.id, reportState],
  );
  // A widget that goes away (config reload) stops taking text.
  useEffect(() => () => setTextEntry(widget.id, false), [widget.id, setTextEntry]);
  const input = useMemo(
    () => ({
      // A dialog over the grid has the keys; the frame still shows the focus.
      focused: focused && !inputBlocked,
      capturesArrows: def.capturesArrows ?? false,
      actionKeys: new Set(Object.keys(widget.actions ?? {})),
      capturesText: focused && capturesText,
      takingText: () => focused && textEntryNow?.() === widget.id,
    }),
    [
      focused,
      inputBlocked,
      def.capturesArrows,
      widget.actions,
      capturesText,
      textEntryNow,
      widget.id,
    ],
  );
  return (
    <Box display={hidden ? 'none' : 'flex'}>
      <ThemeOverride overrides={widget.theme}>
        <WidgetInputContext.Provider value={input}>
          <WidgetFrame
            title={widget.title ?? def.title}
            focused={focused}
            rect={rect}
            minSize={def.minSize}
            onTooSmall={onTooSmall}
          >
            {(size) => (
              <WidgetBoundary resetKey={resetKey} onError={onCrash}>
                <WidgetBody
                  def={def}
                  options={widget.options}
                  focused={focused}
                  size={size}
                  ctx={ctx}
                  missing={missing}
                  dataContext={dataContext}
                  onState={onState}
                />
              </WidgetBoundary>
            )}
          </WidgetFrame>
        </WidgetInputContext.Provider>
      </ThemeOverride>
    </Box>
  );
});

/** Places every widget of the config in a body of `width` × `height` cells. */
export function Grid({
  config,
  width,
  height,
  focusedId,
  widgetTypes,
  host,
  dataContext,
  system,
  registerRefresh,
  registerSelect = noRegister,
  reportState = noReport,
  zoomedId,
  setKeyHints,
  setSelection,
  textEntryId,
  textEntryNow,
  setTextEntry,
  startWork = noStartWork,
  overlay,
  inputBlocked = false,
}: GridProps) {
  const zoomed = config.widgets.some((w) => w.id === zoomedId) ? zoomedId : undefined;
  const layout = useMemo(
    () => computeLayout(config.grid, config.widgets, { width, height }),
    [config, width, height],
  );
  const full = useMemo(() => ({ x: 0, y: 0, w: width, h: height }), [width, height]);
  return (
    <Box position="relative" width={width} height={height}>
      {config.widgets.map((widget) => {
        const def = widgetTypes.find((w) => w.type === widget.type);
        const placed = layout.get(widget.id);
        if (!def || !placed) return null;
        const rect = widget.id === zoomed ? full : placed;
        return (
          <Cell
            key={widget.id}
            widget={widget}
            def={def}
            rect={rect}
            focused={widget.id === focusedId}
            host={host}
            dataContext={dataContext}
            system={system}
            registerRefresh={registerRefresh}
            registerSelect={registerSelect}
            reportState={reportState}
            hidden={zoomed !== undefined && widget.id !== zoomed}
            setKeyHints={setKeyHints}
            setSelection={setSelection}
            capturesText={widget.id === textEntryId}
            textEntryNow={textEntryNow}
            setTextEntry={setTextEntry}
            startWork={startWork}
            inputBlocked={inputBlocked}
          />
        );
      })}
      {overlay ? (
        <Box
          position="absolute"
          left={Math.max(0, Math.floor((width - overlay.width) / 2))}
          top={Math.min(1, Math.max(0, height - 12))}
        >
          {overlay.node}
        </Box>
      ) : null}
    </Box>
  );
}
