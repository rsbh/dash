import { resolve } from 'node:path';
import { defineCommand, type SharedOptions } from '../cli/command.js';
import { CliError, UsageError } from '../cli/errors.js';
import { suggest } from '../cli/suggest.js';
import { formatIssue } from '../config/load.js';
import { displayPath, findConfig } from '../config/paths.js';
import { idFromName, probeProjects, readRepo, systemGit } from '../projects/git.js';
import {
  findProjects,
  loadProjects,
  type Project,
  type ProjectsLocation,
} from '../projects/load.js';
import { PROJECT_ID, REPO } from '../projects/schema.js';
import { addProject, removeProject } from '../projects/write.js';

type Env = Record<string, string | undefined>;

/** Where the projects file is for these options: --projects, else next to the config. */
export function projectsLocation(shared: SharedOptions, env: Env): ProjectsLocation {
  return findProjects(findConfig({ explicit: shared.config, env }), {
    explicit: shared.projects,
  });
}

/** The projects, or a CliError that lists the file's problems (exit 1). */
export function loadOrFail(location: ProjectsLocation): Project[] {
  const result = loadProjects(location);
  if (!result.ok) {
    throw new CliError('invalid_projects', result.issues.map(formatIssue).join('\n'));
  }
  return result.projects;
}

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => r[col]!.length)));
  return rows
    .map((r) =>
      r
        .map((cell, col) => cell.padEnd(widths[col]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

async function list(location: ProjectsLocation, env: Env) {
  const projects = loadOrFail(location);
  const statuses = await probeProjects(projects, systemGit(env));
  const data = projects.map((p, i) => ({ ...p, ...statuses[i] }));
  if (projects.length === 0) {
    const file = location.kind === 'file' ? location.path : location.suggested;
    return {
      data,
      text: `No projects yet. Run \`dash projects add\` in a repository, or write ${displayPath(file)}.`,
    };
  }
  const rows = data.map((p) => [
    p.id,
    p.name,
    p.repo,
    displayPath(p.path),
    p.warnings?.[0] ? `! ${p.warnings[0]}` : (p.branch ?? ''),
    p.tags.map((t) => `#${t}`).join(' '),
  ]);
  return { data, text: table([['ID', 'NAME', 'REPO', 'PATH', 'BRANCH', 'TAGS'], ...rows]) };
}

type AddFlags = { id?: string; name?: string; repo?: string; tags?: string; agent?: string };

async function add(location: ProjectsLocation, dir: string, flags: AddFlags, env: Env) {
  const projects = loadOrFail(location);
  const facts = await readRepo(dir, systemGit(env, 5000)).catch((error: unknown) => {
    throw new CliError('not_a_repo', (error as Error).message);
  });
  const existing = projects.find((p) => p.path === facts.root);
  if (existing) {
    throw new CliError(
      'already_added',
      `${displayPath(facts.root)} is already project ${existing.id}: nothing changed`,
    );
  }
  const repo = flags.repo ?? facts.repo;
  if (!repo) {
    throw new UsageError(
      `${displayPath(facts.root)} has no origin remote to read the repository from`,
      'Pass it: --repo owner/name',
    );
  }
  if (!REPO.test(repo)) throw new UsageError(`--repo ${repo}: use owner/name, like acme/api`);
  const id = flags.id ?? idFromName(facts.folderName);
  if (!PROJECT_ID.test(id)) {
    throw new UsageError(`${id} is not a valid id`, 'Pass one in kebab-case: --id my-app');
  }
  const taken = projects.find((p) => p.id === id);
  if (taken) {
    throw new UsageError(
      `id ${id} is taken by ${displayPath(taken.path)}`,
      'Pass another: --id <id>',
    );
  }
  const tags = (flags.tags ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const entry: Record<string, unknown> = {
    id,
    name: flags.name ?? facts.folderName,
    repo,
    path: displayPath(facts.root),
    ...(tags.length > 0 ? { tags } : {}),
    ...(facts.defaultBranch !== 'main' ? { defaultBranch: facts.defaultBranch } : {}),
    ...(flags.agent ? { agent: flags.agent } : {}),
  };
  const file = addProject(location, entry);
  // What was written must load: if not, say so rather than leave it unnoticed.
  const after = loadProjects({ kind: 'file', path: file, explicit: true });
  if (!after.ok) {
    throw new CliError('invalid_projects', after.issues.map(formatIssue).join('\n'));
  }
  return {
    data: { added: entry, file },
    text: `Added ${id} (${repo}) to ${displayPath(file)}`,
  };
}

async function remove(
  location: ProjectsLocation,
  id: string,
  confirm: (question: string) => Promise<boolean>,
) {
  const projects = loadOrFail(location);
  const project = projects.find((p) => p.id === id);
  if (!project || location.kind !== 'file') {
    const close = suggest(
      id,
      projects.map((p) => p.id),
    );
    throw new CliError(
      'unknown_project',
      `No project ${id}${close.length > 0 ? `. Did you mean: ${close.join(', ')}?` : ''}`,
    );
  }
  const question = `Remove ${id} (${displayPath(project.path)}) from ${displayPath(location.path)}?`;
  if (!(await confirm(question))) throw new CliError('cancelled', 'Nothing removed');
  removeProject(location.path, id);
  return { data: { removed: id, file: location.path }, text: `Removed ${id}` };
}

export default defineCommand({
  name: 'projects',
  summary: 'List, add or remove your projects (projects.yaml next to the config)',
  usage: 'dash projects [list | add [path] | rm <id>] [--json]',
  examples: [
    'dash projects',
    'dash projects --json',
    'dash projects add --tags api,go',
    'dash projects add ~/code/web --repo acme/web',
    'dash projects rm web --yes',
  ],
  args: [
    { name: 'action', description: 'list (default), add or rm' },
    { name: 'target', description: 'add: the repository folder (default: here); rm: the id' },
  ],
  flags: {
    id: {
      type: 'string',
      valueName: '<id>',
      description: 'add: the id (default: from the folder name)',
    },
    name: {
      type: 'string',
      valueName: '<name>',
      description: 'add: the name (default: the folder name)',
    },
    repo: {
      type: 'string',
      valueName: '<owner/name>',
      description: 'add: the GitHub repository (default: from the origin remote)',
    },
    tags: { type: 'string', valueName: '<a,b>', description: 'add: tags, separated by commas' },
    agent: { type: 'string', valueName: '<agent>', description: 'add: the coding agent to use' },
  },
  confirms: true,
  run: ({ args, flags, shared, env, confirm }) => {
    const location = projectsLocation(shared, env);
    const [action = 'list', target] = args;
    switch (action) {
      case 'list':
        if (target !== undefined) throw new UsageError(`Unexpected argument: ${target}`);
        return list(location, env);
      case 'add':
        return add(location, resolve(target ?? '.'), flags, env);
      case 'rm':
        if (target === undefined) throw new UsageError('Missing argument: <id>');
        return remove(location, target, confirm);
      default: {
        const close = suggest(action, ['list', 'add', 'rm']);
        throw new UsageError(
          `Unknown action: ${action}`,
          close.length > 0 ? `Did you mean: dash projects ${close[0]}?` : 'Use list, add or rm.',
        );
      }
    }
  },
});
