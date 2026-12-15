import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;

/** Why the runtime folder cannot be used: dash then runs without remote control. */
export class RuntimeDirError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeDirError';
  }
}

/**
 * Where running dashboards keep their sockets and registry entries:
 * `$DASH_RUNTIME_DIR` (set by `dash pane` for the dash it starts, whose pane
 * may have another environment), else `$XDG_RUNTIME_DIR/dash`, else
 * `~/.cache/dash/run` (macOS has no runtime dir).
 */
export function runtimeDir(env: Env = process.env, home = homedir()): string {
  const given = env.DASH_RUNTIME_DIR;
  if (given && given.startsWith('/')) return given;
  const xdg = env.XDG_RUNTIME_DIR;
  return xdg && xdg.startsWith('/') ? join(xdg, 'dash') : join(home, '.cache', 'dash', 'run');
}

/**
 * Makes the runtime folder (mode 0700) and checks it before use: a real folder,
 * not a link, owned by this user, and closed to everyone else. A folder of
 * ours that others can open, or that we cannot write in, is set to 0700
 * again; anything else is refused.
 */
export function ensureRuntimeDir(dir: string, uid = process.getuid?.()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new RuntimeDirError(`${dir} is not a folder`);
  }
  if (uid !== undefined && stat.uid !== uid) {
    throw new RuntimeDirError(`${dir} belongs to another user`);
  }
  // Ours: open to us (we make the socket there) and closed to everyone else.
  if ((stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}
