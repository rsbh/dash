/**
 * Finding the person's repositories for `dash init`, and turning them into
 * suggested projects: an id, a name, the GitHub repository, the default
 * branch, and tags for the main languages. Reads only: folders, and git's
 * local view of the remote (no network).
 */
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { idFromName, repoFromRemote, type Git } from '../projects/git.js';
import { REPO } from '../projects/schema.js';

/** The folders searched when the person names none, whichever exist. */
export const DEFAULT_SCAN_DIRS = ['code', 'projects', 'src'] as const;
export const SCAN_DEPTH = 3;
/** A folder with more entries than this is not searched (a home or downloads folder). */
export const MAX_ENTRIES = 10_000;
const CONCURRENCY = 8;

const SKIPPED = new Set(['node_modules', 'vendor', 'target', 'dist', 'build', 'Library']);

export type ScanOptions = {
  depth?: number;
  maxEntries?: number;
  signal?: AbortSignal;
  /** Called with each folder as it is read, for a progress line. */
  onFolder?: (dir: string) => void;
};

async function entries(dir: string) {
  return readdir(dir, { withFileTypes: true }).catch(() => []);
}

/**
 * The git work trees under `roots`, `depth` folders deep at most: a folder
 * with `.git` (a folder, or a file in a worktree) is a repository, and is
 * not searched further. Hidden folders, node_modules and the like are
 * skipped, and so is a folder too large to be a code folder.
 */
export async function scanRepos(
  roots: readonly string[],
  options: ScanOptions = {},
): Promise<string[]> {
  const depth = options.depth ?? SCAN_DEPTH;
  const maxEntries = options.maxEntries ?? MAX_ENTRIES;
  const found = new Set<string>();
  const walk = async (dir: string, level: number): Promise<void> => {
    if (options.signal?.aborted) return;
    options.onFolder?.(dir);
    const list = await entries(dir);
    if (list.some((e) => e.name === '.git')) {
      found.add(dir);
      return;
    }
    if (level >= depth || list.length > maxEntries) return;
    const folders = list.filter(
      (e) => e.isDirectory() && !e.name.startsWith('.') && !SKIPPED.has(e.name),
    );
    for (const folder of folders.toSorted((a, b) => a.name.localeCompare(b.name))) {
      await walk(join(dir, folder.name), level + 1);
    }
  };
  for (const root of roots) await walk(root, 0);
  return [...found];
}

/** `~/code`, `~/projects` and `~/src`, as paths; the caller keeps those that exist. */
export function defaultScanDirs(home = homedir()): string[] {
  return DEFAULT_SCAN_DIRS.map((name) => join(home, name));
}

/** Runs `fn` on every item, `limit` at a time, keeping the order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const LANGUAGES: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.go': 'go',
  '.py': 'python',
  '.rs': 'rust',
  '.rb': 'ruby',
  '.java': 'java',
  '.kt': 'kotlin',
  '.swift': 'swift',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.scala': 'scala',
  '.dart': 'dart',
  '.lua': 'lua',
  '.zig': 'zig',
  '.sh': 'shell',
};

/** The main languages in `repo`'s top two levels, most files first: at most two. */
export async function languageTags(repo: string): Promise<string[]> {
  const counts = new Map<string, number>();
  const visit = async (dir: string, level: number) => {
    for (const entry of await entries(dir)) {
      if (entry.name.startsWith('.') || SKIPPED.has(entry.name)) continue;
      if (entry.isDirectory()) {
        if (level < 1) await visit(join(dir, entry.name), level + 1);
      } else {
        const language = LANGUAGES[extname(entry.name).toLowerCase()];
        if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
      }
    }
  };
  await visit(repo, 0);
  return [...counts]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([language]) => language);
}

export type RepoInfo = {
  path: string;
  folderName: string;
  /** Where origin is: github.com, or another host. */
  host?: string;
  /** `owner/name`, from an origin on GitHub. */
  repo?: string;
  /** origin's default branch, as git last saw it. */
  defaultBranch?: string;
  tags: string[];
};

/** The host of a remote URL (https, ssh or scp form); undefined for a local path. */
export function remoteHost(url: string): string | undefined {
  const trimmed = url.trim();
  const host =
    /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(trimmed)?.[1] ??
    /^[^@/:]+@([^:/]+):/.exec(trimmed)?.[1];
  return host?.toLowerCase();
}

/** github.com, and the GitHub Enterprise host GH_HOST names. */
export function githubHosts(env: Readonly<Record<string, string | undefined>>): string[] {
  const host = env.GH_HOST?.trim().toLowerCase();
  return host && host !== 'github.com' ? ['github.com', host] : ['github.com'];
}

/**
 * What git knows locally about one repository: no fetch, no network. `repo`
 * is set only for an origin on one of `hosts`: a project is a GitHub repository.
 */
export async function readRepoInfo(
  path: string,
  git: Git,
  hosts: readonly string[] = ['github.com'],
): Promise<RepoInfo> {
  const origin = (await git(path, ['remote', 'get-url', 'origin']).catch(() => '')).trim();
  const host = origin ? remoteHost(origin) : undefined;
  const head = origin
    ? await git(path, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')
    : '';
  return {
    path,
    folderName: basename(path),
    host,
    repo: host && hosts.includes(host) ? repoFromRemote(origin) : undefined,
    defaultBranch: head.trim().replace(/^origin\//, '') || undefined,
    tags: await languageTags(path),
  };
}

export function readRepoInfos(
  paths: readonly string[],
  git: Git,
  hosts?: readonly string[],
): Promise<RepoInfo[]> {
  return mapLimit(paths, CONCURRENCY, (path) => readRepoInfo(path, git, hosts));
}

export type SuggestedProject = {
  id: string;
  name: string;
  repo: string;
  path: string;
  defaultBranch: string;
  tags: string[];
};

export type Suggestions = {
  projects: SuggestedProject[];
  /** Repositories that cannot be projects, and why. */
  skipped: { path: string; reason: string }[];
};

/**
 * A project for each repository with a GitHub remote. Ids are the folder
 * name in kebab-case, made unique (`api`, `api-2`) against each other and
 * `taken` (ids already in use).
 */
export function suggestProjects(
  repos: readonly RepoInfo[],
  taken: Iterable<string> = [],
): Suggestions {
  const used = new Set(taken);
  const result: Suggestions = { projects: [], skipped: [] };
  for (const info of repos) {
    if (!info.repo || !REPO.test(info.repo)) {
      result.skipped.push({
        path: info.path,
        reason:
          info.host && !info.repo
            ? `origin is on ${info.host}, not GitHub, which a project needs`
            : 'no origin remote on GitHub (owner/name), which a project needs',
      });
      continue;
    }
    const base = idFromName(info.folderName) || 'project';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    result.projects.push({
      id,
      name: info.folderName,
      repo: info.repo,
      path: info.path,
      defaultBranch: info.defaultBranch ?? 'main',
      tags: info.tags,
    });
  }
  return result;
}
