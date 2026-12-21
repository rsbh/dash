import { defineCommand, type SharedOptions } from '../cli/command.js';
import { UsageError } from '../cli/errors.js';
import { suggest } from '../cli/suggest.js';
import { displayPath, findConfig } from '../config/paths.js';
import { widgetsDir } from '../config/source.js';
import { detectAdapter } from '../terminal/detect.js';
import { checkUserWidgets, CHECK_SIZE, formatChecks } from '../user-widgets/check.js';
import { loadUserWidgets, type UserWidgetProblem } from '../user-widgets/load.js';
import { scaffoldWidget } from '../user-widgets/scaffold.js';
import { widgetTypes } from '../widgets/registry.js';
import {
  createHost,
  requirementStatus,
  type Host,
  type RequirementStatus,
} from '../widgets/requirements.js';
import type { AnyWidgetDef, Size } from '../widgets/types.js';

type Env = Record<string, string | undefined>;

export type WidgetListing = {
  type: string;
  title: string;
  description: string;
  platforms: readonly string[];
  requires: RequirementStatus[];
  /** Every requirement is met: the widget works on this machine. */
  ready: boolean;
  /** A user widget: the folder it is in. Absent for built-in widgets. */
  folder?: string;
};

/** A user widget that did not load, as `dash widgets` lists it. */
export type BrokenWidgetListing = { type: string; file: string; problem: string };

/** Every widget with its requirements, marked met or missing on `host`. */
export function listWidgets(
  types: readonly AnyWidgetDef[],
  host: Host,
  folders: ReadonlyMap<string, string> = new Map(),
): WidgetListing[] {
  return types.map((def) => {
    const requires = requirementStatus(def, host);
    const folder = folders.get(def.type);
    return {
      type: def.type,
      title: def.title,
      description: def.description,
      platforms: def.platforms,
      requires,
      ready: requires.every((r) => r.met),
      ...(folder === undefined ? {} : { folder }),
    };
  });
}

/** The listing as text: one line per widget, then one per requirement; then broken user widgets. */
export function formatWidgets(
  listing: readonly WidgetListing[],
  broken: readonly BrokenWidgetListing[] = [],
): string {
  const width = Math.max(...listing.map((w) => w.type.length), ...broken.map((b) => b.type.length));
  const lines = listing.map((w) => {
    const mine = w.folder === undefined ? '' : `  (user widget, ${displayPath(w.folder)})`;
    const out = [`${w.type.padEnd(width)}  ${w.description}${mine}`];
    for (const r of w.requires) {
      const mark = r.met ? '✓' : '✗';
      out.push(`${' '.repeat(width)}  ${mark} ${r.name}${r.met ? '' : `: ${r.fix}`}`);
    }
    return out.join('\n');
  });
  for (const b of broken) {
    lines.push(
      `${b.type.padEnd(width)}  ✗ user widget did not load (${displayPath(b.file)}): ${b.problem}`,
    );
  }
  return lines.join('\n');
}

/** The user widgets folder for these options: next to the config. */
export function userWidgetsFolder(shared: SharedOptions, env: Env): string {
  return widgetsDir(findConfig({ explicit: shared.config, env }));
}

export const brokenListing = (p: UserWidgetProblem): BrokenWidgetListing => ({
  type: p.type,
  file: p.file,
  problem: p.message,
});

async function list(shared: SharedOptions, env: Env) {
  const adapter = detectAdapter(env, shared.terminal ?? 'auto');
  const user = await loadUserWidgets(userWidgetsFolder(shared, env));
  const folders = new Map(user.widgets.map((w) => [w.def.type, w.folder]));
  const types = [...widgetTypes, ...user.widgets.map((w) => w.def)];
  const widgets = listWidgets(types, createHost(env, adapter), folders);
  const broken = user.problems.map(brokenListing);
  // --json stays a list of widgets: a broken one is an entry with its problem, never ready.
  return {
    text: formatWidgets(widgets, broken),
    data:
      broken.length === 0 ? widgets : [...widgets, ...broken.map((b) => ({ ...b, ready: false }))],
  };
}

async function create(shared: SharedOptions, env: Env, type: string) {
  const dir = userWidgetsFolder(shared, env);
  const files = await scaffoldWidget(dir, type, widgetTypes);
  const entry = [
    '  - id: ' + type,
    '    type: ' + type,
    '    position: { col: 0, row: 0 }',
    "    options: { command: ['uptime'] }",
  ].join('\n');
  return {
    data: { type, files },
    text: [
      `Wrote ${files.map((f) => displayPath(f)).join(', ')}.`,
      '',
      `Edit ${displayPath(files[0]!)}, then check it: dash widgets check ${type}`,
      'Add it to the widgets: list in your config:',
      '',
      entry,
    ].join('\n'),
  };
}

/** `80x20` → { w: 80, h: 20 }. */
export function parseSize(text: string): Size {
  const match = /^(\d+)x(\d+)$/.exec(text);
  const w = Number(match?.[1]);
  const h = Number(match?.[2]);
  if (!match || w < 4 || h < 3) {
    throw new UsageError(`--size takes columns x rows, such as 60x12 (at least 4x3), not ${text}`);
  }
  return { w, h };
}

async function check(shared: SharedOptions, env: Env, only: string | undefined, size?: string) {
  const dir = userWidgetsFolder(shared, env);
  const checks = await checkUserWidgets(dir, {
    only,
    size: size === undefined ? CHECK_SIZE : parseSize(size),
  });
  if (checks.length === 0) {
    const what = only === undefined ? 'no user widgets' : `no user widget ${only}`;
    return {
      data: checks,
      text: `There are ${what} in ${displayPath(dir)}. Make one: dash widgets new <type>`,
      exitCode: only === undefined ? 0 : 1,
    };
  }
  return {
    data: checks,
    text: formatChecks(checks),
    exitCode: checks.every((c) => c.ok) ? 0 : 1,
  };
}

const ACTIONS = ['list', 'new', 'check'];

export default defineCommand({
  name: 'widgets',
  summary: 'List widgets, or make and check your own (widgets/ next to the config)',
  usage: 'dash widgets [list | new <type> | check [type]] [--size <WxH>] [--json]',
  examples: [
    'dash widgets',
    'dash widgets --json',
    'dash widgets new oncall',
    'dash widgets check oncall',
    'dash widgets check --size 40x8',
  ],
  args: [
    { name: 'action', description: 'list (default), new or check' },
    { name: 'type', description: 'new, check: the user widget type' },
  ],
  flags: {
    size: {
      type: 'string',
      valueName: '<WxH>',
      description: `check: the size to draw at, frame included (default: ${CHECK_SIZE.w}x${CHECK_SIZE.h})`,
    },
  },
  run: ({ args, flags, shared, env }) => {
    const [action = 'list', type] = args;
    switch (action) {
      case 'list':
        if (type !== undefined) throw new UsageError(`Unexpected argument: ${type}`);
        return list(shared, env);
      case 'new':
        if (type === undefined) throw new UsageError('Missing argument: <type>');
        return create(shared, env, type);
      case 'check':
        return check(shared, env, type, flags.size);
      default: {
        const close = suggest(action, ACTIONS);
        throw new UsageError(
          `Unknown action: ${action}`,
          close.length > 0 ? `Did you mean: dash widgets ${close[0]}?` : 'Use list, new or check.',
        );
      }
    }
  },
});
