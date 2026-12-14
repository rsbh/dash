import { basename, dirname } from 'node:path';
import type { ConfigIssue } from '../config/load.js';
import { watchDirectory } from '../config/watch.js';
import { loadProjects, PROJECTS_NAMES, type Project, type ProjectsLocation } from './load.js';

/**
 * The projects list while dash runs. A save re-applies it; an invalid save
 * keeps the previous list and reports the problems, as the main config does.
 */
export type ProjectsStore = {
  location: () => ProjectsLocation;
  projects: () => readonly Project[];
  /** Problems with the file as it is now; empty when the list is up to date. */
  issues: () => readonly ConfigIssue[];
  reload: () => void;
  /** Calls `listener` after every reload. Returns a function that stops. */
  subscribe: (listener: () => void) => () => void;
  /** Starts watching the file. Returns a function that stops. */
  watch: () => () => void;
};

/** A fixed list, for tests and for running without a projects file. */
export function staticProjectsStore(
  projects: readonly Project[] = [],
  issues: readonly ConfigIssue[] = [],
): ProjectsStore {
  return {
    location: () => ({ kind: 'none', suggested: 'projects.yaml', dir: '.' }),
    projects: () => projects,
    issues: () => issues,
    reload: () => {},
    subscribe: () => () => {},
    watch: () => () => {},
  };
}

/**
 * The projects file next to the config (or from --projects). `find` looks for
 * it again on every reload while there is none, so creating one is noticed.
 */
export function fileProjectsStore(
  find: () => ProjectsLocation,
  options: { home?: string } = {},
): ProjectsStore {
  let location = find();
  let projects: readonly Project[] = [];
  let issues: readonly ConfigIssue[] = [];
  const listeners = new Set<() => void>();

  const load = () => {
    if (location.kind === 'none') location = find();
    const result = loadProjects(location, options);
    if (result.ok) {
      projects = result.projects;
      issues = [];
    } else issues = result.issues;
  };
  load();

  const reload = () => {
    load();
    for (const listener of listeners) listener();
  };

  return {
    location: () => location,
    projects: () => projects,
    issues: () => issues,
    reload,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch() {
      // The folder, not the file: editors save by renaming, and the file may not exist yet.
      const dir = location.kind === 'file' ? dirname(location.path) : location.dir;
      const names = new Set<string>(
        location.kind === 'file' && location.explicit ? [basename(location.path)] : PROJECTS_NAMES,
      );
      return watchDirectory(dir, reload, undefined, (name) => names.has(name));
    },
  };
}
