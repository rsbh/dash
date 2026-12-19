import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../../app.js';
import { readFixtures } from '../../devkit/fixtures.js';
import { previewCtx, renderWidget, WidgetPreview } from '../../devkit/harness.js';
import { createNoneAdapter } from '../../terminal/none.js';
import type { PaneInfo, TabInfo, TabRef } from '../../terminal/types.js';
import { memorySource, recordingAdapter } from '../../../test/fixtures/widgets.js';
import { builtinThemes } from '../../theme/builtins.js';
import { ThemeProvider } from '../../theme/context.js';
import { WidgetInputContext } from '../input.js';
import { widgetTypes } from '../registry.js';
import type { WidgetCtx } from '../types.js';
import { createSource } from './data.js';
import terminalTabs from './index.js';
import { filterRows, inDisplayOrder, isSelf, statusKind, toLines, toRow } from './model.js';

afterEach(() => cleanup());
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name)!;
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const signal = new AbortController().signal;

async function eventually(check: () => void, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await tick(25);
    }
  }
}

const pane = (id: string, more: Partial<PaneInfo> = {}): PaneInfo => ({
  ref: { kind: 'pane', adapter: 'herdr', id },
  ...more,
});
const tab = (id: string, name: string, group: string, panes: PaneInfo[]): TabInfo => ({
  ref: { kind: 'tab', adapter: 'herdr', id, group },
  name,
  group,
  active: false,
  panes,
});

/** Herdr with spaces api (2 tabs) and web (1 tab), and dash in a tab of its own. */
const herdrTabs = [
  tab('t1', 'ENG-123', 'api', [
    pane('p1', { program: 'zsh' }),
    pane('p2', { program: 'claude-code', agentStatus: 'working' }),
  ]),
  tab('t2', 'server', 'api', [pane('p3', { program: 'node' })]),
  tab('t3', 'review', 'web', [pane('p4', { program: 'claude-code', agentStatus: 'idle' })]),
  tab('t4', 'home', 'web', [pane('dash-pane', { program: 'dash' })]),
];

describe('the model', () => {
  test('statuses: working, idle and done as Herdr says them; anything else needs input', () => {
    expect(statusKind('working')).toBe('working');
    expect(statusKind('idle')).toBe('idle');
    expect(statusKind('done')).toBe('done');
    expect(statusKind('waiting')).toBe('needs-input');
    // No guessing at other names: an unknown status asks for a look.
    for (const other of ['running', 'busy', 'finished', 'complete']) {
      expect(statusKind(other)).toBe('needs-input');
    }
    expect(statusKind(undefined)).toBeUndefined();
  });

  test('a row shows the pane that most needs a look, with its program', () => {
    expect(toRow(herdrTabs[0]!)).toMatchObject({
      name: 'ENG-123',
      group: 'api',
      program: 'claude-code',
      status: 'working',
    });
    const mixed = tab('t9', 'two agents', 'api', [
      pane('a', { program: 'claude-code', agentStatus: 'idle' }),
      pane('b', { program: 'codex', agentStatus: 'blocked' }),
    ]);
    expect(toRow(mixed)).toMatchObject({ program: 'codex', status: 'needs-input' });
    // Rex reports no status: the first program.
    expect(toRow(herdrTabs[1]!)).toMatchObject({ program: 'node', status: undefined });
  });

  test("dash's own tab, by the caller's tab or its pane", () => {
    const home = herdrTabs[3]!;
    expect(isSelf(home, { pane: 'dash-pane' })).toBe(true);
    expect(isSelf(home, { pane: 'elsewhere', tab: 't4' })).toBe(true);
    expect(isSelf(herdrTabs[0]!, { pane: 'dash-pane', tab: 't4' })).toBe(false);
    expect(isSelf(home, undefined)).toBe(false);
  });

  test('grouped by space, in the order the terminal listed them', () => {
    const lines = toLines(herdrTabs.slice(0, 3).map(toRow), 'session');
    expect(lines.map((l) => (l.kind === 'group' ? `[${l.name} ${l.count}]` : l.row.name))).toEqual([
      '[api 2]',
      'ENG-123',
      'server',
      '[web 1]',
      'review',
    ]);
    expect(toLines(herdrTabs.map(toRow), 'none').every((l) => l.kind === 'tab')).toBe(true);
  });

  test('spaces that share a name stay apart, and keys move in the order drawn', () => {
    // ~/work/api and ~/oss/api are both "api"; the terminal lists s1's tabs apart.
    const rows = [
      tab('a', 'A', 'api', []),
      tab('b', 'B', 'web', []),
      tab('c', 'C', 'api', []),
      tab('d', 'D', 'api', []),
    ].map(toRow);
    rows[2]!.ref.group = 's3';
    rows[3]!.ref.group = 'a';
    rows[0]!.ref.group = 'a';
    const lines = toLines(rows, 'session');
    expect(lines.map((l) => (l.kind === 'group' ? `[${l.name} ${l.count}]` : l.row.name))).toEqual([
      '[api 2]',
      'A',
      'D',
      '[web 1]',
      'B',
      '[api 1]',
      'C',
    ]);
    expect(inDisplayOrder(rows, 'session').map((r) => r.name)).toEqual(['A', 'D', 'B', 'C']);
    expect(inDisplayOrder(rows, 'none').map((r) => r.name)).toEqual(['A', 'B', 'C', 'D']);
  });

  test('the filter matches tab name, group or program', () => {
    const rows = herdrTabs.map(toRow);
    expect(filterRows(rows, 'claude').map((r) => r.name)).toEqual(['ENG-123', 'review']);
    expect(filterRows(rows, 'WEB').map((r) => r.name)).toEqual(['review', 'home']);
    expect(filterRows(rows, 'serv').map((r) => r.name)).toEqual(['server']);
  });
});

const ctxWith = (adapter: ReturnType<typeof recordingAdapter>['adapter']) =>
  ({ adapter }) as Parameters<typeof createSource>[1];

describe('the data source', () => {
  const caller = { kind: 'pane' as const, adapter: 'herdr' as const, id: 'dash-pane', tab: 't4' };

  test("lists every tab but dash's own", async () => {
    const { adapter } = recordingAdapter({ tabs: herdrTabs, caller });
    const data = await createSource({ group: 'session', hideSelf: true }, ctxWith(adapter)).load(
      signal,
    );
    expect(data.rows.map((r) => r.name)).toEqual(['ENG-123', 'server', 'review']);
  });

  test('hideSelf: false keeps it', async () => {
    const { adapter } = recordingAdapter({ tabs: herdrTabs, caller });
    const data = await createSource({ group: 'session', hideSelf: false }, ctxWith(adapter)).load(
      signal,
    );
    expect(data.rows.map((r) => r.name)).toContain('home');
  });
});

/** The widget from its fixture, with the tab operations recorded. */
function start(fail?: string) {
  const calls: { op: string; ref: TabRef; name?: string }[] = [];
  const done = <T,>(value: T) => (fail ? Promise.reject(new Error(fail)) : Promise.resolve(value));
  const tabs: WidgetCtx['tabs'] = {
    focus: (ref) => {
      calls.push({ op: 'focus', ref });
      return done(true);
    },
    rename: (ref, name) => {
      calls.push({ op: 'rename', ref, name });
      return done(undefined);
    },
    close: (ref) => {
      calls.push({ op: 'close', ref });
      return done(undefined);
    },
  };
  const ui = renderWidget(terminalTabs, { fixture: fixture('default'), ctx: { tabs } });
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      ui.stdin.write(key);
      await tick();
    }
  };
  return { ui, calls, press, frame: () => ui.lastFrame() ?? '' };
}

describe('the widget', () => {
  test('groups with their tabs, programs and status markers', () => {
    const lines = start().frame().split('\n');
    const line = (text: string) => lines.find((l) => l.includes(text)) ?? '';
    expect(line('api (2)')).toBeTruthy();
    expect(line('web (1)')).toBeTruthy();
    expect(line('ENG-123')).toContain('●');
    expect(line('ENG-123')).toContain('claude-code · working');
    expect(line('server')).toContain('node');
    expect(line('review')).toContain('!');
    expect(line('review')).toContain('waiting');
  });

  test('with no other tabs it says so', () => {
    const frame = renderWidget(terminalTabs, {
      fixture: fixture('empty'),
      state: 'empty',
    }).lastFrame();
    expect(frame).toContain('No other tabs open');
  });

  test('Enter shows the selected tab', async () => {
    const { calls, press, frame } = start();
    await press('j', '\r');
    await eventually(() =>
      expect(calls).toEqual([{ op: 'focus', ref: expect.objectContaining({ id: 'tab-2' }) }]),
    );
    await eventually(() => expect(frame()).toContain('Showing server'));
  });

  test('a click selects a tab, a second shows it; group headers are not tabs', async () => {
    const { ui, calls, frame } = start();
    await tick();
    const lines = frame().split('\n');
    // Content lines start below the frame's top border.
    const y = (text: string) => lines.findIndex((l) => l.includes(text)) - 1;
    ui.mouse({ kind: 'double', x: 2, y: y('api (2)') });
    expect(ui.enters()).toBe(0);
    ui.mouse({ kind: 'click', x: 4, y: y('server') });
    ui.mouse({ kind: 'click', x: 4, y: y('server') });
    await eventually(() =>
      expect(calls).toEqual([{ op: 'focus', ref: expect.objectContaining({ id: 'tab-2' }) }]),
    );
  });

  test('the wheel moves down the tabs as drawn, past group headers', async () => {
    const { ui, press, frame } = start();
    await tick();
    for (let i = 0; i < 2; i++) ui.mouse({ kind: 'wheel', direction: 'down', x: 0, y: 0 });
    await press('x');
    expect(frame()).toContain('Close review? [y/N]');
    // The prompt has the widget's attention: clicks wait.
    ui.mouse({ kind: 'double', x: 4, y: 1 });
    expect(ui.enters()).toBe(0);
  });

  test('x asks, and closes only after y', async () => {
    const { calls, press, frame } = start();
    await press('x');
    expect(frame()).toContain('Close ENG-123? [y/N]');
    await press('n');
    expect(calls).toEqual([]);
    await press('x', 'y');
    await eventually(() =>
      expect(calls.map((c) => [c.op, c.ref.id])).toEqual([['close', 'tab-1']]),
    );
    await eventually(() => expect(frame()).toContain('Closed ENG-123'));
  });

  test('n renames through an inline input', async () => {
    const { calls, press, frame } = start();
    await press('n');
    expect(frame()).toContain('name: ENG-123');
    await press('\u0015', 'r', 'e', 'v', 'i', 'e', 'w', '\r'); // Ctrl+U clears
    await eventually(() =>
      expect(calls).toEqual([
        { op: 'rename', ref: expect.objectContaining({ id: 'tab-1' }), name: 'review' },
      ]),
    );
    await eventually(() => expect(frame()).toContain('Renamed to review'));
  });

  test('/ filters by program, and Enter acts on what is left', async () => {
    const { calls, press, frame } = start();
    await press('/', 'n', 'o', 'd', 'e', '\r');
    expect(frame()).not.toContain('ENG-123');
    expect(frame()).toContain('server');
    await press('\r');
    await eventually(() => expect(calls.map((c) => c.ref.id)).toEqual(['tab-2']));
  });

  test('Esc at the close prompt keeps the tab, and does not quit dash', async () => {
    const { calls, press, frame } = start();
    await press('x');
    expect(frame()).toContain('Close ENG-123?');
    await press('\u001B', 'y');
    await tick(100);
    expect(frame()).not.toContain('Close ENG-123?');
    expect(calls).toEqual([]);
  });

  test('a filter that hides the selected tab moves Enter with the highlight', async () => {
    const { calls, press } = start();
    // ENG-123 is selected; the filter leaves only server, then Esc clears it.
    await press('/', 'n', 'o', 'd', 'e', '\u001B');
    await tick(100);
    await press('\r');
    await eventually(() => expect(calls.map((c) => c.ref.id)).toEqual(['tab-2']));
  });

  test('at its 16-column minimum, the tab names still show', () => {
    const frame = renderWidget(terminalTabs, {
      fixture: fixture('default'),
      // 16 inside the frame's borders.
      size: { w: 18, h: 8 },
    }).lastFrame();
    expect(frame).toContain('ENG-123');
    expect(frame).toContain('server');
  });

  test('after refreshes close tabs above and then the selected one, the next tab down is selected', async () => {
    const rows = ['A', 'B', 'C', 'D', 'E'].map((name) => toRow(tab(name, name, 'api', [])));
    const calls: string[] = [];
    const ctx = {
      ...previewCtx(),
      tabs: {
        focus: (ref: TabRef) => {
          calls.push(ref.id);
          return Promise.resolve(true);
        },
        rename: () => Promise.resolve(),
        close: () => Promise.resolve(),
      },
    };
    const view = (shown: typeof rows) => (
      <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
        <WidgetInputContext.Provider value={{ focused: true, capturesArrows: true }}>
          <WidgetPreview
            def={terminalTabs}
            options={{ group: 'session', hideSelf: true }}
            data={{ status: 'ready', data: { rows: shown }, refreshing: false }}
            size={{ w: 40, h: 10 }}
            ctx={ctx}
          />
        </WidgetInputContext.Provider>
      </ThemeProvider>
    );
    const ui = render(view(rows));
    await tick(100);
    for (const key of ['j', 'j']) {
      ui.stdin.write(key);
      await tick();
    }
    ui.rerender(view(rows.filter((r) => r.name !== 'A')));
    await tick();
    ui.rerender(view(rows.filter((r) => r.name !== 'A' && r.name !== 'C')));
    await tick();
    ui.stdin.write('\r');
    await eventually(() => expect(calls).toEqual(['D']));
  });

  test("a failure shows the terminal's message", async () => {
    const { press, frame } = start('no such tab');
    await press('\r');
    await eventually(() => expect(frame()).toContain('no such tab'));
  });
});

describe('in dash', () => {
  const yaml = `grid: { columns: 1, rows: 1 }
widgets:
  - { id: tabs, type: terminal-tabs, position: { col: 0, row: 0 } }
`;

  test('without Rex or Herdr it says it needs one', async () => {
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        terminal={() => createNoneAdapter()}
        env={{ HOME: '/nowhere' }}
      />,
    );
    await eventually(() => expect(ui.lastFrame()).toContain('Rex or Herdr'));
  });

  test('in Herdr, it lists the tabs and Enter focuses one', async () => {
    const recorded = recordingAdapter({ tabs: herdrTabs });
    const adapter = { ...recorded.adapter, id: 'herdr' as const };
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        terminal={() => adapter}
        env={{ HOME: '/nowhere' }}
      />,
    );
    await eventually(() => expect(ui.lastFrame()).toContain('ENG-123'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    ui.stdin.write('\r');
    await eventually(() =>
      expect(
        recorded.calls.filter((c) => c.op === 'focus').map((c) => (c.args[0] as TabRef).id),
      ).toEqual(['t1']),
    );
  });
});
