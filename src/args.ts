export type ParsedArgs =
  { kind: 'help' } | { kind: 'version' } | { kind: 'run' } | { kind: 'error'; message: string };

export const EXIT_USAGE = 2;

const KNOWN_FLAGS = new Map<string, 'help' | 'version'>([
  ['--help', 'help'],
  ['-h', 'help'],
  ['--version', 'version'],
]);

export const helpText = `Usage
  $ dash [options]

Options
  --help, -h   Show this help
  --version    Show the version

Run with no options in an interactive terminal to open the dashboard.
Keys: q, Esc or Ctrl+C to quit.

dash also stands in for the system shell: shell-style calls such as
\`dash -c '...'\` or \`dash script.sh\` run /bin/dash unchanged.`;

/** Pure argument parsing. `argv` excludes the node binary and script path. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  let wants: 'help' | 'version' | undefined;
  for (const arg of argv) {
    const flag = KNOWN_FLAGS.get(arg);
    if (flag) {
      // --help wins over --version, regardless of order.
      if (wants !== 'help') wants = flag;
      continue;
    }
    if (arg.startsWith('-')) {
      return { kind: 'error', message: `Unknown option: ${arg}` };
    }
    return { kind: 'error', message: `Unexpected argument: ${arg}` };
  }
  return wants ? { kind: wants } : { kind: 'run' };
}
