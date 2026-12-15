import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { runCli } from '../src/cli/router.js';
import { defineCommand } from '../src/cli/command.js';
import {
  formatDoctor,
  launcherOf,
  runDoctor,
  type Check,
  type DoctorDeps,
} from '../src/install/doctor.js';

let root: string;
let sysBin: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dash-doctor-'));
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
    env: { PATH: sysBin, LINEAR_API_KEY: 'lin_api_x' },
    nodeVersion: '22.11.0',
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

  test('gh installed but logged out is a warning with the fix', async () => {
    const checks = await runDoctor(
      healthy({
        run: async (bin, args) => {
          if (bin.endsWith('gh')) throw new Error('not logged in');
          return args[0] === '-c' ? 'dash-guard-ok' : '';
        },
      }),
    );
    expect(byId(checks, 'github')).toMatchObject({ status: 'warning', fix: 'gh auth login' });
    expect(checks.some((c) => c.status === 'error')).toBe(false);
    expect(formatDoctor(checks)).toContain('→ gh auth login');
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

  test('Node older than 22 is an error for npm installs', async () => {
    const checks = await runDoctor(healthy({ nodeVersion: '20.18.0' }));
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

  test('the launcher of each install', () => {
    expect(launcherOf({ path: '/n/node_modules/@rsbh/dash/dist/cli.js', binary: false })).toBe(
      '/n/node_modules/@rsbh/dash/bin/dash',
    );
    expect(launcherOf({ path: '/h/.local/libexec/dash/dash', binary: true })).toBe(
      '/h/.local/bin/dash',
    );
    expect(launcherOf({ path: '/Downloads/dash-linux-x64', binary: true })).toBeUndefined();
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
