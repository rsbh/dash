import { afterEach, describe, expect, test } from 'bun:test';
import { PassThrough, Writable } from 'node:stream';
import { render, Text, useInput } from 'ink';
import { useState } from 'react';
import { splitReports, type MouseReport } from '../src/mouse/parse.js';
import { MouseStdin, PARTIAL_WAIT_MS } from '../src/mouse/stdin.js';
import { clickTracker, DOUBLE_CLICK_MS } from '../src/mouse/clicks.js';
import { hintKeys, hitTest, shiftAreas, type WidgetArea } from '../src/mouse/hit.js';
import { footerLayout } from '../src/components/footer.js';
import { frameAreas } from '../src/grid/widget-frame.js';
import { REPORTING_OFF, REPORTING_ON, terminalMouse } from '../src/mouse/terminal.js';
import { cleanup as cleanupInk, render as renderInk } from 'ink-testing-library';
import { z } from 'zod';
import { App } from '../src/app.js';
import {
  useListMouse,
  useWidgetInput,
  useWidgetMouse,
  WidgetInputContext,
  type WidgetMouse,
  type WidgetMouseEvent,
  type WidgetMouseHandler,
} from '../src/widgets/input.js';
import { defineWidget } from '../src/widgets/types.js';
import { fakeMouse, memorySource, noTerminal, testMeta, testTypes } from './fixtures/widgets.js';

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const ESC = '\u001B';
const sgr = (code: number, x: number, y: number, final = 'M') =>
  `${ESC}[<${code};${x};${y}${final}`;

describe('mouse reports', () => {
  test('presses, releases and wheel turns, at 0-based cells', () => {
    const { text, reports, rest } = splitReports(
      sgr(0, 5, 3) + sgr(0, 5, 3, 'm') + sgr(64, 1, 1) + sgr(65, 10, 2) + sgr(2, 1, 1),
    );
    expect(text).toBe('');
    expect(rest).toBe('');
    expect(reports.map((r) => [r.kind, 'button' in r ? r.button : r.direction, r.x, r.y])).toEqual([
      ['press', 'left', 4, 2],
      ['release', 'left', 4, 2],
      ['wheel', 'up', 0, 0],
      ['wheel', 'down', 9, 1],
      ['press', 'right', 0, 0],
    ]);
  });

  test('modifiers, and motion left out', () => {
    const [report] = splitReports(sgr(4 + 16, 1, 1)).reports;
    expect(report).toMatchObject({ kind: 'press', shift: true, ctrl: true, meta: false });
    expect(splitReports(sgr(32, 1, 1)).reports).toEqual([]);
  });

  test('keys around reports stay as text, in order', () => {
    const { text, reports } = splitReports(`ab${sgr(0, 2, 2)}c\r${ESC}[A`);
    expect(text).toBe(`abc\r${ESC}[A`);
    expect(reports).toHaveLength(1);
  });

  test('a report cut off at the end is held for the next read', () => {
    const first = splitReports(`x${ESC}[<0;12`);
    expect(first).toEqual({ text: 'x', reports: [], rest: `${ESC}[<0;12` });
    const second = splitReports(`${first.rest};4M`);
    expect(second.reports[0]).toMatchObject({ kind: 'press', x: 11, y: 3 });
    // Only the start of a report is held: an arrow key is not.
    expect(splitReports(`${ESC}[A`).rest).toBe('');
  });
});

/** A stand-in for process.stdin in a terminal. */
function fakeTerminal() {
  const source = new PassThrough() as PassThrough & {
    isTTY: boolean;
    setRawMode: (mode: boolean) => void;
    raw: boolean[];
  };
  source.isTTY = true;
  source.raw = [];
  source.setRawMode = (mode) => source.raw.push(mode);
  return source;
}

const sink = () =>
  Object.assign(
    new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
    { columns: 80, rows: 24, isTTY: true },
  );

describe('the stdin Ink reads', () => {
  let unmount: (() => void) | undefined;
  afterEach(() => unmount?.());

  test('Ink gets the keys, and dash the mouse reports', async () => {
    const source = fakeTerminal();
    const stdin = new MouseStdin(source);
    const reports: MouseReport[] = [];
    stdin.onMouse((report) => reports.push(report));
    const seen: string[] = [];
    function Keys() {
      const [count, setCount] = useState(0);
      useInput((input) => {
        seen.push(input);
        setCount((n) => n + 1);
      });
      return <Text>{count}</Text>;
    }
    const app = render(<Keys />, {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: sink() as unknown as NodeJS.WriteStream,
      patchConsole: false,
    });
    unmount = () => app.unmount();
    await tick();
    expect(source.raw).toEqual([true]);
    source.write('a');
    await tick();
    source.write(sgr(0, 3, 3) + 'b' + sgr(0, 3, 3, 'm'));
    await tick();
    expect(seen).toEqual(['a', 'b']);
    expect(reports.map((r) => r.kind)).toEqual(['press', 'release']);
  });

  test('a lone Escape still reaches Ink, a little later', async () => {
    const stdin = new MouseStdin(fakeTerminal());
    const text: string[] = [];
    stdin.on('data', (chunk: string) => text.push(chunk));
    stdin.feed(ESC);
    expect(text).toEqual([]);
    await tick(PARTIAL_WAIT_MS + 20);
    expect(text).toEqual([ESC]);
  });

  test('keys and reports in one read reach the app in the order they were made', async () => {
    const source = fakeTerminal();
    const stdin = new MouseStdin(source);
    const log: string[] = [];
    stdin.onMouse((report) => log.push(report.kind));
    function Keys() {
      useInput((input) => {
        log.push(input);
      });
      return <Text>keys</Text>;
    }
    const app = render(<Keys />, {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: sink() as unknown as NodeJS.WriteStream,
      patchConsole: false,
    });
    unmount = () => app.unmount();
    await tick();
    source.write(`j${sgr(64, 2, 2)}k${sgr(0, 1, 1)}`);
    await tick();
    expect(log).toEqual(['j', 'wheel', 'k', 'press']);
  });

  test('typed keys with a check reach Ink only if it still passes when they would be read', async () => {
    const source = fakeTerminal();
    const stdin = new MouseStdin(source);
    const log: string[] = [];
    // A wheel turn moves the selection; Enter was meant for the row selected before it.
    let moved = false;
    stdin.onMouse((report) => {
      log.push(report.kind);
      moved = true;
    });
    function Keys() {
      useInput((input, key) => {
        log.push(key.return ? 'enter' : input);
      });
      return <Text>keys</Text>;
    }
    const app = render(<Keys />, {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: sink() as unknown as NodeJS.WriteStream,
      patchConsole: false,
    });
    unmount = () => app.unmount();
    await tick();
    // The wheel report waits behind "j"; the Enter typed now comes after both, and its
    // check runs then, after the wheel moved the selection.
    source.write(`j${sgr(64, 2, 2)}`);
    stdin.type('\r', () => !moved);
    await tick();
    expect(log).toEqual(['j', 'wheel']);
    // With nothing in between, the check passes and Enter arrives.
    moved = false;
    stdin.type('\r', () => !moved);
    await tick();
    expect(log).toEqual(['j', 'wheel', 'enter']);
  });

  test('a character split across two reads stays whole', async () => {
    const source = fakeTerminal();
    const stdin = new MouseStdin(source);
    const text: string[] = [];
    stdin.on('data', (chunk: string) => text.push(chunk));
    stdin.setRawMode(true);
    const bytes = Buffer.from('é');
    source.write(bytes.subarray(0, 1));
    source.write(bytes.subarray(1));
    await tick();
    expect(text.join('')).toBe('é');
  });

  test('the start of a report waits for a slow rest; a lone Escape does not', async () => {
    const stdin = new MouseStdin(fakeTerminal());
    const reports: MouseReport[] = [];
    stdin.onMouse((report) => reports.push(report));
    stdin.feed(`${ESC}[<0;7`);
    await tick(PARTIAL_WAIT_MS + 30);
    stdin.feed(';8M');
    expect(reports).toHaveLength(1);
  });

  test('a report split across reads is put back together', () => {
    const stdin = new MouseStdin(fakeTerminal());
    const reports: MouseReport[] = [];
    stdin.onMouse((report) => reports.push(report));
    stdin.feed(`${ESC}[<0;7`);
    stdin.feed(';8M');
    expect(reports).toEqual([
      { kind: 'press', button: 'left', x: 6, y: 7, shift: false, meta: false, ctrl: false },
    ]);
  });
});

const press = (x: number, y: number): MouseReport => ({
  kind: 'press',
  button: 'left',
  x,
  y,
  shift: false,
  meta: false,
  ctrl: false,
});
const release = (x: number, y: number): MouseReport => ({
  kind: 'release',
  button: 'left',
  x,
  y,
  shift: false,
  meta: false,
  ctrl: false,
});

describe('clicks', () => {
  function tracker() {
    let time = 0;
    const track = clickTracker(() => time);
    const click = (x: number, y: number) => {
      track(press(x, y));
      return track(release(x, y))?.kind;
    };
    return { click, wait: (ms: number) => (time += ms), track };
  }

  test('a click, then a double-click on the same cell', () => {
    const t = tracker();
    expect(t.click(3, 4)).toBe('click');
    t.wait(DOUBLE_CLICK_MS - 1);
    expect(t.click(3, 4)).toBe('double');
    // A third click starts over.
    t.wait(10);
    expect(t.click(3, 4)).toBe('click');
  });

  test('a slow second click, or one elsewhere, is a click', () => {
    const t = tracker();
    t.click(3, 4);
    t.wait(DOUBLE_CLICK_MS + 1);
    expect(t.click(3, 4)).toBe('click');
    t.wait(10);
    expect(t.click(4, 4)).toBe('click');
  });

  test('a release in another cell (a drag) is no click', () => {
    const t = tracker();
    t.track(press(1, 1));
    expect(t.track(release(5, 1))).toBeUndefined();
  });
});

describe('footer layout', () => {
  const hints = [
    { key: 'q', label: 'quit' },
    { key: 'tab', label: 'next' },
    { key: 'x', label: 'close', disabled: 'needs Rex' },
  ];

  test('hints sit two cells apart, and clicks map to them by their cells', () => {
    const { placed } = footerLayout(hints, 80);
    expect(placed.map((p) => [p.hint.key, p.x, p.width])).toEqual([
      ['q', 0, 6],
      ['tab', 8, 8],
      ['x', 18, 19],
    ]);
    const screen = { areas: [], footerRow: 23, hints: placed };
    const at = (x: number) => {
      const hit = hitTest(screen, x, 23);
      return hit.kind === 'hint' ? hit.hint.key : hit.kind;
    };
    expect([at(0), at(5), at(6), at(7), at(8), at(15), at(16)]).toEqual([
      'q',
      'q',
      'none',
      'none',
      'tab',
      'tab',
      'none',
    ]);
  });

  test('the aside takes room at the right; hints past it are dropped', () => {
    const { placed, room } = footerLayout(hints, 30, 'new');
    expect(room).toBe(25);
    expect(placed.map((p) => [p.hint.key, p.width])).toEqual([
      ['q', 6],
      ['tab', 8],
      ['x', 7],
    ]);
  });

  test('keys a hint sends', () => {
    expect(['enter', 'esc', 'tab', 'space', 'r', 'h/l', '1-3'].map(hintKeys)).toEqual([
      '\r',
      '\u001B',
      '\t',
      ' ',
      'r',
      undefined,
      undefined,
    ]);
  });
});

describe('hit testing', () => {
  // A 2×2 grid of 20×6 widgets with shared borders: rects overlap by one cell.
  const area = (id: string, x: number, y: number, w = 21, h = 6): WidgetArea => ({
    id,
    rect: { x, y, w, h },
    ...frameAreas({ x, y, w, h }, 'round'),
  });
  const areas = [area('a', 0, 0), area('b', 20, 0), area('c', 0, 5), area('d', 20, 5)];
  const screen = { areas, footerRow: 99, hints: [] };

  test('content cells give the position inside the border', () => {
    expect(hitTest(screen, 1, 1)).toEqual({ kind: 'content', id: 'a', x: 0, y: 0 });
    expect(hitTest(screen, 25, 8)).toEqual({ kind: 'content', id: 'd', x: 4, y: 2 });
  });

  test('top edges are titles; other edges are borders', () => {
    expect(hitTest(screen, 10, 0)).toEqual({ kind: 'title', id: 'a' });
    expect(hitTest(screen, 0, 3)).toEqual({ kind: 'border', id: 'a' });
  });

  test('a shared edge belongs to the widget below or to the right', () => {
    // The row between a and c is c's top edge, so its title bar.
    expect(hitTest(screen, 10, 5)).toEqual({ kind: 'title', id: 'c' });
    // The column between a and b is b's left edge.
    expect(hitTest(screen, 20, 3)).toEqual({ kind: 'border', id: 'b' });
    // The middle junction is d's corner.
    expect(hitTest(screen, 20, 5)).toEqual({ kind: 'title', id: 'd' });
  });

  test('a widget spanning two rows', () => {
    const tall = [area('a', 0, 0, 21, 11), area('b', 20, 0), area('d', 20, 5)];
    expect(hitTest({ ...screen, areas: tall }, 10, 7)).toEqual({
      kind: 'content',
      id: 'a',
      x: 9,
      y: 6,
    });
  });

  test('without a border the title is the first line inside the padding', () => {
    const plain = [
      {
        id: 'a',
        rect: { x: 0, y: 0, w: 20, h: 6 },
        ...frameAreas({ x: 0, y: 0, w: 20, h: 6 }, 'none'),
      },
    ];
    const s = { ...screen, areas: plain };
    expect(hitTest(s, 3, 1)).toEqual({ kind: 'title', id: 'a' });
    expect(hitTest(s, 1, 2)).toEqual({ kind: 'content', id: 'a', x: 0, y: 0 });
  });

  test('below the header: areas move down to screen rows', () => {
    const shifted = { ...screen, areas: shiftAreas(areas, 1) };
    expect(hitTest(shifted, 1, 2)).toEqual({ kind: 'content', id: 'a', x: 0, y: 0 });
    expect(hitTest(shifted, 1, 0)).toEqual({ kind: 'none' });
  });
});

/** Logs its mouse events and keys; `t` starts text entry, Esc ends it. A double-click presses Enter. */
const clicker = defineWidget({
  ...testMeta,
  type: 'clicker',
  title: 'Clicker',
  options: z.strictObject({ label: z.string() }),
  capturesArrows: true,
  Component: function Clicker({ options, ctx }) {
    const [log, setLog] = useState<string[]>([]);
    const add = (entry: string) => setLog((l) => [...l, entry]);
    useWidgetInput((input, key) => {
      if (input === 't') ctx.setTextEntry(true);
      if (key.escape) ctx.setTextEntry(false);
      add(key.return ? 'enter' : key.escape ? 'esc' : input);
    });
    useWidgetMouse((event, { pressEnter }) => {
      add(
        event.kind === 'wheel' ? `wheel-${event.direction}` : `${event.kind}@${event.x},${event.y}`,
      );
      if (event.kind === 'double') pressEnter();
    });
    return <Text>{`${options.label}:${log.join(' ')}`}</Text>;
  },
});

const clickers = (extra = '') => `${extra}
grid: { columns: 2, rows: 2 }
widgets:
  - { id: a, type: clicker, title: Alpha, position: { col: 0, row: 0 }, options: { label: A } }
  - { id: b, type: clicker, title: Beta, position: { col: 1, row: 0 }, options: { label: B } }
  - { id: c, type: clicker, title: Gamma, position: { col: 0, row: 1 }, options: { label: C } }
  - { id: d, type: clicker, title: Delta, position: { col: 1, row: 1 }, options: { label: D } }
`;

describe('the mouse in the app', () => {
  afterEach(() => cleanupInk());

  async function start(config = clickers()) {
    const mouse = fakeMouse();
    const { source, save } = memorySource(config, [...testTypes, clicker]);
    const app = renderInk(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={source}
        widgetTypes={[...testTypes, clicker]}
        monochrome
        mouse={mouse}
      />,
    );
    mouse.typeInto = (keys) => app.stdin.write(keys);
    await tick(100);
    const frame = () => app.lastFrame() ?? '';
    /** The cell where `text` first shows. */
    const cellOf = (text: string) => {
      const lines = frame().split('\n');
      const y = lines.findIndex((line) => line.includes(text));
      if (y === -1) throw new Error(`${text} is not on screen:\n${frame()}`);
      return { x: Array.from(lines[y]!.slice(0, lines[y]!.indexOf(text))).length, y };
    };
    const click = async (at: { x: number; y: number }) => {
      mouse.send(press(at.x, at.y));
      mouse.send(release(at.x, at.y));
      await tick(40);
    };
    const doubleClick = async (at: { x: number; y: number }) => {
      for (const report of [press, release, press, release]) mouse.send(report(at.x, at.y));
      await tick(60);
    };
    return { app, mouse, frame, cellOf, click, doubleClick, save };
  }

  /** The title drawn in bold lines: the focused widget's. */
  const focusedTitle = (frame: string) => /━ (\w+) /.exec(frame)?.[1];

  test('reporting is on while dash shows, and off when it closes', async () => {
    const { app, mouse } = await start();
    expect(mouse.reporting).toEqual([true]);
    app.unmount();
    expect(mouse.reporting).toEqual([true, false]);
  });

  test('mouse: false leaves reporting off, and saving it turns reporting off', async () => {
    const off = await start(clickers('mouse: false'));
    expect(off.mouse.reporting).toEqual([]);
    cleanupInk();
    const on = await start();
    on.save(clickers('mouse: false'));
    await tick(100);
    expect(on.mouse.reporting).toEqual([true, false]);
  });

  test('a click focuses a widget and reaches it at its content position', async () => {
    const t = await start();
    expect(focusedTitle(t.frame())).toBe('Alpha');
    const b = t.cellOf('B:');
    await t.click({ x: b.x + 1, y: b.y });
    expect(focusedTitle(t.frame())).toBe('Beta');
    expect(t.frame()).toContain('B:click@1,0');
  });

  test('a click on a border or title focuses without reaching the widget', async () => {
    const t = await start();
    await t.click(t.cellOf('Delta'));
    expect(focusedTitle(t.frame())).toBe('Delta');
    expect(t.frame()).toMatch(/D: +[│┃]/);
  });

  test('a double-click presses Enter in the widget', async () => {
    const t = await start();
    const c = t.cellOf('C:');
    await t.doubleClick(c);
    expect(t.frame()).toContain('C:click@0,0 double@0,0 enter');
  });

  test('a double-click on a title zooms, and another unzooms', async () => {
    const t = await start();
    await t.doubleClick(t.cellOf('Beta'));
    expect(t.frame()).not.toContain('Alpha');
    expect(t.frame()).toContain('unzoom');
    await t.doubleClick(t.cellOf('Beta'));
    expect(t.frame()).toContain('Alpha');
  });

  test('the wheel reaches the widget under it, and focus stays', async () => {
    const t = await start();
    const d = t.cellOf('D:');
    t.mouse.send({
      kind: 'wheel',
      direction: 'down',
      x: d.x,
      y: d.y,
      shift: false,
      meta: false,
      ctrl: false,
    });
    await tick(40);
    expect(t.frame()).toContain('D:wheel-down');
    expect(focusedTitle(t.frame())).toBe('Alpha');
  });

  test('a click on a footer hint presses its key', async () => {
    const t = await start();
    await t.click(t.cellOf('tab next'));
    expect(focusedTitle(t.frame())).toBe('Beta');
    await t.click(t.cellOf('zoom'));
    expect(t.frame()).toContain('unzoom');
  });

  test('while a widget takes text, clicks on the grid do nothing', async () => {
    const t = await start();
    t.app.stdin.write('t');
    await tick(40);
    await t.click(t.cellOf('B:'));
    expect(focusedTitle(t.frame())).toBe('Alpha');
    expect(t.frame()).toMatch(/B: +[│┃]/);
  });

  test('without a mouse source, nothing changes', async () => {
    const { source } = memorySource(clickers(), [...testTypes, clicker]);
    const app = renderInk(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={source}
        widgetTypes={[...testTypes, clicker]}
        monochrome
      />,
    );
    await tick(60);
    expect(app.lastFrame()).toContain('Alpha');
  });
});

describe('terminal reporting', () => {
  test('on and off once each, and stop turns it off only if on', async () => {
    const written: string[] = [];
    const stdin = new MouseStdin(fakeTerminal());
    const mouse = terminalMouse(stdin, (text) => written.push(text));
    mouse.stop();
    expect(written).toEqual([]);
    mouse.setReporting(true);
    mouse.setReporting(true);
    mouse.stop();
    mouse.stop();
    expect(written).toEqual([REPORTING_ON, REPORTING_OFF]);
    expect(REPORTING_ON).toBe('\u001B[?1000h\u001B[?1006h');
  });

  test('press types into what Ink reads', () => {
    const stdin = new MouseStdin(fakeTerminal());
    const read: string[] = [];
    stdin.on('data', (chunk: string) => read.push(chunk));
    terminalMouse(stdin, () => {}).press('\r');
    return tick().then(() => expect(read).toEqual(['\r']));
  });
});

describe('useListMouse', () => {
  afterEach(() => cleanupInk());

  /** A three-row list whose clicks and Enters are logged; `focused` is set from outside. */
  function listProbe(focused: boolean) {
    const log: string[] = [];
    let handler: WidgetMouseHandler | undefined;
    let selected = 0;
    const mouse: WidgetMouse = {
      register: (next) => {
        handler = next;
        return () => {};
      },
      pressEnter: () => log.push(`enter ${selected}`),
    };
    function List() {
      useListMouse({
        rowAt: (y) => (y >= 0 && y < 3 ? y : undefined),
        selected: () => selected,
        select: (row) => {
          selected = row;
        },
        step: () => {},
      });
      return <Text>list</Text>;
    }
    const view = (isFocused: boolean) => (
      <WidgetInputContext.Provider value={{ focused: isFocused, capturesArrows: true, mouse }}>
        <List />
      </WidgetInputContext.Provider>
    );
    const app = renderInk(view(focused));
    const send = (event: WidgetMouseEvent) =>
      handler?.(event, { pressEnter: () => log.push(`enter ${selected}`) });
    return { log, send, focus: (on: boolean) => app.rerender(view(on)) };
  }

  test('an Enter from an earlier gesture does not swallow a later double-click', async () => {
    const t = listProbe(true);
    await tick();
    // The selected row, clicked in the focused list: Enter.
    t.send({ kind: 'click', x: 0, y: 0 });
    expect(t.log).toEqual(['enter 0']);
    // Focus goes elsewhere; back on the list, a double-click on that row.
    t.focus(false);
    await tick();
    t.send({ kind: 'click', x: 0, y: 0 });
    t.send({ kind: 'double', x: 0, y: 0 });
    expect(t.log).toEqual(['enter 0', 'enter 0']);
  });

  test('Enter from a double-click is dropped if the selection leaves the row before it is read', async () => {
    let handler: WidgetMouseHandler | undefined;
    let selected = 0;
    const checks: (() => boolean)[] = [];
    const mouse: WidgetMouse = {
      register: (next) => {
        handler = next;
        return () => {};
      },
      pressEnter: () => {},
    };
    function List() {
      useListMouse({
        rowAt: (y) => (y >= 0 && y < 3 ? y : undefined),
        selected: () => selected,
        select: (row) => {
          selected = row;
        },
        step: (by) => {
          selected = Math.max(0, Math.min(2, selected + by));
        },
      });
      return <Text>list</Text>;
    }
    renderInk(
      <WidgetInputContext.Provider value={{ focused: true, capturesArrows: true, mouse }}>
        <List />
      </WidgetInputContext.Provider>,
    );
    await tick();
    const send = (event: WidgetMouseEvent) =>
      handler?.(event, {
        pressEnter: (still) => {
          if (still) checks.push(still);
        },
      });
    send({ kind: 'click', x: 0, y: 1 });
    send({ kind: 'double', x: 0, y: 1 });
    expect(checks).toHaveLength(1);
    expect(checks[0]!()).toBe(true);
    // A wheel turn before the Enter is read: the check now fails, so Enter is dropped.
    send({ kind: 'wheel', direction: 'down', x: 0, y: 1 });
    expect(selected).toBe(2);
    expect(checks[0]!()).toBe(false);
  });

  test('Enter is dropped if a refresh put another item at the clicked row', async () => {
    let handler: WidgetMouseHandler | undefined;
    const checks: (() => boolean)[] = [];
    const mouse: WidgetMouse = {
      register: (next) => {
        handler = next;
        return () => {};
      },
      pressEnter: () => {},
    };
    function List({ items }: { items: string[] }) {
      useListMouse({
        rowAt: (y) => (y >= 0 && y < items.length ? y : undefined),
        selected: () => 0,
        select: () => {},
        step: () => {},
        idOf: (row) => items[row],
      });
      return <Text>{items.join(',')}</Text>;
    }
    const view = (items: string[]) => (
      <WidgetInputContext.Provider value={{ focused: true, capturesArrows: true, mouse }}>
        <List items={items} />
      </WidgetInputContext.Provider>
    );
    const app = renderInk(view(['alpha', 'beta']));
    await tick();
    const send = (event: WidgetMouseEvent) =>
      handler?.(event, {
        pressEnter: (still) => {
          if (still) checks.push(still);
        },
      });
    // The selected row clicked: Enter, meant for alpha.
    send({ kind: 'click', x: 0, y: 0 });
    expect(checks[0]!()).toBe(true);
    // A refresh before Enter is read: row 0 is still selected, but it is gamma now.
    app.rerender(view(['gamma', 'beta']));
    await tick();
    expect(checks[0]!()).toBe(false);
  });

  test('a double-click whose first click already pressed Enter presses it once', async () => {
    const t = listProbe(true);
    await tick();
    t.send({ kind: 'click', x: 0, y: 0 });
    t.send({ kind: 'double', x: 0, y: 0 });
    expect(t.log).toEqual(['enter 0']);
  });
});
