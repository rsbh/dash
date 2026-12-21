/**
 * The checks a widget definition passes, built-in or user: its metadata, its
 * options schema, and its example and fixtures. Each returns problems, empty
 * when it passes. The contract test runs them over src/widgets; the user
 * widget loader runs them on every widget it loads.
 */
import { basename } from 'node:path';
import { z } from 'zod';
import { buildConfigSchema } from '../config/schema.js';
import type { WidgetFixture } from '../devkit/fixtures.js';
import { fixtureOptions } from '../devkit/preview.js';
import { PLATFORMS, type AnyWidgetDef } from './types.js';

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
export function exampleProblems(
  def: AnyWidgetDef,
  fixtures: readonly WidgetFixture[],
  options: { requireDataFixture?: boolean } = {},
): string[] {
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
  if (
    options.requireDataFixture !== false &&
    def.data &&
    !fixtures.some((f) => f.data !== undefined)
  ) {
    problems.push('the widget has a data source, so a fixture needs "data" to show');
  }
  return problems;
}

/** Every check a definition passes: what both built-in and user widgets are held to. */
export function checkWidgetDef(
  folder: string,
  def: AnyWidgetDef,
  fixtures: readonly WidgetFixture[],
  options: { requireDataFixture?: boolean } = {},
): string[] {
  const metadata = metadataProblems(folder, def);
  // The rest reads the schema and the example: not worth running on a shapeless definition.
  if (!def.options || typeof (def.options as { safeParse?: unknown }).safeParse !== 'function') {
    return [...metadata, 'options must be a z schema, such as z.strictObject({ … })'];
  }
  return [...metadata, ...optionProblems(def), ...exampleProblems(def, fixtures, options)];
}
