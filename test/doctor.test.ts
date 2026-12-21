import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { runCli } from '../src/cli/router.js';
import { defineCommand } from '../src/cli/command.js';
import { formatDoctor, runDoctor, type Check, type DoctorDeps } from '../src/install/doctor.js';

let root: string;
let sysBin: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dash-doctor-')));
  sysBin = join(root, 'sys-bin');
  await mkdir(sysBin);
  await writeFile(join(sysBin, 'dash'), '#!/bin/sh\n');
  await chmod(join(sysBin, 'dash'), 0o755);
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** An npm install where everything checks out; tests change one thing each. */
function healthy(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  const programs: Record<string, string> = {
    rex: '/usr/local/bin/rex',
    'herdr-app': '/usr/local/bin/herdr-app',
    hc: '/usr/local/bin/hc',
    gh: '/usr/local/bin/gh',
    claude: '/usr/local/bin/claude',
    codex: '/usr/local/bin/codex',
  };
  return {
    version: '0.3.0',
    running: { path: '/usr/local/lib/node_modules/@rsbh/dash/dist/cli.js', binary: false },
    env: { PATH: sysBin, LINEAR_API_KEY: 'lin_api_x', GITHUB_TOKEN: 'ghp_x' },
    nodeVersion: '24.11.0',
    findProgram: (command) =>
      command === 'dash' ? '/usr/local/lib/node_modules/@rsbh/dash/bin/dash' : programs[command],
    run: async (_bin, args) => (args[0] === '-c' ? 'dash-guard-ok\n' : ''),
    config: {
      location: { kind: 'file', path: '/home/ana/.config/dash/config.yaml', explicit: false },
      load: () => ({ ok: true }),
    },
    projects: () => ({ ok: true, count: 2, path: '/home/ana/.config/dash/projects.yaml' }),
    ...overrides,
  };
}

const byId = (checks: readonly Check[], id: string) => checks.find((c) => c.id === id)!;

describe('dash doctor', () => {
  test('all good: every check passes', async () => {
    const checks = await runDoctor(healthy());
    expect(checks.filter((c) => c.status !== 'ok')).toEqual([]);
    expect(byId(checks, 'install').detail).toContain('0.3.0, installed with npm');
    expect(formatDoctor(checks)).toEndWith('All good');
  });

  test('user widgets: none is no line, loaded ones are ok, broken ones are warnings', async () => {
    expect((await runDoctor(healthy())).some((c) => c.id === 'user-widgets')).toBe(false);
    const dir = '/home/ana/.config/dash/widgets';
    const fine = await runDoctor(
      healthy({ userWidgets: async () => ({ dir, count: 2, problems: [] }) }),
    );
    expect(byId(fine, 'user-widgets')).toMatchObject({ status: 'ok', detail: `2 in ${dir}` });
    const file = `${dir}/oncall/widget.js`;
    const broken = await runDoctor(
      healthy({
        userWidgets: async () => ({
          dir,
          count: 0,
          problems: [{ type: 'oncall', file, message: 'it does not load: oops' }],
        }),
      }),
    );
    expect(byId(broken, 'user-widgets')).toMatchObject({
      name: 'User widget oncall',
      status: 'warning',
      detail: `did not load (${file}): it does not load: oops`,
      fix: 'fix it, then run dash widgets check oncall (see docs/user-widgets.md)',
    });
  });

  test('the config is checked after the user widgets load', async () => {
    const order: string[] = [];
    await runDoctor(
      healthy({
        config: {
          location: { kind: 'file', path: '/home/ana/.config/dash/config.yaml', explicit: false },
          prepare: async () => {
            order.push('prepare');
          },
          load: () => {
            order.push('load');
            return { ok: true };
          },
        },
      }),
    );
    expect(order).toEqual(['prepare', 'load']);
  });

  test('GitHub is the token the widgets read, not gh’s login', async () => {
    const ran: string[] = [];
    const checks = await runDoctor(
      healthy({
        env: { PATH: sysBin, LINEAR_API_KEY: 'x' },
        run: async (bin, args) => {
          ran.push(bin);
          return args[0] === '-c' ? 'dash-guard-ok' : '';
        },
      }),
    );
    expect(byId(checks, 'github')).toMatchObject({ status: 'note' });
    expect(byId(checks, 'github').detail).toContain('GITHUB_TOKEN is not set');
    expect(byId(checks, 'github').fix).toContain('export GITHUB_TOKEN=$(gh auth token)');
    // gh is never asked: a gh login alone does not make the widgets work.
    expect(ran.some((bin) => bin.endsWith('/gh'))).toBe(false);
  });

  test('GitHub Enterprise: GH_HOST without GH_ENTERPRISE_TOKEN is a note', async () => {
    const without = await runDoctor(
      healthy({ env: { PATH: sysBin, GITHUB_TOKEN: 'x', GH_HOST: 'github.acme.com' } }),
    );
    expect(byId(without, 'github-enterprise')).toMatchObject({ status: 'note' });
    expect(byId(without, 'github-enterprise').fix).toContain('GH_ENTERPRISE_TOKEN');
    const withToken = await runDoctor(
      healthy({
        env: {
          PATH: sysBin,
          GITHUB_TOKEN: 'x',
          GH_HOST: 'github.acme.com',
          GH_ENTERPRISE_TOKEN: 'y',
        },
      }),
    );
    expect(byId(withToken, 'github-enterprise')).toMatchObject({ status: 'ok' });
    // No GH_HOST: no Enterprise line at all.
    expect((await runDoctor(healthy())).find((c) => c.id === 'github-enterprise')).toBeUndefined();
  });

  test('missing integrations are notes, not problems', async () => {
    const checks = await runDoctor(
      healthy({
        env: { PATH: sysBin },
        findProgram: (command) =>
          command === 'dash' ? '/usr/local/lib/node_modules/@rsbh/dash/bin/dash' : undefined,
      }),
    );
    for (const id of ['rex', 'herdr', 'github', 'claude', 'codex', 'linear']) {
      expect(byId(checks, id).status).toBe('note');
    }
    // No Herdr, so no separate hc line.
    expect(checks.find((c) => c.id === 'hc')).toBeUndefined();
    expect(formatDoctor(checks)).toEndWith('All good');
  });

  test('Node older than 24 is an error for npm installs', async () => {
    const checks = await runDoctor(healthy({ nodeVersion: '22.11.0' }));
    expect(byId(checks, 'node')).toMatchObject({ status: 'error' });
    expect(byId(checks, 'node').fix).toContain('brew install rsbh/tap/dash');
  });

  test('a binary install has no Node check', async () => {
    const checks = await runDoctor(
      healthy({
        running: { path: '/opt/homebrew/Cellar/dash/0.3.0/libexec/dash/dash', binary: true },
      }),
    );
    expect(checks.find((c) => c.id === 'node')).toBeUndefined();
    expect(byId(checks, 'install').detail).toContain('Homebrew');
  });

  test('a broken shell guard is an error with the reinstall command', async () => {
    const checks = await runDoctor(healthy({ run: async () => 'something else' }));
    expect(byId(checks, 'guard')).toMatchObject({ status: 'error' });
    expect(byId(checks, 'guard').fix).toContain('npm i -g @rsbh/dash');
  });

  test('no system dash is a warning, and the guard is not tried', async () => {
    const checks = await runDoctor(
      healthy({ env: { PATH: join(root, 'empty') }, shellFallbacks: [] }),
    );
    expect(byId(checks, 'system-dash')).toMatchObject({ status: 'warning' });
    expect(checks.find((c) => c.id === 'guard')).toBeUndefined();
  });

  test('another dash first on PATH is a warning', async () => {
    const checks = await runDoctor(healthy({ findProgram: () => '/usr/bin/dash' }));
    expect(byId(checks, 'path')).toMatchObject({ status: 'warning' });
    expect(byId(checks, 'path').detail).toContain('/usr/bin/dash');
  });

  test('an invalid config or projects file is an error naming the problem', async () => {
    const checks = await runDoctor(
      healthy({
        config: {
          location: { kind: 'file', path: '/c/config.yaml', explicit: false },
          load: () => ({
            ok: false,
            issues: [
              {
                file: '/c/config.yaml',
                path: 'grid.columns',
                message: 'expected a number',
                line: 3,
              },
            ],
          }),
        },
        projects: () => ({
          ok: false,
          issues: [{ file: '/c/projects.yaml', path: '', message: 'file not found' }],
        }),
      }),
    );
    expect(byId(checks, 'config')).toMatchObject({ status: 'error' });
    expect(byId(checks, 'config').detail).toContain('expected a number');
    expect(byId(checks, 'projects')).toMatchObject({ status: 'error' });
    expect(formatDoctor(checks)).toEndWith('2 errors');
  });

  test('with no config file, a broken theme is still an error', async () => {
    const checks = await runDoctor(
      healthy({
        config: {
          location: {
            kind: 'none',
            suggested: '/home/ana/.config/dash/config.yaml',
            dir: '/home/ana/.config/dash',
          },
          load: () => ({
            ok: false,
            issues: [
              {
                file: '/home/ana/.config/dash/themes/night.yaml',
                path: 'accent',
                message: 'not a color',
              },
            ],
          }),
        },
      }),
    );
    expect(byId(checks, 'config')).toMatchObject({ status: 'error' });
    expect(byId(checks, 'config').fix).toContain('themes/night.yaml');
  });

  test('with no config file and good themes, the default layout is fine', async () => {
    const checks = await runDoctor(
      healthy({
        config: {
          location: {
            kind: 'none',
            suggested: '/home/ana/.config/dash/config.yaml',
            dir: '/home/ana/.config/dash',
          },
          load: () => ({ ok: true }),
        },
      }),
    );
    expect(byId(checks, 'config')).toMatchObject({ status: 'ok' });
    expect(byId(checks, 'config').detail).toContain('none yet');
  });

  test('an installer install in a custom folder checks the launcher that is there', async () => {
    // DASH_INSTALL_DIR=<prefix>/dashbin: the launcher is not in <prefix>/bin.
    const prefix = join(root, 'custom');
    await mkdir(join(prefix, 'dashbin'), { recursive: true });
    await mkdir(join(prefix, 'libexec', 'dash'), { recursive: true });
    const launcher = join(prefix, 'dashbin', 'dash');
    await writeFile(launcher, '#!/bin/sh\n');
    await writeFile(join(prefix, 'libexec', 'dash', 'dash'), '');
    const ran: string[] = [];
    const checks = await runDoctor(
      healthy({
        running: { path: join(prefix, 'libexec', 'dash', 'dash'), binary: true },
        env: { PATH: sysBin, HOME: '/home/ana', LINEAR_API_KEY: 'x' },
        findProgram: (command) => (command === 'dash' ? launcher : '/usr/local/bin/' + command),
        run: async (bin, args) => {
          ran.push(bin);
          return args[0] === '-c' ? 'dash-guard-ok\n' : '';
        },
      }),
    );
    expect(ran[0]).toBe(launcher);
    expect(byId(checks, 'guard')).toMatchObject({ status: 'ok' });
    expect(byId(checks, 'path')).toMatchObject({ status: 'ok' });
  });

  test('a broken guard in a custom folder suggests reinstalling into that folder', async () => {
    const prefix = join(root, 'custom-broken');
    await mkdir(join(prefix, 'tools'), { recursive: true });
    const launcher = join(prefix, 'tools', 'dash');
    await writeFile(launcher, '#!/bin/sh\n');
    const checks = await runDoctor(
      healthy({
        running: { path: join(prefix, 'libexec', 'dash', 'dash'), binary: true },
        env: { PATH: sysBin, HOME: '/home/ana', LINEAR_API_KEY: 'x' },
        findProgram: (command) => (command === 'dash' ? launcher : '/usr/local/bin/' + command),
        run: async () => 'nope',
      }),
    );
    expect(byId(checks, 'guard').fix).toContain(`DASH_INSTALL_DIR=${join(prefix, 'tools')} sh`);
  });
});

describe('a command exit code', () => {
  test('prints the result, then exits with the command’s code', async () => {
    let out = '';
    const outcome = await runCli(['fails'], {
      stdout: (text) => (out += text),
      stderr: () => {},
      stdinIsTTY: false,
      stdoutIsTTY: false,
      stderrIsTTY: false,
      env: {},
      version: '0.0.0',
      commands: [
        defineCommand({
          name: 'fails',
          summary: 'x',
          usage: 'dash fails',
          examples: [],
          run: () => ({ text: 'report', data: {}, exitCode: 1 }),
        }),
      ],
    });
    expect(out).toBe('report\n');
    expect(outcome).toEqual({ kind: 'exit', code: 1 });
  });
});
