import { existsSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { findProgram, runFile } from '../terminal/exec.js';
import type { Project } from './load.js';

type Env = Readonly<Record<string, string | undefined>>;

/** Runs git with `args` in `dir` and resolves with its trimmed output. */
export type Git = (dir: string, args: readonly string[], signal?: AbortSignal) => Promise<string>;

const PROBE_TIMEOUT_MS = 2000;
const PROBE_LIMIT = 8;

/** git from PATH; every call fails with a clear message when there is none. */
export function systemGit(env: Env = process.env, timeoutMs = PROBE_TIMEOUT_MS): Git {
  const bin = findProgram('git', env);
  return async (dir, args, signal) => {
    if (!bin) throw new Error('git was not found on PATH');
    const out = await runFile(bin, ['-C', dir, ...args], { env, timeoutMs, signal });
    return out.trim();
  };
}

/** What dash knows about a project's folder: its branch, or what is wrong with it. */
export type ProjectStatus = { branch?: string; warnings: string[] };

/** Whether the folder exists and is a git work tree, and its current branch. */
export async function probeProject(
  path: string,
  git: Git,
  signal?: AbortSignal,
): Promise<ProjectStatus> {
  if (!existsSync(path)) return { warnings: ['folder not found'] };
  if (!statSync(path).isDirectory()) return { warnings: ['not a folder'] };
  try {
    if ((await git(path, ['rev-parse', '--is-inside-work-tree'], signal)) !== 'true') {
      return { warnings: ['not a git repo'] };
    }
  } catch (error) {
    const message = (error as Error).message;
    return {
      warnings: [
        /not found on PATH|timed out|did not finish/.test(message) ? message : 'not a git repo',
      ],
    };
  }
  try {
    const branch = await git(path, ['branch', '--show-current'], signal);
    return { branch: branch || 'detached', warnings: [] };
  } catch (error) {
    return { warnings: [`no branch: ${(error as Error).message}`] };
  }
}

/** Probes every project, at most 8 at a time; results are in the projects' order. */
export async function probeProjects(
  projects: readonly Project[],
  git: Git,
  signal?: AbortSignal,
): Promise<ProjectStatus[]> {
  const results: ProjectStatus[] = Array.from({ length: projects.length });
  let next = 0;
  const worker = async () => {
    while (next < projects.length) {
      const i = next++;
      results[i] = await probeProject(projects[i]!.path, git, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROBE_LIMIT, projects.length) }, worker));
  return results;
}

/** `owner/name` from a remote URL (https, ssh or scp form), or undefined. */
export function repoFromRemote(url: string): string | undefined {
  const path = url
    .trim()
    .replace(/^[a-z+]+:\/\/[^/]+\//i, '') // https://host/ or ssh://git@host/
    .replace(/^[^@/]+@[^:/]+:/, '') // git@host:
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  const parts = path.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
  return `${parts[0]}/${parts[1]}`;
}

/** `My App_2` → `my-app-2`, for a project id from a folder name. */
export function idFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** What `dash projects add` reads from a repository. */
export type RepoFacts = {
  /** The work tree's top folder. */
  root: string;
  folderName: string;
  /** `owner/name` from the `origin` remote, when it has one. */
  repo?: string;
  /** origin's default branch, when origin says (or its cached HEAD does). */
  defaultBranch?: string;
};

/** The branch `git ls-remote --symref origin HEAD` names, or undefined. */
export function branchFromLsRemote(output: string): string | undefined {
  return /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(output)?.[1];
}

/** Reads the repository at `dir`; throws when it is not a git work tree. */
export async function readRepo(dir: string, git: Git): Promise<RepoFacts> {
  let root: string;
  try {
    root = await git(dir, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new Error(`${dir} is not in a git repository`);
  }
  const origin = await git(root, ['remote', 'get-url', 'origin']).catch(() => '');
  // What origin advertises now; the cached origin/HEAD can be missing or stale.
  // Never the checked-out branch: that says nothing about origin's default.
  const advertised = origin
    ? branchFromLsRemote(
        await git(root, ['ls-remote', '--symref', 'origin', 'HEAD']).catch(() => ''),
      )
    : undefined;
  const cached = origin
    ? (
        await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')
      ).replace(/^origin\//, '')
    : '';
  return {
    root,
    folderName: basename(root),
    repo: origin ? repoFromRemote(origin) : undefined,
    defaultBranch: advertised ?? (cached || undefined),
  };
}
