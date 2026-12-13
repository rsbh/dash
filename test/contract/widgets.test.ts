import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { widgetFolders } from '../../scripts/gen-registry.js';
import { readFixtures } from '../../src/devkit/fixtures.js';
import { widgetTypes } from '../../src/widgets/registry.js';
import type { AnyWidgetDef } from '../../src/widgets/types.js';
import {
  exampleProblems,
  fileProblems,
  metadataProblems,
  optionProblems,
  renderProblems,
  sourceProblems,
} from './checks.js';

/**
 * The contract every widget folder in src/widgets meets. New widgets are
 * covered automatically. A failure names the widget and what to fix.
 */
const repo = fileURLToPath(new URL('../..', import.meta.url));
const folders = widgetFolders(repo);
const defs = new Map<string, AnyWidgetDef>();
for (const type of folders) {
  const module = (await import(join(repo, 'src/widgets', type, 'index.ts'))) as {
    default: AnyWidgetDef;
  };
  defs.set(type, module.default);
}

test('every widget folder is registered', () => {
  expect(widgetTypes.map((w) => w.type)).toEqual(folders);
});

describe.each(folders)('widget %s', (type) => {
  const folder = join(repo, 'src/widgets', type);
  const def = defs.get(type)!;

  test('has every required file and a fixture', () => {
    expect(fileProblems(folder)).toEqual([]);
  });

  test('declares its metadata, with a type matching its folder', () => {
    expect(metadataProblems(folder, def)).toEqual([]);
  });

  test('describes every option and takes no secrets', () => {
    expect(optionProblems(def)).toEqual([]);
  });

  test('its example is a valid config entry and its fixtures fit', () => {
    expect(exampleProblems(def, readFixtures(folder))).toEqual([]);
  });

  test('reaches programs and the network only through ctx', () => {
    expect(sourceProblems(folder)).toEqual([]);
  });

  test('renders data, loading, empty and error at 80×20 and 10×3, with theme colors only', () => {
    expect(renderProblems(def, readFixtures(folder))).toEqual([]);
  });
});
