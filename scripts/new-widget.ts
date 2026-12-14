/**
 * `bun run new-widget <type>`
 *
 * Creates src/widgets/<type>/ from src/widgets/_template/, a working list
 * widget with a fixture, tests and a README, then regenerates the registry
 * and the docs. Refuses a type that is not kebab-case or already exists.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WIDGET_TYPE } from './gen-registry.js';
import { REGENERATE } from './lib.js';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));

/** `weather-now` → `WeatherNow`. */
const pascal = (type: string) => type.replace(/(^|-)(\w)/g, (_, __, c: string) => c.toUpperCase());

/** The template's names, replaced in every file it copies. Longest first. */
function replacements(type: string): [string, string][] {
  const words = type.replaceAll('-', ' ');
  return [
    ['my-widget', type],
    ['MyWidget', pascal(type)],
    ['myWidget', pascal(type).replace(/^\w/, (c) => c.toLowerCase())],
    ['My widget', words.replace(/^\w/, (c) => c.toUpperCase())],
  ];
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

export class NewWidgetError extends Error {}

/** Creates the widget folder. Returns its path, relative to `root`. */
export function createWidget(root: string, type: string): string {
  if (!WIDGET_TYPE.test(type)) {
    throw new NewWidgetError(
      `${JSON.stringify(type)} is not a valid widget type: use kebab-case, like weather or github-prs`,
    );
  }
  const folder = join(root, 'src', 'widgets', type);
  if (existsSync(folder)) {
    throw new NewWidgetError(`${type} already exists (src/widgets/${type}): pick another name`);
  }
  cpSync(join(root, 'src', 'widgets', '_template'), folder, { recursive: true });
  const swaps = replacements(type);
  for (const file of files(folder)) {
    const text = readFileSync(file, 'utf8');
    writeFileSync(
      file,
      swaps.reduce((t, [from, to]) => t.replaceAll(from, to), text),
    );
  }
  return `src/widgets/${type}`;
}

if (import.meta.main) {
  const root = process.env.DASH_GEN_ROOT ?? defaultRoot;
  const argv = process.argv.slice(2);
  const type = argv.find((a) => !a.startsWith('-'));
  if (!type) {
    console.error('Usage: bun run new-widget <type>');
    console.error('  <type> is kebab-case, like weather or github-prs.');
    process.exit(2);
  }
  try {
    const folder = createWidget(root, type);
    const generate = spawnSync(process.execPath, [join(defaultRoot, 'scripts', 'generate.ts')], {
      cwd: root,
      env: { ...process.env, DASH_GEN_ROOT: root },
      stdio: 'inherit',
    });
    if (generate.status !== 0) {
      console.error(
        `${folder} was created, but \`${REGENERATE}\` failed; fix the error and run it again.`,
      );
      process.exit(1);
    }
    console.log(`Created ${folder}.`);
    console.log(`Next:
  bun run widget:dev ${type}       see it, with keys for each state
  bun test ${folder} test/contract  run its tests and the contract checks
Then edit options.ts, data.ts, widget.tsx, the fixtures and README.md; see CONTRIBUTING.md.`);
  } catch (error) {
    if (!(error instanceof NewWidgetError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
