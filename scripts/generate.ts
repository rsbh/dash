/**
 * Regenerates every generated file: the widget registry, the subcommand
 * lists and the widget docs. `--check` writes nothing and exits 1, naming
 * the stale files, if any is out of date (used in CI).
 *
 * `DASH_GEN_ROOT` points it at another checkout (used in tests).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGENERATE, stale, type GeneratedFile } from './lib.js';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));

// In order: the registry first, since the `widgets` command imports it.
const GENERATORS: readonly (() => Promise<{
  generate: (root: string) => GeneratedFile[] | Promise<GeneratedFile[]>;
}>)[] = [
  () => import('./gen-registry.js'),
  () => import('./gen-subcommands.js'),
  () => import('./gen-widget-docs.js'),
];

function write(root: string, files: readonly GeneratedFile[]) {
  for (const { path, content } of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** Every stale generated file, without writing anything. */
export async function staleFiles(root = defaultRoot): Promise<string[]> {
  const result: string[] = [];
  for (const load of GENERATORS) result.push(...stale(root, await (await load()).generate(root)));
  return result;
}

if (import.meta.main) {
  const root = process.env.DASH_GEN_ROOT ?? defaultRoot;
  try {
    if (process.argv.includes('--check')) {
      const files = await staleFiles(root);
      if (files.length > 0) {
        console.error(`These generated files are out of date: ${files.join(', ')}`);
        console.error(`Run \`${REGENERATE}\` and commit the result.`);
        process.exit(1);
      }
      console.error('Generated files are up to date.');
    } else {
      for (const load of GENERATORS) write(root, await (await load()).generate(root));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
