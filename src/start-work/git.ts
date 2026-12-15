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

/** The default worktree folder for a branch: `<repo>/../.worktrees/<project>/<branch>`. */
export function worktreePath(plan: BranchPlan): string {
  const base = plan.worktreeDir
    ? resolve(plan.path, plan.worktreeDir)
    : join(dirname(resolve(plan.path)), '.worktrees', plan.projectId);
  return join(base, plan.branch.replaceAll('/', '-'));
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
  // The story's branch may not be on origin yet.
  await git(['fetch', 'origin', `+${plan.remoteRef ?? `refs/heads/${branch}`}:${remote}`]).catch(
    () => undefined,
  );

  const local = await exists(`refs/heads/${branch}`);
  const onRemote = !local && (await exists(remote));
  const base = `origin/${defaultBranch}`;

  try {
    if (plan.mode === 'worktree') {
      const dir = worktreePath(plan);
      if (local) await git(['worktree', 'add', dir, branch]);
      else if (onRemote)
        await git(['worktree', 'add', '--track', '-b', branch, dir, `origin/${branch}`]);
      else await git(['worktree', 'add', '--no-track', '-b', branch, dir, base]);
      // As git lists it (no symlinks), so a reuse names the same folder.
      return { cwd: realpathSync(dir), done: `added a worktree for ${branch}` };
    }
    if (local) {
      await git(['switch', branch]);
      return { cwd: plan.path, done: `switched to ${branch}` };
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
