import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pr } from '../src/widgets/_github/api.js';
import { prTabArgv, prTabName, reviewPrompt } from '../src/widgets/_github/checkout.js';
import { DEFAULT_PROMPT } from '../src/widgets/_github/options.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-pr-checkout-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const ID = ['-c', 'user.email=t@example.com', '-c', 'user.name=t'];
function git(dir: string, ...args: string[]): string {
  const result = spawnSync('git', [...ID, ...args], { cwd: dir, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}
function commit(dir: string, file: string, text: string, message: string) {
  writeFileSync(join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

let origin: string;
let fixLogin: string;
let forkHead: string;
let otherForkHead: string;
let count = 0;

beforeAll(() => {
  // The upstream: main, a same-repo PR branch fix-login, and a fork's PR 43 at refs/pull/43/head.
  const seed = join(temp, 'seed');
  git(temp, 'init', '-q', '-b', 'main', seed);
  commit(seed, 'app.txt', 'v1\n', 'first');
  git(seed, 'switch', '-q', '-c', 'fix-login');
  fixLogin = commit(seed, 'login.txt', 'fixed\n', 'fix login');
  git(seed, 'switch', '-q', 'main');
  git(seed, 'switch', '-q', '-c', 'fork-work');
  forkHead = commit(seed, 'fork.txt', 'from a fork\n', 'fork change');
  git(seed, 'switch', '-q', 'main');
  git(seed, 'switch', '-q', '-c', 'other-fork');
  otherForkHead = commit(seed, 'other.txt', 'another fork\n', 'other fork change');
  git(seed, 'switch', '-q', 'main');
  origin = join(temp, 'origin.git');
  git(temp, 'clone', '-q', '--bare', seed, origin);
  git(seed, 'push', '-q', origin, `${forkHead}:refs/pull/43/head`);
  git(seed, 'push', '-q', origin, `${otherForkHead}:refs/pull/44/head`);
});

/** A fresh clone of origin, on main. */
function clone(): string {
  const dir = join(temp, `work-${++count}`);
  git(temp, 'clone', '-q', origin, dir);
  return dir;
}

/** A fake agent that writes each argument it got on its own line. */
function recorder(): { command: string; seen: () => string[] | undefined } {
  const out = join(temp, `agent-${++count}.txt`);
  const script = join(temp, `agent-${count}.sh`);
  writeFileSync(script, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${out}'\n`);
  chmodSync(script, 0o755);
  return {
    command: `${script} --review`,
    seen: () => (existsSync(out) ? readFileSync(out, 'utf8').split('\n').slice(0, -1) : undefined),
  };
}

const pr = (overrides: Partial<Pr> = {}): Pr => ({
  number: 42,
  title: 'Fix login',
  url: 'https://github.com/acme/api/pull/42',
  repo: 'acme/api',
  owner: 'acme',
  name: 'api',
  branch: 'fix-login',
  fork: false,
  author: 'me',
  draft: false,
  updatedAt: '2026-12-14T00:00:00Z',
  ...overrides,
});

/** Runs the tab's argv in `dir`, with a shell that exits at once in place of the user's. */
function run(dir: string, argv: string[], path = process.env.PATH) {
  const [bin, ...args] = argv;
  return spawnSync(bin!, args, {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: path, HOME: temp, SHELL: '/usr/bin/true', GIT_CONFIG_NOSYSTEM: '1' },
  });
}

const branchOf = (dir: string) => git(dir, 'branch', '--show-current');
const headOf = (dir: string) => git(dir, 'rev-parse', 'HEAD');
const claude = (command: string, prompt = DEFAULT_PROMPT) => ({ command, prompt });

describe('the PR checkout in a new tab', () => {
  test('a same-repo PR: the branch is created from origin and checked out', () => {
    const dir = clone();
    const result = run(dir, prTabArgv(pr(), 'tab', claude('false')));
    expect(result.status).toBe(0);
    expect(branchOf(dir)).toBe('fix-login');
    expect(headOf(dir)).toBe(fixLogin);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'fix-login@{upstream}')).toBe('origin/fix-login');
  });

  test('a local branch behind origin is fast-forwarded', () => {
    const dir = clone();
    git(dir, 'branch', 'fix-login', 'main');
    run(dir, prTabArgv(pr(), 'tab', claude('false')));
    expect(branchOf(dir)).toBe('fix-login');
    expect(headOf(dir)).toBe(fixLogin);
  });

  test('a fork PR is fetched from pull/<n>/head into pr-<n>', () => {
    const dir = clone();
    run(dir, prTabArgv(pr({ number: 43, branch: 'main', fork: true }), 'tab', claude('false')));
    expect(branchOf(dir)).toBe('pr-43');
    expect(headOf(dir)).toBe(forkHead);
    // Again, while on pr-43: still there, nothing lost.
    run(dir, prTabArgv(pr({ number: 43, branch: 'main', fork: true }), 'tab', claude('false')));
    expect(headOf(dir)).toBe(forkHead);
  });

  test('uncommitted changes in the way: git refuses, nothing is lost, Claude does not start', () => {
    const dir = clone();
    writeFileSync(join(dir, 'login.txt'), 'my work\n');
    git(dir, 'add', 'login.txt');
    const agent = recorder();
    const result = run(dir, prTabArgv(pr(), 'claude', claude(agent.command)));
    expect(branchOf(dir)).toBe('main');
    expect(readFileSync(join(dir, 'login.txt'), 'utf8')).toBe('my work\n');
    expect(result.stdout).toContain('checkout stopped');
    expect(agent.seen()).toBeUndefined();
  });

  test('a branch name git rejects is not used, and Claude does not start', () => {
    const dir = clone();
    const agent = recorder();
    for (const branch of ['-c', 'a..b', 'x;touch pwned']) {
      const result = run(dir, prTabArgv(pr({ branch }), 'claude', claude(agent.command)));
      expect(result.stdout).toContain('not a branch name git accepts');
    }
    expect(branchOf(dir)).toBe('main');
    expect(agent.seen()).toBeUndefined();
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
  });

  test('Claude gets the prompt as one argument, quotes and $(…) in the title untouched', () => {
    const dir = clone();
    const agent = recorder();
    const title = `Fix "login" $(touch pwned) \`touch pwned2\` it's; rm -rf ~`;
    const result = run(dir, prTabArgv(pr({ title }), 'claude', claude(agent.command)));
    expect(result.status).toBe(0);
    expect(branchOf(dir)).toBe('fix-login');
    expect(agent.seen()).toEqual(['--review', reviewPrompt(DEFAULT_PROMPT, pr({ title }))]);
    expect(agent.seen()![1]).toContain(title);
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
    expect(existsSync(join(dir, 'pwned2'))).toBe(false);
  });

  test('plain tab mode never starts the agent', () => {
    const dir = clone();
    const agent = recorder();
    run(dir, prTabArgv(pr(), 'tab', claude(agent.command)));
    expect(agent.seen()).toBeUndefined();
  });

  test("another fork PR fetched meanwhile in the same folder does not change this one's commit", () => {
    // A git that, right after fetching PR 43, fetches PR 44 too, as a second
    // tab opened at the same moment would: that replaces FETCH_HEAD.
    const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).stdout.trim();
    const bin = join(temp, `bin-${++count}`);
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\n'${realGit}' "$@"; code=$?\ncase "$*" in *refs/pull/43/head*) '${realGit}' fetch -q origin refs/pull/44/head ;; esac\nexit $code\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const dir = clone();
    const fork = pr({ number: 43, branch: 'main', fork: true });
    run(dir, prTabArgv(fork, 'tab', claude('false')), `${bin}:${process.env.PATH}`);
    expect(branchOf(dir)).toBe('pr-43');
    expect(headOf(dir)).toBe(forkHead);
  });

  test('a diverged local branch: stops after switching, says so, keeps the local commit', () => {
    const dir = clone();
    git(dir, 'switch', '-q', '-c', 'fix-login', 'main');
    const local = commit(dir, 'mine.txt', 'local work\n', 'local work');
    git(dir, 'switch', '-q', 'main');
    const agent = recorder();
    const result = run(dir, prTabArgv(pr(), 'claude', claude(agent.command)));
    expect(branchOf(dir)).toBe('fix-login');
    expect(headOf(dir)).toBe(local);
    expect(result.stdout).toContain('nothing was discarded, but the branch may have changed');
    expect(result.stdout).not.toContain('as it was');
    expect(agent.seen()).toBeUndefined();
  });

  test('tab names carry the repository: PR numbers repeat across repositories', () => {
    expect(prTabName(pr())).toBe('acme/api#42');
    expect(prTabName(pr({ repo: 'acme/web' }))).toBe('acme/web#42');
  });
});
