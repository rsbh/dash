import { probeProjects, type Git } from '../../projects/git.js';
import type { DataContext, DataSource } from '../types.js';
import type { ProjectsOptions } from './options.js';

/** A row: the project, its branch, and what is wrong with its folder. */
export type ProjectRow = {
  id: string;
  name: string;
  repo: string;
  path: string;
  tags: string[];
  /** The Herdr space it opens in (Rex ignores it). */
  workspace?: string;
  branch?: string;
  warnings: string[];
};

export type ProjectsData = { rows: ProjectRow[] };

/** git through the data context, so tests answer it with fixtures. */
function gitVia(ctx: DataContext): Git {
  return async (dir, args, signal) =>
    (await ctx.exec('git', ['-C', dir, ...args], { signal, timeoutMs: 2000 })).trim();
}

/** The projects list with each folder's git branch; reloads when projects.yaml is saved. */
export function createSource(options: ProjectsOptions, ctx: DataContext): DataSource<ProjectsData> {
  return {
    async load(signal) {
      const wanted = options.tags.map((t) => t.toLowerCase());
      const projects = ctx.projects
        .projects()
        .filter((p) => wanted.length === 0 || p.tags.some((t) => wanted.includes(t.toLowerCase())));
      const statuses = await probeProjects(projects, gitVia(ctx), signal);
      return {
        rows: projects.map((p, i) => ({
          id: p.id,
          name: p.name,
          repo: p.repo,
          path: p.path,
          tags: p.tags,
          workspace: p.workspace,
          branch: statuses[i]?.branch,
          warnings: statuses[i]?.warnings ?? [],
        })),
      };
    },
    subscribe: (onChange) => ctx.projects.subscribe(onChange),
  };
}
