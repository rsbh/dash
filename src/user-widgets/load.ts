/**
 * User widgets: `<widgets>/<type>/widget.js`, next to the config. Each is
 * imported afresh when it changed, called with dash's widget API, and held to
 * the checks built-in widgets pass. A widget that fails is left out with a
 * problem naming its folder; the others load.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WidgetFixture } from '../devkit/fixtures.js';
import { PROJECT_ID } from '../projects/schema.js';
import { checkWidgetDef } from '../widgets/check.js';
import { widgetTypes } from '../widgets/registry.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import { USER_WIDGET_APIS, userWidgetApi } from './api.js';

export const USER_WIDGET_FILE = 'widget.js';
export const USER_WIDGET_FIXTURE = 'fixture.json';

/** A user widget that loaded: its definition and where it lives. */
export type UserWidget = { def: AnyWidgetDef; folder: string; fixture?: WidgetFixture };
/** A user widget left out, by its folder name, and why. */
export type UserWidgetProblem = { type: string; file: string; message: string };
export type UserWidgets = { widgets: UserWidget[]; problems: UserWidgetProblem[] };

/** How long one widget may take to import and define itself. */
const LOAD_TIMEOUT_MS = 5000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** The folder's fixture.json, as a fixture named after it; undefined when there is none. */
async function readFixture(folder: string): Promise<WidgetFixture | undefined> {
  let text: string;
  try {
    text = await readFile(join(folder, USER_WIDGET_FIXTURE), 'utf8');
  } catch {
    return undefined;
  }
  const json = JSON.parse(text) as { options?: Record<string, unknown>; data?: unknown };
  return { name: USER_WIDGET_FIXTURE, options: json.options, data: json.data };
}

/** Loads one widget folder: its definition, or why it cannot be used. */
async function loadOne(
  folder: string,
  type: string,
  builtins: readonly AnyWidgetDef[],
  timeoutMs: number,
): Promise<UserWidget | string> {
  if (!PROJECT_ID.test(type)) return `the folder name must be kebab-case, like on-call`;
  const file = join(folder, USER_WIDGET_FILE);
  let info;
  try {
    info = await stat(file);
  } catch {
    return `there is no ${USER_WIDGET_FILE}: dash widgets new ${type} makes one`;
  }
  let module: { default?: unknown };
  try {
    // A new URL per version of the file, so an edit is not served from the module cache.
    const url = `${pathToFileURL(file).href}?v=${info.mtimeMs}-${info.size}`;
    module = (await withTimeout(import(url), timeoutMs, 'loading it')) as { default?: unknown };
  } catch (error) {
    return `it does not load: ${messageOf(error)}`;
  }
  if (typeof module.default !== 'function') {
    return 'its default export must be a function: export default (api) => api.defineWidget({ … })';
  }
  let def: AnyWidgetDef & { api?: unknown };
  try {
    def = (module.default as (api: unknown) => AnyWidgetDef)(userWidgetApi);
  } catch (error) {
    return `its exported function threw: ${messageOf(error)}`;
  }
  if (!def || typeof def !== 'object')
    return 'its exported function must return a widget definition';
  if (!(USER_WIDGET_APIS as readonly unknown[]).includes(def.api)) {
    const offered = USER_WIDGET_APIS.join(', ');
    if (def.api === undefined) return `it does not say which API it uses: add api: ${offered}`;
    return typeof def.api === 'number' && def.api > Math.max(...USER_WIDGET_APIS)
      ? `it needs widget API ${def.api}, and this dash offers ${offered}: update dash`
      : `it uses widget API ${String(def.api)}, and this dash offers ${offered}`;
  }
  if (builtins.some((b) => b.type === def.type)) {
    return `${def.type} is a built-in widget type: rename the folder and the type`;
  }
  let fixture: WidgetFixture | undefined;
  try {
    fixture = await readFixture(folder);
  } catch (error) {
    return `${USER_WIDGET_FIXTURE} is not valid JSON: ${messageOf(error)}`;
  }
  const problems = checkWidgetDef(folder, def, fixture ? [fixture] : [], {
    requireDataFixture: false,
  });
  if (problems.length > 0) return problems.join('; ');
  return { def, folder, fixture };
}

/** Every widget in `dir`, and the problems of those left out. No folder: none, no problems. */
export async function loadUserWidgets(
  dir: string,
  options: { builtins?: readonly AnyWidgetDef[]; timeoutMs?: number; only?: string } = {},
): Promise<UserWidgets> {
  const builtins = options.builtins ?? widgetTypes;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return { widgets: [], problems: [] };
  }
  const folders = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .filter((name) => options.only === undefined || name === options.only)
    .toSorted();
  const results = await Promise.all(
    folders.map((type) =>
      loadOne(join(dir, type), type, builtins, options.timeoutMs ?? LOAD_TIMEOUT_MS),
    ),
  );
  const loaded: UserWidgets = { widgets: [], problems: [] };
  results.forEach((result, i) => {
    const type = folders[i]!;
    if (typeof result === 'string') {
      loaded.problems.push({
        type,
        file: join(dir, type, USER_WIDGET_FILE),
        message: result,
      });
    } else loaded.widgets.push(result);
  });
  return loaded;
}

/** The widgets folder for a config folder. */
export const userWidgetsDir = (configDir: string) => join(configDir, 'widgets');
