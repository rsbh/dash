import { readFileSync } from 'node:fs';
import { LineCounter, isNode, parseDocument, type Document } from 'yaml';
import type { ZodType } from 'zod';
import type { AnyWidgetDef } from '../widgets/types.js';
import { buildConfigSchema, type DashConfig } from './schema.js';

export type ConfigIssue = {
  file: string;
  /** Field path such as `widgets[2].type`; empty for problems with the whole file. */
  path: string;
  message: string;
  /** 1-based line in the file, when known. */
  line?: number;
};

export type LoadResult = { ok: true; config: DashConfig } | { ok: false; issues: ConfigIssue[] };

/** `['widgets', 2, 'type']` → `widgets[2].type`. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === 'number' ? `[${key}]` : `${i === 0 ? '' : '.'}${String(key)}`))
    .join('');
}

export function formatIssue(issue: ConfigIssue): string {
  const where = issue.line === undefined ? issue.file : `${issue.file}:${issue.line}`;
  return issue.path ? `${where}: ${issue.path}: ${issue.message}` : `${where}: ${issue.message}`;
}

/** The line of the deepest node along `path` that exists in the YAML document. */
function lineOf(
  doc: Document,
  counter: LineCounter,
  path: readonly PropertyKey[],
): number | undefined {
  for (let depth = path.length; depth >= 0; depth--) {
    const node = doc.getIn(path.slice(0, depth) as unknown[], true);
    if (isNode(node) && node.range) return counter.linePos(node.range[0]).line;
  }
  return undefined;
}

/** Shortens runtime JSON.parse messages to their first clause. */
function jsonMessage(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
  return message.replace(/^JSON Parse error: /, '').replace(/, ".*$/, '');
}

export type ParsedFile =
  | { ok: true; value: unknown; lineAt: (path: readonly PropertyKey[]) => number | undefined }
  | { ok: false; issues: ConfigIssue[] };

/**
 * Parses a data file: strict JSON for `.json` files, YAML otherwise. The YAML
 * document is also used to find line numbers (JSON is valid YAML, so this
 * works for both).
 */
export function parseDataFile(text: string, file: string): ParsedFile {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false, uniqueKeys: true });
  const lineAt = (path: readonly PropertyKey[]) => lineOf(doc, counter, path);

  if (file.toLowerCase().endsWith('.json')) {
    try {
      return { ok: true, value: JSON.parse(text), lineAt };
    } catch (error) {
      const line = doc.errors[0] ? counter.linePos(doc.errors[0].pos[0]).line : undefined;
      return {
        ok: false,
        issues: [{ file, path: '', message: `not valid JSON: ${jsonMessage(error)}`, line }],
      };
    }
  }
  if (doc.errors.length > 0) {
    return {
      ok: false,
      issues: doc.errors.map((error) => ({
        file,
        path: '',
        message: error.message.split('\n')[0] ?? error.message,
        line: counter.linePos(error.pos[0]).line,
      })),
    };
  }
  try {
    return { ok: true, value: doc.toJS(), lineAt };
  } catch (error) {
    // Parsing can succeed and conversion still fail, for example on an alias
    // whose anchor does not exist (`grid: *missing`).
    return {
      ok: false,
      issues: [{ file, path: '', message: error instanceof Error ? error.message : String(error) }],
    };
  }
}

/** Validates parsed data, turning zod issues into config issues with field paths and lines. */
export function validateData<T>(
  schema: ZodType<T>,
  parsed: Extract<ParsedFile, { ok: true }>,
  file: string,
): { ok: true; data: T } | { ok: false; issues: ConfigIssue[] } {
  const result = schema.safeParse(parsed.value ?? {});
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      file,
      path: formatPath(issue.path),
      message: issue.message,
      line: parsed.lineAt(issue.path),
    })),
  };
}

/** Reads a text file, reporting a missing or unreadable file as an issue. */
export function readTextFile(
  file: string,
): { ok: true; text: string } | { ok: false; issues: ConfigIssue[] } {
  try {
    return { ok: true, text: readFileSync(file, 'utf8') };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const message = code === 'ENOENT' ? 'file not found' : (error as Error).message;
    return { ok: false, issues: [{ file, path: '', message }] };
  }
}

/** Parses and validates config text. `themeNames` are the themes `theme:` may name. */
export function parseConfig(
  text: string,
  file: string,
  widgetTypes: readonly AnyWidgetDef[],
  themeNames?: readonly string[],
): LoadResult {
  const parsed = parseDataFile(text, file);
  if (!parsed.ok) return parsed;
  const result = validateData(buildConfigSchema(widgetTypes, themeNames), parsed, file);
  return result.ok ? { ok: true, config: result.data } : result;
}

/**
 * Reads, parses and validates a data file (YAML, or JSON for `.json`) against
 * `schema`: the pipeline every dash file goes through (the config, the
 * projects list). Problems come back with field paths and line numbers.
 */
export function loadDataFile<T>(
  file: string,
  schema: ZodType<T>,
): { ok: true; data: T } | { ok: false; issues: ConfigIssue[] } {
  const read = readTextFile(file);
  if (!read.ok) return read;
  const parsed = parseDataFile(read.text, file);
  return parsed.ok ? validateData(schema, parsed, file) : parsed;
}

export function loadConfigFile(
  file: string,
  widgetTypes: readonly AnyWidgetDef[],
  themeNames?: readonly string[],
  brokenTypes?: ReadonlyMap<string, string>,
): LoadResult {
  const result = loadDataFile(file, buildConfigSchema(widgetTypes, themeNames, brokenTypes));
  return result.ok ? { ok: true, config: result.data } : result;
}
