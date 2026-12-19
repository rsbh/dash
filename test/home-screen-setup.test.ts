import { describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliError, EXIT_ERROR, UsageError } from '../src/cli/errors.js';
import { runSetup, type SetupDeps } from '../src/commands/setup.js';
import {
  dashTerminalIn,
  dockPanel,
  homeStack,
  LayoutError,
  type LayoutNode,
} from '../src/setup/herdr-layout.js';
import { formatSteps, shellQuote, StepRunner } from '../src/setup/steps.js';
import { createExec, type BinaryKey, type Exec } from '../src/terminal/exec.js';

const MAIN = JSON.parse(
  await readFile(join(import.meta.dir, 'fixtures/herdr-main-layout.json'), 'utf8'),
) as LayoutNode;

/** Every node, depth first. */
function nodes(tree: LayoutNode): LayoutNode[] {
  return [tree, ...(tree.children ?? []).flatMap(nodes)];
}
const byId = (tree: LayoutNode, id: string) => nodes(tree).find((n) => n.id === id);
const tabNodes = (tree: LayoutNode) => nodes(tree).filter((n) => n.content?.tab === 'active');

describe('layout transforms', () => {
  test('a left panel wraps the tab area in a row, dash first at a fixed size', () => {
    const out = dockPanel(MAIN, 'left', 't9');
    const dock = byId(out, 'dash-dock')!;
    expect(dock.type).toBe('row');
    expect(dock.children!.map((c) => c.id)).toEqual(['dash', 'main']);
    expect(dock.children![0]).toMatchObject({
      type: 'block',
      content: { terminal: 't9' },
      size: { px: 420 },
      min: 280,
    });
    expect(tabNodes(out)).toHaveLength(1);
    expect(dashTerminalIn(out)).toBe('t9');
  });

  test('right puts dash last; top uses a column', () => {
    expect(byId(dockPanel(MAIN, 'right', 't9'), 'dash-dock')!.children!.map((c) => c.id)).toEqual([
      'main',
      'dash',
    ]);
    const top = byId(dockPanel(MAIN, 'top', 't9'), 'dash-dock')!;
    expect(top.type).toBe('column');
    expect(top.children!.map((c) => c.id)).toEqual(['dash', 'main']);
  });

  test('everything but the tab node is kept, and the input is not changed', () => {
    const before = JSON.stringify(MAIN);
    const out = dockPanel(MAIN, 'left', 't9');
    expect(JSON.stringify(MAIN)).toBe(before);
    const ids = (t: LayoutNode) => nodes(t).map((n) => n.id);
    expect(ids(out).filter((id) => id !== 'dash-dock' && id !== 'dash')).toEqual(ids(MAIN));
    expect(byId(out, 'sidebar')).toEqual(byId(MAIN, 'sidebar')!);
  });

  test('the tab node keeps its place in its parent through the wrapper', () => {
    const tree: LayoutNode = {
      id: 'root',
      type: 'row',
      children: [
        { id: 'side', type: 'block', content: { mod: 'x' }, size: { px: 200 } },
        { id: 'tabs', type: 'block', content: { tab: 'active' }, size: { weight: 2 }, min: 300 },
      ],
    };
    const dock = byId(dockPanel(tree, 'left', 't1'), 'dash-dock')!;
    expect(dock).toMatchObject({ size: { weight: 2 }, min: 300 });
    expect(dock.children![1]).toEqual({ id: 'tabs', type: 'block', content: { tab: 'active' } });
  });

  test('the home view puts the tab area and dash in a stack showing the tabs', () => {
    const { tree, tabs } = homeStack(MAIN, 't9');
    expect(tabs).toBe('main');
    const stack = byId(tree, 'dash-home-stack')!;
    expect(stack).toMatchObject({ type: 'stack', active: 'main' });
    expect(stack.children!.map((c) => c.id)).toEqual(['main', 'dash']);
    expect(stack.children![1]).toEqual({
      id: 'dash',
      type: 'block',
      content: { terminal: 't9' },
    });
  });

  test('a tab node without an id gets one, so the stack can select it', () => {
    const tree: LayoutNode = {
      type: 'row',
      children: [{ type: 'block', content: { tab: 'active' } }],
    };
    const out = homeStack(tree, 't1');
    expect(out.tabs).toBe('dash-tabs');
    expect(byId(out.tree, 'dash-home-stack')!.active).toBe('dash-tabs');
  });

  test('a stack showing the tab area keeps showing it, through the wrapper', () => {
    const tree: LayoutNode = {
      id: 'root',
      type: 'stack',
      active: 'main',
      children: [
        { id: 'other', type: 'block', content: { mod: 'x' } },
        { id: 'main', type: 'block', content: { tab: 'active' } },
      ],
    };
    expect(dockPanel(tree, 'left', 't1').active).toBe('dash-dock');
    expect(homeStack(tree, 't1').tree.active).toBe('dash-home-stack');
    // A stack showing something else is left as it was.
    expect(dockPanel({ ...tree, active: 'other' }, 'left', 't1').active).toBe('other');
  });

  test('the fallback id for an idless tab area must be free', () => {
    const tree: LayoutNode = {
      type: 'row',
      children: [
        { id: 'dash-tabs', type: 'block', content: { mod: 'x' } },
        { type: 'block', content: { tab: 'active' } },
      ],
    };
    expect(() => homeStack(tree, 't1')).toThrow(/already has a node with id "dash-tabs"/);
    // A tab area that is itself called dash-tabs is fine.
    const own: LayoutNode = {
      type: 'row',
      children: [{ id: 'dash-tabs', type: 'block', content: { tab: 'active' } }],
    };
    expect(homeStack(own, 't1').tabs).toBe('dash-tabs');
  });

  test('a layout without a tab area is refused, not guessed at', () => {
    const tree: LayoutNode = { id: 'root', type: 'row', children: [] };
    expect(() => dockPanel(tree, 'left', 't1')).toThrow(LayoutError);
    expect(() => homeStack(tree, 't1')).toThrow(/no tab area/);
  });

  test('an id setup needs that the layout already uses is refused', () => {
    const tree = structuredClone(MAIN);
    tree.children![0]!.id = 'dash';
    expect(() => dockPanel(tree, 'left', 't1')).toThrow(/already has a node with id "dash"/);
  });
});

describe('steps', () => {
  test('a printing runner records commands and runs none', async () => {
    const calls: string[] = [];
    const runner = new StepRunner((key, args) => {
      calls.push(`${key} ${args.join(' ')}`);
      return Promise.resolve('');
    }, true);
    expect(await runner.run('Do a thing', 'hc', ['run', 'x'])).toBeUndefined();
    expect(calls).toEqual([]);
    expect(runner.steps).toEqual([{ describe: 'Do a thing', command: ['hc', 'run', 'x'] }]);
  });

  test('commands print ready to paste', () => {
    expect(shellQuote('t7')).toBe('t7');
    expect(shellQuote('{"name":"a"}')).toBe(`'{"name":"a"}'`);
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    const text = formatSteps(
      [
        { describe: 'Run', command: ['herdr-app', 'do', 'layout.switch', '{"name":"x"}'] },
        { describe: 'Key', snippet: { file: '/k.json', text: 'a\nb' } },
      ],
      true,
    );
    expect(text).toBe(
      [
        'Would do (nothing was changed):',
        '- Run',
        `    herdr-app do layout.switch '{"name":"x"}'`,
        '- Key',
        '',
        '  Add to /k.json:',
        '',
        '    a',
        '    b',
      ].join('\n'),
    );
  });
});

type Answers = Partial<Record<string, string | Error>>;

/** An Exec answering from a table keyed by command prefix (longest wins), recording calls. */
function fakeExec(answers: Answers) {
  const calls: string[] = [];
  const exec: Exec = (key: BinaryKey, args: readonly string[]) => {
    const line = `${key} ${args.join(' ')}`;
    calls.push(line);
    const match = Object.keys(answers)
      .filter((prefix) => line.startsWith(prefix))
      .toSorted((a, b) => b.length - a.length)[0];
    const answer = match === undefined ? '{}' : answers[match]!;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { exec, calls };
}

/** The commands that change something: everything but the reads. */
const changes = (calls: readonly string[]) =>
  calls.filter((c) => !/^(herdrApp status|hc ls|rex window ls|rex whoami|rex do )/.test(c));

const LIVE_DASH = JSON.stringify({
  terminals: [
    { address: 't3', name: 'other', state: 'live' },
    { address: 't8', name: 'dash', state: 'live' },
  ],
});
const NO_DASH = JSON.stringify({ terminals: [{ address: 't3', state: 'live' }] });

function herdrDeps(answers: Answers, existing: Record<string, LayoutNode> = {}) {
  const inner = fakeExec(answers);
  // Herdr shows my-main until a clone or switch shows another layout.
  let shown = 'my-main';
  const exec: Exec = (key, args) => {
    if (key === 'herdrApp' && args[0] === 'status' && answers['herdrApp status'] === undefined) {
      inner.calls.push('herdrApp status');
      return Promise.resolve(JSON.stringify({ layout: shown }));
    }
    if (key === 'herdrApp' && args[0] === 'do' && /^layout\.(clone|switch)$/.test(args[1]!)) {
      const given = JSON.parse(args[2]!) as { name: string; as?: string };
      shown = given.as ?? given.name;
    }
    return inner.exec(key, args);
  };
  const fake = { exec, calls: inner.calls };
  const layouts: Record<string, LayoutNode> = { 'my-main': MAIN, ...existing };
  const deps: SetupDeps & {
    readLayout: (name: string) => Promise<LayoutNode>;
    layoutExists: (name: string) => Promise<boolean>;
  } = {
    exec: fake.exec,
    env: {},
    dashArgv: ['/bin/dash'],
    home: '/home/me',
    readLayout: (name) =>
      layouts[name] ? Promise.resolve(layouts[name]) : Promise.reject(new Error('no such file')),
    layoutExists: (name) => Promise.resolve(name in existing),
  };
  return { ...fake, deps };
}

/** The tree passed to `layout.set`. */
function setTree(calls: readonly string[]): LayoutNode {
  const call = calls.find((c) => c.startsWith('herdrApp do layout.set '))!;
  return (JSON.parse(call.slice('herdrApp do layout.set '.length)) as { layout: LayoutNode })
    .layout;
}

describe('dash setup herdr', () => {
  test('first setup starts a persistent dash terminal and builds dash-panel from the shown layout', async () => {
    const { deps, calls } = herdrDeps({ 'hc ls': NO_DASH, 'hc run': '{"address":"t12"}' });
    const { runner, mode } = await runSetup('herdr', { panel: 'left' }, deps);
    expect(mode).toBe('panel-left');
    expect(changes(calls)).toEqual([
      'hc run --bg --json --name dash --no-parent --keep --cwd /home/me -- /bin/dash',
      'herdrApp do layout.clone {"name":"my-main","as":"dash-panel"}',
      expect.stringMatching(/^herdrApp do layout\.set /),
    ]);
    expect(dashTerminalIn(setTree(calls))).toBe('t12');
    expect(byId(setTree(calls), 'dash-dock')!.children![0]!.id).toBe('dash');
    expect(runner.print).toBe(false);
  });

  test('a running dash terminal is reused, not started again', async () => {
    const { deps, calls } = herdrDeps({ 'hc ls': LIVE_DASH });
    const { runner } = await runSetup('herdr', { panel: 'right' }, deps);
    expect(calls.some((c) => c.startsWith('hc run'))).toBe(false);
    expect(dashTerminalIn(setTree(calls))).toBe('t8');
    expect(runner.steps[0]).toEqual({ describe: 'Use the running dash terminal (t8)' });
  });

  test('a finished terminal named dash does not count', async () => {
    const finished = JSON.stringify({
      terminals: [{ address: 't8', name: 'dash', state: 'finished' }],
    });
    const { deps, calls } = herdrDeps({ 'hc ls': finished, 'hc run': '{"address":"t13"}' });
    await runSetup('herdr', { panel: 'left' }, deps);
    expect(calls.some((c) => c.startsWith('hc run'))).toBe(true);
  });

  test('an existing dash-panel is shown, not changed', async () => {
    const panel = dockPanel(MAIN, 'left', 't8');
    const { deps, calls } = herdrDeps({ 'hc ls': LIVE_DASH }, { 'dash-panel': panel });
    await runSetup('herdr', { panel: 'left' }, deps);
    expect(changes(calls)).toEqual(['herdrApp do layout.switch {"name":"dash-panel"}']);
  });

  test('an existing layout showing a gone terminal says to rebuild it', async () => {
    const panel = dockPanel(MAIN, 'left', 't2');
    const { deps } = herdrDeps({ 'hc ls': LIVE_DASH }, { 'dash-panel': panel });
    const { runner } = await runSetup('herdr', { panel: 'left' }, deps);
    expect(runner.steps.map((s) => s.describe).join('\n')).toContain(
      'dash-panel shows terminal t2, not the dash terminal (t8): run again with --force',
    );
  });

  test('an existing layout with no dash in it (a setup cut short) says to rebuild it', async () => {
    const { deps, calls } = herdrDeps({ 'hc ls': LIVE_DASH }, { 'dash-panel': MAIN });
    const { runner } = await runSetup('herdr', { panel: 'left' }, deps);
    expect(runner.steps.map((s) => s.describe).join('\n')).toContain(
      'dash-panel has no dash in it (an earlier setup did not finish): run again with --force',
    );
    expect(changes(calls)).toEqual(['herdrApp do layout.switch {"name":"dash-panel"}']);
  });

  test('a switch away before layout.set stops setup instead of changing that layout', async () => {
    const { deps, calls } = herdrDeps({ 'hc ls': LIVE_DASH });
    const exec = deps.exec;
    let statuses = 0;
    deps.exec = (key, args) => {
      // The second status (just before layout.set) sees the user's own layout again.
      if (key === 'herdrApp' && args[0] === 'status' && ++statuses === 2) {
        return Promise.resolve('{"layout":"my-main"}');
      }
      return exec(key, args);
    };
    const error = await runSetup('herdr', { panel: 'left' }, deps).catch((e: unknown) => e);
    expect((error as CliError).code).toBe('layout_switched');
    expect((error as CliError).message).toContain('Herdr now shows my-main, not dash-panel');
    expect(calls.some((c) => c.startsWith('herdrApp do layout.set'))).toBe(false);
  });

  test('--force rebuilds the existing layout from the one shown', async () => {
    const { deps, calls } = herdrDeps(
      { 'hc ls': LIVE_DASH },
      { 'dash-panel': dockPanel(MAIN, 'left', 't2') },
    );
    await runSetup('herdr', { panel: 'top', force: true }, deps);
    expect(changes(calls)).toEqual([
      'herdrApp do layout.switch {"name":"dash-panel"}',
      expect.stringMatching(/^herdrApp do layout\.set /),
    ]);
    expect(byId(setTree(calls), 'dash-dock')!.type).toBe('column');
  });

  test('setup will not build from a layout it made', async () => {
    const { deps, calls } = herdrDeps({
      'herdrApp status': '{"layout":"dash-home"}',
      'hc ls': LIVE_DASH,
    });
    const error = await runSetup('herdr', { panel: 'left' }, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toContain('switch to your own layout first');
    expect(changes(calls)).toEqual([]);
  });

  test('a layout without a tab area stops before anything starts', async () => {
    const { deps, calls } = herdrDeps(
      { 'hc ls': NO_DASH },
      // Shown layout "my-main" replaced by one with no tab block.
    );
    deps.readLayout = () => Promise.resolve({ id: 'root', type: 'row', children: [] });
    const error = await runSetup('herdr', { panel: 'left' }, deps).catch((e: unknown) => e);
    expect((error as CliError).code).toBe('layout_unsupported');
    expect(changes(calls)).toEqual([]);
  });

  test('--home builds dash-home and prints the keys.json bindings', async () => {
    const { deps, calls } = herdrDeps({ 'hc ls': LIVE_DASH });
    const { runner, mode } = await runSetup('herdr', { home: true }, deps);
    expect(mode).toBe('home');
    expect(changes(calls)[0]).toBe('herdrApp do layout.clone {"name":"my-main","as":"dash-home"}');
    expect(byId(setTree(calls), 'dash-home-stack')!.active).toBe('main');
    const snippet = runner.steps.find((s) => 'snippet' in s);
    expect(snippet).toMatchObject({ snippet: { file: '/home/me/.config/herdr-app/keys.json' } });
    const text = (snippet as { snippet: { text: string } }).snippet.text;
    expect(JSON.parse(`{${text}}`)).toEqual({
      'layout:dash-home': {
        'cmd-shift-h': {
          command: 'layout.select',
          args: { stack: 'dash-home-stack', child: 'dash' },
        },
        'cmd-shift-t': {
          command: 'layout.select',
          args: { stack: 'dash-home-stack', child: 'main' },
        },
      },
    });
  });

  test('--print lists every step and runs nothing', async () => {
    const { deps, calls } = herdrDeps({ 'hc ls': NO_DASH });
    const { runner } = await runSetup('herdr', { home: true, print: true }, deps);
    expect(changes(calls)).toEqual([]);
    const text = formatSteps(runner.steps, true);
    expect(text).toContain('Would do (nothing was changed):');
    expect(text).toContain('hc run --bg --json --name dash');
    expect(text).toContain(`herdr-app do layout.clone '{"name":"my-main","as":"dash-home"}'`);
    expect(text).toContain('Put dash (<dash>) in a stack with the tabs in dash-home');
    expect(text).toContain('"layout:dash-home"');
  });

  test('Herdr not answering exits 1 and says so', async () => {
    const { deps, calls } = herdrDeps({ 'herdrApp status': new Error('connection refused') });
    const error = await runSetup('herdr', { panel: 'left' }, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(EXIT_ERROR);
    expect((error as CliError).message).toContain('The Herdr window could not be reached');
    expect(calls).toEqual(['herdrApp status']);
  });

  test('the flags are checked', async () => {
    const { deps } = herdrDeps({});
    for (const flags of [{}, { panel: 'bottom' }, { panel: 'left', home: true }]) {
      await expect(runSetup('herdr', flags, deps)).rejects.toBeInstanceOf(UsageError);
    }
    await expect(runSetup('kitty', {}, deps)).rejects.toThrow('Unknown terminal: kitty');
    await expect(runSetup('rex', { home: true }, deps)).rejects.toThrow(/for dash setup herdr/);
  });
});

const SESSION = 'session:1';
const windows = (...labels: string[]) =>
  JSON.stringify({
    session_id: SESSION,
    windows: labels.map((label, i) => ({
      window_id: `window:${i + 1}`,
      label,
      layers: [{ blocks: [{ block_id: `block:${i + 1}` }] }],
    })),
  });
const runs = (name: string, path = `/usr/bin/${name}`) =>
  JSON.stringify({ foreground: { name, path } });

/**
 * A fake Rex. Every call must pass --autostart=false (setup never starts a server); calls
 * are recorded without it.
 */
function rexDeps(answers: Answers) {
  const fake = fakeExec(answers);
  const exec: Exec = (key, args) =>
    args[0] === '--autostart=false'
      ? fake.exec(key, args.slice(1))
      : Promise.reject(new Error(`rex ${args.join(' ')}: no --autostart=false`));
  const deps: SetupDeps = { exec, env: {}, dashArgv: ['/bin/dash'], home: '/home/me' };
  return { ...fake, deps };
}

describe('dash setup rex', () => {
  test('opens a home tab running dash, moves it first and prints the key', async () => {
    const { deps, calls } = rexDeps({
      'rex window ls': windows('code', 'logs', 'notes'),
      'rex window new': '{"window_id":"window:9","block_ids":["block:1"]}',
    });
    const { runner, mode } = await runSetup('rex', {}, deps);
    expect(mode).toBe('home-tab');
    expect(changes(calls)).toEqual([
      `rex window new --session=${SESSION} --json --focus=false --cwd=/home/me home -- /bin/dash`,
      `rex window move --session=${SESSION} --index=1 -- window:9`,
    ]);
    expect(runner.steps.at(-1)).toEqual({
      describe: 'A key to jump to the home tab (add it yourself; setup never edits init.lua)',
      snippet: {
        file: '/home/me/.config/rex/init.lua',
        text: 'rex.bind("ctrl+w>h", "client.tab.goto", { index = 1 }) -- dash home tab',
      },
    });
  });

  test('a home tab already there is reused and moved to the front', async () => {
    const { deps, calls } = rexDeps({
      'rex window ls': windows('code', 'home'),
      'rex do --block=block:2 --json com.superlogical.terminal.process': runs('dash', '/bin/dash'),
    });
    await runSetup('rex', {}, deps);
    expect(changes(calls)).toEqual([`rex window move --session=${SESSION} --index=1 -- window:2`]);
  });

  test('a home tab already first: nothing to run', async () => {
    const { deps, calls } = rexDeps({
      'rex window ls': windows('home', 'code'),
      'rex do --block=block:1': runs('node'),
    });
    deps.dashArgv = ['/usr/bin/node', '/opt/dash/dist/cli.js'];
    const { runner } = await runSetup('rex', {}, deps);
    expect(changes(calls)).toEqual([]);
    expect(runner.steps.map((s) => s.describe)).toContain('The home tab is already first');
  });

  test('--print plans the tab and the snippet without creating anything', async () => {
    const { deps, calls } = rexDeps({ 'rex window ls': windows('code') });
    const { runner } = await runSetup('rex', { print: true }, deps);
    expect(changes(calls)).toEqual([]);
    const text = formatSteps(runner.steps, true);
    expect(text).toContain('rex --autostart=false window new');
    expect(text).toContain(
      'rex --autostart=false window move --session=session:1 --index=1 -- home',
    );
    expect(text).toContain('client.tab.goto');
  });

  test('a home tab running something else is not taken over', async () => {
    const { deps, calls } = rexDeps({
      'rex window ls': windows('code', 'home'),
      'rex do --block=block:2': runs('zsh', '/bin/zsh'),
    });
    const error = await runSetup('rex', {}, deps).catch((e: unknown) => e);
    expect((error as CliError).code).toBe('home_tab_taken');
    expect((error as CliError).message).toContain('runs zsh, not dash: close or rename it');
    expect(changes(calls)).toEqual([]);
  });

  test('a home tab Rex cannot describe is not taken over either', async () => {
    const { deps } = rexDeps({
      'rex window ls': windows('home'),
      'rex do': new Error('no such method'),
    });
    await expect(runSetup('rex', {}, deps)).rejects.toThrow('may not run dash');
  });

  test('Rex not answering exits 1, without starting a server', async () => {
    const { deps, calls } = rexDeps({ 'rex whoami': new Error('no server') });
    const error = await runSetup('rex', {}, deps).catch((e: unknown) => e);
    expect((error as CliError).exitCode).toBe(EXIT_ERROR);
    expect((error as CliError).message).toContain('Rex could not be reached');
    expect(calls).toEqual(['rex whoami']);
  });
});

describe('reachability with real programs', () => {
  /** A fake program that prints to stderr and fails. */
  async function failing(dir: string, name: string) {
    const path = join(dir, name);
    await writeFile(path, '#!/bin/sh\necho "nothing is listening" >&2\nexit 1\n');
    await chmod(path, 0o755);
    return path;
  }

  test('a herdr-app that fails: exit 1 naming Herdr', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dash-setup-'));
    const exec = createExec({ configured: { herdrApp: await failing(dir, 'herdr-app') } });
    const error = await runSetup(
      'herdr',
      { panel: 'left' },
      { exec, env: {}, dashArgv: ['/bin/dash'] },
    ).catch((e: unknown) => e);
    expect((error as CliError).exitCode).toBe(EXIT_ERROR);
    expect((error as CliError).message).toMatch(
      /The Herdr window could not be reached.*nothing is listening/,
    );
  });

  test('a rex that fails: exit 1 naming Rex', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dash-setup-'));
    const exec = createExec({ configured: { rex: await failing(dir, 'rex') } });
    const error = await runSetup('rex', {}, { exec, env: {}, dashArgv: ['/bin/dash'] }).catch(
      (e: unknown) => e,
    );
    expect((error as CliError).message).toMatch(/Rex could not be reached.*nothing is listening/);
  });
});
