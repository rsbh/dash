import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'bun:test';
import { detectAdapter } from '../src/terminal/detect.js';
import { createExec, resolveBinary, type BinaryKey, type Exec } from '../src/terminal/exec.js';
import { createHerdrAdapter, herdrArgs, splitArgv } from '../src/terminal/herdr.js';
import { createAdapter, terminalFactory } from '../src/terminal/index.js';
import { createNoneAdapter } from '../src/terminal/none.js';
import { createRexAdapter, parseRexWindows, rexArgs } from '../src/terminal/rex.js';
import {
  ADAPTER_IDS,
  ADAPTER_SETTINGS,
  TerminalError,
  type TabRef,
} from '../src/terminal/types.js';
import { SHARED_FLAGS } from '../src/cli/command.js';
import { buildConfigSchema } from '../src/config/schema.js';
import { DETECTORS } from '../src/terminal/detect.js';
import { requiredCapabilities } from '../src/actions/run.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-terminal-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/terminal/${name}`, import.meta.url), 'utf8');

/** Writes an executable sh script. */
function script(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** An Exec that records calls and answers from a table keyed by the first arguments. */
function fakeExec(answers: Record<string, string> = {}) {
  const calls: [BinaryKey, string[]][] = [];
  const exec: Exec = (key, args) => {
    calls.push([key, [...args]]);
    const match = Object.keys(answers)
      .filter((prefix) => `${key} ${args.join(' ')}`.startsWith(prefix))
      .toSorted((a, b) => b.length - a.length)[0];
    return Promise.resolve(match === undefined ? '{}' : answers[match]!);
  };
  return { exec, calls };
}

describe('detectAdapter', () => {
  test('REX_BLOCK selects rex', () => {
    expect(detectAdapter({ REX_BLOCK: 'block:1' })).toBe('rex');
  });
  test('HC_TERMINAL_ID selects herdr', () => {
    expect(detectAdapter({ HC_TERMINAL_ID: 't7' })).toBe('herdr');
  });
  test('neither selects none', () => {
    expect(detectAdapter({ TERM_PROGRAM: 'iTerm.app', TMUX: '/tmp/tmux' })).toBe('none');
  });
  test('both set: rex wins, the innermost multiplexer', () => {
    expect(detectAdapter({ REX_BLOCK: 'block:1', HC_TERMINAL_ID: 't7' })).toBe('rex');
  });
  test('the config forces an adapter', () => {
    expect(detectAdapter({ REX_BLOCK: 'block:1' }, 'herdr')).toBe('herdr');
    expect(detectAdapter({ REX_BLOCK: 'block:1' }, 'none')).toBe('none');
    expect(detectAdapter({ HC_TERMINAL_ID: 't7' }, 'auto')).toBe('herdr');
  });
});

describe('choosing the adapter', () => {
  const env = { REX_BLOCK: 'block:1' };
  test('--terminal wins over the config, which wins over detection', () => {
    expect(terminalFactory(undefined, env, fakeExec().exec)().id).toBe('rex');
    expect(terminalFactory(undefined, env, fakeExec().exec)({ adapter: 'herdr' }).id).toBe('herdr');
    expect(terminalFactory('none', env, fakeExec().exec)({ adapter: 'herdr' }).id).toBe('none');
    expect(terminalFactory('auto', env, fakeExec().exec)({ adapter: 'herdr' }).id).toBe('rex');
  });

  test('one list of adapters feeds detection, the config, the flag and createAdapter', () => {
    expect(ADAPTER_SETTINGS).toEqual(['auto', ...ADAPTER_IDS]);
    for (const detector of DETECTORS) expect(ADAPTER_IDS).toContain(detector.id);
    for (const id of ADAPTER_IDS) {
      expect(createAdapter(id, { exec: fakeExec().exec, env: {} }).id).toBe(id);
    }
    expect(SHARED_FLAGS.terminal.valueName).toBe(`<${ADAPTER_SETTINGS.join('|')}>`);
    const schema = buildConfigSchema([]);
    const grid = { columns: 1, rows: 1 };
    for (const adapter of ADAPTER_SETTINGS) {
      expect(schema.safeParse({ terminal: { adapter }, grid }).success).toBe(true);
    }
    const bad = schema.safeParse({ terminal: { adapter: 'tmux' }, grid });
    expect(bad.error?.issues[0]?.message).toBe(`use one of: ${ADAPTER_SETTINGS.join(', ')}`);
  });
});

describe('resolveBinary', () => {
  const bin = join(temp, 'bin');
  const home = join(temp, 'home');
  const onPath = script(bin, 'rex', 'echo path');
  const known = script(join(home, '.local/bin'), 'herdr-app', 'echo known');
  const configured = script(join(temp, 'custom'), 'my-hc', 'echo custom');

  test('the configured path wins', () => {
    expect(resolveBinary('hc', { configured: { hc: configured }, env: { PATH: bin }, home })).toBe(
      configured,
    );
  });
  test('then PATH', () => {
    expect(resolveBinary('rex', { env: { PATH: bin }, home })).toBe(onPath);
  });
  test('then the known install locations', () => {
    expect(resolveBinary('herdrApp', { env: { PATH: '/nowhere' }, home })).toBe(known);
  });
  test('a missing binary names where dash looked', () => {
    expect(() => resolveBinary('hc', { env: { PATH: '/nowhere' }, home })).toThrow(
      /`hc` was not found \(looked on PATH and in .*\.local\/bin\/hc/,
    );
  });
  test('a configured path may start with ~/', () => {
    const inHome = script(join(home, 'tools'), 'rex', 'echo home');
    expect(
      resolveBinary('rex', { configured: { rex: '~/tools/rex' }, env: { PATH: '' }, home }),
    ).toBe(inHome);
  });

  test('createExec runs a ~/ binary from the config', async () => {
    script(join(home, 'tools'), 'hc', 'echo ran-from-home');
    const exec = createExec({
      configured: { hc: '~/tools/hc' },
      env: { PATH: '/usr/bin:/bin' },
      home,
    });
    expect((await exec('hc', ['ls'])).trim()).toBe('ran-from-home');
  });

  test('a configured path that does not exist is reported as such', () => {
    expect(() =>
      resolveBinary('rex', { configured: { rex: join(temp, 'nope') }, env: { PATH: bin }, home }),
    ).toThrow('terminal.bin.rex');
  });
});

describe('createExec', () => {
  const bin = join(temp, 'exec-bin');
  // Prints its arguments as JSON, one array element per argument.
  script(bin, 'rex', `node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@"`);
  script(bin, 'herdr-app', `echo '{"error": "no tab \\"nope\\""}'; exit 1`);
  script(bin, 'hc', 'sleep 5');
  const env = { PATH: `${bin}:${process.env.PATH}` };

  test('arguments reach the program exactly, without a shell', async () => {
    const exec = createExec({ env, home: temp });
    const hostile = 'x; rm -rf ~ $(whoami) `id` "q" \\';
    const out = await exec('rex', ['send', '--', hostile, '--flag-looking']);
    expect(JSON.parse(out)).toEqual(['send', '--', hostile, '--flag-looking']);
  });
  test('a failure carries the CLI error message', async () => {
    const exec = createExec({ env, home: temp });
    const error = await exec('herdrApp', ['do', 'tab.close']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TerminalError);
    expect(error).toMatchObject({
      code: 'failed',
      message: '`herdr-app do` failed: no tab "nope"',
    });
  });
  test('a slow command times out', async () => {
    const exec = createExec({ env, home: temp, timeoutMs: 200 });
    const error = await exec('hc', ['ls']).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'timeout', message: '`hc ls` timed out after 0.2 s' });
  });
  test('a command that handles SIGTERM and keeps running still times out on time', async () => {
    const dir = join(temp, 'stubborn-bin');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'hc');
    // A JS program (run by this runtime) that ignores the polite kill and stays for 4 s.
    writeFileSync(
      path,
      `#!${process.execPath}\nprocess.on('SIGTERM', () => {});\nsetTimeout(() => {}, 4000);\n`,
    );
    chmodSync(path, 0o755);
    const exec = createExec({ env: { PATH: `${dir}:/usr/bin:/bin` }, home: temp, timeoutMs: 1000 });
    const started = Date.now();
    const error = await exec('hc', ['ls']).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('after a timeout dash can exit even if a grandchild still holds the output', () => {
    const dir = join(temp, 'leaky-bin');
    // Exits at once, leaving a background child with its stdout for 4 s.
    script(dir, 'hc', 'sleep 4 & exit 0');
    const probe = join(temp, 'leaky-probe.ts');
    writeFileSync(
      probe,
      `import { createExec } from ${JSON.stringify(join(repo, 'src/terminal/exec.ts'))};
const exec = createExec({ env: { PATH: ${JSON.stringify(`${dir}:/usr/bin:/bin`)} }, home: '/nowhere', timeoutMs: 300 });
await exec('hc', ['ls']).catch((e) => console.log(e.code));
`,
    );
    const started = Date.now();
    const result = spawnSync(process.execPath, [probe], { encoding: 'utf8' });
    expect(result.stdout.trim()).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2500);
  });

  test('a missing binary is reported, not thrown synchronously', async () => {
    const exec = createExec({ env: { PATH: '/nowhere' }, home: join(temp, 'empty-home') });
    // hc: its fallback locations are all under the (empty) home, unlike /Applications/Rex.app.
    const error = await exec('hc', ['ls']).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'not_found' });
    expect((error as Error).message).toContain('`hc` was not found');
  });
});

describe('none adapter', () => {
  test('supports nothing, and every operation says it needs Rex or Herdr', async () => {
    const none = createNoneAdapter();
    expect(Object.values(none.supports).every((v) => !v)).toBe(true);
    const tab: TabRef = { kind: 'tab', adapter: 'none', id: 'x' };
    const pane = { kind: 'pane' as const, adapter: 'none' as const, id: 'x' };
    const calls = [
      none.openTab({}),
      none.split({}),
      none.send(pane, 'x'),
      none.focus(tab),
      none.listTabs(),
      none.findTab('x'),
      none.renameTab(tab, 'y'),
      none.closeTab(tab),
    ];
    for (const call of calls) {
      const error = await call.catch((e: unknown) => e);
      expect(error).toMatchObject({
        code: 'unsupported',
        message: expect.stringContaining('needs Rex or Herdr'),
      });
    }
  });
  test('createAdapter builds each adapter', () => {
    expect(createAdapter('none').id).toBe('none');
    expect(createAdapter('rex', { exec: fakeExec().exec, env: {} }).id).toBe('rex');
    expect(createAdapter('herdr', { exec: fakeExec().exec, env: {} }).id).toBe('herdr');
  });
});

describe('workspaces', () => {
  test('only Herdr opens tabs in a workspace; none needs it to open one', () => {
    const { exec } = fakeExec();
    expect(createHerdrAdapter(exec, {}).supports.group).toBe(true);
    expect(createRexAdapter(exec, {}).supports.group).toBe(false);
    expect(requiredCapabilities({ kind: 'tab', focus: true })).not.toContain('group');
  });

  test('an adapter without workspaces opens the tab as if none were named', async () => {
    const { exec, calls } = fakeExec({
      'rex window new': '{"window_id":"window:9","block_ids":["block:9"]}',
    });
    await createRexAdapter(exec, { REX_BLOCK: 'b0' }).openTab({ name: 'api', group: 'shop' });
    expect(calls.map(([, args]) => args.join(' ')).join('\n')).not.toContain('shop');
  });
});

describe('rex adapter', () => {
  test('argv for each operation', () => {
    expect({
      tab: rexArgs.openTab({
        name: 'PR 42',
        cwd: '/code/app',
        argv: ['gh', 'pr', 'checkout', '42'],
      }),
      tabBackground: rexArgs.openTab({ focus: false }),
      tabDashName: rexArgs.openTab({ name: '-x' }),
      split: rexArgs.split('block:1', {
        direction: 'below',
        cwd: '/code',
        argv: ['bun', 'test'],
        focus: false,
      }),
      splitDefault: rexArgs.split('block:1', {}),
      send: rexArgs.send('block:2', '-n echo hi'),
      enter: rexArgs.enter('block:2'),
      focus: rexArgs.focus('window:2', 'session:1'),
      rename: rexArgs.rename(
        { kind: 'tab', adapter: 'rex', id: 'window:2', group: 'session:1' },
        '-new',
      ),
      close: rexArgs.close({ kind: 'tab', adapter: 'rex', id: 'window:2', group: 'session:1' }),
      windows: rexArgs.windows('session:1'),
    }).toMatchSnapshot();
  });

  test('opens a tab and returns its pane from the JSON reply', async () => {
    const { exec, calls } = fakeExec({
      'rex window new': '{"window_id":"window:9","block_ids":["block:9"],"revision":1}',
    });
    const rex = createRexAdapter(exec, { REX_BLOCK: 'block:1' });
    const pane = await rex.openTab({
      name: 'PR 42',
      cwd: '/code/app',
      argv: ['gh', 'pr', 'checkout', '42'],
    });
    expect(pane).toEqual({ kind: 'pane', adapter: 'rex', id: 'block:9', tab: 'window:9' });
    expect(calls).toHaveLength(1);
  });

  test('a tab name that looks like an option is set with rename after --', async () => {
    const { exec, calls } = fakeExec({
      'rex window new': '{"window_id":"window:9","block_ids":["block:9"]}',
    });
    await createRexAdapter(exec, {}).openTab({ name: '--evil' });
    expect(calls[0]![1]).not.toContain('--evil');
    expect(calls[1]).toEqual(['rex', ['window', 'rename', '--', 'window:9', '--evil']]);
  });

  test('splits beside $REX_BLOCK, and send types then presses Enter', async () => {
    const { exec, calls } = fakeExec({
      'rex split': '{"anchor_id":"block:1","block_ids":["block:5"]}',
    });
    const rex = createRexAdapter(exec, { REX_BLOCK: 'block:1' });
    const pane = await rex.split({ direction: 'left', argv: ['bun', 'test'] });
    await rex.send(pane, 'bun run dev');
    expect(calls.map(([, args]) => args)).toEqual([
      ['split', '--block=block:1', '--split=left', '--json', '--', 'bun', 'test'],
      ['send', '--block=block:5', '--', 'bun run dev'],
      ['send-key', '--block=block:5', 'enter'],
    ]);
  });

  test('lists every tab of every session, from recorded JSON', async () => {
    const { exec } = fakeExec({
      'rex ls': fixture('rex-ls.json'),
      'rex window ls': fixture('rex-window-ls.json'),
    });
    const tabs = await createRexAdapter(exec, {}).listTabs();
    expect(tabs).toHaveLength(2);
    expect(tabs.map((t) => [t.name, t.group, t.active, t.panes.map((p) => p.program)])).toEqual([
      ['Window 55873cbf', 'Onboarding', true, ['shell']],
      ['ENG-123', 'Onboarding', false, ['nvim']],
    ]);
  });

  test("a tab in dash's own session is on screen without asking the app", async () => {
    const session = 'session:01a23561-cfeb-7a02-a989-9b45cfe7781d';
    const { exec, calls } = fakeExec({ 'rex block inspect': `{"session_id":"${session}"}` });
    const rex = createRexAdapter(exec, { REX_BLOCK: 'block:1' });
    expect(await rex.focus({ kind: 'tab', adapter: 'rex', id: 'window:2', group: session })).toBe(
      true,
    );
    expect(calls.map(([, a]) => a[0])).toEqual(['focus', 'block']);
  });

  test('unreadable block inspect output does not break later focus calls', async () => {
    let selects = 0;
    const exec: Exec = (_key, args) => {
      if (args[0] === 'block') return Promise.resolve('not json');
      if (args[0] === 'client') {
        return Promise.resolve('{"clients":[{"client_id":"client:a","info":{"kind":"app"}}]}');
      }
      if (args.includes('session.select')) selects++;
      return Promise.resolve('{}');
    };
    const rex = createRexAdapter(exec, { REX_BLOCK: 'block:1' });
    const ref = {
      kind: 'tab' as const,
      adapter: 'rex' as const,
      id: 'window:2',
      group: 'session:x',
    };
    expect(await rex.focus(ref)).toBe(true);
    expect(await rex.focus(ref)).toBe(true);
    expect(selects).toBe(2);
  });

  test('another session counts as shown only if some app shows it', async () => {
    const clients =
      '{"clients":[{"client_id":"client:a","info":{"kind":"app"}},{"client_id":"client:b","info":{"kind":"app"}}]}';
    const ref = {
      kind: 'tab' as const,
      adapter: 'rex' as const,
      id: 'window:2',
      group: 'session:other',
    };
    const answer =
      (accept: (client: string) => boolean): Exec =>
      (key, args) => {
        if (args[0] === 'client') return Promise.resolve(clients);
        if (args[0] === 'block') return Promise.resolve('{"session_id":"session:mine"}');
        const client = args[0]?.startsWith('--client=') ? args[0].slice(9) : undefined;
        if (client !== undefined && !accept(client)) {
          return Promise.reject(new TerminalError('failed', 'remote control is off'));
        }
        return Promise.resolve('{}');
      };
    const env = { REX_BLOCK: 'block:1' };
    expect(
      await createRexAdapter(
        answer(() => false),
        env,
      ).focus(ref),
    ).toBe(false);
    expect(
      await createRexAdapter(
        answer((c) => c === 'client:b'),
        env,
      ).focus(ref),
    ).toBe(true);
  });

  test('finds a tab by exact name and focuses it in its session', async () => {
    const { exec, calls } = fakeExec({
      'rex ls': fixture('rex-ls.json'),
      'rex window ls': fixture('rex-window-ls.json'),
      'rex client ls':
        '{"clients":[{"client_id":"client:app","info":{"kind":"app"}},{"client_id":"client:cli","info":{"kind":"cli"}}]}',
    });
    const rex = createRexAdapter(exec, {});
    expect(await rex.findTab('ENG-12')).toBeUndefined();
    const tab = await rex.findTab('ENG-123');
    expect(tab?.ref.id).toBe('window:01a23561-0000-7000-8000-00000000eng1');
    await rex.focus(tab!.ref);
    const session = 'session:01a23561-cfeb-7a02-a989-9b45cfe7781d';
    expect(calls.slice(-3).map(([, a]) => a)).toEqual([
      ['focus', `--session=${session}`, '--', tab!.ref.id],
      ['client', 'ls', '--json'],
      ['--client=client:app', 'do', 'session.select', `session_id=${session}`],
    ]);
  });

  test('a split beside the caller with a size, and the caller with its window', async () => {
    const { exec, calls } = fakeExec({
      'rex block inspect':
        '{"session_id":"session:1","block":{"block_id":"block:1","window_id":"window:3"}}',
      'rex split': '{"window_id":"window:3","block_ids":["block:7"]}',
    });
    const rex = createRexAdapter(exec, { REX_BLOCK: 'block:1' });
    const pane = await rex.split({ direction: 'left', size: 35, focus: false, argv: ['dash'] });
    expect(pane).toEqual({ kind: 'pane', adapter: 'rex', id: 'block:7', tab: 'window:3' });
    expect(calls.at(-1)![1]).toEqual([
      'split',
      '--block=block:1',
      '--split=left',
      '--ratio=35',
      '--json',
      '--focus=false',
      '--',
      'dash',
    ]);
    await rex.split({ target: { kind: 'pane', adapter: 'rex', id: 'block:4' } });
    expect(calls.at(-1)![1][1]).toBe('--block=block:4');
    expect(await rex.callerPane()).toEqual({
      kind: 'pane',
      adapter: 'rex',
      id: 'block:1',
      tab: 'window:3',
      group: 'session:1',
    });
    expect(await createRexAdapter(exec, {}).callerPane()).toBeUndefined();
  });

  test('parseRexWindows reads panes from every layer', () => {
    const tabs = parseRexWindows(fixture('rex-window-ls.json'), 'Onboarding');
    expect(tabs[0]!.panes[0]!.ref).toMatchObject({ kind: 'pane', adapter: 'rex' });
  });
});

describe('herdr adapter', () => {
  test('argv and JSON payloads for each operation', () => {
    expect({
      tab: herdrArgs.openTab({
        name: 'PR 42',
        cwd: '/code/app',
        argv: ['gh', 'pr', 'checkout', '42'],
      }),
      tabBackground: herdrArgs.openTab({ name: 'logs', focus: false }),
      split: herdrArgs.split('p1', { argv: ['bun', 'test'] }),
      splitBelowInFolder: herdrArgs.split('p1', { direction: 'below', cwd: '/code' }),
      swap: herdrArgs.swap('p2', 'left'),
      focusPane: herdrArgs.focusPane('t7'),
      focusTab: herdrArgs.focusTab('tb1'),
      rename: herdrArgs.rename('tb1', 'ENG-123'),
      close: herdrArgs.close('tb1'),
      send: herdrArgs.send('t9', '-n x; y'),
    }).toMatchSnapshot();
  });

  test('a split in a folder passes the folder and program as separate arguments', () => {
    expect(splitArgv('/a b; c', ['bun', 'x; y'])).toEqual([
      '/bin/sh',
      '-c',
      expect.stringContaining('cd -- "$1"'),
      'dash-split',
      '/a b; c',
      'bun',
      'x; y',
    ]);
    expect(splitArgv(undefined, undefined)).toBeUndefined();
  });

  test('a workspace: a tab in the first space with that name, shown unless focus is false', async () => {
    const ls = JSON.stringify({
      spaces: [
        { id: 'spc1', name: 'work', active: true, tabs: [] },
        { id: 'spc2', name: 'shop', active: false, tabs: [] },
        { id: 'spc3', name: 'shop', active: false, tabs: [] },
      ],
    });
    const { exec, calls } = fakeExec({
      'herdrApp ls': ls,
      'herdrApp do tab.new': '{"space":"spc2","tab":"tb9","terminal":"t9"}',
    });
    const herdr = createHerdrAdapter(exec, { HC_TERMINAL_ID: 't7' });
    const pane = await herdr.openTab({ name: 'api', cwd: '/code/api', group: 'shop' });
    expect(pane).toEqual({ kind: 'pane', adapter: 'herdr', id: 't9', tab: 'tb9', group: 'spc2' });
    expect(calls.at(-1)).toEqual([
      'herdrApp',
      ['do', 'tab.new', '{"name":"api","space":"spc2","folder":"/code/api"}'],
    ]);
    await herdr.openTab({ name: 'web', group: 'shop', focus: false });
    expect(JSON.parse(calls.at(-1)![1][2]!)).toEqual({ name: 'web', space: 'spc2', focus: false });
  });

  test('opens into one workspace from any caller run one at a time: one space, not two', async () => {
    // A Herdr whose ls shows the spaces made so far, and whose space.new takes a moment.
    const spaces: { id: string; name: string }[] = [];
    const ops: string[] = [];
    const exec: Exec = async (_key, args) => {
      if (args[0] === 'ls') {
        return JSON.stringify({
          spaces: spaces.map((s) => ({ ...s, active: false, tabs: [] })),
        });
      }
      ops.push(args[1]!);
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (args[1] === 'space.new') spaces.push({ id: `spc${spaces.length}`, name: 'shop' });
      return '{"space":"spc0","tab":"tb1","terminal":"t1"}';
    };
    const herdr = createHerdrAdapter(exec, { HC_TERMINAL_ID: 't7' });
    // Say the projects widget and start work, at the same moment.
    await Promise.all([
      herdr.openTab({ name: 'api', group: 'shop' }),
      herdr.openTab({ name: 'ENG-1', group: 'shop' }),
    ]);
    expect(ops).toEqual(['space.new', 'tab.new']);
  });

  test('a missing workspace comes with the tab: one space.new, no stray shell tab', async () => {
    const { exec, calls } = fakeExec({
      'herdrApp ls': '{"spaces":[{"id":"spc1","name":"work","active":true,"tabs":[]}]}',
      'herdrApp do space.new': '{"space":"spc5","tab":"tb5","terminal":"t5"}',
    });
    const herdr = createHerdrAdapter(exec, { HC_TERMINAL_ID: 't7' });
    const pane = await herdr.openTab({
      name: 'api',
      cwd: '/code/api',
      argv: ['claude'],
      group: 'shop',
    });
    expect(pane).toMatchObject({ id: 't5', tab: 'tb5', group: 'spc5' });
    const ops = calls.filter(([, args]) => args[0] === 'do').map(([, args]) => args[1]);
    expect(ops).toEqual(['space.new']);
    expect(JSON.parse(calls.at(-1)![1][2]!)).toEqual({
      name: 'shop',
      folder: '/code/api',
      tab: 'api',
      argv: ['claude'],
    });
  });

  test('opens a tab and returns its terminal', async () => {
    const { exec } = fakeExec({
      'herdrApp do tab.new': '{"space":"spc1","tab":"tb9","terminal":"t9"}',
    });
    const pane = await createHerdrAdapter(exec, { HC_TERMINAL_ID: 't7' }).openTab({
      name: 'PR 42',
    });
    expect(pane).toEqual({ kind: 'pane', adapter: 'herdr', id: 't9', tab: 'tb9' });
  });

  test("splits dash's own pane; left swaps, and focus false focuses dash again", async () => {
    const { exec, calls } = fakeExec({
      'herdrApp ls': fixture('herdr-ls.json'),
      'herdrApp do pane.split': '{"pane":"pNEW","terminal":"t20"}',
      'herdrApp do': '{"ok":true}',
    });
    const herdr = createHerdrAdapter(exec, { HC_TERMINAL_ID: 't7' });
    const pane = await herdr.split({ direction: 'left', argv: ['bun', 'test'], focus: false });
    expect(pane.id).toBe('t20');
    expect(calls.slice(1).map(([, a]) => a)).toEqual([
      [
        'do',
        'pane.split',
        '{"direction":"right","pane":"p7d31a9f5bb46caf1e79ebac0daaa3050","argv":["bun","test"]}',
      ],
      ['do', 'pane.swap', '{"pane":"pNEW","direction":"left"}'],
      ['do', 'pane.focus', '{"terminal":"t7"}'],
    ]);
  });

  test('send uses hc, with the text after --', async () => {
    const { exec, calls } = fakeExec();
    await createHerdrAdapter(exec, {}).send(
      { kind: 'pane', adapter: 'herdr', id: 't9' },
      'bun run dev',
    );
    expect(calls).toEqual([['hc', ['send', '--', 't9', 'bun run dev']]]);
  });

  test('lists 3 tabs in 2 spaces with folders, programs and agent status', async () => {
    const { exec } = fakeExec({
      'herdrApp ls': fixture('herdr-ls.json'),
      'hc ls': fixture('hc-ls.json'),
    });
    const tabs = await createHerdrAdapter(exec, {}).listTabs();
    expect(tabs.map((t) => [t.group, t.name, t.active])).toEqual([
      ['authn-rs', '1', false],
      ['authn-rs', '2', true],
      ['docs', 'ENG-123', false],
    ]);
    expect(tabs[1]!.panes[0]).toMatchObject({
      ref: { id: 't7' },
      cwd: '/Users/me/.config/herdr-app',
      program: 'claude-code',
      agentStatus: 'working',
    });
  });

  test('listing still works when hc is missing, just without folders', async () => {
    const { exec: base } = fakeExec({ 'herdrApp ls': fixture('herdr-ls.json') });
    const exec: Exec = (key, args) =>
      key === 'hc' ? Promise.reject(new TerminalError('not_found', 'no hc')) : base(key, args);
    const tabs = await createHerdrAdapter(exec, {}).listTabs();
    expect(tabs[0]!.panes[0]!.cwd).toBeUndefined();
  });

  test('focusing a tab in another space shows the space first', async () => {
    const { exec, calls } = fakeExec({
      'herdrApp ls': fixture('herdr-ls.json'),
      'hc ls': fixture('hc-ls.json'),
    });
    const herdr = createHerdrAdapter(exec, {});
    const tab = await herdr.findTab('ENG-123');
    await herdr.focus(tab!.ref);
    await herdr.focus(tab!.panes[0]!.ref);
    await herdr.renameTab(tab!.ref, 'ENG-124');
    await herdr.closeTab(tab!.ref);
    expect(calls.slice(2).map(([, a]) => a.slice(1).join(' '))).toEqual([
      'space.select {"id":"spc0000000000000000000000000000docs"}',
      `tab.select {"id":"${tab!.ref.id}"}`,
      `pane.focus {"terminal":"${tab!.panes[0]!.ref.id}"}`,
      `tab.rename {"id":"${tab!.ref.id}","name":"ENG-124"}`,
      `tab.close {"id":"${tab!.ref.id}","confirmed":true}`,
    ]);
  });

  test("a split fails clearly when dash's terminal is not in the window", async () => {
    const { exec } = fakeExec({ 'herdrApp ls': fixture('herdr-ls.json') });
    const error = await createHerdrAdapter(exec, { HC_TERMINAL_ID: 't99' })
      .split({})
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ message: 'terminal t99 is not in the Herdr window' });
  });

  const CALLER = 'p7d31a9f5bb46caf1e79ebac0daaa3050';
  /**
   * Herdr for split tests: \`ls\` from the fixture, a split that makes t50 in
   * pane p50, and \`hc get\` sizes from \`sizes\` (each call takes the next one
   * for that terminal, keeping the last).
   */
  function herdrFake(sizes: Record<string, { cols: number; rows: number }[]> = {}, fail = '') {
    const calls: string[][] = [];
    const exec: Exec = (key, args) => {
      calls.push([key, ...args]);
      const line = `${key} ${args.join(' ')}`;
      if (fail && line.includes(fail)) return Promise.reject(new TerminalError('failed', 'no'));
      if (line === 'herdrApp ls') return Promise.resolve(fixture('herdr-ls.json'));
      if (line.startsWith('herdrApp do pane.split')) {
        return Promise.resolve('{"pane":"p50","terminal":"t50"}');
      }
      if (key === 'hc' && args[0] === 'get') {
        const list = sizes[args[1]!] ?? [{ cols: 80, rows: 24 }];
        const next = list.length > 1 ? list.shift()! : list[0]!;
        return Promise.resolve(JSON.stringify(next));
      }
      return Promise.resolve('{"ok":true}');
    };
    const herdr = createHerdrAdapter(exec, { HC_TERMINAL_ID: 't7' }, { sleep: async () => {} });
    const done = (op: string) =>
      calls.filter((c) => c[1] === 'do' && c[2] === op).map((c) => JSON.parse(c[3]!));
    return { herdr, calls, done };
  }

  test('the caller: its terminal, with the tab and space that show it', async () => {
    const { herdr } = herdrFake();
    expect(await herdr.callerPane()).toEqual({
      kind: 'pane',
      adapter: 'herdr',
      id: 't7',
      tab: 'tb69757351f8fa5b6f25d55467baf31c21',
      group: 'spc13bcd6cc0c04a1567e2d3d7346f7605',
    });
    expect(await createHerdrAdapter(fakeExec().exec, {}).callerPane()).toBeUndefined();
  });

  test('a split beside the caller, keeping its focus, for each direction', async () => {
    for (const [direction, split, swap] of [
      ['right', 'right', undefined],
      ['below', 'down', undefined],
      ['left', 'right', 'left'],
      ['above', 'down', 'up'],
    ] as const) {
      const { herdr, done } = herdrFake();
      const pane = await herdr.split({ direction, argv: ['dash'], focus: false });
      expect(pane).toEqual({ kind: 'pane', adapter: 'herdr', id: 't50' });
      expect(done('pane.split')).toEqual([{ direction: split, pane: CALLER, argv: ['dash'] }]);
      expect(done('pane.swap')).toEqual(swap ? [{ pane: 'p50', direction: swap }] : []);
      expect(done('pane.focus')).toEqual([{ terminal: 't7' }]);
    }
  });

  test('a split beside another pane', async () => {
    const { herdr, done } = herdrFake();
    await herdr.split({ target: { kind: 'pane', adapter: 'herdr', id: 't12' } });
    expect(done('pane.split')[0]).toMatchObject({ pane: 'p82b505c106627a0b74ee2f534a6f2ad0' });
  });

  test('a size: a probe move, then the rest by the measured cell size', async () => {
    // 100 columns split 50/50; 30% is 30 columns. The probe (100 px toward
    // the caller would grow it) is reversed: shrinking moves it 4 columns.
    const { herdr, done } = herdrFake({
      t7: [
        { cols: 100, rows: 30 },
        { cols: 50, rows: 30 },
      ],
      t50: [
        { cols: 50, rows: 30 },
        { cols: 50, rows: 30 },
        { cols: 46, rows: 30 },
        { cols: 30, rows: 30 },
      ],
    });
    const pane = await herdr.split({ direction: 'right', size: 30, focus: false });
    expect(pane.note).toBeUndefined();
    // 16 columns left at 25 px a column.
    expect(done('pane.resize')).toEqual([
      { direction: 'right', pane: 'p50', px: 100 },
      { direction: 'right', pane: 'p50', px: 400 },
    ]);
  });

  test("a size is measured by the new pane's program when it can say", async () => {
    // \`hc\` lags (still the default 120x40); the program sees 18 rows, then 14.
    const { herdr, done } = herdrFake({ t50: [{ cols: 120, rows: 40 }] });
    const seen = [18, 18, 14];
    const pane = await herdr.split({
      direction: 'below',
      size: 40,
      measure: () => Promise.resolve({ columns: 105, rows: seen.shift() ?? 14 }),
    });
    expect(pane.note).toBeUndefined();
    // 36 rows, 40% is 14: the probe (shrinking, so down) moved it 4 rows, which was enough.
    expect(done('pane.resize')).toEqual([{ direction: 'down', pane: 'p50', px: 100 }]);
  });

  test('a border that stops short (a neighbour at its limit) is measured again, with a note', async () => {
    // 20 rows, 60% is 12. The probe stops after 8 rows, so 100 px looks like
    // 8 rows and the correction misses: the pane ends at 10 rows.
    const { herdr, done } = herdrFake();
    const seen = [10, 18, 18, 10];
    const pane = await herdr.split({
      direction: 'below',
      size: 60,
      measure: () => Promise.resolve({ columns: 80, rows: seen.shift() ?? 10 }),
    });
    expect(done('pane.resize')).toHaveLength(2);
    expect(pane.note).toBe('Herdr stopped the border early: the pane has 10 of 20 rows, not 12');
  });

  test('a size below grows the pane upward; one already right takes no resize', async () => {
    const grow = herdrFake({
      t7: [
        { cols: 80, rows: 40 },
        { cols: 80, rows: 20 },
      ],
      t50: [
        { cols: 80, rows: 20 },
        { cols: 80, rows: 24 },
      ],
    });
    await grow.herdr.split({ direction: 'below', size: 60 });
    expect(grow.done('pane.resize')).toEqual([{ direction: 'up', pane: 'p50', px: 100 }]);
    const even = herdrFake({
      t7: [
        { cols: 80, rows: 9 },
        { cols: 40, rows: 9 },
      ],
      t50: [{ cols: 40, rows: 9 }],
    });
    await even.herdr.split({ direction: 'right', size: 50 });
    expect(even.done('pane.resize')).toEqual([]);
  });

  test('a size Herdr does not apply, or a swap it refuses: the split stands, with a note', async () => {
    const stuck = herdrFake({
      t7: [
        { cols: 100, rows: 9 },
        { cols: 50, rows: 9 },
      ],
      t50: [{ cols: 50, rows: 9 }],
    });
    const pane = await stuck.herdr.split({ direction: 'right', size: 30 });
    expect(pane.note).toBe('Herdr did not resize the pane, so it has an even split');
    const noSwap = herdrFake({}, 'pane.swap');
    expect((await noSwap.herdr.split({ direction: 'left' })).note).toBe(
      'Herdr could not move the pane left, so it is right',
    );
  });
});
