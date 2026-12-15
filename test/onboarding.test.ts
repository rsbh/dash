import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { defaultAgent, detectEnvironment, detectTokens, detectTools } from '../src/env/detect.js';
import { systemGit } from '../src/projects/git.js';
import {
  backUp,
  backupName,
  checkFiles,
  commitFile,
  renderConfig,
  renderProjects,
  writeFileSafely,
} from '../src/onboarding/files.js';
import { starterLayout } from '../src/onboarding/layout.js';
import { targets, writeFiles, type Plan } from '../src/onboarding/init.js';
import {
  languageTags,
  readRepoInfos,
  remoteHost,
  scanRepos,
  suggestProjects,
  type RepoInfo,
} from '../src/onboarding/repos.js';
import { widgetTypes } from '../src/widgets/registry.js';

const exec = promisify(execFile);

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dash-init-')));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const touch = async (path: string, text = '') => {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, text);
};

async function gitRepo(path: string, origin?: string) {
  await mkdir(path, { recursive: true });
  await exec('git', ['init', '-q', path]);
  if (origin) await exec('git', ['-C', path, 'remote', 'add', 'origin', origin]);
}

describe('detection', () => {
  const programs = (found: Record<string, string>) => (command: string) => found[command];

  test('tools: agents, Rex, Herdr and hc only next to Herdr', () => {
    expect(detectTools(programs({ claude: '/b/claude', rex: '/b/rex', hc: '/b/hc' }))).toEqual({
      rex: '/b/rex',
      herdr: undefined,
      hc: undefined,
      git: undefined,
      agents: { claude: '/b/claude' },
    });
    expect(detectTools(programs({ 'herdr-app': '/b/h', hc: '/b/hc' })).hc).toBe('/b/hc');
  });

  test('the default agent is the first installed of claude and codex', () => {
    expect(defaultAgent(detectTools(programs({ codex: '/b/codex' })))).toBe('codex');
    expect(defaultAgent(detectTools(programs({ codex: '/c', claude: '/c2' })))).toBe('claude');
    expect(defaultAgent(detectTools(programs({})))).toBeUndefined();
  });

  test('tokens: GITHUB_TOKEN, not gh; Enterprise only for another host', () => {
    expect(detectTokens({})).toEqual({ github: false, enterprise: undefined, linear: false });
    expect(detectTokens({ GITHUB_TOKEN: 'x', LINEAR_API_KEY: 'y' })).toMatchObject({
      github: true,
      linear: true,
    });
    expect(detectTokens({ GH_HOST: 'github.com' }).enterprise).toBeUndefined();
    expect(detectTokens({ GH_HOST: 'git.acme.com' }).enterprise).toEqual({
      host: 'git.acme.com',
      token: false,
    });
  });

  test('widgets: ready when their requirements are met here', () => {
    const env = detectEnvironment({
      env: { PATH: '', GITHUB_TOKEN: 'x' },
      findProgram: () => undefined,
      widgetTypes,
      platform: 'darwin',
    });
    const ready = (type: string) => env.widgets.find((w) => w.type === type)!.ready;
    expect(ready('github-prs')).toBe(true);
    expect(ready('linear-board')).toBe(false);
    expect(env.widgets.find((w) => w.type === 'linear-board')!.missing[0]!.name).toBe(
      'LINEAR_API_KEY',
    );
    expect(env.terminal).toBe('none');
  });
});

describe('finding repositories', () => {
  test('repos up to 3 deep; not inside repos, hidden folders or node_modules', async () => {
    const code = join(root, 'scan', 'code');
    await gitRepo(join(code, 'api'));
    await gitRepo(join(code, 'api', 'nested')); // inside a repo: not searched
    await gitRepo(join(code, 'work', 'acme', 'web'));
    await gitRepo(join(code, 'a', 'b', 'c', 'too-deep'));
    await gitRepo(join(code, '.hidden', 'secret'));
    await gitRepo(join(code, 'node_modules', 'dep'));
    await mkdir(join(code, 'notes'), { recursive: true });
    // A worktree has a .git file, not a folder.
    await touch(join(code, 'wt', '.git'), 'gitdir: /elsewhere');
    expect((await scanRepos([code])).toSorted()).toEqual(
      [join(code, 'api'), join(code, 'work', 'acme', 'web'), join(code, 'wt')].toSorted(),
    );
  });

  test('a folder with too many entries is not searched', async () => {
    const big = join(root, 'scan-big');
    await gitRepo(join(big, 'inside', 'repo'));
    for (let i = 0; i < 5; i++) await mkdir(join(big, `f${i}`), { recursive: true });
    expect(await scanRepos([big], { maxEntries: 3 })).toEqual([]);
    expect(await scanRepos([big])).toEqual([join(big, 'inside', 'repo')]);
  });

  test('a missing folder finds nothing', async () => {
    expect(await scanRepos([join(root, 'nope')])).toEqual([]);
  });

  test('languages: the two most common in the top two levels', async () => {
    const repo = join(root, 'langs');
    for (const f of ['a.ts', 'b.tsx', 'src/c.ts', 'src/d.go', 'main.go', 'x.py']) {
      await touch(join(repo, f));
    }
    await touch(join(repo, 'node_modules', 'm.js'));
    await touch(join(repo, 'src', 'deep', 'deeper.rs'));
    expect(await languageTags(repo)).toEqual(['typescript', 'go']);
  });

  test('the repo and default branch come from git, without the network', async () => {
    const repo = join(root, 'facts', 'api');
    await gitRepo(repo, 'git@github.com:acme/api.git');
    await exec('git', [
      '-C',
      repo,
      'symbolic-ref',
      'refs/remotes/origin/HEAD',
      'refs/remotes/origin/trunk',
    ]);
    const plain = join(root, 'facts', 'plain');
    await gitRepo(plain);
    const [api, none] = await readRepoInfos([repo, plain], systemGit(process.env));
    expect(api).toMatchObject({ folderName: 'api', repo: 'acme/api', defaultBranch: 'trunk' });
    expect(none).toMatchObject({ repo: undefined, defaultBranch: undefined });
  });

  test('only an origin on github.com is a project', async () => {
    const lab = join(root, 'hosts', 'lab');
    await gitRepo(lab, 'git@gitlab.com:acme/api.git');
    const ent = join(root, 'hosts', 'ent');
    await gitRepo(ent, 'https://git.acme.com/team/app.git');
    const [labInfo, entInfo] = await readRepoInfos([lab, ent], systemGit(process.env));
    expect(labInfo).toMatchObject({ host: 'gitlab.com', repo: undefined });
    // Enterprise too: projects have no host, so it could match a github.com PR of the same name.
    expect(entInfo).toMatchObject({ host: 'git.acme.com', repo: undefined });
    const { skipped } = suggestProjects([labInfo!, entInfo!]);
    expect(skipped.map((s) => s.reason)).toEqual([
      'origin is on gitlab.com, not github.com, which a project needs',
      'origin is on git.acme.com, not github.com, which a project needs',
    ]);
  });

  test('the host of each kind of remote', () => {
    expect(remoteHost('git@github.com:a/b.git')).toBe('github.com');
    expect(remoteHost('https://GitHub.com/a/b')).toBe('github.com');
    expect(remoteHost('ssh://git@github.com:22/a/b.git')).toBe('github.com');
    expect(remoteHost('https://user@gitlab.com/a/b')).toBe('gitlab.com');
    expect(remoteHost('/srv/git/b.git')).toBeUndefined();
  });
});

describe('project suggestions', () => {
  const info = (path: string, repo?: string): RepoInfo => ({
    path,
    folderName: path.split('/').at(-1)!,
    repo,
    tags: [],
  });

  test('ids are kebab-case and unique, also against ids in use', () => {
    const { projects } = suggestProjects(
      [
        info('/c/api', 'acme/api'),
        info('/w/api', 'other/api'),
        info('/c/My App', 'acme/app'),
        info('/c/web', 'acme/web'),
      ],
      ['web'],
    );
    expect(projects.map((p) => p.id)).toEqual(['api', 'api-2', 'my-app', 'web-2']);
    expect(projects[0]).toMatchObject({ name: 'api', repo: 'acme/api', defaultBranch: 'main' });
  });

  test('a repository without a GitHub remote is skipped, with the reason', () => {
    const { projects, skipped } = suggestProjects([info('/c/local'), info('/c/x', 'a/b/c')]);
    expect(projects).toEqual([]);
    expect(skipped.map((s) => s.path)).toEqual(['/c/local', '/c/x']);
    expect(skipped[0]!.reason).toContain('GitHub');
  });
});

describe('the starter layout', () => {
  const readiness = (ready: Record<string, boolean>) =>
    widgetTypes.map((w) => ({
      type: w.type,
      ready: ready[w.type] ?? !['github-prs', 'github-reviews', 'linear-board'].includes(w.type),
      missing: [],
    }));

  const cases: [string, Record<string, boolean>, boolean][] = [
    ['nothing set up', {}, false],
    ['projects only', {}, true],
    ['GitHub', { 'github-prs': true, 'github-reviews': true }, true],
    ['Linear', { 'linear-board': true }, false],
    ['everything', { 'github-prs': true, 'github-reviews': true, 'linear-board': true }, true],
  ];

  for (const [name, ready, hasProjects] of cases) {
    test(`${name}: a valid config with only ready widgets`, () => {
      const layout = starterLayout(readiness(ready), { hasProjects });
      const types = layout.widgets.map((w) => w.type);
      for (const type of types) {
        expect(
          ready[type] ?? !['github-prs', 'github-reviews', 'linear-board'].includes(type),
        ).toBe(true);
      }
      expect(types).toContain('clock');
      expect(types.includes('projects')).toBe(hasProjects);
      const config = renderConfig({ layout, theme: 'default', agent: 'claude' });
      expect(checkFiles({ config }, widgetTypes)).toEqual([]);
    });
  }

  test('without a Linear key, no board, and it says what the board needs', () => {
    const layout = starterLayout(
      widgetTypes.map((w) => ({
        type: w.type,
        ready: w.type !== 'linear-board',
        missing:
          w.type === 'linear-board'
            ? [{ kind: 'env' as const, name: 'LINEAR_API_KEY', met: false }]
            : [],
      })),
      { hasProjects: false },
    );
    expect(layout.widgets.map((w) => w.type)).not.toContain('linear-board');
    expect(layout.leftOut).toContainEqual({ type: 'linear-board', needs: ['LINEAR_API_KEY'] });
  });

  test('nothing ready but the basics: a next-steps note fills the other column', () => {
    const layout = starterLayout(readiness({}), { hasProjects: false });
    expect(layout.widgets.map((w) => w.id)).toEqual(['clock', 'welcome']);
  });
});

describe('the files', () => {
  const layout = starterLayout(
    widgetTypes.map((w) => ({ type: w.type, ready: true, missing: [] })),
    { hasProjects: true },
  );
  const projects = [
    {
      id: 'api',
      name: 'api',
      repo: 'acme/api',
      path: '/home/ana/code/api',
      defaultBranch: 'main',
      tags: ['go'],
    },
    {
      id: 'web',
      name: 'web',
      repo: 'acme/web',
      path: '/srv/web',
      defaultBranch: 'trunk',
      tags: [],
    },
  ];

  test('the config has a comment above each part, and is valid', () => {
    const config = renderConfig({
      layout,
      theme: 'default',
      agent: 'codex',
      date: new Date('2026-12-15T10:00:00Z'),
    });
    expect(config).toStartWith('# dash config, written by dash init on 2026-12-15.');
    expect(config).toContain('# Colors: dash themes lists them');
    expect(config).toContain('agents:\n  default: codex');
    expect(config).toContain('# The time here and in UTC.');
    expect(config).toContain('position: { col: 0, row: 0 }');
    expect(config).toContain('zones: [UTC]');
    expect(checkFiles({ config }, widgetTypes)).toEqual([]);
  });

  test('projects: home paths with ~, defaults left out, valid', () => {
    const text = renderProjects(projects, '/home/ana');
    expect(text).toContain('path: ~/code/api');
    expect(text).toContain('path: /srv/web');
    expect(text).toContain('defaultBranch: trunk');
    expect(text.match(/defaultBranch/g)).toHaveLength(1);
    expect(text).toContain('tags: [go]');
    const config = renderConfig({ layout, theme: 'default' });
    expect(checkFiles({ config, projects: text }, widgetTypes)).toEqual([]);
  });

  test('a broken file is reported, not passed', () => {
    expect(
      checkFiles({ config: 'grid: { columns: [1], rows: 1 }\nwidgets: [{ id: x }]' }, widgetTypes),
    ).not.toEqual([]);
  });

  test('a new file is created', async () => {
    const path = join(root, 'write-new', 'config.yaml');
    const ask = () => {
      throw new Error('asked about a file that is not there');
    };
    expect(await writeFileSafely(path, 'a: 1\n', ask)).toEqual({ path, action: 'created' });
    expect(await readFile(path, 'utf8')).toBe('a: 1\n');
  });

  test('an existing file is kept when the answer is no', async () => {
    const path = join(root, 'write-keep', 'config.yaml');
    await touch(path, 'mine: true\n');
    expect(await writeFileSafely(path, 'a: 1\n', () => false)).toEqual({ path, action: 'kept' });
    expect(await readFile(path, 'utf8')).toBe('mine: true\n');
    expect(await readdir(join(root, 'write-keep'))).toEqual(['config.yaml']);
  });

  test('replacing keeps a timestamped backup first', async () => {
    const path = join(root, 'write-force', 'config.yaml');
    await touch(path, 'mine: true\n');
    const date = new Date('2026-12-15T14:30:05.123Z');
    const outcome = await writeFileSafely(path, 'a: 1\n', () => true, { date });
    expect(outcome).toEqual({
      path,
      action: 'replaced',
      backup: `${path}.bak-20261215-143005`,
    });
    expect(await readFile(outcome.backup!, 'utf8')).toBe('mine: true\n');
    expect(await readFile(path, 'utf8')).toBe('a: 1\n');
    expect(backupName('/x/config.yaml', date)).toBe('/x/config.yaml.bak-20261215-143005');
  });

  test('two backups in the same second never overwrite each other', async () => {
    const path = join(root, 'write-twice', 'config.yaml');
    await touch(path, 'first\n');
    const date = new Date('2026-12-15T14:30:05Z');
    await writeFileSafely(path, 'second\n', () => true, { date });
    await writeFileSafely(path, 'third\n', () => true, { date });
    const backups = (await readdir(join(root, 'write-twice'))).filter((f) => f.includes('.bak-'));
    expect(backups.toSorted()).toEqual([
      'config.yaml.bak-20261215-143005',
      'config.yaml.bak-20261215-143005-2',
    ]);
    expect(await readFile(`${path}.bak-20261215-143005`, 'utf8')).toBe('first\n');
    expect(await readFile(`${path}.bak-20261215-143005-2`, 'utf8')).toBe('second\n');
    expect(await backUp(path, date)).toBe(`${path}.bak-20261215-143005-3`);
  });

  test('a failed write leaves the old file where it was', async () => {
    const dir = join(root, 'write-fail');
    await touch(join(dir, 'config.json'), '{}');
    await mkdir(join(dir, 'config.yaml', 'blocker'), { recursive: true }); // rename onto a folder fails
    const error = await commitFile({
      path: join(dir, 'config.yaml'),
      text: 'a: 1\n',
      existing: join(dir, 'config.json'),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(await readFile(join(dir, 'config.json'), 'utf8')).toBe('{}');
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('both files are asked about before either is written', async () => {
    const dir = join(root, 'write-both');
    await touch(join(dir, 'config.yaml'), 'old config\n');
    await touch(join(dir, 'projects.yaml'), 'old projects\n');
    const where = targets(
      { kind: 'file', path: join(dir, 'config.yaml'), explicit: false },
      { kind: 'file', path: join(dir, 'projects.yaml'), explicit: false },
    );
    const plan = { config: 'new config\n', projects: 'new projects\n' } as Plan;
    const seen: string[] = [];
    const stopped = await writeFiles(plan, where, async (path) => {
      seen.push(await readFile(join(dir, 'config.yaml'), 'utf8'));
      if (path.endsWith('projects.yaml')) throw new Error('stopped');
      return true;
    }).catch((e: Error) => e.message);
    expect(stopped).toBe('stopped');
    expect(seen).toEqual(['old config\n', 'old config\n']);
    expect(await readFile(join(dir, 'config.yaml'), 'utf8')).toBe('old config\n');
  });

  test('--config and --projects cannot name the same file', () => {
    const same = { kind: 'file', path: '/tmp/shared.yaml', explicit: true } as const;
    expect(() => targets(same, same)).toThrow('name the same file');
  });

  test('a path given with --config is written as given, and must be YAML', () => {
    const none = { kind: 'none', suggested: '/c/projects.yaml', dir: '/c' } as const;
    expect(() => targets({ kind: 'file', path: '/tmp/x/new.json', explicit: true }, none)).toThrow(
      'give --config a .yaml file',
    );
    expect(targets({ kind: 'file', path: '/tmp/x/mine.yml', explicit: true }, none).config).toEqual(
      { path: '/tmp/x/mine.yml', existing: '/tmp/x/mine.yml' },
    );
    expect(targets({ kind: 'file', path: '/c/config.json', explicit: false }, none).config).toEqual(
      { path: '/c/config.yaml', existing: '/c/config.json' },
    );
  });

  test('a config.json being replaced by config.yaml is moved to its backup', async () => {
    const dir = join(root, 'write-json');
    await touch(join(dir, 'config.json'), '{}');
    const date = new Date('2026-12-15T14:30:05Z');
    const asked: string[] = [];
    const outcome = await writeFileSafely(
      join(dir, 'config.yaml'),
      'a: 1\n',
      (p) => {
        asked.push(p);
        return true;
      },
      { date, existing: join(dir, 'config.json') },
    );
    expect(asked).toEqual([join(dir, 'config.json')]);
    expect(outcome.backup).toBe(join(dir, 'config.json.bak-20261215-143005'));
    expect((await readdir(dir)).toSorted()).toEqual([
      'config.json.bak-20261215-143005',
      'config.yaml',
    ]);
  });
});
