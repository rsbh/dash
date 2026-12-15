import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import broken from './broken/weather/index.js';
import { exampleBlock } from '../../scripts/gen-widget-docs.js';
import clock from '../../src/widgets/clock/index.js';
import {
  renderSizes,
  callsFetch,
  checkWidget,
  codeOnly,
  exampleProblems,
  optionProblems,
  sourceProblems,
} from './checks.js';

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

describe('contract check details', () => {
  test('comments, strings and method declarations are not fetch calls', () => {
    const ok = [
      '// use ctx.fetch(url), not fetch(url)',
      "const help = 'call fetch(url) through ctx';",
      '/* fetch(url) */ const x = 1;',
      'const fake = { fetch(url) { return url; } };',
      'const typed = { fetch(url: string): Promise<Response> { return ctx.fetch(url); } };',
      'await ctx.fetch(url);',
    ];
    for (const code of ok) expect(callsFetch(codeOnly(code))).toBe(false);
    const bad = [
      'const result = enabled ? fetch(url) : fallback;',
      'const r = cond ? fetch(a) : { ok: false };',
      'return fetch(url);',
      'const p = fetch(url)\n{ }',
      'await fetch(url);',
      'const r = fetch(`${base}/items`).then((r) => r.json());',
      'x = `${fetch(u)}`;',
    ];
    for (const code of bad) expect(callsFetch(codeOnly(code))).toBe(true);
  });

  test('Bun.$ and Bun.spawn are process calls', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dash-contract-'));
    writeFileSync(join(dir, 'data.ts'), 'export const run = () => Bun.$`gh pr list`;\n');
    writeFileSync(join(dir, 'other.ts'), 'export const go = () => Bun.spawn(["gh"]);\n');
    expect(sourceProblems(dir)).toEqual([
      'data.ts starts a process directly: use ctx.exec',
      'other.ts starts a process directly: use ctx.exec',
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  test('an example with a refresh interval is a valid config entry, documented as written', () => {
    const def = { ...clock, example: { position: { col: 0, row: 0 }, refresh: '30s' } };
    expect(exampleProblems(def, [])).toEqual([]);
    expect(exampleBlock(def)).toContain('refresh: 30s');
  });

  test('a property two alternatives share is checked in each', () => {
    const def = {
      ...broken,
      options: z.strictObject({
        auth: z
          .union([
            z.strictObject({
              credentials: z.strictObject({ apiToken: z.string() }).describe('Token'),
            }),
            z.strictObject({
              credentials: z.strictObject({ user: z.string().describe('User') }).describe('User'),
            }),
          ])
          .describe('Auth'),
      }),
    };
    expect(optionProblems(def)).toEqual([
      "option auth.credentials.apiToken has no description: add .describe('…')",
      'option auth.credentials.apiToken looks like a secret: read it from an env var listed in requires.env instead',
    ]);
  });

  test('an option naming the variable a secret is in is fine', () => {
    const def = {
      ...broken,
      options: z.strictObject({
        apiKeyEnv: z.string().describe('Variable with the key'),
        tokenEnv: z.string().describe('Variable with the token'),
        apiKeyEnvironment: z.string().describe('Not a variable name'),
      }),
    };
    expect(optionProblems(def)).toEqual([
      'option apiKeyEnvironment looks like a secret: read it from an env var listed in requires.env instead',
    ]);
  });

  test('options nested in a nullable object or a list are checked too', () => {
    const def = {
      ...broken,
      options: z.strictObject({
        auth: z.strictObject({ apiToken: z.string() }).nullable().describe('Auth'),
        rows: z
          .array(z.strictObject({ label: z.string() }))
          .default([])
          .describe('Rows'),
      }),
    };
    expect(optionProblems(def)).toEqual([
      "option auth.apiToken has no description: add .describe('…')",
      'option auth.apiToken looks like a secret: read it from an env var listed in requires.env instead',
      "option rows.label has no description: add .describe('…')",
    ]);
  });
});

describe('render sizes', () => {
  test('a small size mounts the component, and one shows the fallback', () => {
    const sizes = (minSize?: { w: number; h: number }) =>
      renderSizes({ ...broken, minSize }).map((s) => `${s.w}x${s.h}`);
    expect(sizes()).toEqual(['80x20', '3x4', '10x3']);
    expect(sizes({ w: 12, h: 2 })).toEqual(['80x20', '14x5', '10x3']);
  });
});
