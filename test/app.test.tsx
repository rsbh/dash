import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from 'ink-testing-library';
import { useEffect } from 'react';
import { App } from '../src/app.js';
import type { ConfigSource } from '../src/config/source.js';
import { fileConfigSource } from '../src/config/source.js';
import { memorySource, noTerminal, testTypes, twoByTwo } from './fixtures/widgets.js';

afterEach(() => cleanup());

const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
const TAB = '\t';
const SHIFT_TAB = '\u001B[Z';
const ESC = '\u001B';
const LEFT = '\u001B[D';

/** Renders the app next to a probe that records when the tree unmounts. */
function renderApp(source: ConfigSource = memorySource(twoByTwo).source) {
  const state = { unmounted: false };
  function Probe() {
    useEffect(
      () => () => {
        state.unmounted = true;
      },
      [],
    );
    return null;
  }
  const instance = render(
    <>
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={source}
        widgetTypes={testTypes}
        monochrome
      />
      <Probe />
    </>,
  );
  return { ...instance, state, frame: () => instance.lastFrame() ?? '' };
}

type RenderedApp = ReturnType<typeof renderApp>;

/**
 * The label of the focused probe: without colors its whole box is drawn with
 * heavy lines. A probe right below it shares its heavy bottom edge as a top
 * edge, but that probe's own left edge stays light.
 */
function focusedLabel(frame: string): string | undefined {
  const lines = frame.split('\n');
  for (const [i, line] of lines.entries()) {
    for (const match of line.matchAll(/━ Probe /g)) {
      // The title starts three columns right of the box's left edge.
      const left = match.index - 1;
      const below = lines[i + 1] ?? '';
      if (below[left] !== '┃') continue;
      return /^(\w) keys/.exec(below.slice(left + 1))?.[1];
    }
  }
  return undefined;
}

async function press(app: RenderedApp, ...keys: string[]) {
  for (const key of keys) {
    app.stdin.write(key);
    await tick(30);
  }
}

describe('App shell', () => {
  test('header, grid and footer in that order', () => {
    const frame = renderApp().frame();
    const header = frame.indexOf('dash');
    const grid = frame.indexOf('A keys');
    const footer = frame.indexOf('quit');
    expect(header).toBeGreaterThanOrEqual(0);
    expect(grid).toBeGreaterThan(header);
    expect(footer).toBeGreaterThan(grid);
  });

  test('header shows the app name and version', () => {
    const firstLines = renderApp().frame().split('\n').slice(0, 2).join('\n');
    expect(firstLines).toContain('dash');
    expect(firstLines).toContain('0.1.0');
  });

  test('q and Esc quit', async () => {
    const first = renderApp();
    await tick();
    first.stdin.write('q');
    await tick();
    expect(first.state.unmounted).toBe(true);

    const second = renderApp();
    await tick();
    second.stdin.write(ESC);
    await tick();
    expect(second.state.unmounted).toBe(true);
  });
});

describe('App body', () => {
  test('no config: the default layout suggests dash init, and says where the file goes', () => {
    const none = {
      kind: 'none',
      suggested: `${process.env.HOME}/.config/dash/config.yaml`,
      dir: '',
    } as const;
    // Never the real lookup: this machine may have a config.
    const source = fileConfigSource(none, { find: () => none });
    const frame = renderApp(source).frame();
    expect(frame).toContain('Clock');
    expect(frame.replaceAll('\n', ' ')).toContain('~/.config/dash/config.yaml');
    expect(frame).toContain('Run dash init');
  });

  test('a valid config shows its widgets in their positions', () => {
    const lines = renderApp().frame().split('\n');
    const rowOf = (label: string) => lines.findIndex((l) => l.includes(`${label} keys`));
    const colOf = (label: string) => lines[rowOf(label)]!.indexOf(`${label} keys`);
    expect(rowOf('A')).toBe(rowOf('B'));
    expect(rowOf('C')).toBeGreaterThan(rowOf('A'));
    expect(colOf('B')).toBeGreaterThan(colOf('A'));
    expect(colOf('C')).toBe(colOf('A'));
  });

  test('an invalid config shows the errors full-screen, and q still quits', async () => {
    const app = renderApp(memorySource('grid:\n  columns: 2\n  rows: 1\nwidgets: : x\n').source);
    expect(app.frame()).toContain('/test/config.yaml:4');
    expect(app.frame()).not.toContain('keys:');
    await tick();
    app.stdin.write('q');
    await tick();
    expect(app.state.unmounted).toBe(true);
  });
});

describe('focus and keys', () => {
  test('the first widget starts focused; Tab and Shift+Tab cycle', async () => {
    const app = renderApp();
    await tick();
    expect(focusedLabel(app.frame())).toBe('A');
    await press(app, TAB);
    expect(focusedLabel(app.frame())).toBe('B');
    await press(app, TAB, TAB, TAB);
    expect(focusedLabel(app.frame())).toBe('A');
    await press(app, SHIFT_TAB);
    expect(focusedLabel(app.frame())).toBe('D');
  });

  test('h/j/k/l and arrows move focus by direction', async () => {
    const app = renderApp();
    await tick();
    await press(app, 'l');
    expect(focusedLabel(app.frame())).toBe('B');
    await press(app, 'j');
    expect(focusedLabel(app.frame())).toBe('D');
    await press(app, LEFT);
    expect(focusedLabel(app.frame())).toBe('C');
    await press(app, 'k');
    expect(focusedLabel(app.frame())).toBe('A');
  });

  test('other keys go only to the focused widget, global keys to none', async () => {
    const app = renderApp();
    await tick();
    await press(app, 'x', 'y', 'r');
    expect(app.frame()).toContain('A keys:[xy]');
    expect(app.frame()).toContain('B keys:[]');
  });

  test('a widget that captures arrows gets j; Tab still moves focus', async () => {
    const config = `
grid: { columns: 2, rows: 1 }
widgets:
  - { id: list, type: lister, position: { col: 0, row: 0 } }
  - { id: b, type: probe, position: { col: 1, row: 0 }, options: { label: B } }
`;
    const app = renderApp(memorySource(config).source);
    await tick();
    await press(app, 'j', 'j', 'l');
    expect(app.frame()).toContain('selected:2');
    expect(app.frame()).toContain('B keys:[]');
    await press(app, TAB, 'j');
    expect(app.frame()).toContain('selected:2');
  });

  test('r reloads only the focused widget', async () => {
    const app = renderApp();
    await tick();
    await press(app, 'r');
    expect(app.frame()).toContain('A keys:[] loads:2');
    expect(app.frame()).toContain('B keys:[] loads:1');
  });

  test('footer hints add the focused widget hints', async () => {
    const config = `
grid: { columns: 2, rows: 1 }
widgets:
  - { id: clock, type: clock, position: { col: 0, row: 0 } }
  - { id: b, type: probe, position: { col: 1, row: 0 } }
`;
    const app = renderApp(memorySource(config).source);
    await tick();
    const footer = () => app.frame().trimEnd().split('\n').at(-1) ?? '';
    expect(footer()).toMatch(/q\s+quit/);
    expect(footer()).not.toContain('open');
    await press(app, TAB);
    expect(footer()).toMatch(/o\s+open/);
  });
});

describe('reloading the config', () => {
  test('a saved valid change re-renders the grid', async () => {
    const memory = memorySource(twoByTwo);
    const app = renderApp(memory.source);
    await tick();
    memory.save(twoByTwo.replace('label: B', 'label: E'));
    await tick();
    expect(app.frame()).toContain('E keys');
    expect(app.frame()).not.toContain('B keys');
  });

  test('a saved invalid change keeps the layout and shows a banner', async () => {
    const memory = memorySource(twoByTwo);
    const app = renderApp(memory.source);
    await tick();
    memory.save(twoByTwo.replace('id: b, type: probe', 'id: b, type: no-such-widget'));
    await tick();
    expect(app.frame()).toContain('B keys');
    expect(app.frame()).toContain('Config not applied');
    expect(app.frame()).toContain('no-such-widget');
    memory.save(twoByTwo);
    await tick();
    expect(app.frame()).not.toContain('Config not applied');
  });

  test('an unresolved alias at startup shows the error view; on reload it keeps the layout', async () => {
    const broken = renderApp(memorySource('grid: *missing\n').source);
    expect(broken.frame()).toContain('Unresolved alias');

    const memory = memorySource(twoByTwo);
    const app = renderApp(memory.source);
    await tick();
    memory.save('grid: *missing\n');
    await tick();
    expect(app.frame()).toContain('A keys');
    expect(app.frame()).toContain('Config not applied');
  });

  test('R reloads the config by hand', async () => {
    let label = 'A';
    const memory = memorySource(twoByTwo);
    const source: ConfigSource = {
      location: memory.source.location,
      load: () => {
        const result = memory.source.load();
        if (result.ok) result.config.widgets[0]!.options = { label };
        return result;
      },
    };
    const app = renderApp(source);
    await tick();
    label = 'Z';
    await press(app, 'R');
    expect(app.frame()).toContain('Z keys');
  });
});
