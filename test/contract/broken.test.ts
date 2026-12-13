import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import broken from './broken/weather/index.js';
import { checkWidget } from './checks.js';

/** Each contract check fails, naming what to fix, for a widget built to break them all. */
describe('the contract catches a broken widget', () => {
  const problems = checkWidget(join(import.meta.dir, 'broken', 'weather'), broken);
  const expected = [
    'missing widget.test.tsx',
    'missing fixtures/*.json: add at least one fixture',
    'folder weather/ exports type "forecast": they must match',
    "option apiToken has no description: add .describe('…')",
    'option apiToken looks like a secret: read it from an env var listed in requires.env instead',
    'the example is not a valid config entry: widgets.0.options.city: Invalid input: expected string, received number',
    'the widget has a data source, so a fixture needs "data" to show',
    'data.ts calls fetch directly: use ctx.fetch',
  ];
  test.each(expected)('%s', (problem) => {
    expect(problems).toContain(problem);
  });

  test('a crash in one state, a literal color and a React warning are reported', () => {
    expect(problems.some((p) => p.startsWith('empty at 80×20: React warned:'))).toBe(true);
    expect(problems.some((p) => p.startsWith('error at 80×20: crashed: cannot draw errors'))).toBe(
      true,
    );
    expect(problems).toContain(
      'loading: uses a color that is not a theme token (it shows with NO_COLOR)',
    );
  });
});
