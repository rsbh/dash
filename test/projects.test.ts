import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli, type RouterIO } from '../src/cli/router.js';
import { commands } from '../src/commands/index.gen.js';
import { openProject } from '../src/commands/open.js';
import {
  expandProjectPath,
  findProject,
  findProjects,
  loadProjects,
  projectForRepo,
} from '../src/projects/load.js';
import {
  idFromName,
  probeProject,
  probeProjects,
  repoFromRemote,
  systemGit,
} from '../src/projects/git.js';
import { projectsFileSchema } from '../src/projects/schema.js';
import { recordingAdapter } from './fixtures/widgets.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-projects-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
let count = 0;
/** A new empty folder under the temp folder. */
const folder = (name = 'dir') => {
  const dir = join(temp, `${name}-${++count}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const git = (dir: string, ...args: string[]) => {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
/** A git repository with one commit, on `branch`, with `origin` when given. */
function repo(name: string, origin?: string, branch = 'main'): string {
  const dir = folder(name);
  git(dir, 'init', '-q', '-b', branch);
  git(
    dir,
    '-c',
    'user.email=t@example.com',
    '-c',
    'user.name=t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'first',
  );
  if (origin) git(dir, 'remote', 'add', 'origin', origin);
  return dir;
}

const parse = (value: unknown) => projectsFileSchema().safeParse(value);
const issues = (value: unknown) => {
  const result = parse(value);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};
const minimal = { id: 'api', name: 'API', repo: 'acme/api', path: '~/code/api' };

describe('the projects file', () => {
  test('a minimal project gets defaultBranch main and no tags', () => {
    const result = parse({ projects: [minimal] });
    expect(result.success && result.data.projects[0]).toEqual({
      ...minimal,
      tags: [],
      defaultBranch: 'main',
    });
  });

  test('id, name, repo and path are required; repo is owner/name; ids are kebab-case', () => {
    expect(issues({ projects: [{ id: 'api', name: 'API', path: '.' }] })).toEqual([
      'projects.0.repo: Invalid input: expected string, received undefined',
    ]);
    expect(issues({ projects: [{ ...minimal, repo: 'api' }] })[0]).toContain(
      'use owner/name, like acme/api',
    );
    expect(issues({ projects: [{ ...minimal, id: 'My App' }] })[0]).toContain('kebab-case');
    expect(issues({ projects: [{ ...minimal, path: null }] })[0]).toContain("write '~'");
    expect(issues({ projects: [{ ...minimal, colour: 'red' }] })[0]).toContain('colour');
  });

  test('a duplicate id names both entries', () => {
    expect(issues({ projects: [minimal, { ...minimal, path: '.' }] })).toEqual([
      'projects.1.id: duplicate id api: projects[0] has it too',
    ]);
  });

  test('agent is any name until the config defines agents, then one of them', () => {
    expect(parse({ projects: [{ ...minimal, agent: 'claude' }] }).success).toBe(true);
    const result = projectsFileSchema(['codex']).safeParse({
      projects: [{ ...minimal, agent: 'claude' }],
    });
    expect(result.success).toBe(false);
  });

  test('paths: ~ from home, relative from the file, absolute as is', () => {
    expect(expandProjectPath('~/code/api', '/etc/dash', '/home/me')).toBe('/home/me/code/api');
    expect(expandProjectPath('~', '/etc/dash', '/home/me')).toBe('/home/me');
    expect(expandProjectPath('../api', '/etc/dash', '/home/me')).toBe('/etc/api');
    expect(expandProjectPath('/srv/api/', '/etc/dash', '/home/me')).toBe('/srv/api');
  });

  test('it is found next to the config: projects.yaml, .yml, then .json; --projects wins', () => {
    const config = { kind: 'file' as const, path: '/c/dash/config.yaml', explicit: false };
    const have =
      (...names: string[]) =>
      (p: string) =>
        names.some((n) => p.endsWith(n));
    expect(findProjects(config, { exists: have('projects.yml', 'projects.json') })).toEqual({
      kind: 'file',
      path: '/c/dash/projects.yml',
      explicit: false,
    });
    expect(findProjects(config, { exists: () => false })).toEqual({
      kind: 'none',
      suggested: '/c/dash/projects.yaml',
      dir: '/c/dash',
    });
    expect(findProjects(config, { explicit: 'p.json', cwd: '/w' })).toEqual({
      kind: 'file',
      path: '/w/p.json',
      explicit: true,
    });
  });

  test('loading gives absolute paths; problems come with their line', () => {
    const dir = folder('load');
    const file = join(dir, 'projects.yaml');
    writeFileSync(file, 'projects:\n  - { id: api, name: API, repo: acme/api, path: code/api }\n');
    const loaded = loadProjects({ kind: 'file', path: file, explicit: false }, { home: '/h' });
    expect(loaded.ok && loaded.projects[0]!.path).toBe(join(dir, 'code/api'));

    writeFileSync(file, 'projects:\n  - id: api\n    name: API\n    repo: nope\n    path: .\n');
    const bad = loadProjects({ kind: 'file', path: file, explicit: false });
    expect(bad.ok ? [] : bad.issues.map((i) => [i.path, i.line])).toEqual([
      ['projects[0].repo', 4],
    ]);
  });

  test('examples/projects.yaml is valid', () => {
    const file = new URL('../examples/projects.yaml', import.meta.url).pathname;
    const loaded = loadProjects({ kind: 'file', path: file, explicit: true });
    expect(loaded.ok && loaded.projects.map((p) => p.id)).toEqual(['api', 'web']);
  });

  test('finding a project: by id or name ignoring case, and by repo', () => {
    const list = [
      { ...minimal, tags: [], defaultBranch: 'main', path: '/a' },
      {
        ...minimal,
        id: 'web',
        name: 'Acme Web',
        repo: 'Acme/Web',
        tags: [],
        defaultBranch: 'main',
        path: '/w',
      },
    ];
    expect(findProject(list, 'WEB')?.id).toBe('web');
    expect(findProject(list, 'acme web')?.id).toBe('web');
    expect(projectForRepo(list, 'acme/web')?.id).toBe('web');
    expect(findProject(list, 'nope')).toBeUndefined();
  });
});

describe('git facts', () => {
  test('a repository gives its branch; other folders a warning', async () => {
    const real = systemGit();
    expect(await probeProject(repo('probe', undefined, 'trunk'), real)).toEqual({
      branch: 'trunk',
      warnings: [],
    });
    expect(await probeProject(folder('plain'), real)).toEqual({ warnings: ['not a git repo'] });
    expect(await probeProject(join(temp, 'missing'), real)).toEqual({
      warnings: ['folder not found'],
    });
  });

  test('probes run at most 8 at a time and keep the order', async () => {
    let running = 0;
    let most = 0;
    const slowGit = async (dir: string, args: readonly string[]) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return args[0] === 'rev-parse' ? 'true' : dir.split('-').pop()!;
    };
    const dirs = Array.from({ length: 20 }, (_, i) => folder(`p${i}`));
    const statuses = await probeProjects(
      dirs.map((path, i) => ({ ...minimal, id: `p${i}`, path, tags: [], defaultBranch: 'main' })),
      slowGit,
    );
    expect(most).toBe(8);
    expect(statuses.map((s) => s.branch)).toEqual(dirs.map((d) => d.split('-').pop()));
  });

  test('owner/name from https, ssh and scp remotes; ids from folder names', () => {
    expect(repoFromRemote('https://github.com/acme/api.git')).toBe('acme/api');
    expect(repoFromRemote('git@github.com:acme/api.git')).toBe('acme/api');
    expect(repoFromRemote('ssh://git@github.acme.com/acme/web')).toBe('acme/web');
    expect(repoFromRemote('/srv/git/api')).toBeUndefined();
    expect(idFromName('My App_2')).toBe('my-app-2');
  });
});

function io(env: Record<string, string>, answer?: boolean) {
  const out: string[] = [];
  const err: string[] = [];
  const value: RouterIO = {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    stdinIsTTY: answer !== undefined,
    stdoutIsTTY: false,
    stderrIsTTY: answer !== undefined,
    env,
    version: '0.1.0',
    commands,
    ask: () => Promise.resolve(answer ?? false),
  };
  return { value, out: () => out.join(''), err: () => err.join('') };
}

/** Runs dash with the config folder in a fresh temp folder; returns it too. */
async function dash(
  args: string[],
  options: { config?: string; answer?: boolean; cwd?: string } = {},
) {
  const config = options.config ?? folder('config');
  const env = { XDG_CONFIG_HOME: config, PATH: process.env.PATH ?? '', HOME: temp };
  const { value, out, err } = io(env, options.answer);
  const previous = process.cwd();
  if (options.cwd) process.chdir(options.cwd);
  try {
    const outcome = await runCli(args, value);
    return {
      code: outcome.kind === 'exit' ? outcome.code : -1,
      stdout: out(),
      stderr: err(),
      config,
    };
  } finally {
    process.chdir(previous);
  }
}

describe('dash projects', () => {
  test('with no file it says how to add one; --json is an empty list', async () => {
    expect((await dash(['projects'])).stdout).toContain('dash projects add');
    expect(JSON.parse((await dash(['projects', '--json'])).stdout)).toEqual([]);
  });

  test('add reads the repo; list shows it with absolute paths and its branch', async () => {
    const api = repo('api', 'git@github.com:acme/api.git');
    const added = await dash(['projects', 'add', api, '--tags', 'backend, go']);
    expect(added.code).toBe(0);
    expect(added.stdout).toMatch(/Added api-\d+ \(acme\/api\)/);
    const file = join(added.config, 'dash', 'projects.yaml');
    expect(readFileSync(file, 'utf8')).toContain('# Your projects for dash');

    const listed = await dash(['projects', '--json'], { config: added.config });
    const [project] = JSON.parse(listed.stdout) as Record<string, unknown>[];
    expect(project).toMatchObject({
      repo: 'acme/api',
      path: api,
      tags: ['backend', 'go'],
      branch: 'main',
      warnings: [],
      defaultBranch: 'main',
    });
    expect((await dash(['projects'], { config: added.config })).stdout).toMatch(
      /ID\s+NAME\s+REPO\s+PATH\s+BRANCH\s+TAGS\napi-\d+\s+api-\d+\s+acme\/api/,
    );
  });

  test('add keeps comments; the same folder again changes nothing', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    const file = join(config, 'dash', 'projects.yaml');
    writeFileSync(
      file,
      '# my projects\nprojects:\n  # the website\n  - { id: web, name: Web, repo: acme/web, path: /w }\n',
    );
    const api = repo('svc', 'https://github.com/acme/svc');
    expect((await dash(['projects', 'add', '--id', 'svc'], { config, cwd: api })).code).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# my projects');
    expect(text).toContain('# the website');
    expect(text).toContain('id: svc');

    const again = await dash(['projects', 'add', api], { config });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('is already project svc');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  test('without an origin remote, add asks for --repo', async () => {
    const local = repo('local');
    const result = await dash(['projects', 'add', local]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('--repo owner/name');
    expect((await dash(['projects', 'add', local, '--repo', 'acme/local'])).code).toBe(0);
  });

  test('rm asks first, or takes --yes; comments elsewhere stay', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    const file = join(config, 'dash', 'projects.yaml');
    writeFileSync(
      file,
      '# keep me\nprojects:\n  - { id: web, name: Web, repo: acme/web, path: /w }\n  - { id: api, name: API, repo: acme/api, path: /a }\n',
    );
    const declined = await dash(['projects', 'rm', 'web'], { config, answer: false });
    expect(declined.code).toBe(1);
    expect(readFileSync(file, 'utf8')).toContain('id: web');

    expect((await dash(['projects', 'rm', 'web', '--yes'], { config })).code).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# keep me');
    expect(text).not.toContain('id: web');
    expect(text).toContain('id: api');

    const unknown = await dash(['projects', 'rm', 'apj', '--yes'], { config });
    expect(unknown.stderr).toContain('Did you mean: api?');
  });

  test('an invalid file exits 1 with its problems', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    writeFileSync(join(config, 'dash', 'projects.yaml'), 'projects:\n  - { id: api }\n');
    const result = await dash(['projects', '--json'], { config });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('projects[0].name');
  });
});

describe('dash open', () => {
  const list = [
    { ...minimal, tags: [], defaultBranch: 'main', path: '/code/api' },
    {
      ...minimal,
      id: 'web',
      name: 'Acme Web',
      repo: 'acme/web',
      tags: [],
      defaultBranch: 'main',
      path: '/code/web',
    },
  ];

  test('opens a tab named after the project in its folder, by id or name', async () => {
    const { adapter, calls } = recordingAdapter();
    expect((await openProject(list, 'acme web', adapter)).text).toBe('opened tab web');
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'web',
      cwd: '/code/web',
    });
  });

  test('a tab already named after the project is shown, not opened again', async () => {
    const tab = {
      ref: { kind: 'tab' as const, adapter: 'rex' as const, id: 'tab:4' },
      name: 'api',
      group: 'work',
      active: false,
      panes: [],
    };
    const { adapter, calls } = recordingAdapter({ tabs: [tab] });
    expect((await openProject(list, 'API', adapter)).text).toBe('showed the open tab api');
    expect(calls.find((c) => c.op === 'focus')?.args[0]).toEqual(tab.ref);
    expect(calls.some((c) => c.op === 'openTab')).toBe(false);
  });

  test('an unknown project suggests close ids and exits 1', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    writeFileSync(
      join(config, 'dash', 'projects.yaml'),
      'projects:\n  - { id: api, name: API, repo: acme/api, path: /a }\n',
    );
    const result = await dash(['open', 'apj'], { config });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('No project apj. Did you mean: api?');
  });

  test('outside Rex and Herdr it says what it needs', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    writeFileSync(
      join(config, 'dash', 'projects.yaml'),
      'projects:\n  - { id: api, name: API, repo: acme/api, path: /a }\n',
    );
    const result = await dash(['open', 'api'], { config });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Rex or Herdr');
  });
});
