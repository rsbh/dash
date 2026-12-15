import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Runner } from './run.js';

export type BranchPlan = {
  /** The project's repository. */
  path: string;
  projectId: string;
  branch: string;
  defaultBranch: string;
  /** Where the branch is on origin when not at refs/heads/<branch> (a fork PR). */
  remoteRef?: string;
  /**
   * The branch must come from origin (a PR's head): if it cannot be fetched,
   * stop rather than start a new branch from the default one.
   */
  requireRemote?: boolean;
  mode: 'switch' | 'worktree';
  /** Worktrees go under here; default `<path>/../.worktrees/<project id>`. */
  worktreeDir?: string;
};

export type Prepared = {
  /** The folder to work in: the repository, or the branch's worktree. */
  cwd: string;
  /** What git did, for the status line. */
  done: string;
};

/** Why the branch could not be prepared; nothing was switched. */
export class GitPrepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitPrepError';
  }
}

/** Never ask for a password or a host key: fail instead. */
export function quietGitEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
  };
}

const GIT_TIMEOUT_MS = 60_000;

/**
 * A branch as one folder name, different for every branch: `/` is `%2F` and
 * `%` is `%25`, so feat/example and feat-example never share a folder.
 */
export function branchFolder(branch: string): string {
  return branch.replaceAll('%', '%25').replaceAll('/', '%2F');
}

/** The default worktree folder for a branch: `<repo>/../.worktrees/<project>/<branch folder>`. */
export function worktreePath(plan: BranchPlan): string {
  const base = plan.worktreeDir
    ? resolve(plan.path, plan.worktreeDir)
    : join(dirname(resolve(plan.path)), '.worktrees', plan.projectId);
  return join(base, branchFolder(plan.branch));
}

/**
 * Gets the project's repository onto the story's branch, with git only (no
 * shell, and nothing the AI wrote is run):
 *
 * - `switch`: stops if the tree has uncommitted changes (unless it is on the
 *   branch already); fetches; then switches to the local branch, tracks the
 *   remote one, or creates it from origin/<defaultBranch>.
 * - `worktree`: reuses the branch's worktree, or adds one.
 */
export async function prepareBranch(
  plan: BranchPlan,
  run: Runner,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Prepared> {
  const extra = quietGitEnv(env);
  const git = (args: readonly string[]) =>
    run(['git', '-C', plan.path, ...args], { env: extra, timeoutMs: GIT_TIMEOUT_MS });
  const exists = (ref: string) =>
    git(['show-ref', '--verify', '--quiet', ref]).then(
      () => true,
      () => false,
    );
  const { branch, defaultBranch } = plan;
  const remote = `refs/remotes/origin/${branch}`;

  try {
    await git(['check-ref-format', '--branch', branch]);
  } catch {
    throw new GitPrepError(`${branch} is not a valid branch name`);
  }

  if (plan.mode === 'worktree') {
    const listed = await git(['worktree', 'list', '--porcelain']);
    const found = listed
      .split('\n\n')
      .map((block) => ({
        path: /^worktree (.+)$/m.exec(block)?.[1],
        branch: /^branch (.+)$/m.exec(block)?.[1],
      }))
      .find((w) => w.branch === `refs/heads/${branch}`);
    if (found?.path) return { cwd: found.path, done: `using the worktree for ${branch}` };
  } else {
    const current = (await git(['branch', '--show-current'])).trim();
    if (current === branch) return { cwd: plan.path, done: `already on ${branch}` };
    const dirty = (await git(['status', '--porcelain'])).trim();
    if (dirty) {
      throw new GitPrepError(
        `${plan.projectId} has uncommitted changes, so dash did not switch to ${branch}: commit or stash them, or set startWork.branchMode: worktree`,
      );
    }
  }

  // The default branch must come: without it there is nothing to start from.
  try {
    await git([
      'fetch',
      'origin',
      `+refs/heads/${defaultBranch}:refs/remotes/origin/${defaultBranch}`,
    ]);
  } catch (error) {
    throw new GitPrepError(`git fetch failed in ${plan.projectId}: ${(error as Error).message}`);
  }
  // A story's branch may not be on origin yet; a PR's must be.
  const fetched = await git([
    'fetch',
    'origin',
    `+${plan.remoteRef ?? `refs/heads/${branch}`}:${remote}`,
  ]).then(
    () => undefined,
    (error: Error) => error,
  );
  if (fetched && plan.requireRemote) {
    throw new GitPrepError(
      `could not fetch ${branch} from origin (${plan.remoteRef ?? `refs/heads/${branch}`}), so dash did not start it from ${defaultBranch}: ${fetched.message}`,
    );
  }

  const local = await exists(`refs/heads/${branch}`);
  const onRemote = await exists(remote);
  const base = `origin/${defaultBranch}`;
  const sha = async (ref: string) => (await git(['rev-parse', '--verify', ref])).trim();
  const ancestor = (a: string, b: string) =>
    git(['merge-base', '--is-ancestor', a, b]).then(
      () => true,
      () => false,
    );

  // The local branch and origin's: up to date, behind (fast-forward it before
  // switching, as the PR checkout does), ahead (keep it), or diverged (stop).
  let forwarded = false;
  if (local && onRemote) {
    const mine = await sha(`refs/heads/${branch}`);
    const theirs = await sha(remote);
    if (mine !== theirs) {
      if (await ancestor(mine, theirs)) {
        try {
          // Only if the branch is still where it was: never moves it past anything.
          await git(['update-ref', `refs/heads/${branch}`, theirs, mine]);
          forwarded = true;
        } catch (error) {
          throw new GitPrepError(
            `git could not fast-forward ${branch}: ${(error as Error).message}`,
          );
        }
      } else if (!(await ancestor(theirs, mine))) {
        throw new GitPrepError(
          `${branch} has diverged from origin/${branch}: dash switched nothing. Merge or rebase it yourself, then start again`,
        );
      }
    }
  }
  const updated = forwarded ? ', fast-forwarded to origin' : '';

  try {
    if (plan.mode === 'worktree') {
      const dir = worktreePath(plan);
      if (local) await git(['worktree', 'add', dir, branch]);
      else if (onRemote)
        await git(['worktree', 'add', '--track', '-b', branch, dir, `origin/${branch}`]);
      else await git(['worktree', 'add', '--no-track', '-b', branch, dir, base]);
      // As git lists it (no symlinks), so a reuse names the same folder.
      return { cwd: realpathSync(dir), done: `added a worktree for ${branch}${updated}` };
    }
    if (local) {
      await git(['switch', branch]);
      return { cwd: plan.path, done: `switched to ${branch}${updated}` };
    }
    if (onRemote) {
      await git(['switch', '--track', `origin/${branch}`]);
      return { cwd: plan.path, done: `switched to ${branch}, tracking origin` };
    }
    await git(['switch', '--no-track', '-c', branch, base]);
    return { cwd: plan.path, done: `created ${branch} from ${base}` };
  } catch (error) {
    throw new GitPrepError(`git could not prepare ${branch}: ${(error as Error).message}`);
  }
}
