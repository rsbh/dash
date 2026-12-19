import { defineCommand } from '../cli/command.js';
import { UsageError } from '../cli/errors.js';
import { suggest } from '../cli/suggest.js';
import { PANEL_SIDES, type PanelSide } from '../setup/herdr-layout.js';
import { setupHerdr, type HerdrMode } from '../setup/herdr.js';
import { setupRex } from '../setup/rex.js';
import { formatSteps, type StepRunner } from '../setup/steps.js';
import { createExec, type Exec } from '../terminal/exec.js';
import { terminalSettings } from './open.js';
import { dashArgv } from './pane.js';

export const SETUP_TARGETS = ['herdr', 'rex'] as const;
export type SetupTarget = (typeof SETUP_TARGETS)[number];

export type SetupFlags = { panel?: string; home?: boolean; force?: boolean; print?: boolean };

export type SetupDeps = {
  exec: Exec;
  env: Record<string, string | undefined>;
  dashArgv: readonly string[];
  home?: string;
};

function targetOf(value: string): SetupTarget {
  if ((SETUP_TARGETS as readonly string[]).includes(value)) return value as SetupTarget;
  const close = suggest(value, SETUP_TARGETS);
  throw new UsageError(
    `Unknown terminal: ${value}. Use one of: ${SETUP_TARGETS.join(', ')}`,
    close.length > 0 ? `Did you mean dash setup ${close[0]}?` : undefined,
  );
}

function herdrMode(flags: SetupFlags): HerdrMode {
  if (flags.panel !== undefined && flags.home) throw new UsageError('pick one: --panel or --home');
  if (flags.home) return { kind: 'home' };
  if (flags.panel === undefined) {
    throw new UsageError('say how to show dash: --panel <left|right|top> or --home');
  }
  if (!(PANEL_SIDES as readonly string[]).includes(flags.panel)) {
    throw new UsageError(`--panel is one of ${PANEL_SIDES.join(', ')} (got ${flags.panel})`);
  }
  return { kind: 'panel', side: flags.panel as PanelSide };
}

/** Runs (or, with --print, plans) the setup for `target`. */
export async function runSetup(
  target: string,
  flags: SetupFlags,
  deps: SetupDeps,
): Promise<{ runner: StepRunner; target: SetupTarget; mode: string }> {
  const which = targetOf(target);
  const print = flags.print === true;
  if (which === 'rex') {
    if (flags.panel !== undefined || flags.home || flags.force) {
      throw new UsageError('--panel, --home and --force are for dash setup herdr');
    }
    return { runner: await setupRex(print, deps), target: which, mode: 'home-tab' };
  }
  const mode = herdrMode(flags);
  return {
    runner: await setupHerdr(mode, { force: flags.force === true, print }, deps),
    target: which,
    mode: mode.kind === 'panel' ? `panel-${mode.side}` : 'home',
  };
}

export default defineCommand({
  name: 'setup',
  summary: 'Keep dash one key away: a panel or home view in Herdr, a home tab in Rex',
  usage: 'dash setup <herdr|rex> [--panel <left|right|top> | --home] [--force] [--print]',
  examples: [
    'dash setup herdr --panel left',
    'dash setup herdr --home',
    'dash setup rex',
    'dash setup rex --print',
  ],
  args: [{ name: 'terminal', required: true, description: 'herdr or rex' }],
  flags: {
    panel: {
      type: 'string',
      valueName: '<left|right|top>',
      description: 'Herdr: dock dash on this side, in a new layout dash-panel',
    },
    home: {
      type: 'boolean',
      description: 'Herdr: a new layout dash-home that switches between your tabs and dash',
    },
    force: {
      type: 'boolean',
      description: 'Herdr: rebuild dash-panel or dash-home from the layout shown now',
    },
    print: {
      type: 'boolean',
      description: 'Show the commands and snippets without changing anything',
    },
  },
  run: async ({ args, flags, shared, env }) => {
    const { runner, target, mode } = await runSetup(args[0]!, flags, {
      exec: createExec({ configured: terminalSettings(shared, env).bin, env }),
      env,
      dashArgv: dashArgv(shared),
    });
    return {
      text: formatSteps(runner.steps, runner.print),
      data: { target, mode, printed: runner.print, steps: runner.steps },
    };
  },
});
