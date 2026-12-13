import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { version } from '../src/version.js';

test('version matches package.json', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(version).toBe(manifest.version);
});
