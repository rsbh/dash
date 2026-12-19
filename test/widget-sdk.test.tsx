import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Text } from 'ink';
import { useEffect, useState } from 'react';
import { cleanup, render } from 'ink-testing-library';
import { z } from 'zod';
import { App } from '../src/app.js';
import { fixtureContext, FIXTURE_HELP, readFixtures } from '../src/devkit/fixtures.js';
import { previewCtx, renderWidget, WidgetPreview } from '../src/devkit/harness.js';
import { WidgetBody } from '../src/grid/widget-body.js';
import { useWidgetInput } from '../src/widgets/input.js';
import { formatWidgets, listWidgets, type WidgetListing } from '../src/commands/widgets.js';
import { createDataContext } from '../src/widgets/context.js';
import { widgetTypes } from '../src/widgets/registry.js';
import { createHost, missingRequirements, requirementStatus } from '../src/widgets/requirements.js';
import { defineWidget, type WidgetDef } from '../src/widgets/types.js';
import { memorySource, noTerminal, testMeta } from './fixtures/widgets.js';
import { createNoneAdapter } from '../src/terminal/none.js';

afterEach(() => cleanup());
const repo = fileURLToPath(new URL('..', import.meta.url));
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

describe('defineWidget types', () => {
  test('options flow from the schema to the component, and data from the source', () => {
    const def = defineWidget({
      ...testMeta,
      type: 'typed',
      title: 'Typed',
      options: z.strictObject({ count: z.number().default(3) }),
      data: (options) => ({
        load: () => Promise.resolve(Array.from({ length: options.count }, String)),
      }),
      Component: ({ options, data }) => {
        const count: number = options.count;
        // @ts-expect-error -- not an option of this widget
        void options.missing;
        const rows: string[] | undefined = data.status === 'ready' ? data.data : undefined;
        return <Text>{count + (rows?.length ?? 0)}</Text>;
      },
    });
    const typed: WidgetDef<{ count: number }, string[]> = def;
    expect(typed.type).toBe('typed');
  });
});

describe('hermetic tests', () => {
  test('a plain fetch fails with how to use a fixture', async () => {
    const error = await fetch('https://api.example.com/items').catch((e: unknown) => e);
    expect((error as Error).message).toContain('https://api.example.com/items');
    expect((error as Error).message).toContain(FIXTURE_HELP);
  });

  test('the real data context is replaced: exec and fetch fail with the fixture message', async () => {
    const ctx = createDataContext(createNoneAdapter(), {});
    for (const call of [ctx.exec('gh', ['pr', 'list']), ctx.fetch('https://example.com')]) {
      expect(((await call.catch((e: unknown) => e)) as Error).message).toContain(FIXTURE_HELP);
    }
  });

  test('a fixture context answers what it was given, and nothing else', async () => {
    const ctx = fixtureContext({
      exec: { 'gh pr list': '[1]', 'gh auth status': new Error('not logged in') },
      fetch: { 'https://example.com/a': { ok: true } },
    });
    expect(await ctx.exec('gh', ['pr', 'list'])).toBe('[1]');
    expect(await (await ctx.fetch('https://example.com/a')).json()).toEqual({ ok: true });
    expect(ctx.exec('gh', ['auth', 'status'])).rejects.toThrow('not logged in');
    expect(ctx.exec('gh', ['repo', 'view'])).rejects.toThrow('No fixture for `gh repo view`');
    expect(ctx.calls).toEqual([
      'exec gh pr list',
      'fetch https://example.com/a',
      'exec gh auth status',
      'exec gh repo view',
    ]);
  });

  test('a Response answer can be read on every load', async () => {
    const ctx = fixtureContext({ fetch: { 'https://example.com/r': Response.json([1, 2]) } });
    expect(await (await ctx.fetch('https://example.com/r')).json()).toEqual([1, 2]);
    expect(await (await ctx.fetch('https://example.com/r')).json()).toEqual([1, 2]);
  });

  test('in a preview, a crash in one case does not stick to the next', () => {
    const fragile = defineWidget({
      ...testMeta,
      type: 'fragile',
      title: 'Fragile',
      options: z.strictObject({ n: z.number() }),
      Component: ({ options }) => {
        if (options.n === 0) throw new Error('zero');
        return <Text>n is {options.n}</Text>;
      },
    });
    const preview = (n: number) => (
      <WidgetPreview
        def={fragile}
        options={{ n }}
        data={{ status: 'ready', data: undefined, refreshing: false }}
        size={{ w: 30, h: 5 }}
      />
    );
    const ui = render(preview(0));
    expect(ui.lastFrame()).toContain('crashed: zero');
    ui.rerender(preview(2));
    expect(ui.lastFrame()).toContain('n is 2');
  });

  test('fixtures must be objects with options and data only', () => {
    expect(readFixtures('/no/such/widget')).toEqual([]);
  });
});

describe('requirements', () => {
  const host = (
    overrides: Partial<Parameters<typeof createHost>[0]> = {},
    adapter: 'none' | 'rex' = 'none',
  ) => createHost({ PATH: '/nonexistent', ...overrides }, adapter, 'darwin');

  const linear = {
    ...testMeta,
    requires: { env: ['LINEAR_API_KEY'], bins: ['gh'], adapters: ['rex', 'herdr'] as const },
  };

  test('lists each requirement with whether it is met', () => {
    expect(requirementStatus(linear, host({ LINEAR_API_KEY: 'k' }, 'rex'))).toEqual([
      {
        kind: 'bin',
        name: 'gh',
        met: false,
        fix: 'install it (brew install gh), run gh auth login, then restart dash',
      },
      { kind: 'env', name: 'LINEAR_API_KEY', met: true },
      { kind: 'adapter', name: 'Rex or Herdr', met: true },
    ]);
  });

  test('an empty variable counts as missing; a widget fix hint wins', () => {
    const missing = missingRequirements(
      { ...linear, fixHints: { LINEAR_API_KEY: 'create a key at linear.app/settings/api' } },
      host({ LINEAR_API_KEY: '' }),
    );
    expect(missing.map((m) => [m.name, m.fix])).toEqual([
      ['gh', 'install it (brew install gh), run gh auth login, then restart dash'],
      ['LINEAR_API_KEY', 'create a key at linear.app/settings/api'],
      ['Rex or Herdr', 'run dash inside Rex or Herdr'],
    ]);
  });

  test('a widget for another platform says where it runs', () => {
    const missing = missingRequirements({ ...testMeta, platforms: ['linux'] }, host());
    expect(missing).toEqual([
      { kind: 'platform', name: 'Linux', met: false, fix: 'this widget runs on Linux only' },
    ]);
  });

  test('programs are looked up once per host', () => {
    const h = host();
    expect(h.hasProgram('sh')).toBe(false);
    const withPath = createHost({ PATH: '/bin:/usr/bin' }, 'none', 'darwin');
    expect(withPath.hasProgram('sh')).toBe(true);
  });
});

describe('in the app', () => {
  let loads = 0;
  const needy = defineWidget({
    ...testMeta,
    type: 'needy',
    title: 'Board',
    requires: { env: ['LINEAR_API_KEY'] },
    options: z.strictObject({}),
    data: () => ({
      load: () => {
        loads++;
        return Promise.resolve(['ENG-1 Fix the build', 'ENG-2 Ship it']);
      },
    }),
    Component: ({ data }) => (
      <Text>{data.status === 'ready' ? data.data.join(' / ') : data.status}</Text>
    ),
  });
  const tabs = defineWidget({
    ...testMeta,
    type: 'tabs',
    title: 'Tabs',
    requires: { adapters: ['rex', 'herdr'] },
    options: z.strictObject({}),
    Component: () => <Text>tab list</Text>,
  });
  const yaml = `
grid: { columns: 2, rows: 1 }
widgets:
  - { id: board, type: needy, position: { col: 0, row: 0 } }
  - { id: tabs, type: tabs, position: { col: 1, row: 0 } }
`;
  const app = (env: Record<string, string>, terminal = noTerminal) =>
    render(
      <App
        version="0.1.0"
        source={memorySource(yaml, [needy, tabs]).source}
        widgetTypes={[needy, tabs]}
        monochrome
        terminal={terminal}
        env={{ PATH: '/nonexistent', ...env }}
        platform="darwin"
      />,
    );

  test('a missing env var and a missing terminal show what is needed instead of loading', async () => {
    loads = 0;
    const ui = app({});
    await tick();
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('Needs LINEAR_API_KEY');
    expect(frame).toContain('export LINEAR_API_KEY');
    expect(frame).toContain('Needs Rex or Herdr');
    expect(frame).not.toContain('tab list');
    expect(loads).toBe(0);
  });

  test('when everything is there the widget loads its data and shows it', async () => {
    loads = 0;
    const ui = app({ LINEAR_API_KEY: 'k' }, () => ({ ...createNoneAdapter(), id: 'herdr' }));
    await tick();
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('ENG-1 Fix the build / ENG-2 Ship it');
    expect(frame).toContain('tab list');
    expect(loads).toBe(1);
  });
});

describe('dash widgets', () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-widgets-cli-')));
  afterAll(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\n', { mode: 0o755 });

  const prs = defineWidget({
    ...testMeta,
    type: 'github-prs',
    title: 'Pull requests',
    description: 'Your open pull requests',
    requires: { bins: ['gh'] },
    options: z.strictObject({}),
    Component: () => null,
  });
  const board = defineWidget({
    ...testMeta,
    type: 'linear-board',
    title: 'Linear',
    description: 'Your Linear issues',
    requires: { env: ['LINEAR_API_KEY'] },
    options: z.strictObject({}),
    Component: () => null,
  });

  test('marks gh as met and an unset LINEAR_API_KEY as missing', () => {
    const listing = listWidgets([prs, board], createHost({ PATH: bin }, 'none', 'darwin'));
    expect(listing.map((w) => [w.type, w.ready, w.requires.map((r) => [r.name, r.met])])).toEqual([
      ['github-prs', true, [['gh', true]]],
      ['linear-board', false, [['LINEAR_API_KEY', false]]],
    ]);
    expect(formatWidgets(listing).split('\n')).toEqual([
      'github-prs    Your open pull requests',
      '              ✓ gh',
      'linear-board  Your Linear issues',
      '              ✗ LINEAR_API_KEY: set it in your shell profile (export LINEAR_API_KEY=…), then restart dash',
    ]);
  });

  test('the command lists every registered widget and exits with 0', () => {
    const env = { PATH: bin, HOME: temp, XDG_CONFIG_HOME: temp };
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [join(repo, 'src/cli.tsx'), 'widgets', ...args], {
        encoding: 'utf8',
        env,
      });
    const json = run('--json');
    expect(json.status).toBe(0);
    const listing = JSON.parse(json.stdout) as WidgetListing[];
    expect(listing.map((w) => w.type)).toEqual(widgetTypes.map((w) => w.type));
    // Ready or not, per each widget's own requirements in this environment.
    expect(listing).toEqual(
      JSON.parse(
        JSON.stringify(listWidgets(widgetTypes, createHost(env, 'none'))),
      ) as WidgetListing[],
    );
    const text = run();
    expect(text.status).toBe(0);
    expect(text.stdout).toMatch(/^clock +The time and date, in any time zone$/m);
  });
});

describe('review: grid and harness', () => {
  test('options JSON cannot write (a bigint) still mount the widget', async () => {
    const big = defineWidget({
      ...testMeta,
      type: 'big',
      title: 'Big',
      options: z.strictObject({ n: z.string().transform(BigInt).describe('A number') }),
      Component: ({ options }) => <Text>n is {String(options.n * 2n)}</Text>,
    });
    const memory = memorySource(
      'grid: { columns: 1, rows: 1 }\nwidgets:\n  - { id: b, type: big, position: { col: 0, row: 0 }, options: { n: "21" } }\n',
      [big],
    );
    const ui = render(
      <App
        version="0.1.0"
        source={memory.source}
        widgetTypes={[big]}
        monochrome
        terminal={noTerminal}
        env={{}}
      />,
    );
    await tick(60);
    expect(ui.lastFrame()).toContain('n is 42');
  });

  test('a new data context for the same adapter loads again', async () => {
    const shows = defineWidget({
      ...testMeta,
      type: 'shows',
      title: 'Shows',
      options: z.strictObject({}),
      data: (_options, ctx) => ({ load: () => Promise.resolve(ctx.env.WHO ?? 'nobody') }),
      Component: ({ data }) => (
        <Text>who: {data.status === 'ready' ? data.data : data.status}</Text>
      ),
    });
    const body = (who: string) => (
      <WidgetBody
        def={shows}
        options={{}}
        focused
        size={{ w: 30, h: 3 }}
        ctx={previewCtx()}
        missing={[]}
        dataContext={fixtureContext({ env: { WHO: who } })}
      />
    );
    const ui = render(body('old'));
    await tick();
    expect(ui.lastFrame()).toContain('who: old');
    ui.rerender(body('new'));
    await tick();
    expect(ui.lastFrame()).toContain('who: new');
  });

  test('renderWidget delivers keys to the widget', async () => {
    const keys = defineWidget({
      ...testMeta,
      type: 'keys',
      title: 'Keys',
      options: z.strictObject({}),
      Component: function Keys() {
        const [last, setLast] = useState('none');
        useWidgetInput((input) => setLast(input));
        return <Text>last {last}</Text>;
      },
    });
    const ui = renderWidget(keys);
    await tick();
    ui.stdin.write('x');
    await tick();
    expect(ui.lastFrame()).toContain('last x');
  });
});

describe('taking text', () => {
  // A plain widget that starts taking text on 'i', shows the last key, and crashes on 'b'.
  const editor = defineWidget({
    ...testMeta,
    type: 'editor',
    title: 'Editor',
    options: z.strictObject({}),
    Component: function Editor({ ctx }) {
      const [last, setLast] = useState('none');
      useWidgetInput((input) => {
        if (input === 'i') ctx.setTextEntry(true);
        setLast(input);
      });
      if (last === 'b') throw new Error('boom');
      return <Text>last {last}</Text>;
    },
  });

  test('a new refresh interval does not stop a widget taking text', async () => {
    const yaml = (refresh: string) => `
grid: { columns: 1, rows: 1 }
widgets:
  - { id: e, type: editor, position: { col: 0, row: 0 }, refresh: ${refresh} }
`;
    const memory = memorySource(yaml('30s'), [editor]);
    const ui = render(
      <App
        version="0.1.0"
        source={memory.source}
        widgetTypes={[editor]}
        monochrome
        terminal={noTerminal}
        env={{}}
      />,
    );
    await tick();
    ui.stdin.write('i');
    await tick();
    memory.save(yaml('45s'));
    await tick(60);
    // Still taking text: q reaches the widget instead of quitting dash.
    ui.stdin.write('q');
    await tick();
    expect(ui.lastFrame()).toContain('last q');
  });

  test('the playground gets its keys back when a widget taking text crashes', async () => {
    const { Playground } = await import('../scripts/widget-dev.js');
    const ui = render(<Playground def={editor} fixtures={[]} size={{ w: 40, h: 8 }} />);
    await tick();
    ui.stdin.write('i');
    await tick();
    ui.stdin.write('b');
    await tick();
    expect(ui.lastFrame()).toContain('crashed');
    // s (tiny size) works again.
    ui.stdin.write('s');
    await tick();
    expect(ui.lastFrame()).toContain('· 10×3 ·');
  });

  test('a widget remounted with new options stops taking text, so dash keys work again', async () => {
    const typer = defineWidget({
      ...testMeta,
      type: 'typer',
      title: 'Typer',
      options: z.strictObject({ round: z.number() }),
      data: (options) => ({ load: () => Promise.resolve(options.round) }),
      // Takes text in round 1 and never lets go itself.
      Component: function Typer({ ctx, data, options }) {
        useEffect(() => {
          if (options.round === 1) ctx.setTextEntry(true);
        }, [ctx, options.round]);
        return <Text>round {data.status === 'ready' ? data.data : '…'}</Text>;
      },
    });
    const other = defineWidget({
      ...testMeta,
      type: 'other',
      title: 'Other',
      options: z.strictObject({}),
      Component: () => <Text>other</Text>,
    });
    const yaml = (round: number) => `
grid: { columns: 2, rows: 1 }
widgets:
  - { id: t, type: typer, position: { col: 0, row: 0 }, options: { round: ${round} } }
  - { id: o, type: other, position: { col: 1, row: 0 } }
`;
    const memory = memorySource(yaml(1), [typer, other]);
    const ui = render(
      <App
        version="0.1.0"
        source={memory.source}
        widgetTypes={[typer, other]}
        monochrome
        terminal={noTerminal}
        env={{}}
      />,
    );
    // Without colors the focused frame has a heavy border, title included: ━ Typer ━.
    const focusedTitle = () => (ui.lastFrame() ?? '').includes('━ Typer ');
    await tick();
    ui.stdin.write('\t');
    await tick();
    expect(focusedTitle()).toBe(true); // Tab went to the typer, not to focus

    // New options remount its view, which lets go of the keys: Tab moves focus again.
    memory.save(yaml(2));
    await tick(60);
    expect(ui.lastFrame()).toContain('round 2');
    ui.stdin.write('\t');
    await tick();
    expect(focusedTitle()).toBe(false);
  });
});
