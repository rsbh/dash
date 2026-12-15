import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  defaultInstallDir,
  findLauncher,
  installMethod,
  upgradeCommand,
} from '../src/install/method.js';

describe('install method', () => {
  test.each([
    // npm i -g with nvm, Homebrew's node and the system node; npx's cache.
    [
      '/Users/ana/.nvm/versions/node/v22.11.0/lib/node_modules/@rsbh/dash/dist/cli.js',
      false,
      'npm',
    ],
    ['/opt/homebrew/lib/node_modules/@rsbh/dash/dist/cli.js', false, 'npm'],
    ['/usr/local/lib/node_modules/@rsbh/dash/dist/cli.js', false, 'npm'],
    ['/home/ana/.npm/_npx/4f1c2a/node_modules/@rsbh/dash/dist/cli.js', false, 'npm'],
    // Homebrew on Apple Silicon, Intel and Linux.
    ['/opt/homebrew/Cellar/dash/0.2.0/libexec/dash/dash', true, 'brew'],
    ['/usr/local/Cellar/dash/0.2.0/libexec/dash/dash', true, 'brew'],
    ['/home/linuxbrew/.linuxbrew/Cellar/dash/0.2.0/libexec/dash/dash', true, 'brew'],
    // The installer, default and custom folders.
    ['/Users/ana/.local/libexec/dash/dash', true, 'binary'],
    ['/opt/tools/libexec/dash/dash', true, 'binary'],
    // A clone of the repo.
    ['/Users/ana/projects/dash/dist/cli.js', false, 'source'],
    ['/Users/ana/projects/dash/src/cli.tsx', false, 'source'],
  ] as const)('%s is %s', (path, binary, expected) => {
    expect(installMethod({ path, binary })).toBe(expected);
  });

  test('another Cellar formula with dash in its path is not Homebrew dash', () => {
    expect(installMethod({ path: '/opt/homebrew/Cellar/dashboard/1.0/bin/x', binary: true })).toBe(
      'binary',
    );
  });

  test('each method has its upgrade command', () => {
    expect(upgradeCommand('npm')).toBe('npm i -g @rsbh/dash');
    expect(upgradeCommand('brew')).toBe('brew upgrade rsbh/tap/dash');
    expect(upgradeCommand('binary')).toBe(
      'curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh',
    );
  });

  test('an installer upgrade keeps a custom folder, quoted when it needs it', () => {
    const url = 'https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh';
    expect(
      upgradeCommand('binary', { installDir: '/h/.local/bin', defaultDir: '/h/.local/bin' }),
    ).toBe(`curl -LsSf ${url} | sh`);
    expect(
      upgradeCommand('binary', { installDir: '/opt/tools/bin', defaultDir: '/h/.local/bin' }),
    ).toBe(`curl -LsSf ${url} | DASH_INSTALL_DIR=/opt/tools/bin sh`);
    expect(
      upgradeCommand('binary', { installDir: "/h/Ana's bin", defaultDir: '/h/.local/bin' }),
    ).toBe(`curl -LsSf ${url} | DASH_INSTALL_DIR='/h/Ana'\\''s bin' sh`);
  });

  test('the default folder is $XDG_BIN_HOME when set, else ~/.local/bin', () => {
    expect(defaultInstallDir({}, '/h')).toBe('/h/.local/bin');
    expect(defaultInstallDir({ XDG_BIN_HOME: '/h/bin' }, '/h')).toBe('/h/bin');
  });
});

describe('the launcher of an install', () => {
  let root: string;
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dash-launcher-')));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  const none = () => undefined;

  test('npm and a checkout: bin/dash beside dist/', async () => {
    expect(
      await findLauncher({ path: '/n/node_modules/@rsbh/dash/dist/cli.js', binary: false }, none),
    ).toBe('/n/node_modules/@rsbh/dash/bin/dash');
  });

  test('a binary on its own has none', async () => {
    expect(await findLauncher({ path: '/Downloads/dash-linux-x64', binary: true }, none)).toBe(
      undefined,
    );
  });

  test('a binary: <prefix>/bin/dash, or the dash on PATH under the same prefix', async () => {
    const prefix = join(root, 'p');
    await mkdir(join(prefix, 'bin'), { recursive: true });
    await mkdir(join(prefix, 'tools'), { recursive: true });
    await writeFile(join(prefix, 'bin', 'dash'), '');
    await writeFile(join(prefix, 'tools', 'dash'), '');
    const running = { path: join(prefix, 'libexec', 'dash', 'dash'), binary: true };
    expect(await findLauncher(running, none)).toBe(join(prefix, 'bin', 'dash'));
    expect(await findLauncher(running, () => join(prefix, 'tools', 'dash'))).toBe(
      join(prefix, 'tools', 'dash'),
    );
    // Another install's dash on PATH is not this one's launcher.
    expect(await findLauncher(running, () => '/usr/local/bin/dash')).toBe(
      join(prefix, 'bin', 'dash'),
    );
  });

  test('a launcher reached through a linked folder resolves to the real one', async () => {
    const prefix = join(root, 'q');
    await mkdir(join(prefix, 'tools'), { recursive: true });
    await writeFile(join(prefix, 'tools', 'dash'), '');
    await symlink(join(prefix, 'tools'), join(root, 'q-link'));
    const running = { path: join(prefix, 'libexec', 'dash', 'dash'), binary: true };
    expect(await findLauncher(running, () => join(root, 'q-link', 'dash'))).toBe(
      join(prefix, 'tools', 'dash'),
    );
  });
});
