import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli, type RouterIO } from '../src/cli/router.js';
import { commands } from '../src/commands/index.gen.js';
import { openProject, terminalSettings } from '../src/commands/open.js';
import {
  expandProjectPath,
  findProject,
  findProjects,
  loadProjects,
  projectForRepo,
} from '../src/projects/load.js';
import {
  branchFromLsRemote,
  idFromName,
  probeProject,
  probeProjects,
  readRepo,
  repoFromRemote,
  systemGit,
  type Git,
} from '../src/projects/git.js';
import { fileProjectsStore } from '../src/projects/store.js';
import { withProjectsLock } from '../src/projects/write.js';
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
  test('a minimal project gets defaultBranch main, no tags and the default workspace', () => {
    const result = parse({ projects: [minimal] });
    expect(result.success && result.data.projects[0]).toEqual({
      ...minimal,
      tags: [],
      defaultBranch: 'main',
      workspace: 'default',
    });
  });

  test('workspace: a name, trimmed; an empty one is a problem on that project', () => {
    const result = parse({ projects: [{ ...minimal, workspace: ' shop ' }] });
    expect(result.success && result.data.projects[0]?.workspace).toBe('shop');
    expect(issues({ projects: [{ ...minimal, workspace: '' }] })).toEqual([
      'projects.0.workspace: name the space or session, or leave workspace out',
    ]);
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
      { ...minimal, tags: [], defaultBranch: 'main', workspace: 'default', path: '/a' },
      {
        ...minimal,
        id: 'web',
        name: 'Acme Web',
        repo: 'Acme/Web',
        tags: [],
        defaultBranch: 'main',
        workspace: 'default',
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
      dirs.map((path, i) => ({
        ...minimal,
        id: `p${i}`,
        path,
        tags: [],
        defaultBranch: 'main',
        workspace: 'default',
      })),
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
  // GIT_ALLOW_PROTOCOL: no network; asking origin for its default branch fails at once.
  const env = {
    XDG_CONFIG_HOME: config,
    PATH: process.env.PATH ?? '',
    HOME: temp,
    GIT_ALLOW_PROTOCOL: 'file',
  };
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
      workspace: 'default',
    });
    // The default is not written: only a workspace given with --workspace is.
    expect(readFileSync(file, 'utf8')).not.toContain('workspace');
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
    const args = ['projects', 'add', '--id', 'svc', '--workspace', 'shop'];
    expect((await dash(args, { config, cwd: api })).code).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# my projects');
    expect(text).toContain('# the website');
    expect(text).toContain('id: svc');
    expect(text).toContain('workspace: shop');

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
    { ...minimal, tags: [], defaultBranch: 'main', workspace: 'default', path: '/code/api' },
    {
      ...minimal,
      id: 'web',
      name: 'Acme Web',
      repo: 'acme/web',
      tags: [],
      defaultBranch: 'main',
      workspace: 'default',
      path: '/code/web',
    },
  ];

  test('opens a tab named after the project in its folder, by id or name', async () => {
    const { adapter, calls } = recordingAdapter();
    expect((await openProject(list, 'acme web', adapter)).text).toBe('opened tab web');
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'web',
      cwd: '/code/web',
      group: 'default',
    });
  });

  test('a new tab goes to the project workspace; an open one is shown where it is', async () => {
    const shop = list.map((p) => ({ ...p, workspace: 'shop' }));
    const { adapter, calls } = recordingAdapter();
    await openProject(shop, 'api', adapter);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({ group: 'shop' });

    const tab = {
      ref: { kind: 'tab' as const, adapter: 'rex' as const, id: 'tab:4' },
      name: 'api',
      group: 'elsewhere',
      active: false,
      panes: [],
    };
    const open = recordingAdapter({ tabs: [tab] });
    expect((await openProject(shop, 'api', open.adapter)).text).toBe('showed the open tab api');
    expect(open.calls.some((c) => c.op === 'openTab')).toBe(false);
  });

  test('two projects opened at once into a new workspace make it once', async () => {
    const spaces = new Set<string>();
    let made = 0;
    const { adapter } = recordingAdapter();
    adapter.openTab = async (options) => {
      // Herdr: look the space up, then make it with the tab when missing.
      const missing = options.group !== undefined && !spaces.has(options.group);
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (missing) {
        spaces.add(options.group!);
        made += 1;
      }
      return { kind: 'pane', adapter: 'rex', id: options.name ?? '' };
    };
    const shop = list.map((p) => ({ ...p, workspace: 'shop' }));
    await Promise.all([openProject(shop, 'api', adapter), openProject(shop, 'web', adapter)]);
    expect(made).toBe(1);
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

/** Waits until `check` passes (or throws its last failure after `ms`). */
async function eventually(check: () => void, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

/** A fake git answering by its first argument; a thrown Error answer fails the call. */
const fakeGit =
  (answers: Record<string, string | Error>): Git =>
  (_dir, args) => {
    const answer = answers[args[0]!];
    if (answer === undefined) return Promise.reject(new Error(`unexpected git ${args.join(' ')}`));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };

const line = (id: string, path = '/p') =>
  `  - { id: ${id}, name: ${id}-name, repo: acme/${id}, path: ${path} }\n`;

describe('review fixes', () => {
  test('a branch probe that fails is a warning, not a blank', async () => {
    const status = await probeProject(
      folder('slow'),
      fakeGit({ 'rev-parse': 'true', branch: new Error('git timed out after 2000 ms') }),
    );
    expect(status).toEqual({ warnings: ['no branch: git timed out after 2000 ms'] });
  });

  test("the default branch is origin's, never the checked-out one", async () => {
    const common = {
      'rev-parse': '/r/api',
      remote: 'git@github.com:acme/api.git',
      branch: 'feature',
    };
    const advertised = await readRepo(
      '/r/api',
      fakeGit({
        ...common,
        'ls-remote': 'ref: refs/heads/trunk\tHEAD\nabc123\tHEAD\n',
        'symbolic-ref': 'origin/stale',
      }),
    );
    expect(advertised.defaultBranch).toBe('trunk');
    const cached = await readRepo(
      '/r/api',
      fakeGit({ ...common, 'ls-remote': new Error('offline'), 'symbolic-ref': 'origin/develop' }),
    );
    expect(cached.defaultBranch).toBe('develop');
    const unknown = await readRepo(
      '/r/api',
      fakeGit({ ...common, 'ls-remote': new Error('offline'), 'symbolic-ref': new Error('none') }),
    );
    expect(unknown.defaultBranch).toBeUndefined();
    expect(branchFromLsRemote('abc\tHEAD\n')).toBeUndefined();
  });

  test('a folder already listed through a symlink is not added again', async () => {
    const api = repo('linked', 'git@github.com:acme/linked.git');
    const link = join(temp, `link-${++count}`);
    symlinkSync(api, link);
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    writeFileSync(join(config, 'dash', 'projects.yaml'), `projects:\n${line('linked', link)}`);
    const again = await dash(['projects', 'add', api, '--id', 'other'], { config });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('is already project linked');
  });

  test('an add that would make the file invalid writes nothing', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    const file = join(config, 'dash', 'projects.yaml');
    writeFileSync(file, `projects:\n${line('web')}`);
    const before = readFileSync(file, 'utf8');
    const api = repo('named', 'git@github.com:acme/named.git');
    const result = await dash(['projects', 'add', api, '--name', ''], { config });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('give the project a name');
    expect(readFileSync(file, 'utf8')).toBe(before);

    const blank = await dash(['projects', 'add', api, '--name', '   '], { config });
    expect(blank.code).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(before);

    const fresh = folder('config');
    expect((await dash(['projects', 'add', api, '--agent', '  '], { config: fresh })).code).toBe(1);
    expect(existsSync(join(fresh, 'dash', 'projects.yaml'))).toBe(false);
  });

  test('a symlinked projects file stays a link; the file it points to changes', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    const real = join(folder('dotfiles'), 'projects.yaml');
    writeFileSync(real, `projects:\n${line('web')}`);
    const link = join(config, 'dash', 'projects.yaml');
    symlinkSync(real, link);
    const api = repo('through', 'git@github.com:acme/through.git');
    expect((await dash(['projects', 'add', api, '--id', 'through'], { config })).code).toBe(0);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, 'utf8')).toContain('id: through');
    expect((await dash(['projects', 'rm', 'web', '--yes'], { config })).code).toBe(0);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, 'utf8')).not.toContain('id: web');
  });

  test('two adds at once cannot both take the same id', async () => {
    const config = folder('config');
    const one = repo('one', 'git@github.com:acme/one.git');
    const two = repo('two', 'git@github.com:acme/two.git');
    const results = await Promise.all([
      dash(['projects', 'add', one, '--id', 'same'], { config }),
      dash(['projects', 'add', two, '--id', 'same'], { config }),
    ]);
    expect(results.map((r) => r.code).toSorted()).toEqual([0, 2]);
    const listed = await dash(['projects', '--json'], { config });
    expect(listed.code).toBe(0);
    expect((JSON.parse(listed.stdout) as unknown[]).length).toBe(1);
  });

  test('the lock lets one change through at a time and clears a stale lock', async () => {
    const dir = folder('lock');
    const order: string[] = [];
    const slow = (name: string) =>
      withProjectsLock(dir, async () => {
        order.push(`${name} in`);
        await new Promise((resolve) => setTimeout(resolve, 30));
        order.push(`${name} out`);
      });
    await Promise.all([slow('a'), slow('b')]);
    expect(order).toEqual(['a in', 'a out', 'b in', 'b out']);

    writeFileSync(join(dir, '.dash-projects.lock'), '1');
    const { utimesSync } = await import('node:fs');
    utimesSync(join(dir, '.dash-projects.lock'), new Date(0), new Date(0));
    expect(await withProjectsLock(dir, () => 'got it')).toBe('got it');
  });

  test('rm finds an id written as an alias, and keeps aliases to the removed entry', async () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    const file = join(config, 'dash', 'projects.yaml');
    writeFileSync(
      file,
      [
        'projects:',
        '  - { name: &label api, id: *label, repo: acme/api, path: /a }',
        '  - { id: one, name: &shared Shared, repo: acme/one, path: /o }',
        '  - { id: two, name: *shared, repo: acme/two, path: /t }',
        '',
      ].join('\n'),
    );
    const aliased = await dash(['projects', 'rm', 'api', '--yes'], { config });
    expect(aliased.code).toBe(0);
    expect(readFileSync(file, 'utf8')).not.toContain('acme/api');

    const anchored = await dash(['projects', 'rm', 'one', '--yes'], { config });
    expect(anchored.code).toBe(0);
    const listed = JSON.parse((await dash(['projects', '--json'], { config })).stdout) as {
      id: string;
      name: string;
    }[];
    expect(listed.map((p) => [p.id, p.name])).toEqual([['two', 'Shared']]);
  });

  test("dash open uses the config's terminal settings; --terminal picks only the adapter", () => {
    const config = folder('config');
    mkdirSync(join(config, 'dash'));
    writeFileSync(
      join(config, 'dash', 'config.yaml'),
      'terminal: { adapter: herdr, bin: { herdrApp: /opt/herdr/herdr } }\nwidgets: [{ bad }]\n',
    );
    const env = { XDG_CONFIG_HOME: config };
    const shared = { json: false, verbose: false, color: true, yes: false } as const;
    expect(terminalSettings(shared, env)).toEqual({
      adapter: 'herdr',
      bin: { herdrApp: '/opt/herdr/herdr' },
    });
    expect(terminalSettings({ ...shared, terminal: 'rex' }, env)).toEqual({
      adapter: 'rex',
      bin: { herdrApp: '/opt/herdr/herdr' },
    });
  });

  test('a reload looks for the file again: a new projects.yaml wins over projects.json', () => {
    const dir = folder('found');
    writeFileSync(
      join(dir, 'projects.json'),
      JSON.stringify({ projects: [{ id: 'json', name: 'J', repo: 'acme/j', path: '/j' }] }),
    );
    const config = { kind: 'file' as const, path: join(dir, 'config.yaml'), explicit: false };
    const store = fileProjectsStore(() => findProjects(config));
    expect(store.projects().map((p) => p.id)).toEqual(['json']);
    writeFileSync(join(dir, 'projects.yaml'), `projects:\n${line('yaml')}`);
    store.reload();
    expect(store.projects().map((p) => p.id)).toEqual(['yaml']);
  });

  test('watching starts once a missing config folder appears', async () => {
    const dir = join(temp, `later-${++count}`);
    const config = { kind: 'file' as const, path: join(dir, 'config.yaml'), explicit: false };
    const store = fileProjectsStore(() => findProjects(config), { pollMs: 20 });
    const stop = store.watch();
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, 'projects.yaml'), `projects:\n${line('first')}`);
      await eventually(() => expect(store.projects().map((p) => p.id)).toEqual(['first']));
      writeFileSync(join(dir, 'projects.yaml'), `projects:\n${line('first')}${line('second')}`);
      await eventually(() =>
        expect(store.projects().map((p) => p.id)).toEqual(['first', 'second']),
      );
    } finally {
      stop();
    }
  });
});
