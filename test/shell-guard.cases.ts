/**
 * Shared test table for the shell guard. The same cases run against the POSIX
 * launcher (bin/dash) and the TypeScript guard (src/shell-guard.ts), so both
 * implementations make identical decisions.
 */
export type GuardCase = {
  name: string;
  args: string[];
  /** Whether stdin is an interactive terminal. */
  stdinTty: boolean;
  /** Files to create in the working directory before running. */
  files?: string[];
  /** Subcommands the guard knows about for this case. */
  subcommands?: string[];
  expect: 'shell' | 'tui';
};

export const guardCases: GuardCase[] = [
  { name: 'plain call in a terminal', args: [], stdinTty: true, expect: 'tui' },
  { name: 'piped stdin with no args', args: [], stdinTty: false, expect: 'shell' },
  { name: '-c command string', args: ['-c', 'echo hi'], stdinTty: true, expect: 'shell' },
  { name: 'combined short options', args: ['-ec', 'echo hi'], stdinTty: true, expect: 'shell' },
  { name: '+x option', args: ['+x', '-c', 'true'], stdinTty: true, expect: 'shell' },
  { name: 'interactive shell flag', args: ['-i'], stdinTty: true, expect: 'shell' },
  { name: 'lone dash', args: ['-'], stdinTty: false, expect: 'shell' },
  {
    name: 'script file with args',
    args: ['build.sh', 'arg1'],
    stdinTty: true,
    files: ['build.sh'],
    expect: 'shell',
  },
  { name: '--help', args: ['--help'], stdinTty: true, expect: 'tui' },
  { name: '--help with piped stdin', args: ['--help'], stdinTty: false, expect: 'tui' },
  { name: 'unknown long flag', args: ['--nope'], stdinTty: true, expect: 'tui' },
  { name: 'missing file name', args: ['nothing-here'], stdinTty: true, expect: 'tui' },
  {
    name: 'subcommand wins over a file with the same name',
    args: ['projects', '--json'],
    stdinTty: true,
    files: ['projects'],
    subcommands: ['projects'],
    expect: 'tui',
  },
  {
    name: 'file path to a subcommand-named file still goes to the shell',
    args: ['./projects'],
    stdinTty: true,
    files: ['projects'],
    subcommands: ['projects'],
    expect: 'shell',
  },
  {
    name: 'bare -- ends the options like system dash',
    args: ['--', 'build.sh'],
    stdinTty: true,
    files: ['build.sh'],
    expect: 'shell',
  },
  {
    name: 'short option with digits is not a shell option',
    args: ['-1'],
    stdinTty: true,
    expect: 'tui',
  },
];
