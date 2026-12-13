import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { TerminalError } from './types.js';

type Env = Record<string, string | undefined>;

/** The CLIs the adapters call, by the config key that overrides each one. */
export const BINARIES = {
  rex: {
    command: 'rex',
    known: (home: string) => [
      '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex',
      join(home, 'Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex'),
    ],
  },
  herdrApp: {
    command: 'herdr-app',
    known: (home: string) => [join(home, '.local/bin/herdr-app')],
  },
  hc: {
    command: 'hc',
    known: (home: string) => [
      join(home, '.local/bin/hc'),
      join(home, '.local/share/herdr-core/current/Contents/MacOS/herdr-core'),
    ],
  },
} as const;

export type BinaryKey = keyof typeof BINARIES;
export type BinaryPaths = Partial<Record<BinaryKey, string>>;

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds a CLI: the path from the config (`terminal.bin`), then PATH, then the
 * places the apps install it. A missing binary names every place looked.
 */
export function resolveBinary(
  key: BinaryKey,
  options: { configured?: BinaryPaths; env?: Env; home?: string } = {},
): string {
  const { command, known } = BINARIES[key];
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const given = options.configured?.[key];
  // `~/.local/bin/hc` from the config: no shell expands it, so dash does.
  const configured =
    given === undefined
      ? undefined
      : given === '~' || given.startsWith('~/')
        ? join(home, given.slice(2))
        : given;
  if (configured !== undefined) {
    if (isExecutable(configured)) return configured;
    throw new TerminalError(
      'not_found',
      `\`${command}\` was not found at ${configured} (terminal.bin.${key} in the config)`,
    );
  }
  const found = findProgram(command, env, known(home));
  if (found) return found;
  throw new TerminalError(
    'not_found',
    `\`${command}\` was not found (looked on PATH and in ${known(home).join(', ')}; set terminal.bin.${key} in the config)`,
  );
}

export const EXEC_TIMEOUT_MS = 5000;

/** Runs a CLI and returns its stdout. */
export type Exec = (key: BinaryKey, args: readonly string[]) => Promise<string>;

/** The first useful line of a failed command's output (Herdr prints `{"error": "..."}`). */
function failureText(stdout: string, stderr: string): string {
  for (const text of [stdout, stderr]) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      if (typeof parsed.error === 'string') return parsed.error;
    } catch {
      // not JSON
    }
  }
  const line = `${stderr}\n${stdout}`.split('\n').find((l) => l.trim() !== '');
  return line?.replace(/^Error:\s*/, '').trim() ?? 'no output';
}

/**
 * An Exec that calls the real binaries with execFile: an argument list, no
 * shell, and a 5 second timeout. Binaries are looked up once per session.
 */
/** The first executable `command` on PATH, then in `extra` locations; undefined if none. */
export function findProgram(
  command: string,
  env: Env = process.env,
  extra: readonly string[] = [],
): string | undefined {
  const pathDirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return [...pathDirs.map((dir) => join(dir, command)), ...extra].find(isExecutable);
}

export type RunOptions = {
  env?: Env;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** How errors name the command, such as `gh pr`. Defaults to the program and first argument. */
  label?: string;
};

/**
 * Runs `bin` (no shell) and resolves with its stdout. Rejects with a
 * TerminalError: `not_found`, `failed` (with the program's own message),
 * `timeout`, or `failed` when `signal` aborts.
 */
export function runFile(bin: string, args: readonly string[], options: RunOptions = {}) {
  const timeout = options.timeoutMs ?? EXEC_TIMEOUT_MS;
  const name = basename(bin);
  const what = `\`${options.label ?? `${name} ${args[0] ?? ''}`.trim()}\``;
  return new Promise<string>((resolve, reject) => {
    if (options.signal?.aborted) {
      return reject(new TerminalError('failed', `${what} was cancelled`));
    }
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const child = execFile(
      bin,
      [...args],
      { maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...options.env } },
      (error, stdout, stderr) =>
        settle(() => {
          if (!error) return resolve(stdout);
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return reject(new TerminalError('not_found', `\`${name}\` was not found at ${bin}`));
          }
          reject(new TerminalError('failed', `${what} failed: ${failureText(stdout, stderr)}`));
        }),
    );
    // Stops the program for good: SIGKILL, and let go of its pipes, which a
    // grandchild may still hold open, so dash can exit.
    const stop = () => {
      child.kill('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    // Our own deadline, not execFile's: its callback waits for the process to
    // exit and close its output, which a CLI that ignores SIGTERM (or leaves a
    // child holding stdout) may never do. Answer now either way.
    const timer = setTimeout(
      () =>
        settle(() => {
          stop();
          reject(new TerminalError('timeout', `${what} timed out after ${timeout / 1000} s`));
        }),
      timeout,
    );
    const onAbort = () =>
      settle(() => {
        stop();
        reject(new TerminalError('failed', `${what} was cancelled`));
      });
    options.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createExec(
  options: { configured?: BinaryPaths; env?: Env; home?: string; timeoutMs?: number } = {},
): Exec {
  const cache = new Map<BinaryKey, string>();
  return (key, args) => {
    let bin: string;
    try {
      bin = cache.get(key) ?? resolveBinary(key, options);
      cache.set(key, bin);
    } catch (error) {
      return Promise.reject(error);
    }
    const name = BINARIES[key].command;
    return runFile(bin, args, {
      env: options.env,
      timeoutMs: options.timeoutMs,
      label: `${name} ${args[0] ?? ''}`,
    }).catch((error: unknown) => {
      // Name the command as the user knows it (herdr-app), not the resolved file.
      if (error instanceof TerminalError && error.code === 'not_found') {
        throw new TerminalError('not_found', `\`${name}\` was not found at ${bin}`);
      }
      throw error;
    });
  };
}

/** Parses a CLI's JSON output, or fails with a message naming the command. */
export function parseJson<T>(text: string, what: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new TerminalError('bad_output', `${what} did not print JSON`);
  }
}
