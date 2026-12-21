/**
 * Installs the agent guide as a Claude Code skill. The file is a small stub:
 * frontmatter (so Claude Code knows when to load it), the rules, and "run
 * `dash skill`", so the agent always reads the guide of the dash it runs and
 * the file does not go stale after an upgrade. A marker comment with the
 * version says dash wrote it: only such a file is replaced or removed.
 */
import { mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SKILL_FILE = 'SKILL.md';

const MARKER = /<!-- managed-by: dash (\S+) -->/;

export const SKILL_DESCRIPTION =
  'Use when the person wants to see their dashboard, open dash beside you, start work on a ' +
  'Linear story or PR, open a project, check PRs, reviews or stories in Rex or Herdr, or change ' +
  "dash's config (widgets, layout, themes, projects), or make their own dash widget.";

/** The SKILL.md dash installs, for this version of dash. */
export function renderStub(version: string): string {
  return [
    '---',
    'name: dash',
    `description: ${SKILL_DESCRIPTION}`,
    '---',
    '',
    `<!-- managed-by: dash ${version} -->`,
    '',
    '# dash',
    '',
    'dash is the terminal dashboard the person runs in Rex or Herdr. The dashboard needs a real',
    'terminal, so never run `dash` with no arguments: use its commands, which work without one.',
    '',
    '**Before anything else, run `dash skill` and follow the guide it prints.** It lists every',
    'command of the installed dash, with recipes for showing the dashboard beside you, reading',
    'and controlling it, starting work, and changing the config.',
    '',
    'Always:',
    '',
    '- Ask the person before `dash start` or `dash projects rm`, then pass `--yes`.',
    '- Add `--json` to commands and read stdout.',
    "- Keep the person's focus: no `--focus` unless they ask.",
    '- After changing a dash config, projects or theme file, run `dash doctor`.',
    '',
  ].join('\n');
}

/** The version in a dash-managed SKILL.md, or undefined for any other text. */
export function managedVersion(text: string): string | undefined {
  return MARKER.exec(text)?.[1];
}

/** `~/.claude/skills/dash`: where Claude Code looks for the user's skills. */
export function userSkillDir(home = homedir()): string {
  return join(home, '.claude', 'skills', 'dash');
}

/** `<repo>/.claude/skills/dash`: the skill for one repository. */
export function projectSkillDir(repoRoot: string): string {
  return join(repoRoot, '.claude', 'skills', 'dash');
}

/**
 * The file's text, or undefined when there is no file. Any other failure
 * (no permission, a folder in the way) is thrown: a file dash cannot read is
 * not one it may replace or remove.
 */
async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new SkillReadError(path, error);
  }
}

/** SKILL.md exists but could not be read, so dash leaves it alone. */
export class SkillReadError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`cannot read ${path}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

export type InstallResult = { path: string; replaced: boolean };

export class ForeignSkillError extends Error {
  constructor(readonly path: string) {
    super(`${path} was not written by dash`);
  }
}

/**
 * Writes SKILL.md into `dir`. A file dash wrote is replaced; any other file
 * only with `force`. Written beside the target, then renamed over it.
 */
export async function installSkill(
  dir: string,
  version: string,
  options: { force?: boolean } = {},
): Promise<InstallResult> {
  const path = join(dir, SKILL_FILE);
  const existing = await readText(path);
  if (existing !== undefined && managedVersion(existing) === undefined && !options.force) {
    throw new ForeignSkillError(path);
  }
  await mkdir(dir, { recursive: true });
  const temporary = join(dir, `.${SKILL_FILE}.${process.pid}.tmp`);
  await writeFile(temporary, renderStub(version));
  await rename(temporary, path);
  return { path, replaced: existing !== undefined };
}

export type UninstallResult =
  | { removed: true; path: string; removedDir: boolean }
  | { removed: false; path: string; reason: 'missing' | 'foreign' };

/** Removes SKILL.md from `dir` if dash wrote it, then `dir` if that left it empty. */
export async function uninstallSkill(dir: string): Promise<UninstallResult> {
  const path = join(dir, SKILL_FILE);
  const existing = await readText(path);
  if (existing === undefined) return { removed: false, path, reason: 'missing' };
  if (managedVersion(existing) === undefined) return { removed: false, path, reason: 'foreign' };
  await rm(path);
  const removedDir = await rmdir(dir).then(
    () => true,
    () => false,
  );
  return { removed: true, path, removedDir };
}

/** The installed skill in `dir`: its version when dash wrote it. Undefined when there is none. */
export async function installedSkill(
  dir: string,
): Promise<{ path: string; version?: string } | undefined> {
  const path = join(dir, SKILL_FILE);
  const text = await readText(path);
  return text === undefined ? undefined : { path, version: managedVersion(text) };
}
