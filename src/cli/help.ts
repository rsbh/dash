import {
  DASHBOARD_FLAGS,
  SHARED_FLAGS,
  YES_FLAG,
  type AnyCommand,
  type FlagSpecs,
} from './command.js';

function table(rows: [string, string][], indent = '  '): string {
  const width = Math.max(0, ...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `${indent}${left.padEnd(width)}  ${right}`).join('\n');
}

function flagRows(flags: FlagSpecs): [string, string][] {
  return Object.entries(flags).map(([name, spec]) => [
    `--${name}${spec.type === 'string' ? ` ${spec.valueName ?? '<value>'}` : ''}`,
    spec.description,
  ]);
}

/** `dash help --json` and `dash --help --json`: the command list. */
export function topHelpData(commands: readonly AnyCommand[]) {
  return commands
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ name: c.name, summary: c.summary, usage: c.usage }));
}

/** `dash help <command> --json` and `dash <command> --help --json`. */
export function commandHelpData(command: AnyCommand) {
  const flags: FlagSpecs = { ...command.flags, ...(command.confirms ? YES_FLAG : {}) };
  return {
    name: command.name,
    summary: command.summary,
    usage: command.usage,
    examples: command.examples,
    args: command.args ?? [],
    flags: Object.entries(flags).map(([name, spec]) => ({ name, ...spec })),
    sharedFlags: Object.entries(SHARED_FLAGS).map(([name, spec]) => ({ name, ...spec })),
  };
}

/** `dash --help` and `dash help`. */
export function formatTopHelp(commands: readonly AnyCommand[]): string {
  const sorted = commands.toSorted((a, b) => a.name.localeCompare(b.name));
  return [
    'Usage',
    '  $ dash                      open the dashboard',
    '  $ dash <command> [options]  run a command',
    '',
    'Commands',
    table(sorted.map((c) => [c.name, c.summary])),
    '',
    'Options',
    table([
      ['--help', 'Show this help'],
      ['--version', 'Show the version'],
      ['--no-mouse', DASHBOARD_FLAGS['no-mouse'].description],
    ]),
    '',
    'Every command also accepts',
    table(flagRows(SHARED_FLAGS)),
    '',
    'Run `dash help <command>` for details. In the dashboard, press q, Esc or Ctrl+C to quit.',
    '',
    'dash also stands in for the system shell: shell-style calls such as',
    "`dash -c '...'` or `dash script.sh` run /bin/dash unchanged. To run a script",
    'named like a command (for example ./start), use `dash ./start`.',
  ].join('\n');
}

/** `dash help <command>` and `dash <command> --help`. */
export function formatCommandHelp(command: AnyCommand): string {
  const args = command.args ?? [];
  const own: FlagSpecs = { ...command.flags, ...(command.confirms ? YES_FLAG : {}) };
  const sections = [`${command.summary}`, '', 'Usage', `  $ ${command.usage}`];
  if (args.length > 0) {
    sections.push(
      '',
      'Arguments',
      table(args.map((a) => [a.name, `${a.description}${a.required ? '' : ' (optional)'}`])),
    );
  }
  if (Object.keys(own).length > 0) sections.push('', 'Options', table(flagRows(own)));
  sections.push('', 'Shared options', table(flagRows(SHARED_FLAGS)));
  sections.push('', 'Examples', ...command.examples.map((e) => `  $ ${e}`));
  return sections.join('\n');
}
