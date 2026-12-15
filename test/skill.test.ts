import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { defineCommand } from '../src/cli/command.js';
import { runCli } from '../src/cli/router.js';
import { commands } from '../src/commands/index.gen.js';
import { skillDir } from '../src/commands/skill.js';
import { runDoctor, type DoctorDeps } from '../src/install/doctor.js';
import { renderGuide } from '../src/skill/guide.js';
import {
  installSkill,
  managedVersion,
  renderStub,
  uninstallSkill,
  userSkillDir,
} from '../src/skill/install.js';
import { version } from '../src/version.js';

const exec = promisify(execFile);

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dash-skill-')));
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Runs `dash <args>` through the router, with HOME at `home`. */
async function dash(args: string[], home: string) {
  let stdout = '';
  let stderr = '';
  const outcome = await runCli(args, {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: { HOME: home, PATH: process.env.PATH },
    version,
    commands,
  });
  return { stdout, stderr, code: outcome.kind === 'exit' ? outcome.code : -1 };
}

describe('the guide', () => {
  const guide = renderGuide(commands);

  test('has the recipes, the config section and the rules', () => {
    for (const text of [
      'dash pane --right --json',
      'dash ctl status --json',
      'dash ctl zoom',
      'dash ctl notify',
      'dash start ENG-123 --yes --json',
      'dash projects rm',
      '## Changing the setup',
      'dash widgets --json',
      'docs/widgets/<type>.md',
      'dash ctl reload',
      '## Exit codes',
    ]) {
      expect(guide).toContain(text);
    }
    expect(guide).toContain('Ask the person before `dash start` and `dash projects rm`');
    expect(guide).toContain('never run `dash` with no arguments');
  });

  test('lists every command, with its usage and examples', () => {
    for (const command of commands) {
      expect(guide).toContain(`### \`dash ${command.name}\``);
      expect(guide).toContain(command.usage);
      for (const example of command.examples) expect(guide).toContain(example);
    }
    expect(guide).not.toContain('{{');
  });

  test('a new command appears in the reference', () => {
    const extra = defineCommand({
      name: 'weather',
      summary: 'Show the weather',
      usage: 'dash weather [--city <name>]',
      examples: ['dash weather --city Pune'],
      flags: { city: { type: 'string', valueName: '<name>', description: 'Which city' } },
      run: () => ({}),
    });
    const withExtra = renderGuide([...commands, extra]);
    expect(withExtra).toContain('### `dash weather`');
    expect(withExtra).toContain('- `--city <name>`: Which city');
  });

  test('matches the snapshot', () => {
    expect(guide).toMatchSnapshot();
  });

  test('dash skill prints it', async () => {
    const result = await dash(['skill'], join(root, 'print-home'));
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(guide);
  });

  test('dash skill --json gives the guide and the version', async () => {
    const result = await dash(['skill', '--json'], join(root, 'print-home'));
    expect(JSON.parse(result.stdout)).toEqual({ version, guide });
  });

  test('docs/agent-guide.md is the guide', async () => {
    const docs = await readFile(new URL('../docs/agent-guide.md', import.meta.url), 'utf8');
    // The doc adds a generated-file note and an introduction after the title.
    expect(docs).toContain(guide.split('\n').slice(2).join('\n'));
  });
});

describe('dash skill install', () => {
  test('installs the stub for Claude Code in ~/.claude/skills/dash', async () => {
    const home = join(root, 'home-install');
    const result = await dash(['skill', 'install'], home);
    expect(result.code).toBe(0);
    const text = await readFile(join(home, '.claude/skills/dash/SKILL.md'), 'utf8');
    expect(text).toStartWith('---\nname: dash\ndescription: Use when');
    expect(managedVersion(text)).toBe(version);
    expect(text).toContain('run `dash skill`');
    expect(text).toContain('Ask the person before `dash start` or `dash projects rm`');
  });

  test('installing again replaces dash’s own file', async () => {
    const dir = join(root, 'again');
    await installSkill(dir, '0.1.0');
    expect(await installSkill(dir, '0.2.0')).toMatchObject({ replaced: true });
    expect(managedVersion(await readFile(join(dir, 'SKILL.md'), 'utf8'))).toBe('0.2.0');
    expect((await readdir(dir)).toSorted()).toEqual(['SKILL.md']);
  });

  test('a SKILL.md dash did not write is kept unless --force', async () => {
    const home = join(root, 'home-foreign');
    const file = join(home, '.claude/skills/dash/SKILL.md');
    await mkdir(join(home, '.claude/skills/dash'), { recursive: true });
    await writeFile(file, '---\nname: dash\n---\nmine\n');
    const refused = await dash(['skill', 'install'], home);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('--force');
    expect(await readFile(file, 'utf8')).toContain('mine');
    const forced = await dash(['skill', 'install', '--force'], home);
    expect(forced.code).toBe(0);
    expect(managedVersion(await readFile(file, 'utf8'))).toBe(version);
  });

  test('--dir writes SKILL.md into that folder', async () => {
    const home = join(root, 'home-dir');
    const target = join(root, 'elsewhere', 'skills', 'dash');
    const result = await dash(['skill', 'install', '--dir', target, '--json'], home);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ path: join(target, 'SKILL.md') });
  });

  test('--project uses the repository root, from any folder inside it', async () => {
    const repo = join(root, 'repo');
    await mkdir(join(repo, 'src', 'deep'), { recursive: true });
    await exec('git', ['init', '-q', repo]);
    expect(await skillDir({ project: true }, process.env, join(repo, 'src', 'deep'))).toBe(
      join(repo, '.claude', 'skills', 'dash'),
    );
  });

  test('--project outside a repository fails, saying so', async () => {
    const outside = join(root, 'not-a-repo');
    await mkdir(outside, { recursive: true });
    const error = await skillDir(
      { project: true },
      { ...process.env, GIT_CEILING_DIRECTORIES: root },
      outside,
    ).catch((e: unknown) => e as Error & { exitCode: number });
    expect(error).toMatchObject({ exitCode: 1 });
    expect(String(error)).toContain('No git repository');
  });

  test('--project with --dir is a usage error', async () => {
    const result = await dash(['skill', 'install', '--project', '--dir', '/x'], root);
    expect(result.code).toBe(2);
  });

  test('an unknown action is a usage error', async () => {
    const result = await dash(['skill', 'add'], root);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('install');
  });
});

describe('a SKILL.md dash cannot read', () => {
  // Root reads any file, so the permission cannot make it unreadable.
  const asRoot = process.getuid?.() === 0;

  test.skipIf(asRoot)('is not replaced, even with --force, and the error is shown', async () => {
    const home = join(root, 'home-unreadable');
    const file = join(userSkillDir(home), 'SKILL.md');
    await mkdir(userSkillDir(home), { recursive: true });
    await writeFile(file, 'my own skill');
    await chmod(file, 0o000);
    try {
      for (const args of [
        ['skill', 'install'],
        ['skill', 'install', '--force'],
      ]) {
        const result = await dash(args, home);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('Cannot read');
        expect(result.stderr).toContain('left as it is');
      }
    } finally {
      await chmod(file, 0o644);
    }
    expect(await readFile(file, 'utf8')).toBe('my own skill');
  });

  test.skipIf(asRoot)('is not removed, and is not reported as missing', async () => {
    const home = join(root, 'home-unreadable-rm');
    const file = join(userSkillDir(home), 'SKILL.md');
    await mkdir(userSkillDir(home), { recursive: true });
    await writeFile(file, 'my own skill');
    await chmod(file, 0o000);
    try {
      const result = await dash(['skill', 'uninstall'], home);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Cannot read');
      expect(result.stdout).not.toContain('No dash skill');
    } finally {
      await chmod(file, 0o644);
    }
    expect(await readFile(file, 'utf8')).toBe('my own skill');
  });
});

describe('dash skill uninstall', () => {
  test('removes dash’s file and the folder it leaves empty', async () => {
    const home = join(root, 'home-uninstall');
    await dash(['skill', 'install'], home);
    const result = await dash(['skill', 'uninstall'], home);
    expect(result.code).toBe(0);
    expect(await readdir(join(home, '.claude/skills'))).toEqual([]);
  });

  test('keeps the folder when something else is in it', async () => {
    const dir = join(root, 'busy');
    await installSkill(dir, version);
    await writeFile(join(dir, 'notes.md'), 'mine');
    expect(await uninstallSkill(dir)).toMatchObject({ removed: true, removedDir: false });
    expect(await readdir(dir)).toEqual(['notes.md']);
  });

  test('leaves a file dash did not write, and says so', async () => {
    const home = join(root, 'home-uninstall-foreign');
    await mkdir(userSkillDir(home), { recursive: true });
    await writeFile(join(userSkillDir(home), 'SKILL.md'), 'mine');
    const result = await dash(['skill', 'uninstall'], home);
    expect(result.code).toBe(1);
    expect(await readFile(join(userSkillDir(home), 'SKILL.md'), 'utf8')).toBe('mine');
  });

  test('with nothing installed, says there is nothing to remove', async () => {
    const result = await dash(['skill', 'uninstall'], join(root, 'home-empty'));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('No dash skill');
  });
});

describe('dash doctor: the agent skill', () => {
  const deps = (skill: DoctorDeps['skill'], running = '0.3.0'): DoctorDeps => ({
    version: running,
    running: { path: '/n/node_modules/@rsbh/dash/dist/cli.js', binary: false },
    env: { PATH: '' },
    nodeVersion: '22.11.0',
    findProgram: () => undefined,
    run: async () => '',
    config: {
      location: { kind: 'none', suggested: '/c/config.yaml', dir: '/c' },
      load: () => ({ ok: true }),
    },
    projects: () => ({ ok: true, count: 0 }),
    shellFallbacks: [],
    skill,
  });
  const skillCheck = async (d: DoctorDeps) => (await runDoctor(d)).find((c) => c.id === 'skill');

  test('older than this dash: a warning to reinstall', async () => {
    const check = await skillCheck(deps(async () => ({ path: '/h/SKILL.md', version: '0.2.0' })));
    expect(check).toMatchObject({ status: 'warning', fix: 'dash skill install' });
    expect(check?.detail).toContain('0.2.0');
  });

  test('the same version: ok', async () => {
    const check = await skillCheck(deps(async () => ({ path: '/h/SKILL.md', version: '0.3.0' })));
    expect(check).toMatchObject({ status: 'ok' });
  });

  test('not installed: a note on how to add it', async () => {
    const check = await skillCheck(deps(async () => undefined));
    expect(check).toMatchObject({ status: 'note', fix: 'dash skill install' });
  });

  test('a file dash did not write: left alone, ok', async () => {
    const check = await skillCheck(deps(async () => ({ path: '/h/SKILL.md' })));
    expect(check).toMatchObject({ status: 'ok' });
  });

  test('the installed stub reads back as this version', () => {
    expect(managedVersion(renderStub('1.2.3'))).toBe('1.2.3');
  });
});
