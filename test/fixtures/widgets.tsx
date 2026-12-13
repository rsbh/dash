import { Text } from 'ink';
import { useState } from 'react';
import { z } from 'zod';
import { parseConfig } from '../../src/config/load.js';
import type { ConfigSource } from '../../src/config/source.js';
import { createNoneAdapter } from '../../src/terminal/none.js';
import { builtinCatalog, themeNames } from '../../src/theme/load.js';
import { useWidgetInput } from '../../src/widgets/input.js';
import { widgetTypes as builtIn } from '../../src/widgets/registry.js';
import { defineWidget, type AnyWidgetDef } from '../../src/widgets/types.js';
import { useResource, ResourceView } from '../../src/widgets/use-resource.js';

/** Counts the keys it receives and how often it loaded. Declares `o open`. */
export const probe = defineWidget({
  type: 'probe',
  defaultTitle: 'Probe',
  optionsSchema: z.strictObject({ label: z.string().default('probe') }),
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
  type: 'lister',
  defaultTitle: 'List',
  optionsSchema: z.strictObject({}),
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
