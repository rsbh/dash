import { spawn } from 'node:child_process';

export type RunOptions = {
  /** Written to the program's stdin, which is then closed. */
  input?: string;
  cwd?: string;
  timeoutMs?: number;
  env?: Readonly<Record<string, string | undefined>>;
};

/** Runs a program (never a shell) and resolves with its stdout. */
export type Runner = (argv: readonly string[], options?: RunOptions) => Promise<string>;

/** Why a program did not do its job. `message` is ready for the status line. */
export class ProgramError extends Error {
  constructor(
    readonly code: 'missing' | 'timeout' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'ProgramError';
  }
}

/** The last lines of a program's error output, for a message. */
function tail(text: string, lines = 3): string {
  return text.trim().split('\n').slice(-lines).join(' ').slice(0, 400);
}

export const runProgram: Runner = (argv, options = {}) =>
  new Promise((resolve, reject) => {
    const [command, ...args] = argv;
    if (!command) return reject(new ProgramError('failed', 'no program to run'));
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own process group, so a timeout stops what it started too.
      detached: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            try {
              process.kill(-child.pid!, 'SIGKILL');
            } catch {
              child.kill('SIGKILL');
            }
            // Now: a child it left behind may hold the output open for long after.
            settle(() =>
              reject(
                new ProgramError(
                  'timeout',
                  `${command} gave no answer in ${options.timeoutMs! / 1000} s`,
                ),
              ),
            );
          }, options.timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error: NodeJS.ErrnoException) =>
      settle(() =>
        reject(
          error.code === 'ENOENT'
            ? new ProgramError('missing', `${command} is not installed (not found on PATH)`)
            : new ProgramError('failed', `${command}: ${error.message}`),
        ),
      ),
    );
    child.on('close', (code) =>
      settle(() => {
        if (code === 0) return resolve(stdout);
        const detail = tail(stderr) || tail(stdout);
        reject(
          new ProgramError(
            'failed',
            `${command} failed${detail ? `: ${detail}` : ` (exit ${code})`}`,
          ),
        );
      }),
    );
    // A program that never reads stdin closes it early; that is not an error.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });
