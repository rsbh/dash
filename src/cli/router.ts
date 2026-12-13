import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import {
  SHARED_FLAGS,
  YES_FLAG,
  type AnyCommand,
  type FlagSpecs,
  type SharedOptions,
} from './command.js';
import { confirm } from './confirm.js';
import { CliError, EXIT_OK, UsageError } from './errors.js';
import { formatCommandHelp, formatTopHelp } from './help.js';
import { suggest } from './suggest.js';

export type RouterIO = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  env: Record<string, string | undefined>;
  version: string;
  commands: readonly AnyCommand[];
  /** Answers confirmations in a terminal. Defaults to an Ink y/N prompt. */
  ask?: (question: string) => Promise<boolean>;
};

export type RouteOutcome =
  | { kind: 'exit'; code: number }
  /** No command: the caller opens the dashboard with these options. */
  | { kind: 'tui'; shared: SharedOptions };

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

function sharedOptions(values: Record<string, unknown>, io: RouterIO): SharedOptions {
  const noColor = values['no-color'] === true || (io.env.NO_COLOR ?? '') !== '';
  return {
    config: values.config as string | undefined,
    projects: values.projects as string | undefined,
    json: values.json === true,
    verbose: values.verbose === true,
    color: io.stdoutIsTTY && !noColor,
    yes: values.yes === true,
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

async function runTopLevel(argv: string[], io: RouterIO): Promise<RouteOutcome> {
  const json = argv.includes('--json');
  try {
    const flags = { ...SHARED_FLAGS, version: { type: 'boolean', description: '' } } as FlagSpecs;
    const { values, positionals } = parseOrThrow(argv, flags, true);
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
      io.stdout(`${formatTopHelp(io.commands)}\n`);
      return { kind: 'exit', code: EXIT_OK };
    }
    if (values.version === true) {
      io.stdout(`${io.version}\n`);
      return { kind: 'exit', code: EXIT_OK };
    }
    return { kind: 'tui', shared: sharedOptions(values, io) };
  } catch (error) {
    return { kind: 'exit', code: printError(error, io, json, argv.includes('--verbose')) };
  }
}

/** Parses argv (without node and script path) and runs the matching command. */
export async function runCli(argv: string[], io: RouterIO): Promise<RouteOutcome> {
  const [name, ...rest] = argv;
  if (name === undefined || name.startsWith('-')) return runTopLevel(argv, io);

  const json = rest.includes('--json');
  const verbose = rest.includes('--verbose');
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
    if (values.help === true) {
      io.stdout(`${formatCommandHelp(command)}\n`);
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
      log: (message) => io.stderr(`${message}\n`),
      commands: io.commands,
      confirm: (question) =>
        confirm(question, { yes: shared.yes, stdinIsTTY: io.stdinIsTTY, ask: io.ask }),
    });

    if (json) io.stdout(`${JSON.stringify(result.data ?? null, null, 2)}\n`);
    else if (result.text !== undefined)
      io.stdout(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
    return { kind: 'exit', code: EXIT_OK };
  } catch (error) {
    return { kind: 'exit', code: printError(error, io, json, verbose, command) };
  }
}
