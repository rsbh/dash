import { spawn } from 'node:child_process';
import { findProgram } from '../terminal/exec.js';
import { copyCommand, isWebUrl, openCommand, type Command } from './commands.js';

type Env = Readonly<Record<string, string | undefined>>;

/** What dash does for a widget that cannot run programs itself. */
export type WidgetSystem = {
  /** Opens an http(s) link in the default browser. */
  openUrl: (url: string) => Promise<void>;
  /** Puts text on the clipboard. */
  copy: (text: string) => Promise<void>;
};

const TIMEOUT_MS = 5000;

/** Runs `command`, writing `input` to it, and resolves when it exits with 0. */
function run({ bin, args }: Command, env: Env, input?: string): Promise<void> {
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
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else
        reject(new Error(`\`${bin}\` failed: ${stderr.trim().split('\n')[0] || `exit ${code}`}`));
    });
    child.stdin.end(input ?? '');
    child.unref();
  });
}

/**
 * The real one. In tests this module is replaced by one that fails (see
 * test/setup.ts): tests pass their own WidgetSystem.
 */
export function createSystem(
  env: Env = process.env,
  platform: string = process.platform,
): WidgetSystem {
  return {
    openUrl: async (url) => {
      if (!isWebUrl(url)) throw new Error(`Not a web link: ${url}`);
      await run(openCommand(url, platform), env);
    },
    copy: (text) => run(copyCommand(platform), env, text),
  };
}
