import { describe, expect, test } from 'bun:test';
import { installMethod, upgradeCommand } from '../src/install/method.js';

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
});
