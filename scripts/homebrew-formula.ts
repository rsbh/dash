/**
 * Writes the Homebrew formula for a release from packaging/homebrew/dash.rb.tmpl
 * and the release's checksums.txt.
 *
 *   bun scripts/homebrew-formula.ts --version 0.2.0 --checksums dist-bin/checksums.txt \
 *     [--base <url of the release files>] [--out Formula/dash.rb]
 *
 * The base defaults to the GitHub release of that version. Prints the formula
 * when --out is not given.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { archiveName, TARGETS } from './build-binaries.js';

const template = join(import.meta.dir, '..', 'packaging', 'homebrew', 'dash.rb.tmpl');

/** The SHA-256 of each file in a checksums.txt (`<hex>  <file>` lines). */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line.trim());
    if (match) sums.set(match[2]!, match[1]!);
  }
  return sums;
}

/** The formula for `version`, with each target's URL under `base` and its checksum. */
export async function renderFormula(options: {
  version: string;
  checksums: string;
  base?: string;
}): Promise<string> {
  const version = options.version.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) {
    throw new Error(`not a version: ${options.version}`);
  }
  const base = (
    options.base ?? `https://github.com/rsbh/dash/releases/download/v${version}`
  ).replace(/\/$/, '');
  const sums = parseChecksums(options.checksums);
  const values = new Map<string, string>([
    ['version', version],
    ['base', base],
  ]);
  for (const target of TARGETS) {
    const sum = sums.get(archiveName(target));
    if (!sum) throw new Error(`checksums.txt has no ${archiveName(target)}`);
    values.set(`sha256.${target}`, sum);
  }
  const text = await readFile(template, 'utf8');
  return text.replace(/\{\{([\w.-]+)\}\}/g, (whole, key: string) => {
    const value = values.get(key);
    if (value === undefined) throw new Error(`the template asks for an unknown ${whole}`);
    return value;
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      checksums: { type: 'string' },
      base: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!values.version || !values.checksums) {
    throw new Error('give --version and --checksums');
  }
  const formula = await renderFormula({
    version: values.version,
    checksums: await readFile(resolve(values.checksums), 'utf8'),
    base: values.base,
  });
  if (values.out) await writeFile(resolve(values.out), formula);
  else process.stdout.write(formula);
}

if (import.meta.main) await main();
