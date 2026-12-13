import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const CONFIG_NAMES = ['config.yaml', 'config.yml', 'config.json'] as const;

export type ConfigLocation =
  /** A config file to load. `explicit` when it came from --config. */
  | { kind: 'file'; path: string; explicit: boolean }
  /** No config yet: `suggested` is where the user can create one. */
  | { kind: 'none'; suggested: string; dir: string };

export type FindConfigOptions = {
  explicit?: string;
  env?: Record<string, string | undefined>;
  home?: string;
  cwd?: string;
  exists?: (path: string) => boolean;
};

/** `$XDG_CONFIG_HOME/dash`, or `~/.config/dash`. */
export function configDir(env: Record<string, string | undefined>, home: string): string {
  const xdg = env.XDG_CONFIG_HOME;
  return join(xdg && xdg !== '' ? xdg : join(home, '.config'), 'dash');
}

/** Shows a path with `~` for the home directory, as people would type it. */
export function displayPath(path: string, home = homedir()): string {
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * Finds the config: an explicit `--config` path is used as given (even if it
 * does not exist, so the caller can report it). Otherwise the first of
 * config.yaml, config.yml and config.json in the config directory.
 */
export function findConfig(options: FindConfigOptions = {}): ConfigLocation {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const exists = options.exists ?? existsSync;
  if (options.explicit !== undefined) {
    return {
      kind: 'file',
      path: resolve(options.cwd ?? process.cwd(), options.explicit),
      explicit: true,
    };
  }
  const dir = configDir(env, home);
  for (const name of CONFIG_NAMES) {
    const path = join(dir, name);
    if (exists(path)) return { kind: 'file', path, explicit: false };
  }
  return { kind: 'none', suggested: join(dir, CONFIG_NAMES[0]), dir };
}
