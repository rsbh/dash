import { Box, Text } from 'ink';
import { useMemo } from 'react';
import { useTheme } from '../theme/context.js';
import type { RequirementStatus } from '../widgets/requirements.js';
import type { AnyWidgetDef, DataContext, Size, WidgetCtx } from '../widgets/types.js';
import { useResource, type ResourceState } from '../widgets/use-resource.js';

type BodyProps = {
  def: AnyWidgetDef;
  options: unknown;
  focused: boolean;
  size: Size;
  ctx: WidgetCtx;
};

const NO_DATA: ResourceState<undefined> = { status: 'ready', data: undefined, refreshing: false };

/** A widget without a data source: always "ready". */
function PlainBody({ def, ...props }: BodyProps) {
  const { Component } = def;
  return <Component {...props} data={NO_DATA} />;
}

/** A widget with a data source: dash loads it and hands the state to the component. */
function DataBody({ def, dataContext, ...props }: BodyProps & { dataContext: DataContext }) {
  // The body is keyed on the options and the terminal, so this runs once per mount.
  const source = useMemo(
    () => def.data!(props.options, dataContext),
    [def, props.options, dataContext],
  );
  const resource = useResource((signal) => source.load(signal), {
    ctx: props.ctx,
    isEmpty: def.isEmpty,
  });
  const { Component } = def;
  return <Component {...props} data={resource} />;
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

/**
 * The inside of a widget's frame: the "needs" view when its requirements are
 * not met, else the widget, with its data loaded if it has a source.
 */
export function WidgetBody({
  missing,
  dataContext,
  ...props
}: BodyProps & { missing: readonly RequirementStatus[]; dataContext: DataContext }) {
  if (missing.length > 0) return <NeedsView missing={missing} />;
  if (!props.def.data) return <PlainBody {...props} />;
  // Remount, and so reload, when the options or the terminal change.
  const key = `${props.def.type}:${dataContext.adapter.id}:${JSON.stringify(props.options)}`;
  return <DataBody key={key} {...props} dataContext={dataContext} />;
}
