import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { loadDataFile, type ConfigIssue } from '../config/load.js';
import type { ConfigLocation } from '../config/paths.js';
import { projectsFileSchema, type ProjectEntry } from './schema.js';

export const PROJECTS_NAMES = ['projects.yaml', 'projects.yml', 'projects.json'] as const;

export type ProjectsLocation =
  /** The projects file. `explicit` when it came from --projects. */
  | { kind: 'file'; path: string; explicit: boolean }
  /** None yet: `suggested` is where to create one. */
  | { kind: 'none'; suggested: string; dir: string };

/** A project with its path made absolute and the defaults filled in. */
export type Project = ProjectEntry;

export type ProjectsResult =
  | { ok: true; projects: Project[]; location: ProjectsLocation }
  | { ok: false; issues: ConfigIssue[] };

/**
 * `--projects` as given (resolved against `cwd`), else the first of
 * projects.yaml, projects.yml and projects.json next to the main config.
 */
export function findProjects(
  config: ConfigLocation,
  options: { explicit?: string; cwd?: string; exists?: (path: string) => boolean } = {},
): ProjectsLocation {
  if (options.explicit !== undefined) {
    return {
      kind: 'file',
      path: resolve(options.cwd ?? process.cwd(), options.explicit),
      explicit: true,
    };
  }
  const exists = options.exists ?? existsSync;
  const dir = config.kind === 'file' ? dirname(config.path) : config.dir;
  for (const name of PROJECTS_NAMES) {
    const path = join(dir, name);
    if (exists(path)) return { kind: 'file', path, explicit: false };
  }
  return { kind: 'none', suggested: join(dir, PROJECTS_NAMES[0]), dir };
}

/** `~` and `~/…` from the home folder; a relative path from the projects file's folder. */
export function expandProjectPath(path: string, fileDir: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(fileDir, path);
}

/** Loads the projects. No file is an empty list; an explicit --projects file must exist. */
export function loadProjects(
  location: ProjectsLocation,
  options: { home?: string; agents?: readonly string[] } = {},
): ProjectsResult {
  if (location.kind === 'none') return { ok: true, projects: [], location };
  const result = loadDataFile(location.path, projectsFileSchema(options.agents));
  if (!result.ok) return result;
  const fileDir = dirname(location.path);
  return {
    ok: true,
    location,
    projects: result.data.projects.map((project) => ({
      ...project,
      path: expandProjectPath(project.path, fileDir, options.home),
    })),
  };
}

/** The project `query` names: its id or its name, ignoring case. */
export function findProject(projects: readonly Project[], query: string): Project | undefined {
  const q = query.toLowerCase();
  return projects.find((p) => p.id === q) ?? projects.find((p) => p.name.toLowerCase() === q);
}

/** The project for `repo` (owner/name), ignoring case. */
export function projectForRepo(projects: readonly Project[], repo: string): Project | undefined {
  const r = repo.toLowerCase();
  return projects.find((p) => p.repo.toLowerCase() === r);
}
