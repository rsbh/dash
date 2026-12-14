import { existsSync } from 'node:fs';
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

const noop = () => {};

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
 * The projects file next to the config (or from --projects). Unless it came
 * from --projects, `find` looks for it again on every reload, so creating a
 * file (or a preferred one, projects.yaml over projects.json) is noticed.
 */
export function fileProjectsStore(
  find: () => ProjectsLocation,
  options: { home?: string; pollMs?: number } = {},
): ProjectsStore {
  let location = find();
  let projects: readonly Project[] = [];
  let issues: readonly ConfigIssue[] = [];
  const listeners = new Set<() => void>();

  const load = () => {
    const pinned = location.kind === 'file' && location.explicit;
    if (!pinned) location = find();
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
      const accept = (name: string) => names.has(name);
      if (existsSync(dir)) return watchDirectory(dir, reload, undefined, accept);
      // No config folder yet: wait for it, then watch it (and load what it has).
      let stop: () => void = noop;
      const poll = setInterval(() => {
        if (!existsSync(dir)) return;
        clearInterval(poll);
        stop = watchDirectory(dir, reload, undefined, accept);
        reload();
      }, options.pollMs ?? 2000);
      poll.unref?.();
      return () => {
        clearInterval(poll);
        stop();
      };
    },
  };
}
