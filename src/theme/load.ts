import { readdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parseDataFile, readTextFile, validateData, type ConfigIssue } from '../config/load.js';
import { builtinThemes } from './builtins.js';
import { resolveTheme, type ThemeFileEntry } from './resolve.js';
import { themeFileSchema, type Theme } from './tokens.js';

const THEME_EXTENSIONS = ['.yaml', '.yml', '.json'];

/** Every theme available to the app: built-ins plus the custom themes in `themes/`. */
export type ThemeCatalog = {
  themes: ReadonlyMap<string, Theme>;
  /** `built-in`, or the file a custom theme came from. */
  sources: ReadonlyMap<string, string>;
};

export const builtinCatalog: ThemeCatalog = {
  themes: builtinThemes,
  sources: new Map([...builtinThemes.keys()].map((name) => [name, 'built-in'])),
};

/** The sorted theme names, the order `T` cycles through. */
export function themeNames(catalog: ThemeCatalog): string[] {
  return [...catalog.themes.keys()].toSorted();
}

/**
 * Loads `themes/<name>.yaml|yml|json` from `dir` and resolves every theme.
 * A missing directory means no custom themes. Each problem names the file,
 * line and token.
 */
export function loadThemeCatalog(
  dir: string,
): { ok: true; catalog: ThemeCatalog } | { ok: false; issues: ConfigIssue[] } {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((f) => THEME_EXTENSIONS.includes(extname(f).toLowerCase()))
      .toSorted();
  } catch (error) {
    // No themes/ folder means no custom themes. Anything else (a file named themes, no
    // permission) is a problem to report, so the last good themes stay on screen.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { ok: false, issues: [{ file: dir, path: '', message: (error as Error).message }] };
    }
    names = [];
  }

  const issues: ConfigIssue[] = [];
  const files = new Map<string, ThemeFileEntry>();
  for (const name of names) {
    const file = join(dir, name);
    const theme = basename(name, extname(name));
    if (files.has(theme)) {
      issues.push({
        file,
        path: '',
        message: `theme "${theme}" is defined twice (also in ${files.get(theme)!.file})`,
      });
      continue;
    }
    const read = readTextFile(file);
    if (!read.ok) {
      issues.push(...read.issues);
      continue;
    }
    const parsed = parseDataFile(read.text, file);
    if (!parsed.ok) {
      issues.push(...parsed.issues);
      continue;
    }
    const valid = validateData(themeFileSchema, parsed, file);
    if (!valid.ok) {
      issues.push(...valid.issues);
      continue;
    }
    files.set(theme, { file, data: valid.data, extendsLine: parsed.lineAt(['extends']) });
  }
  if (issues.length > 0) return { ok: false, issues };

  const themes = new Map(builtinThemes);
  const sources = new Map(builtinCatalog.sources);
  for (const [name, entry] of files) {
    const resolved = resolveTheme(name, files);
    if (!resolved.ok) {
      const at = files.get(resolved.error.theme) ?? entry;
      issues.push({
        file: resolved.error.file ?? at.file,
        path: 'extends',
        message: resolved.error.message,
        line: at.extendsLine,
      });
      continue;
    }
    themes.set(name, resolved.theme);
    sources.set(name, entry.file);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, catalog: { themes, sources } };
}
