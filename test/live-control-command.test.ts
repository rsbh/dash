import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli/router.js';
import { CliError, UsageError } from '../src/cli/errors.js';
import { requestOf, runCtl } from '../src/commands/ctl.js';
import { commands } from '../src/commands/index.gen.js';
import { dashArgv, runPane, type PaneDeps } from '../src/commands/pane.js';
import { ControlError, startControlServer } from '../src/control/protocol.js';
import { register, socketPath, type Instance } from '../src/control/registry.js';
import { createNoneAdapter } from '../src/terminal/none.js';
import { recordingAdapter } from './fixtures/widgets.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dp-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(temp, String(n++));
  mkdirSync(dir, { mode: 0o700 });
  return dir;
};

const caller = { kind: 'pane' as const, adapter: 'rex' as const, id: 'block:1', tab: 'window:1' };
const entry = (over: Partial<Instance> = {}): Instance => ({
  id: 'd-0001',
  pid: process.pid,
  adapter: 'rex',
  pane: 'block:2',
  group: 'window:1',
  startedAt: '2026-12-15T10:00:00.000Z',
  socket: '/x.sock',
  ...over,
});

function pane(over: { started?: boolean; registered?: Instance[] } = {}) {
  const dir = fresh();
  for (const i of over.registered ?? []) register(dir, i);
  const { adapter, calls } = recordingAdapter({ caller });
  const deps: PaneDeps = {
    adapter,
    dir,
    dashArgv: ['/bin/node', '/opt/dash/cli.js'],
    cwd: '/code/api',
    newId: () => 'd-beef',
    waitFor: () => Promise.resolve(over.started ?? true),
  };
  return { deps, calls };
}

describe('dash pane', () => {
  test('opens dash on the right of the caller, keeping its focus, named so it can be found', async () => {
    const { deps, calls } = pane();
    const outcome = await runPane({}, deps);
    expect(outcome).toEqual({
      outcome: 'opened',
      instance: 'd-beef',
      pane: 'block:9',
      placement: 'right',
      started: true,
      text: 'Opened dash d-beef on the right',
    });
    expect(calls.find((c) => c.op === 'split')?.args[0]).toEqual({
      direction: 'right',
      size: undefined,
      cwd: '/code/api',
      argv: [
        '/usr/bin/env',
        'DASH_INSTANCE=d-beef',
        `DASH_RUNTIME_DIR=${deps.dir}`,
        '/bin/node',
        '/opt/dash/cli.js',
      ],
      focus: false,
      measure: expect.any(Function),
    });
  });

  test("in Herdr, through the user's login shell, which gives the pane their environment", async () => {
    const { deps, calls } = pane();
    const herdr = { ...deps.adapter, id: 'herdr' as const };
    await runPane({}, { ...deps, adapter: herdr, shell: '/bin/zsh' });
    const split = calls.find((c) => c.op === 'split')!.args[0] as { argv: string[] };
    expect(split.argv).toEqual([
      '/bin/zsh',
      '-l',
      '-c',
      'exec "$@"',
      'dash',
      '/usr/bin/env',
      'DASH_INSTANCE=d-beef',
      `DASH_RUNTIME_DIR=${deps.dir}`,
      '/bin/node',
      '/opt/dash/cli.js',
    ]);
  });

  test('below with a size, left, above, focused; or in a new tab', async () => {
    for (const [flags, expected] of [
      [
        { below: true, size: '40' },
        { direction: 'below', size: 40 },
      ],
      [
        { left: true, size: '25%' },
        { direction: 'left', size: 25 },
      ],
      [
        { above: true, focus: true },
        { direction: 'above', focus: true },
      ],
    ] as const) {
      const { deps, calls } = pane();
      await runPane(flags, deps);
      expect(calls.find((c) => c.op === 'split')?.args[0]).toMatchObject(expected);
    }
    const { deps, calls } = pane();
    expect((await runPane({ tab: true }, deps)).text).toBe('Opened dash d-beef in a new tab');
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'dash',
      focus: false,
    });
  });

  test('two places, a size out of range, or a size for a tab: usage errors', async () => {
    const { deps } = pane();
    await expect(runPane({ left: true, below: true }, deps)).rejects.toThrow(
      'pick one place: --left or --below',
    );
    await expect(runPane({ size: '95' }, deps)).rejects.toThrow(
      '--size is a percentage from 10 to 90',
    );
    await expect(runPane({ size: 'big' }, deps)).rejects.toBeInstanceOf(UsageError);
    await expect(runPane({ tab: true, size: '40' }, deps)).rejects.toThrow('not --tab');
  });

  test('outside Rex and Herdr: exit 1, saying what it needs', async () => {
    const { deps } = pane();
    const error = await runPane({}, { ...deps, adapter: createNoneAdapter() }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({ exitCode: 1, code: 'needs_terminal' });
    expect((error as Error).message).toContain('needs Rex or Herdr');
  });

  test('dash already in the same window: reused, not opened again (focused with --focus); --new opens one', async () => {
    const here = entry();
    const { deps, calls } = pane({ registered: [here] });
    const server = await startControlServer(socketPath(deps.dir, here.id), () => 'up');
    expect(await runPane({}, deps)).toEqual({
      outcome: 'reused',
      instance: 'd-0001',
      pane: 'block:2',
      placement: null,
      text: 'dash d-0001 already runs in this window (--new opens another)',
    });
    expect(calls.some((c) => c.op === 'split' || c.op === 'focus')).toBe(false);
    await runPane({ focus: true }, deps);
    expect(calls.find((c) => c.op === 'focus')?.args[0]).toMatchObject({
      kind: 'pane',
      id: 'block:2',
    });
    expect((await runPane({ new: true }, deps)).outcome).toBe('opened');
    await server.close();
  });

  test('an entry whose dash does not answer (its pid now another program) is not reused', async () => {
    const { deps, calls } = pane({ registered: [entry()] });
    expect((await runPane({}, deps)).outcome).toBe('opened');
    expect(calls.some((c) => c.op === 'split')).toBe(true);
  });

  test('a listener that never answers hello is not a dash: not reused', async () => {
    const { deps } = pane({ registered: [entry()] });
    const silent = Bun.listen({ unix: socketPath(deps.dir, 'd-0001'), socket: { data() {} } });
    expect((await runPane({}, deps)).outcome).toBe('opened');
    silent.stop(true);
  });

  test('with fish as the login shell: its own way to pass the arguments on', async () => {
    const { deps, calls } = pane();
    const herdr = { ...deps.adapter, id: 'herdr' as const };
    await runPane({}, { ...deps, adapter: herdr, shell: '/opt/homebrew/bin/fish' });
    const split = calls.find((c) => c.op === 'split')!.args[0] as { argv: string[] };
    expect(split.argv.slice(0, 5)).toEqual([
      '/opt/homebrew/bin/fish',
      '-l',
      '-c',
      'exec $argv',
      '/usr/bin/env',
    ]);
  });

  test('dash in another window does not count', async () => {
    const { deps } = pane({ registered: [entry({ group: 'window:7' })] });
    expect((await runPane({}, deps)).outcome).toBe('opened');
  });

  test('a dashboard slow to start, and a note from the terminal, are both reported', async () => {
    const { deps } = pane({ started: false });
    const outcome = await runPane({}, deps);
    expect(outcome.started).toBe(false);
    expect(outcome.text).toContain('has not answered yet');
    const noted = await runPane(
      {},
      {
        ...deps,
        adapter: {
          ...deps.adapter,
          split: () =>
            Promise.resolve({
              kind: 'pane',
              adapter: 'rex',
              id: 'b',
              note: 'it has an even split',
            }),
        },
      },
    );
    expect(noted.note).toBe('it has an even split');
    expect(noted.text).toContain('(it has an even split)');
  });

  test("the new pane runs this dash with the caller's config and projects, as absolute paths", () => {
    const argv = dashArgv(
      {
        config: 'conf/dash.yaml',
        projects: '/p.yaml',
        terminal: 'herdr',
        json: true,
        verbose: false,
        color: false,
        yes: false,
      },
      '/home/sam',
    );
    expect(argv.slice(-6)).toEqual([
      '--config',
      '/home/sam/conf/dash.yaml',
      '--projects',
      '/p.yaml',
      '--terminal',
      'herdr',
    ]);
    expect(argv[0]).toBe(process.execPath);
  });
});

describe('dash ctl: reading the command line', () => {
  test('each command becomes its request', () => {
    expect(requestOf(['status'], {})).toEqual({ cmd: 'status', args: {} });
    expect(requestOf(['focus', 'prs'], {})).toEqual({ cmd: 'focus', args: { widget: 'prs' } });
    expect(requestOf(['zoom'], {})).toEqual({ cmd: 'zoom', args: {} });
    expect(requestOf(['select', 'board', 'ENG-1'], {})).toEqual({
      cmd: 'select',
      args: { widget: 'board', key: 'ENG-1' },
    });
    expect(requestOf(['notify', 'PR', '#42', 'ready'], { level: 'success', ttl: '5s' })).toEqual({
      cmd: 'notify',
      args: { text: 'PR #42 ready', level: 'success', ttl: '5s' },
    });
  });

  test('a missing or extra argument, an unknown command or level: usage errors', () => {
    expect(() => requestOf([], {})).toThrow('give a command');
    expect(() => requestOf(['dance'], {})).toThrow('dash ctl does not know dance');
    expect(() => requestOf(['focus'], {})).toThrow('usage: dash ctl focus <widget>');
    expect(() => requestOf(['select', 'board'], {})).toThrow(
      'usage: dash ctl select <widget> <key>',
    );
    expect(() => requestOf(['quit', 'now'], {})).toThrow('usage: dash ctl quit');
    expect(() => requestOf(['notify', 'x'], { level: 'loud' })).toThrow('--level is one of');
    expect(() => requestOf(['zoom', 'a'], { level: 'info' })).toThrow(
      '--level and --ttl are for notify',
    );
  });
});

/** Two fake dashboards: one in the caller's window, a newer one elsewhere. */
async function twoDashboards(dir = fresh()) {
  const servers: { close: () => Promise<void> }[] = [];
  for (const [id, group, startedAt] of [
    ['d-0001', 'window:1', '2026-12-15T10:00:00.000Z'],
    ['d-0002', 'window:9', '2026-12-15T11:00:00.000Z'],
  ] as const) {
    servers.push(
      await startControlServer(socketPath(dir, id), (cmd, args) => {
        if (cmd === 'focus' && args.widget === 'nope') {
          throw new ControlError('unknown_widget', 'No widget nope. Widgets: board');
        }
        if (cmd === 'status') {
          return {
            theme: 'default',
            focused: 'board',
            zoomed: null,
            issues: [],
            widgets: [{ id: 'board', type: 'linear-board', title: 'Linear', state: 'ready' }],
          };
        }
        return { from: id, cmd, ...args };
      }),
    );
    register(dir, entry({ id, group, startedAt, socket: socketPath(dir, id) }));
  }
  const close = () => Promise.all(servers.map((s) => s.close()));
  return { dir, close };
}

describe('dash ctl: sending', () => {
  test("the dashboard in the caller's window, even when another is newer; --instance picks", async () => {
    const { dir, close } = await twoDashboards();
    const deps = { dir, adapterId: 'rex', caller: () => Promise.resolve(caller) };
    expect((await runCtl(['zoom', 'board'], {}, deps)).data).toEqual({
      instance: 'd-0001',
      from: 'd-0001',
      cmd: 'zoom',
      widget: 'board',
    });
    expect((await runCtl(['zoom'], { instance: 'd-0002' }, deps)).data).toMatchObject({
      from: 'd-0002',
    });
    const elsewhere = { ...deps, caller: () => Promise.resolve(undefined) };
    expect((await runCtl(['unzoom'], {}, elsewhere)).data).toMatchObject({ from: 'd-0002' });
    // A newer entry whose dash does not answer is passed over, and not listed.
    register(
      dir,
      entry({ id: 'd-0003', group: 'window:9', startedAt: '2026-12-15T12:00:00.000Z' }),
    );
    expect((await runCtl(['unzoom'], {}, elsewhere)).data).toMatchObject({ from: 'd-0002' });
    expect((await runCtl(['list'], {}, elsewhere)).text).not.toContain('d-0003');
    await close();
  });

  test('status as text: one line per widget', async () => {
    const { dir, close } = await twoDashboards();
    const deps = { dir, adapterId: 'rex', caller: () => Promise.resolve(caller) };
    expect((await runCtl(['status'], {}, deps)).text).toBe(
      'dash d-0001: theme default, focus board\n  board  ready    linear-board (Linear)',
    );
    await close();
  });

  test("the dashboard's error keeps its code, as exit 1", async () => {
    const { dir, close } = await twoDashboards();
    const deps = { dir, adapterId: 'rex', caller: () => Promise.resolve(caller) };
    const error = await runCtl(['focus', 'nope'], {}, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      code: 'unknown_widget',
      exitCode: 1,
      message: 'No widget nope. Widgets: board',
    });
    await close();
  });

  test('list shows every running dashboard; none running says how to open one', async () => {
    const { dir, close } = await twoDashboards();
    const deps = { dir, adapterId: 'rex', caller: () => Promise.resolve(caller) };
    const listed = await runCtl(['list'], {}, deps);
    expect((listed.data as Instance[]).map((i) => i.id)).toEqual(['d-0002', 'd-0001']);
    expect(listed.text).toContain('d-0001  rex  pane block:2  window window:1');
    await close();
    const empty = { ...deps, dir: fresh() };
    expect((await runCtl(['list'], {}, empty)).text).toBe(
      'No dash is running: open one beside you with dash pane',
    );
    const error = await runCtl(['status'], {}, empty).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'no_instance', exitCode: 1 });
    expect((error as Error).message).toContain('dash pane');
  });
});

describe('through the command line', () => {
  const io = (env: Record<string, string>) => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      value: {
        stdout: (t: string) => out.push(t),
        stderr: (t: string) => err.push(t),
        stdinIsTTY: false,
        stdoutIsTTY: false,
        stderrIsTTY: false,
        env,
        version: '0.1.0',
        commands,
      },
      out: () => out.join(''),
      err: () => err.join(''),
    };
  };

  test('dash ctl status with nothing running: exit 1, and the message suggests dash pane', async () => {
    const run = io({ XDG_RUNTIME_DIR: fresh(), PATH: process.env.PATH ?? '' });
    const outcome = await runCli(['ctl', 'status', '--terminal', 'none'], run.value);
    expect(outcome).toEqual({ kind: 'exit', code: 1 });
    expect(run.err()).toContain('dash pane');
  });

  test('dash ctl zoom against a running one, as JSON', async () => {
    // The runtime folder is XDG_RUNTIME_DIR/dash.
    const runtime = fresh();
    mkdirSync(join(runtime, 'dash'), { mode: 0o700 });
    const { close } = await twoDashboards(join(runtime, 'dash'));
    const run = io({ XDG_RUNTIME_DIR: runtime, PATH: process.env.PATH ?? '' });
    const outcome = await runCli(
      ['ctl', 'zoom', 'board', '--instance', 'd-0002', '--json', '--terminal', 'none'],
      run.value,
    );
    expect(outcome).toEqual({ kind: 'exit', code: 0 });
    expect(JSON.parse(run.out())).toEqual({
      instance: 'd-0002',
      from: 'd-0002',
      cmd: 'zoom',
      widget: 'board',
    });
    await close();
  });

  test('dash pane outside Rex and Herdr: exit 1', async () => {
    const run = io({ XDG_RUNTIME_DIR: fresh(), PATH: process.env.PATH ?? '' });
    expect(await runCli(['pane', '--terminal', 'none'], run.value)).toEqual({
      kind: 'exit',
      code: 1,
    });
    expect(run.err()).toContain('needs Rex or Herdr');
  });
});
