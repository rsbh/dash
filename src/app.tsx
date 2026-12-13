import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Footer } from './components/footer.js';
import { Header } from './components/header.js';
import { formatIssue, type ConfigIssue } from './config/load.js';
import type { ConfigSource } from './config/source.js';
import type { DashConfig } from './config/schema.js';
import { cycleFocus, moveFocus, type Direction } from './grid/focus.js';
import { Grid } from './grid/grid.js';
import { computeLayout } from './grid/layout.js';
import { widgetTypes as builtInTypes } from './widgets/registry.js';
import type { AnyWidgetDef, KeyHint } from './widgets/types.js';

/** Fallbacks for streams that do not report a size (tests, some pipes). */
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
/** Header and footer each take two lines (text and a border). */
const CHROME_ROWS = 4;

const QUIT: KeyHint = { key: 'q', label: 'quit' };
const GRID_HINTS: readonly KeyHint[] = [
  QUIT,
  { key: 'tab', label: 'next' },
  { key: 'r', label: 'refresh' },
  { key: 'R', label: 'reload config' },
];

type ConfigState = {
  /** The layout on screen; undefined when the config never loaded. */
  config?: DashConfig;
  /** Problems from the last load: full-screen without a config, else a banner. */
  issues: ConfigIssue[];
};

function loadState(source: ConfigSource, previous?: DashConfig): ConfigState {
  const result = source.load();
  return result.ok
    ? { config: result.config, issues: [] }
    : { config: previous, issues: result.issues };
}

function directionOf(
  input: string,
  key: { leftArrow: boolean; rightArrow: boolean; upArrow: boolean; downArrow: boolean },
): Direction | undefined {
  if (key.leftArrow || input === 'h') return 'left';
  if (key.rightArrow || input === 'l') return 'right';
  if (key.upArrow || input === 'k') return 'up';
  if (key.downArrow || input === 'j') return 'down';
  return undefined;
}

function ConfigErrors({ issues }: { issues: ConfigIssue[] }) {
  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1}>
      <Text bold color="red">
        The config has {issues.length === 1 ? 'a problem' : `${issues.length} problems`}:
      </Text>
      {issues.map((issue, index) => (
        <Text key={index}>{formatIssue(issue)}</Text>
      ))}
      <Text> </Text>
      <Text dimColor>
        Fix the file and save it: dash reloads it. Press R to reload now, q to quit.
      </Text>
    </Box>
  );
}

export type AppProps = {
  version: string;
  source: ConfigSource;
  widgetTypes?: readonly AnyWidgetDef[];
};

export function App({ version, source, widgetTypes = builtInTypes }: AppProps) {
  const { exit } = useApp();
  const size = useWindowSize();
  const columns = size.columns || DEFAULT_COLUMNS;
  const rows = size.rows || DEFAULT_ROWS;

  const [state, setState] = useState<ConfigState>(() => loadState(source));
  const reload = useCallback(() => setState((s) => loadState(source, s.config)), [source]);
  useEffect(() => source.watch?.(reload), [source, reload]);

  const { config, issues } = state;
  const banner = config !== undefined && issues.length > 0;
  const bodyHeight = Math.max(0, rows - CHROME_ROWS - (banner ? 1 : 0));

  const [focusedId, setFocusedId] = useState<string | undefined>(config?.widgets[0]?.id);
  const ids = useMemo(() => config?.widgets.map((w) => w.id) ?? [], [config]);
  const focused = focusedId !== undefined && ids.includes(focusedId) ? focusedId : ids[0];
  const focusedDef = widgetTypes.find(
    (w) => w.type === config?.widgets.find((x) => x.id === focused)?.type,
  );

  const refreshers = useRef(new Map<string, () => void>());
  const registerRefresh = useCallback((id: string, fn: () => void) => {
    refreshers.current.set(id, fn);
    return () => {
      if (refreshers.current.get(id) === fn) refreshers.current.delete(id);
    };
  }, []);
  const [widgetHints, setWidgetHints] = useState<Record<string, readonly KeyHint[]>>({});
  const setKeyHints = useCallback(
    (id: string, hints: readonly KeyHint[]) => setWidgetHints((all) => ({ ...all, [id]: hints })),
    [],
  );

  useInput((input, key) => {
    if (input === 'q' || key.escape) return exit();
    if (input === 'R') return reload();
    if (!config) return;
    if (key.tab) return setFocusedId(cycleFocus(ids, focused, key.shift ? -1 : 1));
    if (input === 'r')
      return focused === undefined ? undefined : refreshers.current.get(focused)?.();
    if (focusedDef?.capturesArrows) return;
    const direction = directionOf(input, key);
    if (direction) {
      const layout = computeLayout(config.grid, config.widgets, {
        width: columns,
        height: bodyHeight,
      });
      setFocusedId(moveFocus(layout, focused, direction));
    }
  });

  const hints = config
    ? [
        ...GRID_HINTS,
        ...((focused === undefined ? undefined : widgetHints[focused]) ??
          focusedDef?.keyHints ??
          []),
      ]
    : [QUIT, { key: 'R', label: 'reload config' }];

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Header version={version} width={columns} />
      {banner ? (
        <Text color="red" wrap="truncate">
          Config not applied: {formatIssue(issues[0]!)}
          {issues.length > 1 ? ` (+${issues.length - 1} more)` : ''}
        </Text>
      ) : null}
      {config ? (
        <Grid
          config={config}
          width={columns}
          height={bodyHeight}
          focusedId={focused}
          widgetTypes={widgetTypes}
          registerRefresh={registerRefresh}
          setKeyHints={setKeyHints}
        />
      ) : (
        <ConfigErrors issues={issues} />
      )}
      <Footer hints={hints} width={columns} />
    </Box>
  );
}
