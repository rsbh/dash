import { ADAPTER_SETTINGS, type AdapterSetting } from '../terminal/types.js';
/**
 * The shape of a dash subcommand. Each file in src/commands/ default-exports
 * one `defineCommand(...)`; scripts/gen-subcommands.ts indexes them.
 *
 * Handlers never write to stdout or call process.exit: they return a result
 * (or throw a CliError) and the router prints it in the requested mode.
 */

export type FlagSpec = {
  type: 'boolean' | 'string';
  description: string;
  /** Placeholder shown in help for string flags, e.g. `<path>`. */
  valueName?: string;
};

export type FlagSpecs = Record<string, FlagSpec>;

export type FlagValues<F extends FlagSpecs> = {
  [K in keyof F]?: F[K]['type'] extends 'boolean' ? boolean : string;
};

export type ArgSpec = { name: string; required?: boolean; description: string };

/** Flags every subcommand accepts. */
export type SharedOptions = {
  config?: string;
  projects?: string;
  json: boolean;
  verbose: boolean;
  /**
   * Whether human output may use color: stdout is a TTY (or FORCE_COLOR is 1-3), and neither
   * --no-color, NO_COLOR nor FORCE_COLOR=0 is set.
   */
  color: boolean;
  /** `--yes` was given (only commands with `confirms: true` accept it). */
  yes: boolean;
  /** `--terminal`: the terminal to control, over the config and detection. */
  terminal?: AdapterSetting;
};

export type CommandSummary = { name: string; summary: string; usage: string };

export type CommandContext<F extends FlagSpecs = FlagSpecs> = {
  /** Positional arguments after the command name. */
  args: string[];
  flags: FlagValues<F>;
  shared: SharedOptions;
  stdinIsTTY: boolean;
  /** The environment the command runs in. */
  env: Record<string, string | undefined>;
  /** Progress, warnings and other messages for people: always stderr. */
  log: (message: string) => void;
  /** Every registered command, for `dash help`. */
  commands: readonly AnyCommand[];
  /** Asks a y/N question; see src/cli/confirm.tsx. */
  confirm: (question: string) => Promise<boolean>;
};

export type CommandResult = {
  /** Printed as one JSON document with --json. */
  data?: unknown;
  /** Printed to stdout in human mode. */
  text?: string;
  /**
   * The exit code, after the output is printed: for a command whose answer is
   * itself a failure (doctor finding errors). Default 0; throw a CliError
   * for a command that could not do its job.
   */
  exitCode?: number;
};

export type Command<F extends FlagSpecs = FlagSpecs> = {
  name: string;
  summary: string;
  usage: string;
  examples: string[];
  args?: ArgSpec[];
  /** Allow any number of extra positional arguments. */
  variadic?: boolean;
  flags?: F;
  /** The command may ask for confirmation, so it accepts --yes. */
  confirms?: boolean;
  run: (ctx: CommandContext<F>) => Promise<CommandResult> | CommandResult;
};

// eslint-disable-next-line typescript/no-explicit-any -- commands differ only in their flag types
export type AnyCommand = Command<any>;

export function defineCommand<F extends FlagSpecs = Record<never, FlagSpec>>(
  command: Command<F>,
): Command<F> {
  return command;
}

export const SHARED_FLAGS = {
  config: { type: 'string', valueName: '<path>', description: 'Use this config file' },
  projects: { type: 'string', valueName: '<path>', description: 'Use this projects file' },
  terminal: {
    type: 'string',
    valueName: `<${ADAPTER_SETTINGS.join('|')}>`,
    description: 'Control this terminal instead of the detected one (overrides the config)',
  },
  json: { type: 'boolean', description: 'Print one JSON document to stdout' },
  'no-color': { type: 'boolean', description: 'Do not use colors' },
  verbose: { type: 'boolean', description: 'Print more detail to stderr' },
  help: { type: 'boolean', description: 'Show help for this command' },
} as const satisfies FlagSpecs;

/** Flags only the dashboard (plain `dash`) takes. */
export const DASHBOARD_FLAGS = {
  'no-mouse': {
    type: 'boolean',
    description: 'Leave the mouse to the terminal (overrides the config)',
  },
} as const satisfies FlagSpecs;

export const YES_FLAG = {
  yes: { type: 'boolean', description: 'Do not ask for confirmation' },
} as const satisfies FlagSpecs;
