import { basename, resolve } from 'node:path';
import { defineCommand, type SharedOptions } from '../cli/command.js';
import { CliError, UsageError } from '../cli/errors.js';
import { sendCommand } from '../control/protocol.js';
import { listInstances, newInstanceId, socketPath } from '../control/registry.js';
import { runtimeDir } from '../control/runtime.js';
import { answeringInstances, instanceHere } from '../control/target.js';
import { terminalAdapter } from '../terminal/index.js';
import type { SplitDirection, TerminalAdapter } from '../terminal/types.js';
import { terminalSettings } from './open.js';

const DIRECTIONS = ['right', 'left', 'below', 'above'] as const satisfies readonly SplitDirection[];
export type Placement = SplitDirection | 'tab';

export type PaneFlags = Partial<Record<Placement, boolean>> & {
  size?: string;
  focus?: boolean;
  new?: boolean;
};

export type PaneDeps = {
  adapter: TerminalAdapter;
  /** The runtime folder, where running dashboards register. */
  dir: string;
  /** How to start dash: the program and its arguments. */
  dashArgv: readonly string[];
  cwd: string;
  /** The user's login shell (`$SHELL`), which gives a Herdr pane their environment. */
  shell?: string;
  newId?: () => string;
  /** Resolves when the new dashboard registered, false after a while. */
  waitFor?: (id: string) => Promise<boolean>;
  /** The new dashboard's size in cells, as it sees it (it answers `status`). */
  sizeOf?: (id: string) => Promise<{ columns: number; rows: number }>;
};

export type PaneOutcome = {
  outcome: 'opened' | 'reused';
  instance: string;
  pane: string | null;
  placement: Placement | null;
  /** Whether the new dashboard answered in time (it registers once it listens). */
  started?: boolean;
  note?: string;
  text: string;
};

const START_WAIT_MS = 5000;

/** Polls the registry until `id` is there, for up to 5 s. */
export const waitForInstance =
  (dir: string, timeoutMs = START_WAIT_MS) =>
  async (id: string): Promise<boolean> => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (listInstances(dir).some((i) => i.id === id)) return true;
      await new Promise((done) => setTimeout(done, 100));
    }
    return false;
  };

/** A running dashboard's size, from its `status`. */
const dashSize = (dir: string) => async (id: string) => {
  const status = (await sendCommand(socketPath(dir, id), 'status')) as {
    size: { columns: number; rows: number };
  };
  return status.size;
};

function placementOf(flags: PaneFlags): Placement {
  const given = ([...DIRECTIONS, 'tab'] as const).filter((p) => flags[p]);
  if (given.length > 1) {
    throw new UsageError(`pick one place: ${given.map((p) => `--${p}`).join(' or ')}`);
  }
  return given[0] ?? 'right';
}

function sizeOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d{1,2})%?$/.exec(value.trim());
  const size = match ? Number(match[1]) : NaN;
  if (!(size >= 10 && size <= 90)) {
    throw new UsageError(`--size is a percentage from 10 to 90, such as 40 (got ${value})`);
  }
  return size;
}

/**
 * Opens dash beside the caller's pane (or in a new tab), unless one already
 * runs in the caller's tab or window: then reports that one (focusing it with
 * `focus`), unless `new`. Focus stays with the caller by default.
 */
export async function runPane(flags: PaneFlags, deps: PaneDeps): Promise<PaneOutcome> {
  const placement = placementOf(flags);
  const size = sizeOf(flags.size);
  if (size !== undefined && placement === 'tab') {
    throw new UsageError('--size is for a pane beside you, not --tab');
  }
  const { adapter } = deps;
  if (adapter.id === 'none') {
    throw new CliError(
      'needs_terminal',
      'dash pane needs Rex or Herdr: run it in a Rex or Herdr pane (or pass --terminal)',
    );
  }
  const where = adapter.id === 'rex' ? 'window' : 'tab';
  const caller = await adapter.callerPane();
  if (!flags.new) {
    const running = instanceHere(await answeringInstances(deps.dir), {
      group: caller?.tab,
      adapter: adapter.id,
    });
    if (running) {
      if (flags.focus && running.pane) {
        await adapter.focus({ kind: 'pane', adapter: adapter.id, id: running.pane });
      }
      return {
        outcome: 'reused',
        instance: running.id,
        pane: running.pane ?? null,
        placement: null,
        text: `dash ${running.id} already runs in this ${where}${flags.focus ? ', focused' : ''} (--new opens another)`,
      };
    }
  }
  const id = (deps.newId ?? newInstanceId)();
  // The new dashboard takes this id, so the result can name it, and registers
  // in our runtime folder, where we wait for it, whatever its pane's environment.
  const program = [
    '/usr/bin/env',
    `DASH_INSTANCE=${id}`,
    `DASH_RUNTIME_DIR=${deps.dir}`,
    ...deps.dashArgv,
  ];
  // A Herdr pane starts with Herdr's environment, not the user's: a login
  // shell reads their startup files (API keys set in ~/.zshenv, say). Rex
  // already runs commands in the login shell's environment.
  const shell = deps.shell || '/bin/sh';
  // fish has no "$@": its -c command gets the arguments as $argv.
  const argv =
    adapter.id !== 'herdr'
      ? program
      : basename(shell) === 'fish'
        ? [shell, '-l', '-c', 'exec $argv', ...program]
        : [shell, '-l', '-c', 'exec "$@"', 'dash', ...program];
  const focus = flags.focus ?? false;
  const waitFor = deps.waitFor ?? waitForInstance(deps.dir);
  // Herdr sizes the pane by measuring it: the new dashboard knows its size.
  const measure = async () => {
    if (!(await waitFor(id))) throw new Error('dash did not start in time');
    return (deps.sizeOf ?? dashSize(deps.dir))(id);
  };
  const pane =
    placement === 'tab'
      ? await adapter.openTab({ name: 'dash', cwd: deps.cwd, argv, focus })
      : await adapter.split({ direction: placement, size, measure, cwd: deps.cwd, argv, focus });
  const note = 'note' in pane && typeof pane.note === 'string' ? pane.note : undefined;
  const started = await waitFor(id);
  const place = {
    tab: 'in a new tab',
    right: 'on the right',
    left: 'on the left',
    below: 'below',
    above: 'above',
  }[placement];
  return {
    outcome: 'opened',
    instance: id,
    pane: pane.id,
    placement,
    started,
    ...(note ? { note } : {}),
    text:
      `Opened dash ${id} ${place}` +
      (started ? '' : ': it has not answered yet, so dash ctl may not find it for a moment') +
      (note ? ` (${note})` : ''),
  };
}

/**
 * The dash program to run in the new pane, with the flags that chose this
 * config, projects file and terminal (paths made absolute: the pane may start
 * elsewhere).
 */
export function dashArgv(shared: SharedOptions, cwd = process.cwd()): string[] {
  const script = process.argv[1];
  const program =
    script && /\.[cm]?[jt]sx?$/.test(script) ? [process.execPath, script] : [process.execPath];
  return [
    ...program,
    ...(shared.config !== undefined ? ['--config', resolve(cwd, shared.config)] : []),
    ...(shared.projects !== undefined ? ['--projects', resolve(cwd, shared.projects)] : []),
    ...(shared.terminal !== undefined ? ['--terminal', shared.terminal] : []),
  ];
}

export default defineCommand({
  name: 'pane',
  summary: 'Open dash in a pane beside yours (Rex or Herdr), or show the one already there',
  usage: 'dash pane [--right|--left|--below|--above|--tab] [--size <percent>] [--focus] [--new]',
  examples: [
    'dash pane',
    'dash pane --below --size 40',
    'dash pane --tab --focus',
    'dash pane --json',
  ],
  flags: {
    right: { type: 'boolean', description: 'To the right of your pane (the default)' },
    left: { type: 'boolean', description: 'To the left of your pane' },
    below: { type: 'boolean', description: 'Below your pane' },
    above: { type: 'boolean', description: 'Above your pane' },
    tab: { type: 'boolean', description: 'In a new tab instead' },
    size: {
      type: 'string',
      valueName: '<percent>',
      description: "The new pane's share of the space, 10-90 (default: half)",
    },
    focus: {
      type: 'boolean',
      description: 'Move the keyboard to dash (default: it stays with you)',
    },
    new: { type: 'boolean', description: 'Open another even if dash already runs beside you' },
  },
  run: async ({ flags, shared, env }) => {
    const { text, ...data } = await runPane(flags, {
      adapter: terminalAdapter(terminalSettings(shared, env), env),
      dir: runtimeDir(env),
      dashArgv: dashArgv(shared),
      cwd: process.cwd(),
      shell: env.SHELL,
    });
    return { text, data };
  },
});
