import { Box, Text } from 'ink';
import { useEffect, useMemo, useState } from 'react';
import { useTheme } from '../theme/context.js';
import type { RequirementStatus } from '../widgets/requirements.js';
import type { AnyWidgetDef, DataContext, Size, WidgetCtx } from '../widgets/types.js';
import { useResource, type ResourceState } from '../widgets/use-resource.js';

/** What a widget shows, for `dash ctl status`. */
export type WidgetState = 'loading' | 'ready' | 'empty' | 'error' | 'needs' | 'too_small';

type BodyProps = {
  def: AnyWidgetDef;
  options: unknown;
  focused: boolean;
  size: Size;
  ctx: WidgetCtx;
  /** Told what the widget shows whenever that changes. */
  onState?: (state: WidgetState) => void;
};

const NO_DATA: ResourceState<undefined> = { status: 'ready', data: undefined, refreshing: false };
const noReload = () => {};

/**
 * A widget that takes text stops when its view goes away: a crash, too small,
 * new options. Only then: `ctx.setTextEntry` stays the same while the view
 * lives, even when other parts of ctx change.
 */
export function useReleaseTextEntry(ctx: WidgetCtx) {
  const { setTextEntry } = ctx;
  useEffect(() => () => setTextEntry(false), [setTextEntry]);
}

/** A widget without a data source: always "ready". */
function PlainBody({ def, onState, ...props }: BodyProps) {
  useReleaseTextEntry(props.ctx);
  useEffect(() => onState?.('ready'), [onState]);
  const { Component } = def;
  return <Component {...props} data={NO_DATA} reload={noReload} />;
}

/** A widget with a data source: dash loads it and hands the state to the component. */
function DataBody({
  def,
  dataContext,
  onState,
  ...props
}: BodyProps & { dataContext: DataContext }) {
  useReleaseTextEntry(props.ctx);
  // The body is keyed on the options and the terminal, so this runs once per mount.
  const source = useMemo(
    () => def.data!(props.options, dataContext),
    [def, props.options, dataContext],
  );
  const resource = useResource((signal) => source.load(signal), {
    ctx: props.ctx,
    isEmpty: def.isEmpty,
  });
  const { reload } = resource;
  useEffect(() => source.subscribe?.(reload), [source, reload]);
  useEffect(() => onState?.(resource.status), [onState, resource.status]);
  const { Component } = def;
  return <Component {...props} data={resource} reload={resource.reload} />;
}

/** What is missing and how to fix each, in place of a widget that cannot load. */
export function NeedsView({ missing }: { missing: readonly RequirementStatus[] }) {
  const ui = useTheme();
  return (
    <Box flexDirection="column">
      <Text color={ui.color.warning} bold={ui.monochrome} wrap="truncate">
        Needs {missing.map((m) => m.name).join(', ')}
      </Text>
      {missing.map((m) => (
        <Text
          key={`${m.kind}:${m.name}`}
          color={ui.color.muted}
          dimColor={ui.monochrome}
          wrap="wrap"
        >
          {m.name}: {m.fix}
        </Text>
      ))}
    </Box>
  );
}

/** Counts how often any of `values` changed (by identity) since the first render. */
function useChangeCount(values: readonly unknown[]): number {
  const [state, setState] = useState({ values, count: 0 });
  if (values.length !== state.values.length || values.some((v, i) => v !== state.values[i])) {
    const next = { values, count: state.count + 1 };
    setState(next);
    return next.count;
  }
  return state.count;
}

/**
 * The inside of a widget's frame: the "needs" view when its requirements are
 * not met, else the widget, with its data loaded if it has a source.
 */
export function WidgetBody({
  missing,
  dataContext,
  ...props
}: BodyProps & { missing: readonly RequirementStatus[]; dataContext: DataContext }) {
  // New options (a config save) or a new data context (new terminal settings,
  // even for the same adapter) remount the source: it loads again, and the old
  // request is aborted. Compared by identity: options may hold values JSON
  // cannot write, such as a bigint.
  const generation = useChangeCount([props.def, props.options, dataContext]);
  const { onState } = props;
  const needs = missing.length > 0;
  useEffect(() => {
    if (needs) onState?.('needs');
  }, [needs, onState]);
  if (needs) return <NeedsView missing={missing} />;
  if (!props.def.data) return <PlainBody {...props} />;
  return <DataBody key={generation} {...props} dataContext={dataContext} />;
}
