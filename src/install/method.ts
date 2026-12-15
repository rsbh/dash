/**
 * How this dash was installed, for `dash doctor` and the update hint: from
 * the real path of what is running (symlinks resolved), and whether it is a
 * standalone binary (marked at build time by scripts/build-binaries.ts).
 */
import { access, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;

export type InstallMethod = 'npm' | 'brew' | 'binary' | 'source';

export const INSTALL_METHOD_NAMES: Readonly<Record<InstallMethod, string>> = {
  npm: 'npm',
  brew: 'Homebrew',
  binary: 'the installer (standalone binary)',
  source: 'a source checkout',
};

/**
 * A binary under a Homebrew Cellar is Homebrew's; any other binary came from
 * the installer (dash-installer.sh) or a manual download. Node running the
 * package from a node_modules folder is npm (npx and other package managers
 * too); anything else is a checkout.
 */
export function installMethod(running: { path: string; binary: boolean }): InstallMethod {
  const path = running.path.replaceAll('\\', '/');
  if (running.binary) return /\/Cellar\/dash\//.test(path) ? 'brew' : 'binary';
  return path.includes('/node_modules/@rsbh/dash/') ? 'npm' : 'source';
}

const INSTALLER_URL = 'https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh';

/** Where the installer puts `dash` when not told otherwise: $XDG_BIN_HOME, else ~/.local/bin. */
export function defaultInstallDir(env: Env = process.env, home = homedir()): string {
  const xdg = env.XDG_BIN_HOME;
  return xdg && xdg.startsWith('/') ? xdg : join(home, '.local', 'bin');
}

/** A word for sh: single-quoted when it has anything but plain path characters. */
const shellWord = (text: string) =>
  /^[\w./+-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The command that upgrades dash, for each install method. For the
 * installer, `installDir` (the folder `dash` is in) is kept when it is not
 * the default one, so the upgrade replaces this install instead of adding
 * another.
 */
export function upgradeCommand(
  method: InstallMethod,
  options: { installDir?: string; defaultDir?: string } = {},
): string {
  switch (method) {
    case 'npm':
      return 'npm i -g @rsbh/dash';
    case 'brew':
      return 'brew upgrade rsbh/tap/dash';
    case 'binary': {
      const { installDir, defaultDir } = options;
      const custom = installDir !== undefined && installDir !== defaultDir;
      return `curl -LsSf ${INSTALLER_URL} | ${custom ? `DASH_INSTALL_DIR=${shellWord(installDir)} ` : ''}sh`;
    }
    case 'source':
      return 'git pull, then bun install';
  }
}

const real = (path: string) => realpath(path).catch(() => undefined);

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * The `dash` command (bin/dash, the launcher) of this install. For npm and a
 * checkout it sits in bin/ beside dist/. A standalone binary is at
 * <prefix>/libexec/dash/dash, and its launcher may be in any folder under
 * <prefix> (the installer takes DASH_INSTALL_DIR): it is the one whose real
 * path runs this binary, so look at the `dash` on PATH first, then
 * <prefix>/bin/dash. Undefined when none is found (a binary run on its own).
 */
export async function findLauncher(
  running: { path: string; binary: boolean },
  findProgram: (command: string) => string | undefined,
): Promise<string | undefined> {
  if (!running.binary) return join(dirname(dirname(running.path)), 'bin', 'dash');
  const program = dirname(running.path);
  if (!program.endsWith(join('libexec', 'dash'))) return undefined;
  const prefix = dirname(dirname(program));
  const onPath = findProgram('dash');
  if (onPath) {
    const path = await real(onPath);
    if (path && dirname(dirname(path)) === prefix) return path;
  }
  const beside = join(prefix, 'bin', 'dash');
  return (await exists(beside)) ? beside : undefined;
}

/** The upgrade command for this install, keeping a custom installer folder. */
export async function upgradeCommandFor(
  running: { path: string; binary: boolean },
  findProgram: (command: string) => string | undefined,
  env: Env = process.env,
): Promise<string> {
  const method = installMethod(running);
  if (method !== 'binary') return upgradeCommand(method);
  const launcher = await findLauncher(running, findProgram);
  const defaultDir = defaultInstallDir(env);
  return upgradeCommand(method, {
    installDir: launcher ? dirname(launcher) : undefined,
    defaultDir: (await realpath(defaultDir).catch(() => undefined)) ?? defaultDir,
  });
}

/** Whether this is a standalone binary: replaced by a constant when one is built. */
export const isBinary = (): boolean => process.env.DASH_INSTALL_KIND === 'binary';

/** What is running: the binary itself, or the script Node runs (dist/cli.js, src/cli.tsx). */
export async function runningFrom(): Promise<{ path: string; binary: boolean }> {
  const binary = isBinary();
  const path = binary ? process.execPath : (process.argv[1] ?? process.execPath);
  return { path: await realpath(path).catch(() => path), binary };
}
