import { Text } from 'ink';
import { useState } from 'react';
import { z } from 'zod';
import { parseConfig } from '../../src/config/load.js';
import type { ConfigSource } from '../../src/config/source.js';
import { createNoneAdapter } from '../../src/terminal/none.js';
import {
  allCapabilities,
  TerminalError,
  type PaneRef,
  type TabInfo,
  type TerminalAdapter,
} from '../../src/terminal/types.js';
import { builtinCatalog, themeNames } from '../../src/theme/load.js';
import { useWidgetInput } from '../../src/widgets/input.js';
import type { MouseReport } from '../../src/mouse/parse.js';
import { widgetTypes as builtIn } from '../../src/widgets/registry.js';
import { defineWidget, type AnyWidgetDef } from '../../src/widgets/types.js';
import { useResource, ResourceView } from '../../src/widgets/use-resource.js';

/** The metadata every widget declares, for test widgets that don't care about it. */
export const testMeta = {
  description: 'A widget for tests',
  platforms: ['darwin', 'linux'],
  requires: {},
  example: { position: { col: 0, row: 0 } },
} as const;

/** Counts the keys it receives and how often it loaded. Declares `o open`. */
export const probe = defineWidget({
  ...testMeta,
  type: 'probe',
  title: 'Probe',
  options: z.strictObject({ label: z.string().default('probe') }),
  keyHints: [{ key: 'o', label: 'open' }],
  Component: function Probe({ options, ctx }) {
    const [keys, setKeys] = useState('');
    const [loads, setLoads] = useState(0);
    useWidgetInput((input) => setKeys((k) => k + input));
    const resource = useResource(
      async () => {
        setLoads((n) => n + 1);
        return 'ok';
      },
      { ctx },
    );
    return (
      <Text>
        {options.label} keys:[{keys}] loads:{loads}{' '}
        <ResourceView resource={resource}>{(d) => d}</ResourceView>
      </Text>
    );
  },
});

/** Uses arrows itself, like a list. */
export const lister = defineWidget({
  ...testMeta,
  type: 'lister',
  title: 'List',
  options: z.strictObject({}),
  capturesArrows: true,
  Component: function Lister() {
    const [selected, setSelected] = useState(0);
    useWidgetInput((input, key) => {
      if (input === 'j' || key.downArrow) setSelected((s) => s + 1);
    });
    return <Text>selected:{selected}</Text>;
  },
});

export const testTypes: readonly AnyWidgetDef[] = [...builtIn, probe, lister];

/** A config source backed by a string that tests can change, with a manual "file saved" trigger. */
export function memorySource(initial: string, types: readonly AnyWidgetDef[] = testTypes) {
  let text = initial;
  const listeners = new Set<() => void>();
  const source: ConfigSource = {
    location: { kind: 'file', path: '/test/config.yaml', explicit: false },
    load: () => {
      const result = parseConfig(text, '/test/config.yaml', types, themeNames(builtinCatalog));
      return result.ok ? { ...result, themes: builtinCatalog } : result;
    },
    watch: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
  return {
    source,
    save(next: string) {
      text = next;
      for (const listener of listeners) listener();
    },
  };
}

/** A 2×2 grid: a b / c d, all probes. */
export const twoByTwo = `
grid: { columns: 2, rows: 2 }
widgets:
  - { id: a, type: probe, position: { col: 0, row: 0 }, options: { label: A } }
  - { id: b, type: probe, position: { col: 1, row: 0 }, options: { label: B } }
  - { id: c, type: probe, position: { col: 0, row: 1 }, options: { label: C } }
  - { id: d, type: probe, position: { col: 1, row: 1 }, options: { label: D } }
`;

/** A terminal adapter for tests: `none`, so nothing depends on the terminal running the tests. */
export const noTerminal = () => createNoneAdapter();

/** A working adapter that records what it was asked to do. */
export function recordingAdapter(
  options: { tabs?: TabInfo[]; fail?: string; caller?: PaneRef } = {},
) {
  const calls: { op: string; args: unknown[] }[] = [];
  const record =
    (op: string, result: unknown = undefined) =>
    (...args: unknown[]) => {
      calls.push({ op, args });
      return options.fail
        ? Promise.reject(new TerminalError('failed', options.fail))
        : Promise.resolve(result);
    };
  const pane = { kind: 'pane' as const, adapter: 'rex' as const, id: 'block:9' };
  const adapter: TerminalAdapter = {
    id: 'rex',
    supports: allCapabilities(true),
    openTab: record('openTab', pane) as TerminalAdapter['openTab'],
    split: record('split', pane) as TerminalAdapter['split'],
    callerPane: () => Promise.resolve(options.caller),
    send: record('send') as TerminalAdapter['send'],
    focus: record('focus', true) as TerminalAdapter['focus'],
    listTabs: record('listTabs', options.tabs ?? []) as TerminalAdapter['listTabs'],
    findTab: ((name: string) => {
      calls.push({ op: 'findTab', args: [name] });
      return Promise.resolve(options.tabs?.find((t) => t.name === name));
    }) as TerminalAdapter['findTab'],
    renameTab: record('renameTab') as TerminalAdapter['renameTab'],
    closeTab: record('closeTab') as TerminalAdapter['closeTab'],
  };
  return { adapter, calls };
}

/** A MouseSource for tests: `send` plays reports; `press` types into the app. */
export function fakeMouse() {
  const listeners = new Set<(report: MouseReport) => void>();
  const fake = {
    reporting: [] as boolean[],
    typeInto: undefined as ((keys: string) => void) | undefined,
    onMouse(listener: (report: MouseReport) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setReporting(on: boolean) {
      fake.reporting.push(on);
    },
    press(keys: string, still?: () => boolean) {
      if (still && !still()) return;
      fake.typeInto?.(keys);
    },
    send(report: MouseReport) {
      for (const listener of listeners) listener(report);
    },
    /** A left click (press and release) at a screen cell. */
    click(x: number, y: number) {
      const base = { button: 'left', x, y, shift: false, meta: false, ctrl: false } as const;
      fake.send({ kind: 'press', ...base });
      fake.send({ kind: 'release', ...base });
    },
  };
  return fake;
}
