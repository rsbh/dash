import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../src/config/load.js';
import type { Project } from '../src/projects/load.js';
import { DEFAULT_PROMPT, defaultStartWork, resolveStartWork } from '../src/start-work/config.js';
import { startWork, type FlowDeps } from '../src/start-work/flow.js';
import { prepareBranch, worktreePath, type BranchPlan } from '../src/start-work/git.js';
import { ARGV_PROMPT_LIMIT, launchPlan } from '../src/start-work/launch.js';
import {
  aiPick,
  branchFromStory,
  chooseBranch,
  parsePickOutput,
  pickPrompt,
  repoMatch,
} from '../src/start-work/pick.js';
import { renderPrompt } from '../src/start-work/prompt.js';
import { runProgram, type Runner } from '../src/start-work/run.js';
import { storyFromCard, storyFromPr, type Story } from '../src/start-work/story.js';
import type { Pr } from '../src/widgets/_github/api.js';
import { widgetTypes } from '../src/widgets/registry.js';
import { recordingAdapter } from './fixtures/widgets.js';

const temps: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), `dash-${prefix}-`));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id.toUpperCase(),
  repo: `acme/${id}`,
  path: `/code/${id}`,
  tags: [],
  defaultBranch: 'main',
  workspace: 'default',
  ...extra,
});
const story: Story = {
  source: 'linear',
  identifier: 'ENG-123',
  title: 'Fix login redirect',
  description: 'After SSO the user lands on /home instead of where they were.',
  url: 'https://linear.app/acme/issue/eng-123',
  team: 'ENG',
};

const configYaml = (extra: string) => `grid: { columns: 1, rows: 1 }\n${extra}`;
const parse = (yaml: string) => parseConfig(yaml, 'config.yaml', widgetTypes);

describe('agents and startWork in the config', () => {
  test('nothing configured: claude and codex, claude picks, confirm, switch, the default prompt', () => {
    const result = parse(configYaml(''));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { startWork: settings } = result.config;
    expect(Object.keys(settings.agents).toSorted()).toEqual(['claude', 'codex']);
    expect(settings).toMatchObject({
      defaultAgent: 'claude',
      picker: 'claude',
      confirm: true,
      branchMode: 'switch',
      prompt: DEFAULT_PROMPT,
    });
  });

  test('your agents join the built-in ones; a command may be one string; claude keeps its picker', () => {
    const result = parse(
      configYaml(`agents:
  default: aider
  aider: { command: 'aider --yes', promptVia: send }
  claude: { command: [claude, --model, opus] }
startWork: { picker: none, branchMode: worktree, confirm: false }
`),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { startWork: settings } = result.config;
    expect(settings.agents.aider).toEqual({ command: ['aider', '--yes'], promptVia: 'send' });
    expect(settings.agents.claude!.command).toEqual(['claude', '--model', 'opus']);
    expect(settings.agents.claude!.pick?.[0]).toBe('claude');
    expect(settings).toMatchObject({
      defaultAgent: 'aider',
      picker: 'none',
      branchMode: 'worktree',
      confirm: false,
    });
  });

  const problems: [string, string, string][] = [
    ['an unknown default', 'agents: { default: gpt }', 'unknown agent gpt'],
    ['an unknown picker', 'startWork: { picker: gpt }', 'unknown agent gpt'],
    [
      'a picker without a pick command',
      'agents: { aider: { command: [aider] } }\nstartWork: { picker: aider }',
      'agent aider has no pick command',
    ],
    [
      'an unknown placeholder',
      "startWork: { prompt: 'Do {{ticket}}' }",
      'unknown placeholder {{ticket}}',
    ],
    ['a bad branch mode', 'startWork: { branchMode: rebase }', 'use switch or worktree'],
    [
      'an agent without a command',
      'agents: { aider: { promptVia: send } }',
      'give the program and its arguments',
    ],
  ];
  for (const [what, yaml, message] of problems) {
    test(`${what} is a config error`, () => {
      const result = parse(configYaml(yaml));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.issues.map((i) => i.message).join('\n')).toContain(message);
    });
  }

  test('a default agent without a pick command: you pick', () => {
    const settings = resolveStartWork(
      { default: 'aider', aider: { command: ['aider'], promptVia: 'argv' } },
      undefined,
    );
    expect(settings.picker).toBe('none');
  });
});

describe('stories', () => {
  test('a Linear card: its identifier, title, description, team and suggested branch', () => {
    expect(
      storyFromCard({
        identifier: 'ENG-123',
        title: 'Fix login redirect',
        description: 'Steps…',
        url: 'https://linear.app/acme/issue/eng-123',
        branch: 'sam/eng-123-fix-login-redirect',
        state: 'Todo',
        team: 'ENG',
        priority: 1,
        updatedAt: '2026-12-14T00:00:00Z',
      }),
    ).toEqual({
      source: 'linear',
      identifier: 'ENG-123',
      title: 'Fix login redirect',
      description: 'Steps…',
      url: 'https://linear.app/acme/issue/eng-123',
      team: 'ENG',
      branchName: 'sam/eng-123-fix-login-redirect',
    });
  });

  const pr: Pr = {
    number: 42,
    title: 'Add rate limits',
    body: 'Limits the public API.',
    url: 'https://github.com/acme/api/pull/42',
    repo: 'acme/api',
    owner: 'acme',
    name: 'api',
    branch: 'rate-limits',
    author: 'sam',
    draft: false,
    updatedAt: '2026-12-14T00:00:00Z',
  };

  test('a PR: repo#number, its repo, and its head branch', () => {
    expect(storyFromPr(pr)).toEqual({
      source: 'github',
      identifier: 'acme/api#42',
      title: 'Add rate limits',
      description: 'Limits the public API.',
      url: 'https://github.com/acme/api/pull/42',
      repo: 'acme/api',
      branchName: 'rate-limits',
    });
  });

  test("a fork's PR: branch pr-<n>, fetched from refs/pull/<n>/head", () => {
    expect(storyFromPr({ ...pr, fork: true })).toMatchObject({
      branchName: 'pr-42',
      remoteRef: 'refs/pull/42/head',
    });
  });
});

describe('the prompt', () => {
  test('every placeholder is filled', () => {
    const template =
      '{{identifier}}|{{title}}|{{description}}|{{url}}|{{branch}}|{{project}}|{{source}}';
    expect(renderPrompt(template, story, { branch: 'eng-123-fix', project: 'api' })).toBe(
      'ENG-123|Fix login redirect|After SSO the user lands on /home instead of where they were.|https://linear.app/acme/issue/eng-123|eng-123-fix|api|linear',
    );
  });

  test('the default prompt has the identifier, title, URL, branch and description', () => {
    const text = renderPrompt(DEFAULT_PROMPT, story, { branch: 'eng-123-fix', project: 'api' });
    for (const part of ['ENG-123', 'Fix login redirect', story.url, 'eng-123-fix', 'After SSO']) {
      expect(text).toContain(part);
    }
  });

  test('no description: no empty lines left behind; a long one is cut', () => {
    const short = renderPrompt(
      DEFAULT_PROMPT,
      { ...story, description: undefined },
      {
        branch: 'b',
        project: 'api',
      },
    );
    expect(short.endsWith('on branch b.')).toBe(true);
    const long = renderPrompt(
      '{{description}}',
      { ...story, description: 'x'.repeat(10_000) },
      {
        branch: 'b',
        project: 'api',
      },
    );
    expect(long.length).toBeLessThan(4200);
    expect(long).toContain('(cut)');
  });
});

describe('running a program', () => {
  test('a timeout ends on time, even when the program left children holding its output', async () => {
    const started = Date.now();
    // The background sleep keeps stdout open after sh itself is stopped.
    const error = await runProgram(['sh', '-c', 'sleep 5 & sleep 5'], { timeoutMs: 300 }).catch(
      (e: Error) => e,
    );
    expect((error as Error).message).toContain('gave no answer in 0.3 s');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('a program that ends well: its output', async () => {
    expect(await runProgram(['sh', '-c', 'cat; echo done'], { input: 'in\n' })).toBe('in\ndone\n');
  });

  test('a failing program: its error output in the message', async () => {
    const error = await runProgram(['sh', '-c', 'echo broken >&2; exit 3']).catch((e: Error) => e);
    expect((error as Error).message).toBe('sh failed: broken');
  });
});

describe('picking the project', () => {
  const projects = [project('api'), project('web'), project('api-v2', { repo: 'acme/API' })];

  test('a repo match picks without asking: one project only', () => {
    expect(repoMatch({ ...story, repo: 'acme/web' }, projects)).toMatchObject({
      project: { id: 'web' },
      reason: 'repo match',
    });
    // Two projects for acme/api (case ignored): the AI decides.
    expect(repoMatch({ ...story, repo: 'acme/api' }, projects)).toBeUndefined();
    expect(repoMatch({ ...story, repo: 'acme/other' }, projects)).toBeUndefined();
    expect(repoMatch(story, projects)).toBeUndefined();
  });

  test('the picker is told the story and the projects, and how to answer', () => {
    const prompt = pickPrompt(story, [project('api', { linear: { teams: ['ENG'], labels: [] } })]);
    expect(prompt).toContain('"identifier":"ENG-123"');
    expect(prompt).toContain('"id":"api"');
    expect(prompt).toContain('"teams":["ENG"]');
    expect(prompt).toContain('{"project": "<id from the list>"');
    expect(prompt).not.toContain('/code/api');
  });

  test("claude's envelope, codex's text and plain JSON all parse", () => {
    const answer = { project: 'api', branch: 'eng-123-fix', reason: 'ENG team' };
    expect(
      parsePickOutput(JSON.stringify({ type: 'result', result: JSON.stringify(answer) })),
    ).toEqual(answer);
    expect(
      parsePickOutput(
        JSON.stringify({ result: `Here you go:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` }),
      ),
    ).toEqual(answer);
    expect(parsePickOutput(`thinking…\n${JSON.stringify(answer)}\ntokens used: 120`)).toEqual(
      answer,
    );
    expect(parsePickOutput(JSON.stringify(answer))).toEqual(answer);
    expect(() => parsePickOutput('I think api')).toThrow('did not answer with a project');
  });

  /** A fake picker: a script that reads stdin (checked) and prints `output`. */
  function fakePicker(output: string, extra = '') {
    const dir = temp('picker');
    const script = join(dir, 'claude');
    const seen = join(dir, 'stdin');
    writeFileSync(
      script,
      `#!/bin/sh\ncat > '${seen}'\n${extra}\ncat <<'DASH_EOF'\n${output}\nDASH_EOF\n`,
    );
    chmodSync(script, 0o755);
    return { argv: [script], seen };
  }

  test('a good answer: the project, its branch and reason; the prompt went on stdin', async () => {
    const { argv, seen } = fakePicker(
      JSON.stringify({
        result: '{"project":"web","branch":"eng-123-fix-login","reason":"frontend"}',
      }),
    );
    const pick = await aiPick(story, projects, argv, runProgram);
    expect(pick).toEqual({
      project: projects[1]!,
      branch: 'eng-123-fix-login',
      reason: 'frontend',
    });
    expect(await Bun.file(seen).text()).toContain('ENG-123');
  });

  test('codex prints text around the JSON', async () => {
    const { argv } = fakePicker('[codex] working\n{"project": "api", "reason": "backend"}\n');
    expect(await aiPick(story, projects, argv, runProgram)).toMatchObject({
      project: { id: 'api' },
      reason: 'backend',
    });
  });

  test('the story has a branch: the proposed one is ignored', async () => {
    const { argv } = fakePicker('{"project":"api","branch":"not valid..name","reason":"x"}');
    const pick = await aiPick({ ...story, branchName: 'sam/eng-123' }, projects, argv, runProgram);
    expect(pick.branch).toBeUndefined();
  });

  const failures: [string, () => { argv: string[] }, string, number?][] = [
    ['bad JSON', () => fakePicker('api, I think'), 'did not answer with a project'],
    [
      'an unknown project',
      () => fakePicker('{"project":"mobile"}'),
      'chose mobile, which is not a project',
    ],
    [
      'a bad branch',
      () => fakePicker('{"project":"api","branch":"two..dots"}'),
      'not a valid branch name',
    ],
    ['a timeout', () => fakePicker('{"project":"api"}', 'sleep 5'), 'gave no answer in 0.3 s', 300],
    ['a missing program', () => ({ argv: ['/nonexistent/claude'] }), 'not installed'],
  ];
  for (const [what, make, message, timeout] of failures) {
    test(`${what}: an error that says so`, async () => {
      const error = await aiPick(story, projects, make().argv, runProgram, timeout).catch(
        (e: Error) => e,
      );
      expect((error as Error).message).toContain(message);
    });
  }

  test("the branch: the story's own first, then the picker's, then one from the story", () => {
    expect(chooseBranch({ ...story, branchName: 'sam/eng-123' }, 'eng-123-other')).toBe(
      'sam/eng-123',
    );
    expect(chooseBranch(story, 'eng-123-other')).toBe('eng-123-other');
    expect(chooseBranch(story, undefined)).toBe('eng-123-fix-login-redirect');
    expect(branchFromStory({ ...story, identifier: 'PAY-12', title: 'Fix: refunds (EU)!' })).toBe(
      'pay-12-fix-refunds-eu',
    );
  });
});

/** git in `dir`, returning stdout. */
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();

/** A clone of a remote with main and an `eng-7-remote` branch on the remote only. */
function repos() {
  const root = temp('git');
  const remote = join(root, 'remote.git');
  const seed = join(root, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  writeFileSync(join(seed, 'README.md'), 'hello\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'first');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-q', 'origin', 'main');
  git(seed, 'switch', '-q', '-c', 'eng-7-remote');
  writeFileSync(join(seed, 'feature.txt'), 'feature\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'feature');
  git(seed, 'push', '-q', 'origin', 'eng-7-remote');
  const clone = join(root, 'api');
  execFileSync('git', ['clone', '-q', remote, clone]);
  // Something lands on main after the clone: a new branch starts from the latest.
  git(seed, 'switch', '-q', 'main');
  writeFileSync(join(seed, 'later.txt'), 'later\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'later');
  git(seed, 'push', '-q', 'origin', 'main');
  return { root, remote, seed, clone };
}

const plan = (path: string, branch: string, extra: Partial<BranchPlan> = {}): BranchPlan => ({
  path,
  projectId: 'api',
  branch,
  defaultBranch: 'main',
  mode: 'switch',
  ...extra,
});

describe('preparing the branch', () => {
  test('a new branch: created from the latest origin/main, not tracking it', async () => {
    const { clone, seed } = repos();
    const done = await prepareBranch(plan(clone, 'eng-123-fix'), runProgram);
    expect(done).toEqual({ cwd: clone, done: 'created eng-123-fix from origin/main' });
    expect(git(clone, 'branch', '--show-current')).toBe('eng-123-fix');
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'main'));
    expect(() => git(clone, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow();
  });

  test('a branch on the remote only: a local branch tracking it', async () => {
    const { clone } = repos();
    const done = await prepareBranch(plan(clone, 'eng-7-remote'), runProgram);
    expect(done.done).toBe('switched to eng-7-remote, tracking origin');
    expect(git(clone, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/eng-7-remote');
    expect(existsSync(join(clone, 'feature.txt'))).toBe(true);
  });

  test('a local branch: switched to', async () => {
    const { clone } = repos();
    git(clone, 'branch', 'eng-9-local');
    expect((await prepareBranch(plan(clone, 'eng-9-local'), runProgram)).done).toBe(
      'switched to eng-9-local',
    );
    expect(git(clone, 'branch', '--show-current')).toBe('eng-9-local');
  });

  test("a fork's PR: fetched from its pull ref", async () => {
    const { clone, remote, seed } = repos();
    const head = git(seed, 'rev-parse', 'eng-7-remote');
    git(remote, 'update-ref', 'refs/pull/7/head', head);
    await prepareBranch(plan(clone, 'pr-7', { remoteRef: 'refs/pull/7/head' }), runProgram);
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(head);
  });

  test("a PR's branch must come from the remote: a missing fork ref stops, and nothing is created", async () => {
    const { clone } = repos();
    const error = await prepareBranch(
      plan(clone, 'pr-12', { remoteRef: 'refs/pull/12/head', requireRemote: true }),
      runProgram,
    ).catch((e: Error) => e);
    expect((error as Error).message).toContain('could not fetch pr-12');
    expect(git(clone, 'branch', '--show-current')).toBe('main');
    expect(git(clone, 'branch', '--list', 'pr-12')).toBe('');
  });

  test('a same-repo PR whose branch is gone from the remote stops too', async () => {
    const { clone } = repos();
    const error = await prepareBranch(
      plan(clone, 'deleted-head', { requireRemote: true }),
      runProgram,
    ).catch((e: Error) => e);
    expect((error as Error).message).toContain('could not fetch deleted-head');
    expect(git(clone, 'branch', '--list', 'deleted-head')).toBe('');
  });

  test('a local branch behind the remote is fast-forwarded to it', async () => {
    const { clone, seed } = repos();
    // The local branch is where main was: one commit behind origin/eng-7-remote.
    git(clone, 'branch', 'eng-7-remote', 'main');
    const done = await prepareBranch(plan(clone, 'eng-7-remote'), runProgram);
    expect(done.done).toBe('switched to eng-7-remote, fast-forwarded to origin');
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'eng-7-remote'));
  });

  test('a local branch that has diverged from the remote stops, with nothing switched', async () => {
    const { clone } = repos();
    git(clone, 'switch', '-q', '-c', 'eng-7-remote');
    writeFileSync(join(clone, 'mine.txt'), 'mine\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '-q', '-m', 'mine');
    git(clone, 'switch', '-q', 'main');
    const local = git(clone, 'rev-parse', 'eng-7-remote');
    const error = await prepareBranch(plan(clone, 'eng-7-remote'), runProgram).catch(
      (e: Error) => e,
    );
    expect((error as Error).message).toContain(
      'eng-7-remote has diverged from origin/eng-7-remote',
    );
    expect(git(clone, 'branch', '--show-current')).toBe('main');
    expect(git(clone, 'rev-parse', 'eng-7-remote')).toBe(local);
  });

  test('worktree folders are unique per branch: feat/example and feat-example both open', async () => {
    const { clone } = repos();
    const slash = await prepareBranch(
      plan(clone, 'feat/example', { mode: 'worktree' }),
      runProgram,
    );
    const dash = await prepareBranch(plan(clone, 'feat-example', { mode: 'worktree' }), runProgram);
    expect(slash.cwd).not.toBe(dash.cwd);
    expect(git(slash.cwd, 'branch', '--show-current')).toBe('feat/example');
    expect(git(dash.cwd, 'branch', '--show-current')).toBe('feat-example');
  });

  test('uncommitted changes: nothing switched, and the message suggests worktree mode', async () => {
    const { clone } = repos();
    writeFileSync(join(clone, 'README.md'), 'changed\n');
    const error = await prepareBranch(plan(clone, 'eng-123-fix'), runProgram).catch(
      (e: Error) => e,
    );
    expect((error as Error).message).toContain('uncommitted changes');
    expect((error as Error).message).toContain('branchMode: worktree');
    expect(git(clone, 'branch', '--show-current')).toBe('main');
  });

  test('already on the branch: nothing to do, even with changes', async () => {
    const { clone } = repos();
    git(clone, 'switch', '-q', '-c', 'eng-123-fix');
    writeFileSync(join(clone, 'README.md'), 'changed\n');
    expect((await prepareBranch(plan(clone, 'eng-123-fix'), runProgram)).done).toBe(
      'already on eng-123-fix',
    );
  });

  test('a fetch that fails stops with the error', async () => {
    const { clone } = repos();
    git(clone, 'remote', 'set-url', 'origin', '/nonexistent/remote.git');
    const error = await prepareBranch(plan(clone, 'eng-123-fix'), runProgram).catch(
      (e: Error) => e,
    );
    expect((error as Error).message).toContain('git fetch failed in api');
    expect(git(clone, 'branch', '--show-current')).toBe('main');
  });

  test('an invalid name is refused before anything runs', async () => {
    const { clone } = repos();
    const error = await prepareBranch(plan(clone, 'two..dots'), runProgram).catch((e: Error) => e);
    expect((error as Error).message).toBe('two..dots is not a valid branch name');
  });

  test('worktree mode: a worktree is added beside the repo, then reused; the repo stays put', async () => {
    const { clone, root } = repos();
    writeFileSync(join(clone, 'README.md'), 'changed\n');
    const branchPlan = plan(clone, 'sam/eng-123-fix', { mode: 'worktree' });
    const first = await prepareBranch(branchPlan, runProgram);
    expect(first.cwd).toBe(realpathSync(join(root, '.worktrees', 'api', 'sam%2Feng-123-fix')));
    expect(first.cwd).toBe(realpathSync(worktreePath(branchPlan)));
    expect(git(first.cwd, 'branch', '--show-current')).toBe('sam/eng-123-fix');
    expect(git(clone, 'branch', '--show-current')).toBe('main');
    const again = await prepareBranch(branchPlan, runProgram);
    expect(again).toEqual({ cwd: first.cwd, done: 'using the worktree for sam/eng-123-fix' });
  });
});

describe('launching the agent', () => {
  const claude = { command: ['claude'], promptVia: 'argv' as const };

  test('the prompt is the last argument', () => {
    expect(launchPlan(claude, 'Work on ENG-123')).toEqual({ argv: ['claude', 'Work on ENG-123'] });
  });

  test('promptVia send, or a prompt too long for argv: typed in, on one line', () => {
    expect(launchPlan({ ...claude, promptVia: 'send' }, 'Line one\n\nLine two')).toEqual({
      argv: ['claude'],
      send: 'Line one Line two',
    });
    const long = launchPlan(claude, 'x'.repeat(ARGV_PROMPT_LIMIT + 1));
    expect(long.argv).toEqual(['claude']);
    expect(long.send).toHaveLength(ARGV_PROMPT_LIMIT + 1);
  });
});

describe('the flow', () => {
  type Git = { args: readonly string[] }[];

  /** A flow with a fake terminal, fake git (records calls) and a fake picker. */
  function flow(
    options: {
      tabs?: string[];
      pick?: string;
      projects?: Project[];
      git?: (args: readonly string[]) => string | Error;
      settings?: Partial<FlowDeps['config']>;
    } = {},
  ) {
    const { adapter, calls } = recordingAdapter({
      tabs: (options.tabs ?? []).map((name) => ({
        ref: { kind: 'tab' as const, adapter: 'rex' as const, id: name },
        name,
        group: 'main',
        active: false,
        panes: [],
      })),
    });
    const gitCalls: Git = [];
    const picks: string[] = [];
    const run: Runner = (argv, runOptions) => {
      if (argv[0] === 'git') {
        const args = argv.slice(3);
        gitCalls.push({ args });
        const answer = options.git?.(args) ?? (args[0] === 'branch' ? 'main\n' : '');
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      }
      picks.push(runOptions?.input ?? '');
      return Promise.resolve(options.pick ?? '{"project":"api","reason":"ENG team"}');
    };
    const reports: string[] = [];
    const chose: string[] = [];
    const proposals: unknown[] = [];
    const projects = options.projects ?? [project('api'), project('web', { agent: 'codex' })];
    const deps: FlowDeps = {
      adapter,
      projects: () => projects,
      config: { ...defaultStartWork(), ...options.settings },
      run,
      report: (text) => reports.push(text),
      choose: (why) => {
        chose.push(why);
        return Promise.resolve(projects[1]);
      },
      confirm: (proposal) => {
        proposals.push(proposal);
        return Promise.resolve({ project: proposal.project, branch: proposal.branch });
      },
    };
    return { deps, calls, gitCalls, picks, reports, chose, proposals };
  }

  test('its tab is open: focused, and no AI or git', async () => {
    const f = flow({ tabs: ['ENG-123'] });
    const outcome = await startWork(story, f.deps);
    expect(outcome).toMatchObject({ outcome: 'reused', tab: 'ENG-123' });
    expect(f.calls.map((c) => c.op)).toEqual(['findTab', 'focus']);
    expect(f.picks).toEqual([]);
    expect(f.gitCalls).toEqual([]);
  });

  test('the whole way: pick, confirm, git, then a tab named after the story running claude', async () => {
    const f = flow();
    const outcome = await startWork(story, f.deps);
    expect(outcome).toEqual({
      outcome: 'opened',
      tab: 'ENG-123',
      project: 'api',
      path: '/code/api',
      branch: 'eng-123-fix-login-redirect',
      agent: 'claude',
      text: 'ENG-123: claude is working in api on eng-123-fix-login-redirect',
    });
    expect(f.picks[0]).toContain('ENG-123');
    expect(f.proposals[0]).toMatchObject({
      project: { id: 'api' },
      agent: 'claude',
      reason: 'ENG team',
    });
    expect(f.gitCalls.map((c) => c.args[0])).toContain('switch');
    const open = f.calls.find((c) => c.op === 'openTab')!.args[0] as {
      name: string;
      cwd: string;
      argv: string[];
    };
    expect(open).toMatchObject({ name: 'ENG-123', cwd: '/code/api' });
    expect(open.argv[0]).toBe('claude');
    expect(open.argv[1]).toContain('Work on ENG-123: Fix login redirect');
    expect(f.reports.some((r) => r.includes('asking claude'))).toBe(true);
  });

  test("a PR in one project's repo: no AI call, and its head branch", async () => {
    const f = flow();
    await startWork(
      {
        ...story,
        source: 'github',
        identifier: 'acme/web#42',
        repo: 'acme/web',
        branchName: 'rate-limits',
      },
      f.deps,
    );
    expect(f.picks).toEqual([]);
    expect(f.proposals[0]).toMatchObject({
      project: { id: 'web' },
      branch: 'rate-limits',
      agent: 'codex',
      reason: 'repo match',
    });
  });

  test('the picker fails: you pick, told why', async () => {
    const f = flow({ pick: 'no idea' });
    const outcome = await startWork(story, f.deps);
    expect(f.chose[0]).toContain('claude could not pick');
    expect(outcome.project).toBe('web');
  });

  test('picker none: you pick, and the AI is not asked', async () => {
    const f = flow({ settings: { picker: 'none' } });
    await startWork(story, f.deps);
    expect(f.picks).toEqual([]);
    expect(f.chose).toEqual(['Pick the project']);
  });

  test('cancel in the dialog: no git, no tab', async () => {
    const f = flow();
    f.deps.confirm = () => Promise.resolve(undefined);
    expect(await startWork(story, f.deps)).toMatchObject({ outcome: 'cancelled' });
    expect(f.gitCalls).toEqual([]);
    expect(f.calls.some((c) => c.op === 'openTab')).toBe(false);
  });

  test('another project in the dialog: that one, with its agent, and the same branch', async () => {
    const f = flow();
    f.deps.confirm = (p) =>
      Promise.resolve({ project: project('web', { agent: 'codex' }), branch: p.branch });
    const outcome = await startWork(story, f.deps);
    expect(outcome).toMatchObject({
      project: 'web',
      agent: 'codex',
      branch: 'eng-123-fix-login-redirect',
    });
  });

  test('confirm off, or --yes: no dialog', async () => {
    const off = flow({ settings: { confirm: false } });
    await startWork(story, off.deps);
    expect(off.proposals).toEqual([]);
    const yes = flow();
    await startWork(story, yes.deps, { yes: true });
    expect(yes.proposals).toEqual([]);
  });

  test('overrides: project, branch and agent skip the picker', async () => {
    const f = flow();
    const outcome = await startWork(story, f.deps, {
      project: 'web',
      branch: 'mine',
      agent: 'claude',
      yes: true,
    });
    expect(f.picks).toEqual([]);
    expect(outcome).toMatchObject({ project: 'web', branch: 'mine', agent: 'claude' });
  });

  test('git fails: the error, and no tab', async () => {
    const f = flow({
      git: (args) => (args[0] === 'fetch' ? new Error('network is down') : undefined) as never,
    });
    const error = await startWork(story, f.deps).catch((e: Error) => e);
    expect((error as Error).message).toContain('network is down');
    expect(f.calls.some((c) => c.op === 'openTab')).toBe(false);
  });

  test("a PR's branch that cannot be fetched: an error, and no tab", async () => {
    const f = flow({
      git: (args) =>
        (args[0] === 'fetch' && String(args[2]).includes('pull/12')
          ? new Error("couldn't find remote ref refs/pull/12/head")
          : undefined) as never,
    });
    const pr: Story = {
      ...story,
      source: 'github',
      identifier: 'acme/api#12',
      repo: 'acme/api',
      branchName: 'pr-12',
      remoteRef: 'refs/pull/12/head',
    };
    const error = await startWork(pr, f.deps).catch((e: Error) => e);
    expect((error as Error).message).toContain('could not fetch pr-12');
    expect(f.calls.some((c) => c.op === 'openTab')).toBe(false);
  });

  test("a project's agent the config does not define stops with a message", async () => {
    const f = flow({ projects: [project('api', { agent: 'aider' })] });
    const error = await startWork(story, f.deps).catch((e: Error) => e);
    expect((error as Error).message).toContain('project api uses agent aider');
  });

  test('promptVia send: the agent starts, then the prompt is typed in', async () => {
    const f = flow({
      settings: { agents: { claude: { command: ['claude'], promptVia: 'send' } }, picker: 'none' },
      projects: [project('api')],
    });
    f.deps.choose = (_, list) => Promise.resolve(list[0]);
    await startWork(story, f.deps);
    const ops = f.calls.map((c) => c.op);
    expect(ops.slice(-2)).toEqual(['openTab', 'send']);
    expect(f.calls.at(-1)!.args[1]).toContain('Work on ENG-123');
  });

  test("the agent's tab opens in the project's workspace", async () => {
    const f = flow({ projects: [project('api', { workspace: 'shop' })] });
    f.deps.choose = (_, list) => Promise.resolve(list[0]);
    await startWork(story, f.deps);
    expect(f.calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'ENG-123',
      group: 'shop',
    });
  });

  test('no Rex or Herdr: stops before anything', async () => {
    const f = flow();
    f.deps.adapter = {
      ...f.deps.adapter,
      id: 'none',
      supports: { ...f.deps.adapter.supports, tab: false },
    };
    const error = await startWork(story, f.deps).catch((e: Error) => e);
    expect((error as Error).message).toContain('Needs Rex or Herdr');
    expect(f.picks).toEqual([]);
  });
});
