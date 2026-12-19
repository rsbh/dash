/**
 * The widget contract, as functions that return problems (empty = passes).
 * test/contract/widgets.test.ts runs them over every widget folder; the
 * broken fixture widget proves each one can fail.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import chalk from 'chalk';
import { render } from 'ink-testing-library';
import { z } from 'zod';
import { buildConfigSchema } from '../../src/config/schema.js';
import { readFixtures, type WidgetFixture } from '../../src/devkit/fixtures.js';
import {
  fixtureOptions,
  PREVIEW_STATES,
  previewData,
  WidgetPreview,
} from '../../src/devkit/harness.js';
import { FRAME_COLUMNS, FRAME_ROWS } from '../../src/grid/widget-frame.js';
import { builtinThemes } from '../../src/theme/builtins.js';
import { ThemeProvider } from '../../src/theme/context.js';
import { PLATFORMS, type AnyWidgetDef, type Size } from '../../src/widgets/types.js';

export const REQUIRED_FILES = [
  'index.ts',
  'options.ts',
  'widget.tsx',
  'widget.test.tsx',
  'README.md',
];

/** The files every widget folder has, and at least one fixture. */
export function fileProblems(folder: string): string[] {
  const problems = REQUIRED_FILES.filter((f) => !existsSync(join(folder, f))).map(
    (f) => `missing ${f}`,
  );
  const fixtures = existsSync(join(folder, 'fixtures'))
    ? readdirSync(join(folder, 'fixtures')).filter((f) => f.endsWith('.json'))
    : [];
  if (fixtures.length === 0) problems.push('missing fixtures/*.json: add at least one fixture');
  return problems;
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

export function metadataProblems(folder: string, def: AnyWidgetDef): string[] {
  const problems: string[] = [];
  const folderName = basename(folder);
  if (def.type !== folderName) {
    problems.push(
      `folder ${folderName}/ exports type ${JSON.stringify(def.type)}: they must match`,
    );
  }
  if (!def.title?.trim()) problems.push('title is empty');
  if (!def.description?.trim()) problems.push('description is empty');
  else if (def.description.includes('\n')) problems.push('description must be one line');
  if (!Array.isArray(def.platforms) || def.platforms.length === 0) {
    problems.push(`platforms must list where it runs: ${PLATFORMS.join(', ')}`);
  } else {
    for (const p of def.platforms) {
      if (!(PLATFORMS as readonly string[]).includes(p)) problems.push(`unknown platform ${p}`);
    }
  }
  if (!def.requires) problems.push('requires is missing (use {} for none)');
  for (const name of def.requires?.env ?? []) {
    if (!ENV_NAME.test(name)) problems.push(`requires.env: ${name} is not an env var name`);
  }
  for (const adapter of def.requires?.adapters ?? []) {
    if (adapter !== 'rex' && adapter !== 'herdr')
      problems.push(`requires.adapters: unknown ${adapter}`);
  }
  if (!def.example?.position) problems.push('example is missing a position');
  return problems;
}

type JsonSchema = {
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  description?: string;
};

/**
 * Every object a schema can be: itself, its list items, and each alternative
 * (nullable, unions), kept apart so a property two branches share is checked
 * in each.
 */
function objectBranches(schema: JsonSchema): JsonSchema[] {
  const branches = schema.properties ? [schema] : [];
  for (const inner of [
    schema.items,
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
    ...(schema.allOf ?? []),
  ]) {
    if (inner) branches.push(...objectBranches(inner));
  }
  return branches;
}

const SECRET = /token|api[-_]?key|secret|passw(or)?d/i;
/** The name of the variable a secret is in (apiKeyEnv), not the secret itself. */
const NAMES_A_VARIABLE = /Env$/;

/** Every option has a description, none looks like a secret, nested ones included. */
export function optionProblems(def: AnyWidgetDef): string[] {
  let json: JsonSchema;
  try {
    json = z.toJSONSchema(def.options, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  } catch (error) {
    return [`the options schema cannot be described: ${(error as Error).message}`];
  }
  if (!json.properties) return ['options must be an object schema, such as z.strictObject({ … })'];
  const problems: string[] = [];
  const walk = (properties: Record<string, JsonSchema>, prefix: string) => {
    for (const [key, prop] of Object.entries(properties)) {
      const name = `${prefix}${key}`;
      if (!prop.description) problems.push(`option ${name} has no description: add .describe('…')`);
      if (SECRET.test(key) && !NAMES_A_VARIABLE.test(key)) {
        problems.push(
          `option ${name} looks like a secret: read it from an env var listed in requires.env instead`,
        );
      }
      // The prop itself if it is an object, else the objects inside it.
      const branches = prop.properties ? [prop] : objectBranches(prop);
      for (const branch of branches) walk(branch.properties!, `${name}.`);
    }
  };
  walk(json.properties, '');
  return [...new Set(problems)];
}

/** The example is a valid config entry, and the fixtures fit the widget. */
export function exampleProblems(def: AnyWidgetDef, fixtures: readonly WidgetFixture[]): string[] {
  const problems: string[] = [];
  const { position } = def.example ?? { position: { col: 0, row: 0 } };
  const config = {
    grid: {
      columns: position.col + (position.colSpan ?? 1),
      rows: position.row + (position.rowSpan ?? 1),
    },
    widgets: [{ id: 'example', type: def.type, ...def.example }],
  };
  const parsed = buildConfigSchema([def]).safeParse(config);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    problems.push(
      `the example is not a valid config entry: ${issue?.path.join('.')}: ${issue?.message}`,
    );
  }
  for (const fixture of fixtures) {
    try {
      fixtureOptions(def, fixture);
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  if (def.data && !fixtures.some((f) => f.data !== undefined)) {
    problems.push('the widget has a data source, so a fixture needs "data" to show');
  }
  return problems;
}

const FORBIDDEN_IMPORT = /from\s+['"](node:)?(child_process|http|https|net|dgram|tls)['"]/;
const DIRECT_FETCH = /(?<![.\w$])fetch\s*\(/g;

/**
 * Blanks out comments and string contents (keeping line breaks and template
 * `${…}` code), so the checks only see code: `// not fetch(url)` is fine.
 */
export function codeOnly(source: string): string {
  let out = '';
  let i = 0;
  const blank = (text: string) => text.replaceAll(/[^\n]/g, ' ');
  while (i < source.length) {
    const c = source[i]!;
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      let text = c;
      while (j < source.length && source[j] !== c) {
        if (source[j] === '\\') {
          text += '  ';
          j += 2;
        } else if (c === '`' && source[j] === '$' && source[j + 1] === '{') {
          // Template code is code: keep it, up to the matching brace.
          let depth = 0;
          let k = j + 1;
          for (; k < source.length; k++) {
            if (source[k] === '{') depth++;
            else if (source[k] === '}' && --depth === 0) break;
          }
          text += codeOnly(source.slice(j, k + 1));
          j = k + 1;
        } else {
          text += source[j] === '\n' ? '\n' : ' ';
          j++;
        }
      }
      out += `${text}${c}`;
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Calls to a bare `fetch(…)`, not declarations such as a method `fetch(url) { … }`. */
export function callsFetch(code: string): boolean {
  for (const match of code.matchAll(DIRECT_FETCH)) {
    let depth = 0;
    let i = match.index + match[0].length - 1;
    for (; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')' && --depth === 0) break;
    }
    // A method starts a member: after {, ;, , or } (or a line start), maybe after `async`.
    const before = code
      .slice(0, match.index)
      .replace(/\basync\s*$/, '')
      .trimEnd();
    const startsMember =
      before === '' || /[{};,]$/.test(before) || /\n\s*$/.test(code.slice(0, match.index));
    // … and has a body: `{`, or `: ReturnType {` (a type has no ; , ) ? = before its {).
    const after = code.slice(i + 1).trimStart();
    const hasBody = after.startsWith('{') || /^:[^;,)?=]*\{/.test(after);
    if (!(startsMember && hasBody)) return true;
  }
  return false;
}
const DIRECT_SPAWN = /\bBun\.(?:spawnSync|spawn)\b|\bBun\.\$/;

/** Sorted, so problems come in the same order on every system. */
function sourceFiles(folder: string): string[] {
  return readdirSync(folder)
    .toSorted()
    .flatMap((name) => {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) return name === 'fixtures' ? [] : sourceFiles(path);
      return /\.tsx?$/.test(name) ? [path] : [];
    });
}

/** Widgets reach programs and the network only through ctx, so tests can use fixtures. */
export function sourceProblems(folder: string): string[] {
  const problems: string[] = [];
  for (const file of sourceFiles(folder)) {
    const name = file.slice(folder.length + 1);
    const source = readFileSync(file, 'utf8');
    // Imports are checked on the source (their path is a string); calls on the code only.
    const text = codeOnly(source);
    if (FORBIDDEN_IMPORT.test(source)) {
      problems.push(`${name} imports a process or network module: use ctx.exec or ctx.fetch`);
    }
    if (callsFetch(text)) problems.push(`${name} calls fetch directly: use ctx.fetch`);
    if (DIRECT_SPAWN.test(text)) problems.push(`${name} starts a process directly: use ctx.exec`);
  }
  return problems;
}

/**
 * The sizes a widget is rendered at, frame included: roomy; the smallest
 * that still mounts the component (its minSize inside the frame); and one too
 * small to mount it, which shows the "too small" fallback.
 */
export function renderSizes(def: AnyWidgetDef): Size[] {
  const min = def.minSize ?? { w: 1, h: 1 };
  return [
    { w: 80, h: 20 },
    { w: min.w + FRAME_COLUMNS, h: min.h + FRAME_ROWS },
    { w: 10, h: 3 },
  ];
}

/** A color escape: foreground or background, basic, bright, 256 or truecolor. */
function hasColor(frame: string): boolean {
  // eslint-disable-next-line no-control-regex -- matching escape codes is the point
  for (const [, params] of frame.matchAll(/\u001B\[([\d;]*)m/g)) {
    const codes = (params ?? '').split(';').map(Number);
    if (
      codes.some(
        (c) =>
          (c >= 30 && c <= 38) ||
          (c >= 40 && c <= 48) ||
          (c >= 90 && c <= 97) ||
          (c >= 100 && c <= 107),
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Renders every state (data from each fixture, loading, empty, error) at
 * 80×20 and 10×3, with colors (dark) and without (NO_COLOR). Fails on a
 * crash, a React warning, or a color in the no-color render (a literal color
 * instead of a theme token).
 */
export function renderProblems(def: AnyWidgetDef, fixtures: readonly WidgetFixture[]): string[] {
  const problems = new Set<string>();
  const cases = [
    ...fixtures.map((fixture) => ({
      state: 'data' as const,
      fixture,
      label: `fixture ${fixture.name}`,
    })),
    ...PREVIEW_STATES.filter((s) => s !== 'data').map((state) => ({
      state,
      fixture: fixtures[0],
      label: state,
    })),
  ];
  const previousLevel = chalk.level;
  const originalError = console.error;
  chalk.level = 3;
  try {
    for (const { state, fixture, label } of cases) {
      let options: unknown;
      try {
        options = fixtureOptions(def, fixture);
      } catch {
        // exampleProblems reports it; still render with the defaults if there are any.
        const defaults = def.options.safeParse(fixture?.options ?? {});
        if (!defaults.success) continue;
        options = defaults.data;
      }
      for (const size of renderSizes(def)) {
        for (const monochrome of [false, true]) {
          const where = `${label} at ${size.w}×${size.h}${monochrome ? ' without colors' : ''}`;
          const warnings: string[] = [];
          console.error = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
          try {
            const ui = render(
              <ThemeProvider
                name={monochrome ? 'default' : 'dark'}
                theme={builtinThemes.get(monochrome ? 'default' : 'dark')!}
                monochrome={monochrome}
              >
                <WidgetPreview
                  def={def}
                  options={options}
                  data={previewData(def, state, fixture)}
                  size={size}
                  onError={(error) => problems.add(`${where}: crashed: ${error.message}`)}
                />
              </ThemeProvider>,
            );
            const frame = ui.lastFrame() ?? '';
            if (monochrome && hasColor(frame)) {
              problems.add(
                `${label}: uses a color that is not a theme token (it shows with NO_COLOR)`,
              );
            }
            ui.unmount();
          } catch (error) {
            problems.add(`${where}: crashed: ${(error as Error).message}`);
          } finally {
            console.error = originalError;
          }
          const warning = warnings.find((w) => !w.includes('The above error occurred'));
          if (warning) {
            problems.add(
              `${where}: React warned: ${warning.split('\n')[0]!.replaceAll('%s', '').trim()}`,
            );
          }
        }
      }
    }
  } finally {
    chalk.level = previousLevel;
    console.error = originalError;
  }
  return [...problems];
}

/** Every contract check for the widget in `folder`. */
export function checkWidget(folder: string, def: AnyWidgetDef): string[] {
  let fixtures: WidgetFixture[] = [];
  const problems = [...fileProblems(folder)];
  try {
    fixtures = readFixtures(folder);
  } catch (error) {
    problems.push((error as Error).message);
  }
  return [
    ...problems,
    ...metadataProblems(folder, def),
    ...optionProblems(def),
    ...exampleProblems(def, fixtures),
    ...sourceProblems(folder),
    ...renderProblems(def, fixtures),
  ];
}
