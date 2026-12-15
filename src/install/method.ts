/**
 * How this dash was installed, for `dash doctor` and the update hint: from
 * the real path of what is running (symlinks resolved), and whether it is a
 * standalone binary (marked at build time by scripts/build-binaries.ts).
 */
import { realpath } from 'node:fs/promises';

export type InstallMethod = 'npm' | 'brew' | 'binary' | 'source';

export const INSTALL_METHOD_NAMES: Readonly<Record<InstallMethod, string>> = {
  npm: 'npm',
  brew: 'Homebrew',
  binary: 'the installer (standalone binary)',
  source: 'a source checkout',
};

/**
 * A binary under a Homebrew Cellar is Homebrew's; any other binary came from
 * the installer (dash-installer.sh) or a manual download. Node running the package from a
 * node_modules folder is npm (npx and other package managers too); anything
 * else is a checkout.
 */
export function installMethod(running: { path: string; binary: boolean }): InstallMethod {
  const path = running.path.replaceAll('\\', '/');
  if (running.binary) return /\/Cellar\/dash\//.test(path) ? 'brew' : 'binary';
  return path.includes('/node_modules/@rsbh/dash/') ? 'npm' : 'source';
}

/** The command that upgrades dash, for each install method. */
export function upgradeCommand(method: InstallMethod): string {
  switch (method) {
    case 'npm':
      return 'npm i -g @rsbh/dash';
    case 'brew':
      return 'brew upgrade rsbh/tap/dash';
    case 'binary':
      return 'curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh';
    case 'source':
      return 'git pull, then bun install';
  }
}

/** Whether this is a standalone binary: replaced by a constant when one is built. */
export const isBinary = (): boolean => process.env.DASH_INSTALL_KIND === 'binary';

/** What is running: the binary itself, or the script Node runs (dist/cli.js, src/cli.tsx). */
export async function runningFrom(): Promise<{ path: string; binary: boolean }> {
  const binary = isBinary();
  const path = binary ? process.execPath : (process.argv[1] ?? process.execPath);
  return { path: await realpath(path).catch(() => path), binary };
}
