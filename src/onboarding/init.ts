/**
 * `dash init`, without the questions: what to scan, what to write and where,
 * and the summary. The command's --yes mode and the wizard both use it.
 */
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CliError, UsageError } from '../cli/errors.js';
import type { ConfigLocation } from '../config/paths.js';
import { displayPath } from '../config/paths.js';
import { defaultAgent, type Environment } from '../env/detect.js';
import type { Git } from '../projects/git.js';
import type { ProjectsLocation } from '../projects/load.js';
import { builtinCatalog, themeNames } from '../theme/load.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import {
  checkFiles,
  renderConfig,
  commitFile,
  decide,
  renderProjects,
  type FileWrite,
  type WriteOutcome,
} from './files.js';
import { starterLayout, type StarterLayout } from './layout.js';
import {
  defaultScanDirs,
  readRepoInfos,
  scanRepos,
  suggestProjects,
  type SuggestedProject,
  type Suggestions,
} from './repos.js';

/** `~/work` → the home folder's work; other paths from `cwd`. */
export function expandDir(dir: string, home = homedir(), cwd = process.cwd()): string {
  if (dir === '~') return home;
  if (dir.startsWith('~/')) return join(home, dir.slice(2));
  return resolve(cwd, dir);
}

const isDir = (path: string) =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );

/** The folders to search: those given (comma-separated), else the defaults that exist. */
export async function scanDirs(given: string | undefined, home = homedir()): Promise<string[]> {
  if (given !== undefined) {
    return given
      .split(',')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => expandDir(d, home));
  }
  const dirs = defaultScanDirs(home);
  const found = await Promise.all(dirs.map(isDir));
  return dirs.filter((_, i) => found[i]);
}

/** Every repository under `dirs`, as suggested projects (and those that cannot be). */
export async function discoverProjects(
  dirs: readonly string[],
  git: Git,
  onFolder?: (dir: string) => void,
): Promise<Suggestions> {
  const repos = await scanRepos(dirs, { onFolder });
  return suggestProjects(await readRepoInfos(repos, git));
}

/** Where init writes: config.yaml and projects.yaml, and the files they replace. */
export type Targets = {
  config: { path: string; existing: string };
  projects: { path: string; existing: string };
};

function target(location: ConfigLocation | ProjectsLocation, name: string, flag: string) {
  if (location.kind === 'none') return { path: location.suggested, existing: location.suggested };
  const yaml = /\.ya?ml$/.test(location.path);
  if (location.explicit) {
    // A path the person named is written as named, never a file beside it.
    if (!yaml) {
      throw new UsageError(
        `dash init writes YAML: give ${flag} a .yaml file, not ${location.path}.`,
      );
    }
    return { path: location.path, existing: location.path };
  }
  // Found by dash: config.json is replaced by config.yaml beside it.
  return {
    path: yaml ? location.path : join(dirname(location.path), name),
    existing: location.path,
  };
}

/**
 * Always YAML. An existing config.yml is written in place; a config.json that
 * dash found is what config.yaml replaces (the same for projects). A path
 * given with --config or --projects is used as is, and must be YAML.
 */
export function targets(config: ConfigLocation, projects: ProjectsLocation): Targets {
  const where = {
    config: target(config, 'config.yaml', '--config'),
    projects: target(projects, 'projects.yaml', '--projects'),
  };
  const configFiles = new Set([where.config.path, where.config.existing]);
  if (configFiles.has(where.projects.path) || configFiles.has(where.projects.existing)) {
    throw new UsageError(
      `--config and --projects name the same file (${where.config.path}): give them different files.`,
    );
  }
  return where;
}

export type Choices = {
  projects: readonly SuggestedProject[];
  theme?: string;
  agent?: string;
};

export type Plan = {
  layout: StarterLayout;
  theme: string;
  agent?: string;
  config: string;
  /** Left out when no projects were chosen: an existing projects file is kept. */
  projects?: string;
};

/** The files for these choices, checked with dash's loaders. */
export function planFiles(
  environment: Environment,
  choices: Choices,
  widgetTypes: readonly AnyWidgetDef[],
  home = homedir(),
): Plan {
  const theme = choices.theme ?? 'default';
  const themes = themeNames(builtinCatalog);
  if (!themes.includes(theme)) {
    throw new CliError('unknown_theme', `Unknown theme ${theme}: use one of ${themes.join(', ')}.`);
  }
  const agent = choices.agent ?? defaultAgent(environment.tools);
  const layout = starterLayout(environment.widgets, { hasProjects: choices.projects.length > 0 });
  const config = renderConfig({ layout, theme, agent });
  const projects = choices.projects.length > 0 ? renderProjects(choices.projects, home) : undefined;
  const problems = checkFiles({ config, projects }, widgetTypes);
  if (problems.length > 0) {
    // A bug in init, not something the person did.
    throw new CliError('invalid_output', `dash init made an invalid file:\n${problems.join('\n')}`);
  }
  return { layout, theme, agent, config, projects };
}

export type Written = { config: WriteOutcome; projects?: WriteOutcome };

/**
 * Writes the plan. `replace` decides about each file that is already there,
 * and is asked about every file before any is written, so stopping at a
 * question leaves both as they were.
 */
export async function writeFiles(
  plan: Plan,
  where: Targets,
  replace: (path: string) => Promise<boolean> | boolean,
  date = new Date(),
): Promise<Written> {
  const writes: FileWrite[] = [{ ...where.config, text: plan.config }];
  if (plan.projects !== undefined) writes.push({ ...where.projects, text: plan.projects });
  const answers = await decide(writes, replace);
  const outcomes: WriteOutcome[] = [];
  for (const [i, write] of writes.entries()) {
    outcomes.push(
      answers[i] ? await commitFile(write, date) : { path: write.existing, action: 'kept' },
    );
  }
  return { config: outcomes[0]!, projects: outcomes[1] };
}

const TERMINALS = { rex: 'Rex', herdr: 'Herdr', none: 'no Rex or Herdr' } as const;

const mark = (found: boolean, text: string) => `${found ? '✓' : '·'} ${text}`;

/** What init found, one line each: `✓` found, `·` missing (with how to add it). */
export function environmentLines(environment: Environment): string[] {
  const { tools, tokens, terminal } = environment;
  return [
    mark(terminal !== 'none', `Terminal: ${TERMINALS[terminal]}`),
    mark(tokens.github, `GitHub: GITHUB_TOKEN ${tokens.github ? 'is set' : 'is not set'}`),
    mark(tokens.linear, `Linear: LINEAR_API_KEY ${tokens.linear ? 'is set' : 'is not set'}`),
    mark(
      tools.agents.claude !== undefined,
      `claude ${tools.agents.claude ? 'found' : 'not found'}`,
    ),
    mark(tools.agents.codex !== undefined, `codex ${tools.agents.codex ? 'found' : 'not found'}`),
  ];
}

const HOW_TO: Readonly<Record<string, string>> = {
  GITHUB_TOKEN: 'export GITHUB_TOKEN=$(gh auth token)',
  LINEAR_API_KEY: 'export LINEAR_API_KEY=… (Linear → Settings → API)',
};

/** The widgets left out, each with what to set to add it later. */
export function leftOutLines(layout: StarterLayout): string[] {
  // Widgets that need the same things share a line: github-reviews and github-prs.
  const groups = new Map<string, { types: string[]; needs: string[] }>();
  for (const { type, needs } of layout.leftOut) {
    const key = needs.join(',');
    const group = groups.get(key) ?? { types: [], needs };
    group.types.push(type);
    groups.set(key, group);
  }
  return [...groups.values()].map(
    ({ types, needs }) =>
      `${types.join(' and ')} ${types.length > 1 ? 'need' : 'needs'} ${needs.join(', ')}: ${needs.map((n) => HOW_TO[n] ?? `set ${n}`).join('; ')}, then run dash init again`,
  );
}

function outcomeLine(outcome: WriteOutcome, home: string): string {
  const path = displayPath(outcome.path, home);
  if (outcome.action === 'created') return `Wrote ${path}`;
  if (outcome.action === 'replaced') {
    return `Wrote ${path} (the old one is at ${displayPath(outcome.backup!, home)})`;
  }
  return `Kept ${path}: it exists (--force replaces it, keeping a backup; --print shows the new one)`;
}

/** The report after writing. */
export function summary(
  environment: Environment,
  found: Suggestions,
  plan: Plan,
  written: Written,
  home = homedir(),
): string {
  const lines = ['Found:', ...environmentLines(environment).map((l) => `  ${l}`), ''];
  lines.push(
    `Projects: ${found.projects.length === 0 ? 'none found' : found.projects.map((p) => p.id).join(', ')}`,
  );
  for (const skipped of found.skipped) {
    lines.push(`  skipped ${displayPath(skipped.path, home)}: ${skipped.reason}`);
  }
  lines.push(`Layout: ${plan.layout.widgets.map((w) => w.id).join(', ')}`);
  for (const line of leftOutLines(plan.layout)) lines.push(`  ${line}`);
  lines.push('', outcomeLine(written.config, home));
  if (written.projects) lines.push(outcomeLine(written.projects, home));
  lines.push('', 'Run dash to open your dashboard.');
  return lines.join('\n');
}
