import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { isMap, isScalar, isSeq, parseDocument, type Document } from 'yaml';
import type { ProjectsLocation } from './load.js';

const HEADER = `# Your projects for dash: see https://github.com/rsbh/dash/blob/main/docs/projects.md
projects:
`;

/** Writes `text` beside `file` and renames it over, keeping the file's mode. */
function replaceFile(file: string, text: string) {
  const mode = statSync(file, { throwIfNoEntry: false })?.mode;
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  writeFileSync(temp, text, { mode: mode ?? 0o644 });
  renameSync(temp, file);
}

const isJson = (file: string) => file.toLowerCase().endsWith('.json');

function yamlDocument(file: string): Document {
  const doc = parseDocument(readFileSync(file, 'utf8'));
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
 * Appends `entry` to the projects file, creating the file when there is none.
 * Comments and the order of what is there stay as they are. Returns the file.
 */
export function addProject(location: ProjectsLocation, entry: Record<string, unknown>): string {
  const file = location.kind === 'file' ? location.path : location.suggested;
  if (location.kind === 'none') {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, HEADER, { flag: 'wx' });
  }
  if (isJson(file)) {
    const data = jsonData(file);
    data.projects = [...(Array.isArray(data.projects) ? data.projects : []), entry];
    replaceFile(file, `${JSON.stringify(data, null, 2)}\n`);
    return file;
  }
  const doc = yamlDocument(file);
  const list = doc.get('projects', true);
  const node = doc.createNode(entry);
  if (isSeq(list)) list.add(node);
  else doc.set('projects', doc.createNode([entry]));
  replaceFile(file, doc.toString());
  return file;
}

/** Removes the project with `id`; comments elsewhere stay. Returns whether it was there. */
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
  const doc = yamlDocument(file);
  const list = doc.get('projects', true);
  if (!isSeq(list)) return false;
  const at = list.items.findIndex((item) => {
    const value = isMap(item) ? item.get('id', true) : undefined;
    return isScalar(value) && value.value === id;
  });
  if (at === -1) return false;
  list.delete(at);
  replaceFile(file, doc.toString());
  return true;
}
