import { findProgram, runFile } from '../terminal/exec.js';
import { TerminalError, type TerminalAdapter } from '../terminal/types.js';
import { staticProjectsStore, type ProjectsStore } from '../projects/store.js';
import type { DataContext } from './types.js';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The real data context: programs from PATH and the network. In tests this
 * module is replaced by one that throws (see test/setup.ts), so widget tests
 * must use a fixture context.
 */
export function createDataContext(
  adapter: TerminalAdapter,
  env: Env = process.env,
  projects: ProjectsStore = staticProjectsStore(),
): DataContext {
  return {
    exec: (command, args, options = {}) => {
      const bin = findProgram(command, env);
      if (!bin) {
        return Promise.reject(
          new TerminalError('not_found', `\`${command}\` was not found on PATH`),
        );
      }
      return runFile(bin, args, { env, ...options });
    },
    fetch: (url, init) => fetch(url, init),
    env,
    adapter,
    projects,
  };
}
