/**
 * Generates the reference parts of each widget's README.md, between markers,
 * and copies the README to docs/widgets/<type>.md:
 *
 *   <!-- options:start --> … <!-- options:end -->   options table, from the schema
 *   <!-- example:start --> … <!-- example:end -->   config example, from `example`
 *   <!-- requires:start --> … <!-- requires:end --> requirements, from `requires`
 *
 * Everything outside the markers is written by hand. docs/widgets/README.md
 * lists every widget.
 */
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { Document, isMap } from 'yaml';
import { z, type ZodType } from 'zod';
import type { AnyWidgetDef } from '../src/widgets/types.js';
import { widgetFolders } from './gen-registry.js';
import { format, REGENERATE, type GeneratedFile } from './lib.js';

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  default?: unknown;
  description?: string;
};

export type OptionDoc = {
  name: string;
  type: string;
  /** The default as YAML-ish text; undefined when the option is required or has none. */
  default?: string;
  required: boolean;
  description?: string;
};

function typeName(schema: JsonSchema): string {
  if (schema.enum) return schema.enum.map((v) => `\`${String(v)}\``).join(' or ');
  if (schema.const !== undefined) return `\`${String(schema.const)}\``;
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return union.map(typeName).join(' or ');
  if (schema.type === 'array') return `list of ${schema.items ? typeName(schema.items) : 'values'}`;
  if (schema.type === 'integer') return 'whole number';
  if (Array.isArray(schema.type)) return schema.type.join(' or ');
  return schema.type ?? 'any';
}

/** Every top-level option of a widget schema, in order. */
export function optionDocs(schema: ZodType): OptionDoc[] {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  const required = new Set(json.required ?? []);
  return Object.entries(json.properties ?? {}).map(([name, prop]) => ({
    name,
    type: typeName(prop),
    default: prop.default === undefined ? undefined : `\`${JSON.stringify(prop.default)}\``,
    required: required.has(name),
    description: prop.description,
  }));
}

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

/** The options table for a README. */
export function optionsTable(schema: ZodType): string {
  const options = optionDocs(schema);
  if (options.length === 0) return 'This widget has no options.';
  return [
    '| Option | Type | Default | Description |',
    '| --- | --- | --- | --- |',
    ...options.map(
      (o) =>
        `| \`${o.name}\` | ${cell(o.type)} | ${o.required ? 'required' : cell(o.default ?? '')} | ${cell(o.description ?? '')} |`,
    ),
  ].join('\n');
}

export function exampleBlock(def: AnyWidgetDef): string {
  const { position, title, refresh, options } = def.example;
  const entry = { id: def.type, type: def.type, title, position, refresh, options };
  const widget = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
  const doc = new Document({ widgets: [widget] });
  // `position: { col: 0, row: 0 }` on one line, as in the config docs.
  const node = doc.getIn(['widgets', 0, 'position'], true);
  if (isMap(node)) node.flow = true;
  return ['```yaml', doc.toString().trim(), '```'].join('\n');
}

const PLATFORM_NAMES: Record<string, string> = { darwin: 'macOS', linux: 'Linux' };
const ADAPTER_NAMES: Record<string, string> = { rex: 'Rex', herdr: 'Herdr' };

const code = (items: readonly string[]) => items.map((i) => `\`${i}\``).join(', ');

export function requirementsList(def: AnyWidgetDef): string {
  const lines = [`- Platforms: ${def.platforms.map((p) => PLATFORM_NAMES[p] ?? p).join(', ')}`];
  const { bins = [], env = [], adapters = [] } = def.requires;
  if (bins.length > 0) lines.push(`- Programs on PATH: ${code(bins)}`);
  if (env.length > 0) lines.push(`- Environment variables: ${code(env)}`);
  if (adapters.length > 0) {
    lines.push(`- Terminal: ${adapters.map((a) => ADAPTER_NAMES[a] ?? a).join(' or ')}`);
  }
  if (lines.length === 1) lines.push('- Nothing else: no programs, keys or terminal.');
  return lines.join('\n');
}

const SECTIONS = {
  options: (def: AnyWidgetDef) => optionsTable(def.options),
  example: exampleBlock,
  requires: requirementsList,
} as const;

/** Replaces the text between each pair of markers in `readme`. */
export function fillReadme(readme: string, def: AnyWidgetDef, file: string): string {
  let result = readme;
  for (const [name, render] of Object.entries(SECTIONS)) {
    const pattern = new RegExp(`(<!-- ${name}:start -->)[\\s\\S]*?(<!-- ${name}:end -->)`);
    if (!pattern.test(result)) {
      throw new Error(`${file} needs the markers <!-- ${name}:start --> and <!-- ${name}:end -->`);
    }
    result = result.replace(
      pattern,
      (_, start: string, end: string) => `${start}\n\n${render(def)}\n\n${end}`,
    );
  }
  return result;
}

/**
 * Rewrites relative Markdown links in a widget's README (written from
 * src/widgets/<type>/) so they still work from docs/widgets/<type>.md.
 */
export function rebaseLinks(markdown: string, type: string): string {
  return markdown.replaceAll(/\]\(([^)\s]+)\)/g, (link, target: string) => {
    if (/^(?:[a-z][a-z+.-]*:|#|\/)/i.test(target)) return link;
    const [path = '', anchor] = target.split('#');
    const fromRepo = posix.join('src/widgets', type, path);
    const rebased = posix.relative('docs/widgets', fromRepo);
    return `](${rebased}${anchor === undefined ? '' : `#${anchor}`})`;
  });
}

function indexPage(defs: AnyWidgetDef[]): string {
  return [
    `<!-- Generated by scripts/gen-widget-docs.ts. Do not edit: run \`${REGENERATE}\`. -->`,
    '',
    '# Widgets',
    '',
    'Every widget dash ships with. Add one to `widgets:` in the config (see [config.md](../config.md));',
    'run `dash widgets` to see which ones this machine can run. To write a widget, see',
    '[CONTRIBUTING.md](../../CONTRIBUTING.md).',
    '',
    '| Type | Description | Needs |',
    '| --- | --- | --- |',
    ...defs.map((d) => {
      const { bins = [], env = [], adapters = [] } = d.requires;
      const needs = [...bins, ...env, ...adapters.map((a) => ADAPTER_NAMES[a] ?? a)];
      return `| [\`${d.type}\`](${d.type}.md) | ${cell(d.description)} | ${needs.map((n) => `\`${n}\``).join(', ')} |`;
    }),
    '',
  ].join('\n');
}

export async function generate(root: string): Promise<GeneratedFile[]> {
  const files: GeneratedFile[] = [];
  const defs: AnyWidgetDef[] = [];
  for (const type of widgetFolders(root)) {
    const folder = join(root, 'src', 'widgets', type);
    const module = (await import(join(folder, 'index.ts'))) as { default?: AnyWidgetDef };
    const def = module.default;
    if (!def?.type)
      throw new Error(`src/widgets/${type}/index.ts must default-export defineWidget({ … })`);
    defs.push(def);
    const readmePath = `src/widgets/${type}/README.md`;
    let readme: string;
    try {
      readme = readFileSync(join(root, readmePath), 'utf8');
    } catch {
      throw new Error(`${readmePath} is missing: every widget needs one`);
    }
    const filled = format(readmePath, fillReadme(readme, def, readmePath), root);
    files.push({ path: readmePath, content: filled });
    files.push({
      path: `docs/widgets/${type}.md`,
      content: `<!-- Generated from ${readmePath} by scripts/gen-widget-docs.ts. Edit that file, then run \`${REGENERATE}\`. -->\n\n${rebaseLinks(filled, type)}`,
    });
  }
  files.push({
    path: 'docs/widgets/README.md',
    content: format('docs/widgets/README.md', indexPage(defs), root),
  });
  return files;
}
