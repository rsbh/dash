/**
 * The two files `dash init` writes, `config.yaml` and `projects.yaml`: as
 * YAML with a short comment above each part, checked with dash's own
 * loaders before anything is written. Existing files are replaced only when
 * the caller says so, and then a timestamped copy is kept first.
 */
import { constants } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Document, isMap, isScalar, isSeq, type Node, type Pair, type YAMLMap } from 'yaml';
import { formatIssue, parseConfig, parseDataFile, validateData } from '../config/load.js';
import { displayPath } from '../config/paths.js';
import { projectsFileSchema } from '../projects/schema.js';
import { builtinCatalog, themeNames } from '../theme/load.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import type { StarterLayout } from './layout.js';
import type { SuggestedProject } from './repos.js';

const DOCS = 'https://github.com/rsbh/dash/blob/main/docs';

const TO_STRING = { flowCollectionPadding: false, lineWidth: 0 } as const;

/** Puts a comment above each top-level key, with a blank line before all but the first. */
function commentKeys(doc: Document, comments: Readonly<Record<string, string>>) {
  const map = doc.contents as YAMLMap;
  (map.items as Pair[]).forEach((pair, index) => {
    if (!isScalar(pair.key)) return;
    const comment = comments[String(pair.key.value)];
    if (comment) pair.key.commentBefore = comment.replace(/^/gm, ' ');
    if (index > 0) pair.key.spaceBefore = true;
  });
}

/** Short lists and positions on one line: `[UTC]`, `{ col: 0, row: 0 }`. */
function flowSmall(node: unknown) {
  if (isMap(node)) {
    for (const pair of node.items) {
      const key = isScalar(pair.key) ? String(pair.key.value) : '';
      if (key === 'position' && isMap(pair.value))
        (pair.value as Node & { flow: boolean }).flow = true;
      else flowSmall(pair.value);
    }
  } else if (isSeq(node)) {
    if (node.items.every((item) => isScalar(item))) (node as Node & { flow: boolean }).flow = true;
    else for (const item of node.items) flowSmall(item);
  }
}

export type ConfigChoices = {
  layout: StarterLayout;
  theme: string;
  /** The coding agent `dash start` opens; left out when none is installed. */
  agent?: string;
  /** When it was written, for the header. */
  date?: Date;
};

/** config.yaml for these choices. */
export function renderConfig(choices: ConfigChoices): string {
  const { layout } = choices;
  const value: Record<string, unknown> = { theme: choices.theme };
  if (choices.agent) value.agents = { default: choices.agent };
  value.grid = layout.grid;
  value.widgets = layout.widgets.map(({ comment: _comment, ...widget }) => widget);
  const doc = new Document(value);
  const day = (choices.date ?? new Date()).toISOString().slice(0, 10);
  doc.commentBefore = [
    ` dash config, written by dash init on ${day}. Reference: ${DOCS}/config.md`,
    ' dash reloads this file when you save it; dash doctor checks it.',
  ].join('\n');
  commentKeys(doc, {
    theme: 'Colors: dash themes lists them, and T tries them while dash runs.',
    agents: 'The coding agent dash start opens in a new tab: claude or codex.',
    grid: 'Column widths (relative to each other) and the number of rows.',
    widgets: `Each widget and its place: col and row count from 0.\nWidget types and their options: ${DOCS}/widgets/README.md`,
  });
  layout.widgets.forEach((widget, index) => {
    const node = doc.getIn(['widgets', index], true) as YAMLMap;
    if (widget.comment) node.commentBefore = ` ${widget.comment}`;
    if (index > 0) node.spaceBefore = true;
  });
  flowSmall(doc.contents);
  return padFlowMaps(doc.toString(TO_STRING));
}

/** `{col: 0, row: 0}` → `{ col: 0, row: 0 }`, as dash's docs and formatter write them. */
function padFlowMaps(text: string): string {
  return text.replace(/: \{([^{}\n]+)\}$/gm, ': { $1 }');
}

/** A path as the projects file holds it: `~/code/api` for one under the home folder. */
function projectPath(path: string, home: string) {
  return displayPath(path, home);
}

/** projects.yaml for these projects. */
export function renderProjects(projects: readonly SuggestedProject[], home = homedir()): string {
  const doc = new Document({
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      repo: p.repo,
      path: projectPath(p.path, home),
      ...(p.defaultBranch === 'main' ? {} : { defaultBranch: p.defaultBranch }),
      ...(p.tags.length > 0 ? { tags: p.tags } : {}),
    })),
  });
  doc.commentBefore = [
    ` Your projects for dash, written by dash init. Reference: ${DOCS}/projects.md`,
    ' dash projects add (in a repository) and dash projects rm <id> change this file too.',
  ].join('\n');
  flowSmall(doc.contents);
  return doc.toString(TO_STRING);
}

/** Problems with the rendered files, as dash would report them; empty when both are valid. */
export function checkFiles(
  files: { config: string; projects?: string },
  widgetTypes: readonly AnyWidgetDef[],
): string[] {
  const problems: string[] = [];
  const config = parseConfig(files.config, 'config.yaml', widgetTypes, themeNames(builtinCatalog));
  if (!config.ok) problems.push(...config.issues.map(formatIssue));
  if (files.projects !== undefined) {
    const parsed = parseDataFile(files.projects, 'projects.yaml');
    const agents = config.ok ? Object.keys(config.config.startWork.agents) : [];
    const result = parsed.ok
      ? validateData(projectsFileSchema(agents), parsed, 'projects.yaml')
      : parsed;
    if (!result.ok) problems.push(...result.issues.map(formatIssue));
  }
  return problems;
}

export type WriteOutcome = {
  path: string;
  /** `created`: there was no file. `replaced`: the old one is at `backup`. */
  action: 'created' | 'replaced' | 'kept';
  backup?: string;
};

/** Whether something is at `path`; only "no such file" counts as nothing. */
const exists = (path: string) =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  );

/** `config.yaml.bak-20261215-143005`. */
export function backupName(path: string, date = new Date()): string {
  const stamp = date
    .toISOString()
    .replace(/\.\d+Z$/, '')
    .replaceAll('-', '')
    .replaceAll(':', '')
    .replace('T', '-');
  return `${path}.bak-${stamp}`;
}

/** Copies `path` to a backup beside it, never over an earlier one: `…bak-<time>`, then `-2`, `-3`. */
export async function backUp(path: string, date = new Date()): Promise<string> {
  const base = backupName(path, date);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    try {
      await copyFile(path, candidate, constants.COPYFILE_EXCL);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/** A file to write, and whether the file it replaces may go. */
export type FileWrite = {
  path: string;
  text: string;
  /** The file it replaces: `path`, or a config.json that config.yaml takes over from. */
  existing: string;
};

/** Whether each file may be written: there is none yet, or `replace` said yes. Asks before anything is written. */
export async function decide(
  writes: readonly FileWrite[],
  replace: (path: string) => Promise<boolean> | boolean,
): Promise<boolean[]> {
  const answers: boolean[] = [];
  for (const write of writes) {
    answers.push(!(await exists(write.existing)) || (await replace(write.existing)));
  }
  return answers;
}

/**
 * Writes one file: the new text goes to a temporary file first, then the old
 * file is backed up, then the new one is renamed into place. A failure before
 * the rename leaves the old file where it was. A config.json being replaced
 * by config.yaml is removed last (its backup stays).
 */
export async function commitFile(write: FileWrite, date = new Date()): Promise<WriteOutcome> {
  const { path, text, existing } = write;
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    await writeFile(temporary, text);
    const backup = (await exists(existing)) ? await backUp(existing, date) : undefined;
    await rename(temporary, path);
    if (existing !== path) await rm(existing, { force: true });
    return backup ? { path, action: 'replaced', backup } : { path, action: 'created' };
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Asks about the file if it exists, then writes it (see decide and commitFile). */
export async function writeFileSafely(
  path: string,
  text: string,
  replace: (path: string) => Promise<boolean> | boolean,
  options: { date?: Date; existing?: string } = {},
): Promise<WriteOutcome> {
  const write = { path, text, existing: options.existing ?? path };
  const [yes] = await decide([write], replace);
  if (!yes) return { path: write.existing, action: 'kept' };
  return commitFile(write, options.date);
}
