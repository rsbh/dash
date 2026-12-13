/** Shared by the generators: formatting and the up-to-date check. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The one command that regenerates every generated file. */
export const REGENERATE = 'bun run generate';

export type GeneratedFile = { path: string; content: string };

/** Formats generated text with `bun fmt`, so the formatter never fights the generator. */
export function format(path: string, content: string, root: string): string {
  if (!/\.(tsx?|md|json)$/.test(path)) return content;
  const result = spawnSync(process.execPath, ['fmt', '--stdin-filepath', path], {
    cwd: root,
    input: content,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`bun fmt failed for ${path}:\n${result.stderr}`);
  return result.stdout;
}

/** Paths whose content on disk differs from `files` (or that do not exist). */
export function stale(root: string, files: readonly GeneratedFile[]): string[] {
  return files
    .filter(({ path, content }) => {
      try {
        return readFileSync(join(root, path), 'utf8') !== content;
      } catch {
        return true;
      }
    })
    .map(({ path }) => path);
}
