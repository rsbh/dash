import { Box } from 'ink';
import { memo, useMemo } from 'react';
import type { DashConfig, WidgetConfig } from '../config/schema.js';
import { ThemeOverride } from '../theme/context.js';
import { WidgetInputContext } from '../widgets/input.js';
import type { ActionItem } from '../actions/template.js';
import type { AnyWidgetDef, KeyHint, WidgetCtx } from '../widgets/types.js';
import { computeLayout, type Rect } from './layout.js';
import { WidgetFrame } from './widget-frame.js';

export type GridProps = {
  config: DashConfig;
  width: number;
  height: number;
  focusedId: string | undefined;
  widgetTypes: readonly AnyWidgetDef[];
  registerRefresh: (id: string, reload: () => void) => () => void;
  setKeyHints: (id: string, hints: readonly KeyHint[]) => void;
  setSelection: (id: string, item: ActionItem | undefined) => void;
};

type CellProps = {
  widget: WidgetConfig;
  def: AnyWidgetDef;
  rect: Rect;
  focused: boolean;
  registerRefresh: GridProps['registerRefresh'];
  setKeyHints: GridProps['setKeyHints'];
  setSelection: GridProps['setSelection'];
};

/** One widget. Memoized, so a refresh in one widget does not redraw the others. */
const Cell = memo(function Cell({
  widget,
  def,
  rect,
  focused,
  registerRefresh,
  setKeyHints,
  setSelection,
}: CellProps) {
  const ctx = useMemo<WidgetCtx>(
    () => ({
      id: widget.id,
      refreshMs: widget.refreshMs,
      registerRefresh: (reload) => registerRefresh(widget.id, reload),
      setKeyHints: (hints) => setKeyHints(widget.id, hints),
      setSelection: (item) => setSelection(widget.id, item),
    }),
    [widget.id, widget.refreshMs, registerRefresh, setKeyHints, setSelection],
  );
  const input = useMemo(
    () => ({
      focused,
      capturesArrows: def.capturesArrows ?? false,
      actionKeys: new Set(Object.keys(widget.actions ?? {})),
    }),
    [focused, def.capturesArrows, widget.actions],
  );
  const { Component } = def;
  return (
    <ThemeOverride overrides={widget.theme}>
      <WidgetInputContext.Provider value={input}>
        <WidgetFrame
          title={widget.title ?? def.defaultTitle}
          focused={focused}
          rect={rect}
          minSize={def.minSize}
        >
          {(size) => <Component options={widget.options} focused={focused} size={size} ctx={ctx} />}
        </WidgetFrame>
      </WidgetInputContext.Provider>
    </ThemeOverride>
  );
});

/** Places every widget of the config in a body of `width` × `height` cells. */
export function Grid({
  config,
  width,
  height,
  focusedId,
  widgetTypes,
  registerRefresh,
  setKeyHints,
  setSelection,
}: GridProps) {
  const layout = useMemo(
    () => computeLayout(config.grid, config.widgets, { width, height }),
    [config, width, height],
  );
  return (
    <Box position="relative" width={width} height={height}>
      {config.widgets.map((widget) => {
        const def = widgetTypes.find((w) => w.type === widget.type);
        const rect = layout.get(widget.id);
        if (!def || !rect) return null;
        return (
          <Cell
            key={widget.id}
            widget={widget}
            def={def}
            rect={rect}
            focused={widget.id === focusedId}
            registerRefresh={registerRefresh}
            setKeyHints={setKeyHints}
            setSelection={setSelection}
          />
        );
      })}
    </Box>
  );
}
