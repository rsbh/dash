import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import {
  DASHBOARD_FLAGS,
  SHARED_FLAGS,
  YES_FLAG,
  type AnyCommand,
  type FlagSpecs,
  type SharedOptions,
} from './command.js';
import { confirm } from './confirm.js';
import { CliError, EXIT_OK, UsageError } from './errors.js';
import { commandHelpData, formatCommandHelp, formatTopHelp, topHelpData } from './help.js';
import { suggest } from './suggest.js';
import { ADAPTER_SETTINGS, isAdapterSetting, type AdapterSetting } from '../terminal/types.js';

export type RouterIO = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  stderrIsTTY: boolean;
  env: Record<string, string | undefined>;
  version: string;
  commands: readonly AnyCommand[];
  /** Answers confirmations in a terminal. Defaults to an Ink y/N prompt. */
  ask?: (question: string) => Promise<boolean>;
};

export type RouteOutcome =
  | { kind: 'exit'; code: number }
  /** No command: the caller opens the dashboard with these options. */
  | { kind: 'tui'; shared: SharedOptions; mouse: boolean };

function toParseOptions(flags: FlagSpecs): ParseArgsOptionsConfig {
  return Object.fromEntries(
    Object.entries(flags).map(([name, spec]) => [name, { type: spec.type }]),
  );
}

/** Turns util.parseArgs errors into short usage messages. */
function parseOrThrow(args: string[], flags: FlagSpecs, allowPositionals: boolean) {
  try {
    return parseArgs({ args, options: toParseOptions(flags), strict: true, allowPositionals });
  } catch (error) {
    const code = (error as { code?: string }).code;
    const message = (error as Error).message;
    const option = /'(-[^' ]+)/.exec(message)?.[1];
    if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      throw new UsageError(`Unknown option: ${option ?? message}`);
    }
    if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
      throw new UsageError(option ? `Option ${option} needs a value` : message);
    }
    if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      const extra = /'([^']+)'/.exec(message)?.[1] ?? '';
      throw new UsageError(`Unexpected argument: ${extra}`);
    }
    throw error;
  }
}

/** `--terminal`, checked against the adapters dash has. */
function terminalOption(value: unknown): AdapterSetting | undefined {
  if (typeof value !== 'string') return undefined;
  if (isAdapterSetting(value)) return value;
  const close = suggest(value, ADAPTER_SETTINGS);
  throw new UsageError(
    `Unknown terminal: ${value}. Use one of: ${ADAPTER_SETTINGS.join(', ')}`,
    close.length > 0 ? `Did you mean --terminal ${close[0]}?` : undefined,
  );
}

function sharedOptions(values: Record<string, unknown>, io: RouterIO): SharedOptions {
  // FORCE_COLOR=0 turns colors off in chalk (and so in Ink); treat it like NO_COLOR.
  const noColor =
    values['no-color'] === true || (io.env.NO_COLOR ?? '') !== '' || io.env.FORCE_COLOR === '0';
  return {
    config: values.config as string | undefined,
    projects: values.projects as string | undefined,
    json: values.json === true,
    verbose: values.verbose === true,
    color: (io.stdoutIsTTY || /^[123]$/.test(io.env.FORCE_COLOR ?? '')) && !noColor,
    yes: values.yes === true,
    terminal: terminalOption(values.terminal),
  };
}

function printError(
  error: unknown,
  io: RouterIO,
  json: boolean,
  verbose: boolean,
  command?: AnyCommand,
) {
  const cliError =
    error instanceof CliError
      ? error
      : new CliError('internal', error instanceof Error ? error.message : String(error));
  if (json) {
    const payload: { error: Record<string, unknown> } = {
      error: { code: cliError.code, message: cliError.message },
    };
    if (cliError instanceof UsageError && cliError.hint) payload.error.hint = cliError.hint;
    io.stderr(`${JSON.stringify(payload)}\n`);
  } else {
    const lines = [`dash: ${cliError.message}`];
    if (cliError instanceof UsageError) {
      if (cliError.hint) lines.push(cliError.hint);
      if (command)
        lines.push(`Usage: ${command.usage}`, `Run \`dash help ${command.name}\` for details.`);
      else lines.push('Run `dash --help` for usage.');
    }
    io.stderr(`${lines.join('\n')}\n`);
  }
  if (verbose && !(error instanceof CliError) && error instanceof Error && error.stack) {
    io.stderr(`${error.stack}\n`);
  }
  return cliError.exitCode;
}

/**
 * Whether `flag` was given as an option, for when parsing failed and there are
 * no parsed values. Tokens after `--` are positional arguments, not options.
 */
function hasFlag(args: readonly string[], flag: string): boolean {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).includes(flag);
}

/** Prints a result as JSON or as text. */
function print(io: RouterIO, json: boolean, result: { data?: unknown; text?: string }) {
  if (json) io.stdout(`${JSON.stringify(result.data ?? null, null, 2)}\n`);
  else if (result.text !== undefined) {
    io.stdout(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
  }
}

async function runTopLevel(argv: string[], io: RouterIO): Promise<RouteOutcome> {
  let json = hasFlag(argv, '--json');
  let verbose = hasFlag(argv, '--verbose');
  try {
    const flags = {
      ...SHARED_FLAGS,
      ...DASHBOARD_FLAGS,
      version: { type: 'boolean', description: '' },
    } as FlagSpecs;
    const { values, positionals } = parseOrThrow(argv, flags, true);
    json = values.json === true;
    verbose = values.verbose === true;
    if (positionals.length > 0) {
      const name = positionals[0]!;
      throw new UsageError(
        `Unexpected argument: ${name}`,
        io.commands.some((c) => c.name === name)
          ? `Put the command first: dash ${name} ${argv.filter((a) => a !== name).join(' ')}`.trimEnd()
          : undefined,
      );
    }
    if (values.help === true) {
      print(io, json, { text: formatTopHelp(io.commands), data: topHelpData(io.commands) });
      return { kind: 'exit', code: EXIT_OK };
    }
    if (values.version === true) {
      print(io, json, { text: io.version, data: { version: io.version } });
      return { kind: 'exit', code: EXIT_OK };
    }
    return { kind: 'tui', shared: sharedOptions(values, io), mouse: values['no-mouse'] !== true };
  } catch (error) {
    return { kind: 'exit', code: printError(error, io, json, verbose) };
  }
}

/** Parses argv (without node and script path) and runs the matching command. */
export async function runCli(argv: string[], io: RouterIO): Promise<RouteOutcome> {
  const [name, ...rest] = argv;
  if (name === undefined || name.startsWith('-')) return runTopLevel(argv, io);

  let json = hasFlag(rest, '--json');
  let verbose = hasFlag(rest, '--verbose');
  const command = io.commands.find((c) => c.name === name);
  if (!command) {
    const matches = suggest(
      name,
      io.commands.map((c) => c.name),
    );
    const error = new UsageError(
      `${name} is not a dash command.`,
      matches.length > 0 ? `Did you mean: ${matches.join(', ')}?` : undefined,
      'unknown_command',
    );
    return { kind: 'exit', code: printError(error, io, json, verbose) };
  }

  try {
    const flags: FlagSpecs = {
      ...SHARED_FLAGS,
      ...command.flags,
      ...(command.confirms ? YES_FLAG : {}),
    };
    const { values, positionals } = parseOrThrow(rest, flags, true);
    json = values.json === true;
    verbose = values.verbose === true;
    if (values.help === true) {
      print(io, json, { text: formatCommandHelp(command), data: commandHelpData(command) });
      return { kind: 'exit', code: EXIT_OK };
    }

    const specs = command.args ?? [];
    const missing = specs.slice(positionals.length).find((a) => a.required);
    if (missing) throw new UsageError(`Missing argument: <${missing.name}>`);
    if (!command.variadic && positionals.length > specs.length) {
      throw new UsageError(`Unexpected argument: ${positionals[specs.length]}`);
    }

    const shared = sharedOptions(values, io);
    const ownFlags: Record<string, string | boolean | undefined> = {};
    for (const key of Object.keys(command.flags ?? {})) {
      const value = values[key];
      if (typeof value === 'string' || typeof value === 'boolean') ownFlags[key] = value;
    }
    const result = await command.run({
      args: positionals,
      flags: ownFlags,
      shared,
      stdinIsTTY: io.stdinIsTTY,
      env: io.env,
      log: (message) => io.stderr(`${message}\n`),
      commands: io.commands,
      confirm: (question) =>
        confirm(question, {
          yes: shared.yes,
          stdinIsTTY: io.stdinIsTTY,
          stderrIsTTY: io.stderrIsTTY,
          ask: io.ask,
        }),
    });

    print(io, json, result);
    return { kind: 'exit', code: result.exitCode ?? EXIT_OK };
  } catch (error) {
    return { kind: 'exit', code: printError(error, io, json, verbose, command) };
  }
}
