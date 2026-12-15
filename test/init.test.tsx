import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { runCli } from '../src/cli/router.js';
import { commands } from '../src/commands/index.gen.js';
import { detectEnvironment } from '../src/env/detect.js';
import type { Plan, Targets, Written } from '../src/onboarding/init.js';
import { starterLayout } from '../src/onboarding/layout.js';
import {
  InitWizard,
  wizardResult,
  type WizardDeps,
  type WizardResult,
} from '../src/onboarding/wizard.js';
import { version } from '../src/version.js';
import { widgetTypes } from '../src/widgets/registry.js';

const exec = promisify(execFile);

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dash-init-cmd-')));
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function dash(args: string[], homeDir: string, env: Record<string, string> = {}) {
  let stdout = '';
  let stderr = '';
  const outcome = await runCli(['init', ...args], {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: { HOME: homeDir, PATH: process.env.PATH, ...env },
    version,
    commands,
  });
  return { stdout, stderr, code: outcome.kind === 'exit' ? outcome.code : -1 };
}

/** A home with ~/code/api (on GitHub) and ~/code/notes (no remote). */
async function home(name: string) {
  const dir = join(root, name);
  await mkdir(join(dir, 'code'), { recursive: true });
  await exec('git', ['init', '-q', join(dir, 'code', 'api')]);
  await exec('git', [
    '-C',
    join(dir, 'code', 'api'),
    'remote',
    'add',
    'origin',
    'https://github.com/acme/api',
  ]);
  await exec('git', ['init', '-q', join(dir, 'code', 'notes')]);
  return dir;
}

describe('dash init, without questions', () => {
  test('without a terminal or --yes it asks for --yes, and writes nothing', async () => {
    const dir = await home('no-tty');
    const result = await dash([], dir);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('--yes');
    expect(await readdir(dir)).toEqual(['code']);
  });

  test('--print shows both files and writes nothing', async () => {
    const dir = await home('print');
    const result = await dash(['--print'], dir, { GITHUB_TOKEN: 'x' });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('# ~/.config/dash/config.yaml');
    expect(result.stdout).toContain('type: github-prs');
    expect(result.stdout).toContain('repo: acme/api');
    expect(await readdir(dir)).toEqual(['code']);
  });

  test('--yes writes both, then keeps them; --force replaces them with backups', async () => {
    const dir = await home('write');
    const configDir = join(dir, '.config', 'dash');
    const first = await dash(['--yes'], dir);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain('Wrote ~/.config/dash/config.yaml');
    expect(first.stdout).toContain('skipped ~/code/notes');
    expect(first.stdout).toContain('github-reviews and github-prs need GITHUB_TOKEN');
    const config = await readFile(join(configDir, 'config.yaml'), 'utf8');
    expect(config).not.toContain('github-prs');
    expect(await readFile(join(configDir, 'projects.yaml'), 'utf8')).toContain('path: ~/code/api');

    await writeFile(join(configDir, 'config.yaml'), '# mine\n');
    const again = await dash(['--yes'], dir);
    expect(again.stdout).toContain('Kept ~/.config/dash/config.yaml');
    expect(await readFile(join(configDir, 'config.yaml'), 'utf8')).toBe('# mine\n');

    const forced = await dash(['--yes', '--force', '--theme', 'dark'], dir);
    expect(forced.stdout).toContain('the old one is at ~/.config/dash/config.yaml.bak-');
    expect(await readFile(join(configDir, 'config.yaml'), 'utf8')).toContain('theme: dark');
    const backups = (await readdir(configDir)).filter((f) => f.startsWith('config.yaml.bak-'));
    expect(await readFile(join(configDir, backups[0]!), 'utf8')).toBe('# mine\n');
  });

  test('--scan names the folders; no repositories means no projects file', async () => {
    const dir = await home('scan');
    await mkdir(join(dir, 'empty'));
    const result = await dash(['--yes', '--scan', '~/empty'], dir);
    expect(result.stderr).toContain('Looking for repositories in ~/empty');
    expect(result.stdout).toContain('Projects: none found');
    expect(await readdir(join(dir, '.config', 'dash'))).toEqual(['config.yaml']);
  });

  test('an unknown theme or agent is a usage problem', async () => {
    const dir = await home('bad');
    expect((await dash(['--yes', '--agent', 'vim'], dir)).code).toBe(2);
    const theme = await dash(['--yes', '--theme', 'nope'], dir);
    expect(theme.code).toBe(2);
    expect(theme.stderr).not.toContain('Looking for repositories');
    expect(theme.stderr).toContain('Unknown theme nope');
  });
});

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeDeps(overrides: Partial<WizardDeps> = {}) {
  const environment = detectEnvironment({
    env: { GITHUB_TOKEN: 'x' },
    findProgram: (c) => (c === 'claude' || c === 'codex' ? `/bin/${c}` : undefined),
    widgetTypes,
  });
  const where: Targets = {
    config: { path: '/h/.config/dash/config.yaml', existing: '/h/.config/dash/config.yaml' },
    projects: { path: '/h/.config/dash/projects.yaml', existing: '/h/.config/dash/projects.yaml' },
  };
  const calls = { discover: [] as string[], plans: [] as unknown[], written: 0 };
  const deps: WizardDeps = {
    environment,
    where,
    home: '/h',
    initialDirs: '~/code',
    themes: ['default', 'nord'],
    discover: async (dirs) => {
      calls.discover.push(dirs);
      return {
        projects: [
          {
            id: 'api',
            name: 'api',
            repo: 'acme/api',
            path: '/h/code/api',
            defaultBranch: 'main',
            tags: [],
          },
          {
            id: 'web',
            name: 'web',
            repo: 'acme/web',
            path: '/h/code/web',
            defaultBranch: 'main',
            tags: [],
          },
        ],
        skipped: [{ path: '/h/code/notes', reason: 'no origin remote on GitHub' }],
      };
    },
    plan: (choices) => {
      calls.plans.push(choices);
      return {
        layout: starterLayout(environment.widgets, { hasProjects: choices.projects.length > 0 }),
        theme: choices.theme,
        agent: choices.agent,
        config: 'theme: x\n',
        projects: choices.projects.length > 0 ? 'projects: []\n' : undefined,
      } satisfies Plan;
    },
    write: async (_plan, replace): Promise<Written> => {
      const yes = await replace('/h/.config/dash/config.yaml');
      calls.written++;
      return {
        config: yes
          ? { path: '/h/.config/dash/config.yaml', action: 'replaced', backup: '/h/b' }
          : { path: '/h/.config/dash/config.yaml', action: 'kept' },
      };
    },
    ...overrides,
  };
  return { deps, calls };
}

function start(deps: WizardDeps) {
  const results: WizardResult[] = [];
  const ui = render(<InitWizard deps={deps} onDone={(r) => results.push(r)} />);
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      ui.stdin.write(key);
      await tick();
    }
  };
  /** The result, which comes through a promise when files are written: a render later than a key. */
  const done = async () => {
    for (let i = 0; i < 100 && results.length === 0; i++) await tick(20);
    return results[0]!;
  };
  return { ui, results, press, done };
}

const ENTER = '\r';
const ESC = '\u001B';
const DOWN = '\u001B[B';

describe('the wizard', () => {
  test('folders → projects → theme → agent → preview → write, replacing after y', async () => {
    const { deps, calls } = fakeDeps();
    const { ui, press, done } = start(deps);
    await tick();
    expect(ui.lastFrame()).toContain('✓ GitHub: GITHUB_TOKEN is set');
    expect(ui.lastFrame()).toContain('Look for repositories in: ~/code');

    await press(',', '~', '/', 'w', ENTER);
    expect(calls.discover).toEqual(['~/code,~/w']);
    expect(ui.lastFrame()).toContain('Projects (2 of 2)');
    expect(ui.lastFrame()).toContain('skipped ~/code/notes');

    await press(DOWN, ' ', ENTER); // leave web out
    expect(ui.lastFrame()).toContain('Theme:');
    await press(DOWN, ENTER); // nord
    expect(ui.lastFrame()).toContain('Coding agent');
    await press(DOWN, ENTER); // codex
    expect(ui.lastFrame()).toContain('· theme nord · agent codex');
    expect(ui.lastFrame()).toContain(
      'Writes ~/.config/dash/config.yaml and ~/.config/dash/projects.yaml',
    );
    expect(calls.plans.at(-1)).toMatchObject({ theme: 'nord', agent: 'codex' });
    expect(
      (calls.plans.at(-1) as { projects: { id: string }[] }).projects.map((p) => p.id),
    ).toEqual(['api']);

    await press(ENTER);
    expect(ui.lastFrame()).toContain('~/.config/dash/config.yaml exists. Replace it');
    await press('y');
    const result = await done();
    expect(result.kind).toBe('written');
    expect((result as { written: Written }).written.config.action).toBe('replaced');
  });

  test('n at the replace question keeps the file', async () => {
    const { deps } = fakeDeps();
    const { press, done } = start(deps);
    await tick();
    await press(ENTER, ENTER, ENTER, ENTER, ENTER, 'n');
    expect(((await done()) as { written: Written }).written.config.action).toBe('kept');
  });

  test('Esc quits at any step and writes nothing', async () => {
    const { deps, calls } = fakeDeps();
    const { results, press } = start(deps);
    await tick();
    await press(ENTER, ENTER, ESC);
    expect(results).toEqual([{ kind: 'cancelled' }]);
    expect(calls.written).toBe(0);
    expect(wizardResult(results[0]!, deps)).toMatchObject({
      text: 'Nothing was written.',
      exitCode: 1,
    });
  });

  test('p at the preview prints instead of writing', async () => {
    const { deps, calls } = fakeDeps();
    const { results, press } = start(deps);
    await tick();
    await press(ENTER, ENTER, ENTER, ENTER, 'p');
    expect(results[0]!.kind).toBe('printed');
    expect(calls.written).toBe(0);
    expect(wizardResult(results[0]!, deps).text).toContain(
      '# ~/.config/dash/config.yaml\ntheme: x',
    );
  });

  test('Esc at a replace question stops, and nothing is written', async () => {
    const { deps, calls } = fakeDeps();
    const { ui, press, done } = start(deps);
    await tick();
    await press(ENTER, ENTER, ENTER, ENTER, ENTER);
    expect(ui.lastFrame()).toContain('exists. Replace it');
    await press(ESC);
    expect(await done()).toEqual({ kind: 'cancelled' });
    expect(calls.written).toBe(0);
  });

  test('--force replaces without asking; --theme and --agent are the first choices', async () => {
    const { deps, calls } = fakeDeps({ force: true, theme: 'nord', agent: 'codex' });
    const { press, done } = start(deps);
    await tick();
    await press(ENTER, ENTER, ENTER, ENTER, ENTER);
    expect(calls.plans.at(-1)).toMatchObject({ theme: 'nord', agent: 'codex' });
    expect(((await done()) as { written: Written }).written.config.action).toBe('replaced');
  });

  test('after a failed write, Esc quits as failed, not as nothing written', async () => {
    const { deps } = fakeDeps({
      write: async () => {
        throw new Error('disk full');
      },
    });
    const { ui, press, done } = start(deps);
    await tick();
    await press(ENTER, ENTER, ENTER, ENTER, ENTER);
    for (let i = 0; i < 50 && !ui.lastFrame()?.includes('disk full'); i++) await tick(20);
    expect(ui.lastFrame()).toContain('dash init: disk full');
    await press(ESC);
    const result = await done();
    expect(result).toEqual({ kind: 'failed', message: 'disk full' });
    expect(wizardResult(result, deps)).toMatchObject({ exitCode: 1 });
    expect(wizardResult(result, deps).text).toContain('dash doctor');
  });

  test('with one agent installed, the agent step is skipped', async () => {
    const { deps, calls } = fakeDeps({
      environment: detectEnvironment({
        env: {},
        findProgram: (c) => (c === 'codex' ? '/bin/codex' : undefined),
        widgetTypes,
      }),
    });
    const { ui, press } = start(deps);
    await tick();
    await press(ENTER, ENTER, ENTER);
    expect(ui.lastFrame()).toContain('· agent codex');
    expect(calls.plans.at(-1)).toMatchObject({ agent: 'codex' });
  });
});
