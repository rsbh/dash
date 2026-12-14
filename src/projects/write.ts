import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type Document,
  type Node,
} from 'yaml';
import { formatIssue, parseDataFile, validateData } from '../config/load.js';
import type { ProjectsLocation } from './load.js';
import { projectsFileSchema } from './schema.js';

const HEADER = `# Your projects for dash: see https://github.com/rsbh/dash/blob/main/docs/projects.md
projects:
`;

const LOCK_NAME = '.dash-projects.lock';
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 30_000;

/**
 * Runs `fn` while holding the projects lock, so two `dash projects add` (or
 * rm) runs cannot both read the file and then each write their own copy.
 * One lock per folder: projects.yaml, .yml and .json share it.
 */
export async function withProjectsLock<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, LOCK_NAME);
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // A lock left by a run that crashed does not block forever.
      const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (age > LOCK_STALE_MS) {
        rmSync(lock, { force: true });
        continue;
      }
      if (Date.now() > until) {
        throw new Error(`another dash is changing the projects file (${lock}); try again`, {
          cause: error,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** The folder holding the projects file, where its lock lives. */
export function projectsDir(location: ProjectsLocation): string {
  return location.kind === 'file' ? dirname(location.path) : location.dir;
}

/** Throws with the file's problems when `text` is not a valid projects file. */
function check(text: string, file: string) {
  const parsed = parseDataFile(text, file);
  const result = parsed.ok ? validateData(projectsFileSchema(), parsed, file) : parsed;
  if (!result.ok) {
    throw new Error(
      `${basename(file)} was not changed: the result would be invalid:\n${result.issues.map(formatIssue).join('\n')}`,
    );
  }
}

/**
 * Checks `text`, then writes it beside `file` and renames it over, keeping the
 * file's mode. A symlinked file is written where it points, so the link stays.
 */
function replaceFile(link: string, text: string) {
  check(text, link);
  const file = existsSync(link) ? realpathSync(link) : link;
  const mode = statSync(file, { throwIfNoEntry: false })?.mode;
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  writeFileSync(temp, text, { mode: mode ?? 0o644 });
  renameSync(temp, file);
}

const isJson = (file: string) => file.toLowerCase().endsWith('.json');

function yamlDocument(text: string, file: string): Document {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    throw new Error(`${file} is not valid YAML: ${doc.errors[0]!.message.split('\n')[0]}`);
  }
  return doc;
}

function jsonData(file: string): { projects?: unknown[] } & Record<string, unknown> {
  const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(`${file} must hold an object with a projects list`);
  }
  return data as { projects?: unknown[] };
}

/**
 * Appends `entry` to the projects file, creating it when there is none.
 * Comments and the order of what is there stay. Nothing is written when the
 * result would not load. Returns the file.
 */
export function addProject(location: ProjectsLocation, entry: Record<string, unknown>): string {
  const file = location.kind === 'file' ? location.path : location.suggested;
  if (isJson(file) && location.kind === 'file') {
    const data = jsonData(file);
    data.projects = [...(Array.isArray(data.projects) ? data.projects : []), entry];
    replaceFile(file, `${JSON.stringify(data, null, 2)}\n`);
    return file;
  }
  const doc = yamlDocument(location.kind === 'file' ? readFileSync(file, 'utf8') : HEADER, file);
  const list = doc.get('projects', true);
  const node = doc.createNode(entry);
  if (isSeq(list)) list.add(node);
  else doc.set('projects', doc.createNode([entry]));
  replaceFile(file, doc.toString());
  return file;
}

/** A node's value, following an alias (`id: *name`) to its anchor. */
function plain(doc: Document, node: unknown): unknown {
  const target = isAlias(node) ? node.resolve(doc) : node;
  return isScalar(target) ? target.value : undefined;
}

/**
 * Replaces aliases outside `removed` that point into it with copies of what
 * they point at, so deleting `removed` does not leave them without an anchor.
 */
function detachAliases(doc: Document, removed: Node) {
  const anchors = new Set<Node>();
  visit(removed, {
    Node(_key, node) {
      if (!isAlias(node) && node.anchor) anchors.add(node);
    },
  });
  if (anchors.size === 0) return;
  visit(doc, {
    Node(_key, node) {
      if (node === removed) return visit.SKIP;
      if (!isAlias(node)) return undefined;
      const target = node.resolve(doc);
      if (!target || !anchors.has(target as Node)) return undefined;
      const copy = (target as Node).clone() as Node;
      copy.anchor = undefined;
      return copy;
    },
  });
}

/**
 * Removes the project with `id`; comments elsewhere stay. Returns whether it
 * was there. Nothing is written when the result would not load.
 */
export function removeProject(file: string, id: string): boolean {
  if (isJson(file)) {
    const data = jsonData(file);
    const list = Array.isArray(data.projects) ? data.projects : [];
    const at = list.findIndex((p) => (p as { id?: unknown } | null)?.id === id);
    if (at === -1) return false;
    list.splice(at, 1);
    replaceFile(file, `${JSON.stringify(data, null, 2)}\n`);
    return true;
  }
  const doc = yamlDocument(readFileSync(file, 'utf8'), file);
  const list = doc.get('projects', true);
  if (!isSeq(list)) return false;
  const at = list.items.findIndex((item) => isMap(item) && plain(doc, item.get('id', true)) === id);
  if (at === -1) return false;
  detachAliases(doc, list.items[at] as Node);
  list.delete(at);
  replaceFile(file, doc.toString());
  return true;
}
