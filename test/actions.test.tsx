import { afterEach, describe, expect, test } from 'bun:test';
import { Text, type Key } from 'ink';
import { cleanup, render } from 'ink-testing-library';
import { useEffect } from 'react';
import { z } from 'zod';
import { prepareAction, runAction } from '../src/actions/run.js';
import type { Action } from '../src/actions/schema.js';
import { fill, placeholders } from '../src/actions/template.js';
import { splitWords } from '../src/actions/words.js';
import { App } from '../src/app.js';
import { oneLine } from '../src/components/status-line.js';
import { parseConfig } from '../src/config/load.js';
import { createNoneAdapter } from '../src/terminal/none.js';
import {
  allCapabilities,
  TerminalError,
  type TabInfo,
  type TerminalAdapter,
} from '../src/terminal/types.js';
import { keyName, useWidgetInput } from '../src/widgets/input.js';
import { defineWidget, type AnyWidgetDef } from '../src/widgets/types.js';
import { memorySource, testMeta, testTypes } from './fixtures/widgets.js';

afterEach(() => cleanup());
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** A working adapter that records what it was asked to do. */
function recordingAdapter(options: { tabs?: TabInfo[]; fail?: string } = {}) {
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

const tabAction = (extra: Partial<Action> = {}): Action => ({ kind: 'tab', focus: true, ...extra });

describe('status line text', () => {
  test('folds lines into one, keeping other spacing', () => {
    expect(oneLine('first  \n   second\r\nthird')).toBe('first second third');
    expect(oneLine('a    b')).toBe('a    b');
    expect(oneLine('a\n\nb')).toBe('a b');
    expect(oneLine('a \r\n \n\t b')).toBe('a b');
    expect(oneLine('one line')).toBe('one line');
  });
  test('long runs of spaces take linear time', () => {
    const spaces = ' '.repeat(200_000);
    const started = performance.now();
    oneLine(`a${spaces}b`);
    oneLine(`a${spaces}\n${spaces}b`);
    oneLine(`a${'\n'.repeat(200_000)}b`);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe('keyName', () => {
  const key = (k: Partial<Key>) => ({ ...k }) as Key;
  test('Enter, Space and characters, but not with Ctrl or Alt', () => {
    expect(keyName('\r', key({ return: true }))).toBe('enter');
    expect(keyName(' ', key({}))).toBe('space');
    expect(keyName('s', key({}))).toBe('s');
    expect(keyName('\r', key({ return: true, meta: true }))).toBeUndefined();
    expect(keyName(' ', key({ ctrl: true }))).toBeUndefined();
    expect(keyName('s', key({ meta: true }))).toBeUndefined();
  });
});

describe('splitWords', () => {
  test('splits like a shell, without running one', () => {
    expect(splitWords('gh pr checkout {{number}}')).toEqual(['gh', 'pr', 'checkout', '{{number}}']);
    expect(splitWords(`git commit -m 'two words' "and \\"quoted\\""`)).toEqual([
      'git',
      'commit',
      '-m',
      'two words',
      'and "quoted"',
    ]);
    expect(splitWords('a\\ b  c')).toEqual(['a b', 'c']);
    expect(splitWords("''")).toEqual(['']);
    expect(splitWords('  ')).toEqual([]);
  });
  test('a placeholder with spaces inside its braces stays one word', () => {
    expect(splitWords('echo {{ number }} x{{ a }}y')).toEqual([
      'echo',
      '{{ number }}',
      'x{{ a }}y',
    ]);
    expect(
      prepareAction(tabAction({ command: 'gh pr view {{ number }}' }), { number: 7 }).argv,
    ).toEqual(['gh', 'pr', 'view', '7']);
  });

  test('braces that are not a placeholder keep normal quoting', () => {
    expect(splitWords(`echo '{{' '}}'`)).toEqual(['echo', '{{', '}}']);
    expect(splitWords(`echo "{{ a b }}"`)).toEqual(['echo', '{{ a b }}']);
    expect(splitWords('x {{ n }}')).toEqual(['x', '{{ n }}']);
  });

  test('shell syntax stays literal', () => {
    expect(splitWords('echo $HOME; rm -rf ~ && x | y')).toEqual([
      'echo',
      '$HOME;',
      'rm',
      '-rf',
      '~',
      '&&',
      'x',
      '|',
      'y',
    ]);
  });
  test('an unclosed quote is an error', () => {
    expect(() => splitWords("echo 'oops")).toThrow('unclosed single quote');
  });
});

describe('placeholders', () => {
  test('fills values from the item', () => {
    expect(fill('PR {{number}} on {{ branch }}', { number: 42, branch: 'fix' })).toBe(
      'PR 42 on fix',
    );
    expect(placeholders('{{a}} {{b}}')).toEqual(['a', 'b']);
  });
  test('an unknown placeholder names the field', () => {
    expect(() => fill('{{nope}}', { number: 1 })).toThrow('no "nope"');
    expect(() => fill('{{toString}}', {})).toThrow('no "toString"');
  });
  test('a hostile value stays a single argument', () => {
    const prepared = prepareAction(
      tabAction({ command: 'git checkout {{branch}}', name: '{{branch}}' }),
      { branch: 'x; rm -rf ~' },
    );
    expect(prepared.argv).toEqual(['git', 'checkout', 'x; rm -rf ~']);
    expect(prepared.name).toBe('x; rm -rf ~');
  });
  test('a value with quotes or spaces is not split again', () => {
    const prepared = prepareAction(tabAction({ command: 'echo {{title}}' }), {
      title: `it's "a" title`,
    });
    expect(prepared.argv).toEqual(['echo', `it's "a" title`]);
  });
});

describe('runAction', () => {
  test('with the none adapter nothing runs, and the message says why', async () => {
    const error = await runAction('checkout', tabAction(), {}, createNoneAdapter()).catch(
      (e: unknown) => e,
    );
    expect((error as Error).message).toBe("Can't run checkout: opening tabs needs Rex or Herdr");
  });

  test('an unknown placeholder stops the action before anything runs', async () => {
    const { adapter, calls } = recordingAdapter();
    const error = await runAction('x', tabAction({ command: 'echo {{nope}}' }), {}, adapter).catch(
      (e: unknown) => e,
    );
    expect((error as Error).message).toContain('nope');
    expect(calls).toEqual([]);
  });

  test('opens a named tab with the command, then types send', async () => {
    const { adapter, calls } = recordingAdapter();
    const message = await runAction(
      'checkout',
      tabAction({
        name: 'PR {{number}}',
        cwd: '/code/app',
        command: 'gh pr checkout {{number}}',
        focus: false,
        send: 'bun run dev',
      }),
      { number: 42 },
      adapter,
    );
    expect(message).toBe('checkout: opened tab PR 42');
    expect(calls).toEqual([
      { op: 'findTab', args: ['PR 42'] },
      {
        op: 'openTab',
        args: [
          { name: 'PR 42', cwd: '/code/app', argv: ['gh', 'pr', 'checkout', '42'], focus: false },
        ],
      },
      { op: 'send', args: [{ kind: 'pane', adapter: 'rex', id: 'block:9' }, 'bun run dev'] },
    ]);
  });

  test('an open tab with the same name is shown instead of opening another', async () => {
    const existing: TabInfo = {
      ref: { kind: 'tab', adapter: 'rex', id: 'window:3' },
      name: 'ENG-123',
      group: 'work',
      active: false,
      panes: [],
    };
    const { adapter, calls } = recordingAdapter({ tabs: [existing] });
    const message = await runAction(
      'story',
      tabAction({ name: '{{id}}' }),
      { id: 'ENG-123' },
      adapter,
    );
    expect(message).toBe('story: showed the open tab ENG-123');
    expect(calls.map((c) => c.op)).toEqual(['findTab', 'focus']);
  });

  test('with focus: false an open tab is reused without moving focus', async () => {
    const existing: TabInfo = {
      ref: { kind: 'tab', adapter: 'rex', id: 'window:3' },
      name: 'ENG-123',
      group: 'work',
      active: false,
      panes: [],
    };
    const { adapter, calls } = recordingAdapter({ tabs: [existing] });
    const message = await runAction(
      'story',
      tabAction({ name: '{{id}}', focus: false }),
      { id: 'ENG-123' },
      adapter,
    );
    expect(message).toBe('story: tab ENG-123 is already open');
    expect(calls.map((c) => c.op)).toEqual(['findTab']);
  });

  test('a padded placeholder with no value stops the action', async () => {
    const { adapter, calls } = recordingAdapter();
    const error = await runAction(
      'x',
      tabAction({ command: 'echo {{ number }}' }),
      {},
      adapter,
    ).catch((e: unknown) => e);
    expect((error as Error).message).toContain('no "number"');
    expect(calls).toEqual([]);
  });

  test('an open tab the terminal could not bring on screen is reported as such', async () => {
    const existing: TabInfo = {
      ref: { kind: 'tab', adapter: 'rex', id: 'window:3', group: 'session:2' },
      name: 'ENG-123',
      group: 'other',
      active: false,
      panes: [],
    };
    const { adapter } = recordingAdapter({ tabs: [existing] });
    adapter.focus = () => Promise.resolve(false);
    const message = await runAction('story', tabAction({ name: 'ENG-123' }), {}, adapter);
    expect(message).toBe(
      'story: tab ENG-123 is open in other, which rex could not bring on screen',
    );
  });

  test('pressing the key twice quickly opens the named tab once', async () => {
    const open: TabInfo[] = [];
    const { adapter, calls } = recordingAdapter({ tabs: open });
    // Slow lookups, and the opened tab appears in later listings, like a real terminal.
    const find = adapter.findTab;
    adapter.findTab = async (name) => {
      await tick(20);
      return find(name);
    };
    const openTab = adapter.openTab;
    adapter.openTab = async (o) => {
      const pane = await openTab(o);
      await tick(20); // opening a tab takes a moment
      open.push({
        ref: { kind: 'tab', adapter: 'rex', id: 'window:9' },
        name: o.name!,
        group: 'g',
        active: true,
        panes: [],
      });
      return pane;
    };
    const action = tabAction({ name: 'PR {{n}}', command: 'gh pr checkout {{n}}' });
    const results = await Promise.all([
      runAction('checkout', action, { n: 1 }, adapter),
      runAction('checkout', action, { n: 1 }, adapter),
      runAction('checkout', action, { n: 2 }, adapter),
    ]);
    expect(
      calls.filter((c) => c.op === 'openTab').map((c) => (c.args[0] as { name: string }).name),
    ).toEqual(['PR 1', 'PR 2']);
    expect(results).toEqual([
      'checkout: opened tab PR 1',
      'checkout: showed the open tab PR 1',
      'checkout: opened tab PR 2',
    ]);
  });

  test('send is never filled from the item', async () => {
    const { adapter, calls } = recordingAdapter();
    const error = await runAction(
      'dev',
      tabAction({ send: 'echo {{title}}' }),
      { title: '$(rm -rf ~)' },
      adapter,
    ).catch((e: unknown) => e);
    expect((error as Error).message).toContain('send cannot use {{placeholders}}');
    expect(calls).toEqual([]);
  });

  test('a split goes in the given direction', async () => {
    const { adapter, calls } = recordingAdapter();
    const message = await runAction(
      'tests',
      { kind: 'split', direction: 'below', command: 'bun test', focus: true },
      {},
      adapter,
    );
    expect(message).toBe('tests: split below');
    expect(calls[0]).toEqual({
      op: 'split',
      args: [{ direction: 'below', cwd: undefined, argv: ['bun', 'test'], focus: true }],
    });
  });

  test('a terminal failure becomes a message', async () => {
    const { adapter } = recordingAdapter({ fail: '`rex window new` timed out after 5 s' });
    const error = await runAction('t', tabAction(), {}, adapter).catch((e: unknown) => e);
    expect((error as Error).message).toBe('t failed: `rex window new` timed out after 5 s');
  });
});

describe('config', () => {
  const config = (actions: string, widgetActions: string) => `
terminal: { adapter: herdr, bin: { hc: /opt/hc } }
actions:
${actions}
grid: { columns: 1, rows: 1 }
widgets:
  - id: notes
    type: text
    position: { col: 0, row: 0 }
    options: { text: hi }
    actions: ${widgetActions}
`;

  test('a valid config keeps terminal, actions and bindings', () => {
    const result = parseConfig(
      config('  open: { kind: tab, name: Logs, command: "tail -f log" }', '{ enter: open }'),
      'c.yaml',
      testTypes,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.config.terminal).toEqual({ adapter: 'herdr', bin: { hc: '/opt/hc' } });
    expect(result.config.actions.open).toMatchObject({ kind: 'tab', name: 'Logs', focus: true });
    expect(result.config.widgets[0]!.actions).toEqual({ enter: 'open' });
  });

  test('an unknown action name lists the defined ones', () => {
    const result = parseConfig(
      config('  open: { kind: tab }', '{ enter: opne }'),
      'c.yaml',
      testTypes,
    );
    expect(result).toMatchObject({
      ok: false,
      issues: [
        {
          path: 'widgets[0].actions.enter',
          message: 'unknown action "opne". Defined actions: open',
          line: 11,
        },
      ],
    });
  });

  test('an invalid kind is reported at the action', () => {
    const result = parseConfig(
      config('  open: { kind: window }', '{ enter: open }'),
      'c.yaml',
      testTypes,
    );
    expect(result).toMatchObject({ ok: false, issues: [{ path: 'actions.open.kind', line: 4 }] });
  });

  test("keys dash uses, and things that aren't keys, are rejected", () => {
    const result = parseConfig(
      config('  open: { kind: tab }', '{ q: open, j: open, ctrl-x: open, s: open }'),
      'c.yaml',
      testTypes,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => [i.path, i.message])).toEqual([
      ['widgets[0].actions.q', '"q" is used by dash itself; pick another key'],
      ['widgets[0].actions.j', '"j" is used by dash itself; pick another key'],
      ['widgets[0].actions.ctrl-x', '"ctrl-x" is not a key: use enter, space or one character'],
    ]);
  });

  test("a bare ~ for cwd explains YAML's empty value", () => {
    const result = parseConfig(config('  home: { kind: tab, cwd: ~ }', '{}'), 'c.yaml', testTypes);
    expect(result).toMatchObject({
      ok: false,
      issues: [
        { path: 'actions.home.cwd', message: expect.stringContaining("write '~' (in quotes)") },
      ],
    });
  });

  test('placeholders in send are rejected in the config', () => {
    const result = parseConfig(
      config('  dev: { kind: tab, send: "git checkout {{branch}}" }', '{}'),
      'c.yaml',
      testTypes,
    );
    expect(result).toMatchObject({
      ok: false,
      issues: [
        {
          path: 'actions.dev.send',
          line: 4,
          message: expect.stringContaining('put values in command'),
        },
      ],
    });
  });

  test('terminal.adapter must be a known adapter', () => {
    const result = parseConfig(
      config('  open: { kind: tab }', '{}').replace('adapter: herdr', 'adapter: tmux'),
      'c.yaml',
      testTypes,
    );
    expect(result).toMatchObject({ ok: false, issues: [{ path: 'terminal.adapter' }] });
  });
});

describe('in the app', () => {
  /** A widget that reports a selection and records the keys it receives. */
  const received: string[] = [];
  const picker = defineWidget({
    type: 'picker',
    ...testMeta,
    title: 'Picker',
    options: z.strictObject({}),
    Component: ({ ctx }) => {
      useEffect(() => ctx.setSelection({ number: 42, branch: 'x; rm -rf ~' }), [ctx]);
      useWidgetInput((input, key) => received.push(key.return ? 'enter' : input));
      return <Text>PR 42</Text>;
    },
  });
  const types: AnyWidgetDef[] = [...testTypes, picker];
  const yaml = `
actions:
  checkout: { kind: tab, name: "PR {{number}}", command: "git checkout {{branch}}" }
  tests: { kind: split, command: "bun test", focus: false }
grid: { columns: 1, rows: 1 }
widgets:
  - { id: prs, type: picker, position: { col: 0, row: 0 }, actions: { enter: checkout, s: tests } }
`;

  const app = (adapter: TerminalAdapter) =>
    render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
      />,
    );

  test('the header names the active adapter', () => {
    expect(app(recordingAdapter().adapter).lastFrame()).toContain('terminal: rex');
    expect(app(createNoneAdapter()).lastFrame()).toContain('terminal: none');
  });

  test('Enter runs the bound action with the selected item, and the status line says so', async () => {
    received.length = 0;
    const { adapter, calls } = recordingAdapter();
    const ui = app(adapter);
    await tick();
    ui.stdin.write('\r');
    await tick();
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'PR 42',
      argv: ['git', 'checkout', 'x; rm -rf ~'],
    });
    expect(ui.lastFrame()).toContain('checkout: opened tab PR 42');
    // The widget never saw the key the action took; it still gets the others.
    ui.stdin.write('z');
    await tick();
    expect(received).toEqual(['z']);
  });

  test('a failure shows in the status line and dash keeps running', async () => {
    const ui = app(recordingAdapter({ fail: '`rex split` failed: no such block' }).adapter);
    await tick();
    ui.stdin.write('s');
    await tick();
    expect(ui.lastFrame()).toContain('tests failed: `rex split` failed: no such block');
    expect(ui.lastFrame()).toContain('PR 42');
  });

  test("a widget's own hint for a key an action took is not shown", () => {
    const probeYaml = `
actions:
  logs: { kind: tab, name: logs }
grid: { columns: 1, rows: 1 }
widgets:
  - { id: p, type: probe, position: { col: 0, row: 0 }, actions: { o: logs } }
`;
    const frame =
      render(
        <App
          version="0.1.0"
          source={memorySource(probeYaml).source}
          widgetTypes={testTypes}
          monochrome
          terminal={() => recordingAdapter().adapter}
        />,
      ).lastFrame() ?? '';
    const footer = frame.split('\n').at(-1)!;
    expect(footer).toContain('o logs');
    expect(footer).not.toContain('o open');
  });

  test('a multi-line error stays on the one status row', async () => {
    const ui = app(recordingAdapter({ fail: 'first line\n  second line' }).adapter);
    await tick();
    ui.stdin.write('s');
    await tick();
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('tests failed: first line second line');
    expect(frame.split('\n')).toHaveLength(24);
  });

  test('Alt+Enter is not Enter: it does not run the Enter action', async () => {
    const { adapter, calls } = recordingAdapter();
    const ui = app(adapter);
    await tick();
    ui.stdin.write('\u001B\r');
    await tick();
    expect(calls).toEqual([]);
  });

  test('with the none adapter the actions show as disabled, with the reason', async () => {
    const ui = app(createNoneAdapter());
    await tick();
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('enter checkout (needs Rex or Herdr)');
    // The footer is one line: hints past the edge are cut off, never wrapped.
    expect(frame.split('\n').at(-1)).toContain('s tests');
    expect(frame.split('\n')).toHaveLength(24);
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).toContain("Can't run checkout: opening tabs needs Rex or Herdr");
    ui.stdin.write('s');
    await tick();
    expect(ui.lastFrame()).toContain("Can't run tests: splitting panes needs Rex or Herdr");
  });
});
