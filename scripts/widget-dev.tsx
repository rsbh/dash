/**
 * `bun run widget:dev <type> [--fixture <name>] [--size 60x20]`
 *
 * Shows one widget on its own with fixture data, no accounts needed, and
 * reloads when a file changes (bun --watch). Keys switch what it shows:
 *
 *   f  next fixture (its data)   l  loading   m  empty   e  error
 *   s  tiny size (10×3)           t  next theme (and no colors)   q  quit
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Box, render, Text, useApp, useInput } from 'ink';
import { useMemo, useState } from 'react';
import { readFixtures, type WidgetFixture } from '../src/devkit/fixtures.js';
import {
  fixtureOptions,
  previewCtx,
  previewData,
  WidgetPreview,
  type PreviewState,
} from '../src/devkit/harness.js';
import { builtinThemes } from '../src/theme/builtins.js';
import { ThemeProvider } from '../src/theme/context.js';
import { WidgetInputContext } from '../src/widgets/input.js';
import type { AnyWidgetDef, Size } from '../src/widgets/types.js';
import { widgetFolders } from './gen-registry.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const TINY: Size = { w: 10, h: 3 };
/** The playground's own keys; the widget gets every other key. */
const KEYS = new Set(['f', 'l', 'm', 'e', 's', 't', 'q']);
/** Every built-in theme, then the default one without colors (NO_COLOR). */
const THEMES = [
  ...[...builtinThemes.keys()].map((name) => ({ name, monochrome: false })),
  { name: 'default', monochrome: true },
];

export type PlaygroundProps = {
  def: AnyWidgetDef;
  fixtures: readonly WidgetFixture[];
  size: Size;
  fixture?: string;
};

export function Playground({ def, fixtures, size, fixture }: PlaygroundProps) {
  const { exit } = useApp();
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      fixtures.findIndex((f) => f.name === fixture),
    ),
  );
  const [state, setState] = useState<PreviewState>('data');
  const [tiny, setTiny] = useState(false);
  const [themeIndex, setThemeIndex] = useState(0);
  // While the widget takes text (ctx.setTextEntry), every key goes to it.
  const [typing, setTyping] = useState(false);
  const ctx = useMemo(() => ({ ...previewCtx(def.type), setTextEntry: setTyping }), [def.type]);
  const current = fixtures[index];
  const theme = THEMES[themeIndex]!;

  useInput((input) => {
    if (typing) return;
    if (input === 'q') exit();
    else if (input === 'f') {
      setIndex((i) => (state === 'data' ? (i + 1) % Math.max(1, fixtures.length) : i));
      setState('data');
    } else if (input === 'l') setState('loading');
    else if (input === 'm') setState('empty');
    else if (input === 'e') setState('error');
    else if (input === 's') setTiny((t) => !t);
    else if (input === 't') setThemeIndex((i) => (i + 1) % THEMES.length);
  });

  const options = useMemo(() => {
    try {
      return { value: fixtureOptions(def, current) };
    } catch (error) {
      return { error: (error as Error).message };
    }
  }, [def, current]);
  const input = useMemo(
    () => ({
      focused: true,
      capturesArrows: def.capturesArrows ?? false,
      actionKeys: KEYS,
      capturesText: typing,
    }),
    [def.capturesArrows, typing],
  );
  const shown = tiny ? TINY : size;
  const fixtureLabel = current ? `${current.name} (${index + 1}/${fixtures.length})` : 'none';
  return (
    <ThemeProvider
      name={theme.name}
      theme={builtinThemes.get(theme.name)!}
      monochrome={theme.monochrome}
    >
      <Box flexDirection="column">
        <Text wrap="truncate">
          {def.type} · fixture {fixtureLabel} · {state} · {shown.w}×{shown.h} · theme {theme.name}
          {theme.monochrome ? ' (no colors)' : ''}
          {!def.data && state !== 'data' ? ' (no data source: the widget looks the same)' : ''}
        </Text>
        <Text dimColor wrap="truncate">
          {'f fixture  l loading  m empty  e error  s tiny  t theme  q quit'}
        </Text>
        {'error' in options ? (
          <Text>{options.error}</Text>
        ) : (
          <WidgetInputContext.Provider value={input}>
            <WidgetPreview
              def={def}
              options={options.value}
              data={previewData(def, state, current)}
              size={shown}
              ctx={ctx}
            />
          </WidgetInputContext.Provider>
        )}
      </Box>
    </ThemeProvider>
  );
}

function parseSize(text: string): Size | undefined {
  const match = /^(\d+)x(\d+)$/.exec(text);
  return match ? { w: Number(match[1]), h: Number(match[2]) } : undefined;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const type = argv.find(
    (a, i) => !a.startsWith('-') && !['--fixture', '--size'].includes(argv[i - 1] ?? ''),
  );
  const folders = widgetFolders(root);
  if (!type || !existsSync(join(root, 'src/widgets', type, 'index.ts'))) {
    console.error('Usage: bun run widget:dev <type> [--fixture <name>] [--size 60x20]');
    console.error(`Widgets: ${folders.join(', ')}`);
    process.exit(2);
  }
  const size = parseSize(flag('--size') ?? '60x20');
  if (!size) {
    console.error('--size takes columns x rows, such as 60x20');
    process.exit(2);
  }
  const folder = join(root, 'src/widgets', type);
  const def = ((await import(join(folder, 'index.ts'))) as { default: AnyWidgetDef }).default;
  const fixtures = readFixtures(folder);
  const fixture = flag('--fixture');
  if (fixture && !fixtures.some((f) => f.name === fixture)) {
    console.error(
      `No fixture ${fixture}. Fixtures: ${fixtures.map((f) => f.name).join(', ') || 'none'}`,
    );
    process.exit(2);
  }
  render(<Playground def={def} fixtures={fixtures} size={size} fixture={fixture} />);
}
