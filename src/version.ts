import { readFileSync } from 'node:fs';

/** Reads the version from the package manifest, one level above `src/` or `dist/`. */
function readVersion(): string {
  const manifestUrl = new URL('../package.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8')) as { version?: unknown };
  if (typeof manifest.version !== 'string') {
    throw new Error('package.json has no version');
  }
  return manifest.version;
}

export const version: string = readVersion();
