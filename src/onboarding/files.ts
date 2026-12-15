/**
 * The two files `dash init` writes, `config.yaml` and `projects.yaml`: as
 * YAML with a short comment above each part, checked with dash's own
 * loaders before anything is written. Existing files are replaced only when
 * the caller says so, and then a timestamped copy is kept first.
 */
import { copyFile, mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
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

/**
 * Writes `text` to `path`. An existing file is replaced only when `replace`
 * says so (it gets that file's path), and is first kept as a backup beside
 * it. `existing` is the file being replaced when it has another name, such as
 * config.json for config.yaml: it is moved to its backup, since config.yaml
 * would hide it anyway. Written to a temporary file and renamed, so a file
 * is never half written.
 */
export async function writeFileSafely(
  path: string,
  text: string,
  replace: (path: string) => Promise<boolean> | boolean,
  options: { date?: Date; existing?: string } = {},
): Promise<WriteOutcome> {
  const existing = options.existing ?? path;
  let backup: string | undefined;
  if (await exists(existing)) {
    if (!(await replace(existing))) return { path: existing, action: 'kept' };
    backup = backupName(existing, options.date);
    if (existing === path) await copyFile(existing, backup);
    else await rename(existing, backup);
  }
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${process.pid}.dash-init.tmp`);
  await writeFile(temporary, text);
  await rename(temporary, path);
  return backup ? { path, action: 'replaced', backup } : { path, action: 'created' };
}
