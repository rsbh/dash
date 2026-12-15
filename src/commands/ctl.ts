import { defineCommand } from '../cli/command.js';
import { CliError, UsageError } from '../cli/errors.js';
import { NOTICE_LEVELS } from '../control/notice.js';
import { ControlError, sendCommand } from '../control/protocol.js';
import { socketPath, type Instance } from '../control/registry.js';
import { runtimeDir } from '../control/runtime.js';
import { answeringInstances, pickInstance } from '../control/target.js';
import { terminalAdapter } from '../terminal/index.js';
import type { PaneRef } from '../terminal/types.js';
import { terminalSettings } from './open.js';

/** Each command: its arguments as `dash ctl help` shows them, and how they become a request. */
const COMMANDS = {
  list: { usage: 'list', summary: 'The running dashboards' },
  status: { usage: 'status', summary: 'Widgets and their states, focus, zoom, theme' },
  focus: { usage: 'focus <widget>', summary: 'Move the focus to a widget' },
  zoom: { usage: 'zoom [widget]', summary: 'Show one widget over the whole dashboard' },
  unzoom: { usage: 'unzoom', summary: 'Back to the grid' },
  select: {
    usage: 'select <widget> <key>',
    summary: 'Select a row: ENG-123, owner/repo#42, a project id',
  },
  refresh: { usage: 'refresh [widget]', summary: 'Reload one widget, or all of them' },
  theme: { usage: 'theme <name>', summary: 'Switch the theme for this session' },
  reload: { usage: 'reload', summary: 'Read the config, projects and themes again' },
  notify: { usage: 'notify <text>', summary: 'Show a note on the dashboard (--level, --ttl)' },
  quit: { usage: 'quit', summary: 'Quit that dashboard' },
} as const;
type Sub = keyof typeof COMMANDS;
const SUBS = Object.keys(COMMANDS) as Sub[];

export type CtlFlags = { instance?: string; level?: string; ttl?: string };
export type CtlDeps = {
  dir: string;
  adapterId: string;
  /** The caller's pane and its tab or window, for picking the dashboard beside it. */
  caller: () => Promise<PaneRef | undefined>;
};

/** The request a command line makes, or a usage error. */
export function requestOf(
  args: readonly string[],
  flags: CtlFlags,
): { cmd: Sub; args: Record<string, unknown> } {
  const [sub, ...rest] = args;
  if (sub === undefined || !SUBS.includes(sub as Sub)) {
    throw new UsageError(
      sub === undefined ? 'give a command' : `dash ctl does not know ${sub}`,
      `Commands: ${SUBS.join(', ')}`,
    );
  }
  const cmd = sub as Sub;
  const wrong = () => new UsageError(`usage: dash ctl ${COMMANDS[cmd].usage}`);
  const count = (min: number, max: number) => {
    if (rest.length < min || rest.length > max) throw wrong();
  };
  if ((flags.level !== undefined || flags.ttl !== undefined) && cmd !== 'notify') {
    throw new UsageError('--level and --ttl are for notify');
  }
  switch (cmd) {
    case 'focus':
      count(1, 1);
      return { cmd, args: { widget: rest[0] } };
    case 'zoom':
    case 'refresh':
      count(0, 1);
      return { cmd, args: rest[0] === undefined ? {} : { widget: rest[0] } };
    case 'select':
      count(2, 2);
      return { cmd, args: { widget: rest[0], key: rest[1] } };
    case 'theme':
      count(1, 1);
      return { cmd, args: { name: rest[0] } };
    case 'notify': {
      if (rest.length === 0) throw wrong();
      if (
        flags.level !== undefined &&
        !(NOTICE_LEVELS as readonly string[]).includes(flags.level)
      ) {
        throw new UsageError(`--level is one of ${NOTICE_LEVELS.join(', ')}`);
      }
      return {
        cmd,
        args: {
          text: rest.join(' '),
          ...(flags.level !== undefined ? { level: flags.level } : {}),
          ...(flags.ttl !== undefined ? { ttl: flags.ttl } : {}),
        },
      };
    }
    default:
      count(0, 0);
      return { cmd, args: {} };
  }
}

type Status = {
  theme: string;
  focused: string | null;
  zoomed: string | null;
  widgets: { id: string; type: string; title: string; state: string }[];
  issues: string[];
};

function statusText(instance: Instance, status: Status): string {
  const width = Math.max(0, ...status.widgets.map((w) => w.id.length));
  return [
    `dash ${instance.id}: theme ${status.theme}, focus ${status.focused ?? 'none'}` +
      (status.zoomed ? `, zoomed ${status.zoomed}` : ''),
    ...status.widgets.map(
      (w) =>
        `  ${w.id.padEnd(width)}  ${w.state.padEnd(7)}  ${w.type}${w.title !== w.type ? ` (${w.title})` : ''}`,
    ),
    ...status.issues.map((issue) => `  ! ${issue}`),
  ].join('\n');
}

function resultText(cmd: Sub, instance: Instance, result: Record<string, unknown>): string {
  switch (cmd) {
    case 'status':
      return statusText(instance, result as unknown as Status);
    case 'focus':
      return `Focused ${String(result.focused)}`;
    case 'zoom':
      return `Zoomed ${String(result.zoomed)}`;
    case 'unzoom':
      return 'Back to the grid';
    case 'select':
      return `Selected ${String(result.selected)} in ${String(result.widget)}`;
    case 'refresh': {
      const ids = result.refreshed as string[];
      return ids.length > 0 ? `Refreshing ${ids.join(', ')}` : 'Nothing to refresh';
    }
    case 'theme':
      return `Theme ${String(result.theme)}, for this session`;
    case 'reload':
      return 'Reloading the config, projects and themes';
    case 'notify':
      return `Shown for ${Number(result.ttlMs) / 1000} s`;
    case 'quit':
      return `dash ${instance.id} is quitting`;
    default:
      return '';
  }
}

const asCliError = (error: unknown) =>
  error instanceof ControlError ? new CliError(error.code, error.message) : error;

/** Runs one `dash ctl` command against the dashboard it targets. */
export async function runCtl(
  args: readonly string[],
  flags: CtlFlags,
  deps: CtlDeps,
): Promise<{ text: string; data: unknown }> {
  const request = requestOf(args, flags);
  const instances = await answeringInstances(deps.dir);
  if (request.cmd === 'list') {
    return {
      data: instances,
      text:
        instances.length === 0
          ? 'No dash is running: open one beside you with dash pane'
          : instances
              .map(
                (i) =>
                  `${i.id}  ${i.adapter}  pane ${i.pane ?? '?'}  ${i.adapter === 'rex' ? 'window' : 'tab'} ${i.group ?? '?'}  since ${i.startedAt}`,
              )
              .join('\n'),
    };
  }
  try {
    const caller =
      flags.instance === undefined ? await deps.caller().catch(() => undefined) : undefined;
    const instance = pickInstance(instances, {
      explicit: flags.instance,
      group: caller?.tab,
      adapter: deps.adapterId,
    });
    const result = (await sendCommand(
      socketPath(deps.dir, instance.id),
      request.cmd,
      request.args,
    )) as Record<string, unknown>;
    return {
      data: { instance: instance.id, ...result },
      text: resultText(request.cmd, instance, result),
    };
  } catch (error) {
    throw asCliError(error);
  }
}

export default defineCommand({
  name: 'ctl',
  summary: 'Control a running dash: status, focus, zoom, select, notify, quit…',
  usage: `dash ctl <command> [args] [--instance <id>]\n\nCommands:\n${SUBS.map(
    (s) => `  ${COMMANDS[s].usage.padEnd(22)} ${COMMANDS[s].summary}`,
  ).join('\n')}`,
  examples: [
    'dash ctl status --json',
    'dash ctl zoom reviews',
    'dash ctl select board ENG-123',
    'dash ctl notify "PR #42 is ready for review" --level success',
    'dash ctl quit',
  ],
  args: [
    { name: 'command', required: true, description: SUBS.join(', ') },
    { name: 'args', description: "The command's arguments" },
  ],
  variadic: true,
  flags: {
    instance: {
      type: 'string',
      valueName: '<id>',
      description:
        'Control this dashboard (dash ctl list); default: the one beside you, else the newest',
    },
    level: {
      type: 'string',
      valueName: `<${NOTICE_LEVELS.join('|')}>`,
      description: "notify: the note's level (default info)",
    },
    ttl: {
      type: 'string',
      valueName: '<duration>',
      description: 'notify: how long it shows (default 10s)',
    },
  },
  run: async ({ args, flags, shared, env }) => {
    const adapter = terminalAdapter(terminalSettings(shared, env), env);
    return runCtl(args, flags, {
      dir: runtimeDir(env),
      adapterId: adapter.id,
      caller: () => adapter.callerPane(),
    });
  },
});
