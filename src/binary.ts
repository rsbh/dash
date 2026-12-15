/**
 * Entry point of the standalone binaries. A compiled binary cannot `exec`
 * another program, so a shell-style call (`dash -c …`, a script file, piped
 * stdin) runs the system dash as a child, with the same stdio, signals
 * forwarded and its exit code returned. Anything else starts dash.
 *
 * The rules are bin/dash's, from src/shell-guard.ts; both run the shared
 * table in test/shell-guard.cases.ts.
 */
import { stat } from 'node:fs/promises';
import { DEFAULT_FALLBACKS, decide, findSystemDash, runSystemDash } from './shell-guard.js';

const isFile = (path: string) =>
  stat(path).then(
    (found) => found.isFile(),
    () => false,
  );

/** Runs a shell-style call through the system dash; undefined when the call is for dash. */
export async function guard(
  args: readonly string[],
  options: {
    stdinIsTty: boolean;
    env: Readonly<Record<string, string | undefined>>;
    self: string;
    stderr: (text: string) => void;
  },
): Promise<number | undefined> {
  // The guard asks only whether the first argument is a file: look it up first.
  const first = args[0];
  const firstIsFile = first !== undefined && (await isFile(first));
  const decision = decide({
    args,
    stdinIsTty: options.stdinIsTty,
    isFile: (path) => path === first && firstIsFile,
  });
  if (decision === 'tui') return undefined;
  // As in bin/dash: DASH_SHELL_FALLBACKS, space-separated, replaces the defaults.
  const given = options.env.DASH_SHELL_FALLBACKS;
  const fallbacks = given === undefined ? DEFAULT_FALLBACKS : given.split(' ').filter(Boolean);
  const shell = findSystemDash({ pathEnv: options.env.PATH, self: options.self, fallbacks });
  if (shell === undefined) {
    options.stderr(`dash: no system dash shell found (checked PATH and: ${fallbacks.join(' ')})\n`);
    return 127;
  }
  return runSystemDash(shell, args);
}

const code = await guard(process.argv.slice(2), {
  stdinIsTty: process.stdin.isTTY === true,
  env: process.env,
  self: process.execPath,
  stderr: (text) => process.stderr.write(text),
});
if (code !== undefined) process.exit(code);
// For the guard tests: say where the call went instead of opening dash.
if (process.env.DASH_GUARD_TEST === '1') {
  process.stdout.write(`TUI ${process.argv.slice(2).join(' ')}\n`);
  process.exit(0);
}
await import('./cli.js');
