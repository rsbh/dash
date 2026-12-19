/**
 * Shell guard for builds without the POSIX launcher (standalone binaries).
 *
 * The `dash` command shares its name with the system shell. Calls that look
 * like a shell invocation are handed to the real system dash unchanged.
 * Keep these rules in sync with bin/dash; both are tested against
 * test/shell-guard.cases.ts.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { delimiter, join } from 'node:path';

/** Subcommands of the TUI. Must match SUBCOMMANDS in bin/dash. */
export const SUBCOMMANDS: readonly string[] = [
  'ctl',
  'doctor',
  'help',
  'init',
  'open',
  'pane',
  'projects',
  'setup',
  'skill',
  'start',
  'themes',
  'widgets',
];

export const DEFAULT_FALLBACKS: readonly string[] = ['/bin/dash', '/usr/bin/dash'];

export type GuardInput = {
  args: readonly string[];
  stdinIsTty: boolean;
  /** Whether a regular file exists at the given path (relative to the cwd). */
  isFile: (path: string) => boolean;
  subcommands?: readonly string[];
};

/** Decides whether a call is meant for the system shell or for the dash TUI. */
export function decide(input: GuardInput): 'shell' | 'tui' {
  const { args, stdinIsTty, isFile } = input;
  const subcommands = input.subcommands ?? SUBCOMMANDS;
  const first = args[0];
  if (first === undefined) return stdinIsTty ? 'tui' : 'shell';
  if (subcommands.includes(first)) return 'tui';
  if (first === '--' || first === '-') return 'shell';
  if (first.startsWith('--')) return 'tui';
  if (/^[-+][A-Za-z]+$/.test(first)) return 'shell';
  if (/^[-+]/.test(first)) return 'tui';
  return isFile(first) ? 'shell' : 'tui';
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** Finds the first `dash` on PATH, then in the fallbacks, that is not `self`. */
export function findSystemDash(options: {
  pathEnv: string | undefined;
  self: string;
  fallbacks?: readonly string[];
}): string | undefined {
  const selfReal = realpathOrUndefined(options.self) ?? options.self;
  const fromPath = (options.pathEnv ?? '').split(delimiter).map((dir) => join(dir || '.', 'dash'));
  for (const candidate of [...fromPath, ...(options.fallbacks ?? DEFAULT_FALLBACKS)]) {
    if (!isExecutableFile(candidate)) continue;
    const real = realpathOrUndefined(candidate);
    if (real !== undefined && real !== selfReal) return candidate;
  }
  return undefined;
}

/**
 * Runs the system dash with inherited stdio and resolves with its exit code.
 * Forwards termination signals so the shell sees them as if called directly.
 */
export function runSystemDash(shellPath: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(shellPath, args, { stdio: 'inherit' });
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    for (const signal of signals) process.on(signal, forward);
    const cleanup = () => {
      for (const signal of signals) process.off(signal, forward);
    };
    child.on('error', () => {
      cleanup();
      resolve(127);
    });
    child.on('exit', (code, signal) => {
      cleanup();
      resolve(signal ? 128 + (osConstants.signals[signal] ?? 1) : (code ?? 1));
    });
  });
}
