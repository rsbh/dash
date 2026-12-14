import { spawn } from 'node:child_process';
import { findProgram } from '../terminal/exec.js';
import type { Command } from './commands.js';

type Env = Readonly<Record<string, string | undefined>>;

const TIMEOUT_MS = 5000;

/** Runs `command`, writing `input` to it, and resolves when it exits with 0. */
export function run({ bin, args }: Command, env: Env, input?: string): Promise<void> {
  const path = findProgram(bin, env);
  if (!path) return Promise.reject(new Error(`\`${bin}\` was not found on PATH`));
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'ignore', 'pipe'],
      // The opener may start a browser that outlives it: do not tie it to dash.
      detached: true,
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`\`${bin}\` did not finish in ${TIMEOUT_MS / 1000} s`));
    }, TIMEOUT_MS);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // Its exit is the answer. A helper that leaves a background process (xclip
    // does) may keep stderr open long after: do not wait for that.
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        child.stderr.destroy();
        resolve();
        return;
      }
      // Failed: take what it wrote so far, without waiting for the pipe to close.
      setImmediate(() => {
        child.stderr.destroy();
        reject(new Error(`\`${bin}\` failed: ${stderr.trim().split('\n')[0] || `exit ${code}`}`));
      });
    });
    // A helper that exits without reading its input makes this write fail (EPIPE):
    // that is its failure to report, not an error to crash dash with.
    child.stdin.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // No input: close stdin without writing, so there is no write to fail.
    if (input === undefined) child.stdin.end();
    else child.stdin.end(input);
    child.unref();
  });
}
