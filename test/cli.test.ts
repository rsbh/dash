import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, test } from 'bun:test';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// The shipped CLI runs on Node, so build dist/ and run it with node (not bun).
beforeAll(() => {
  const build = spawnSync('bun', ['run', 'build'], { encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`build failed:\n${build.stdout}${build.stderr}`);
});

/** Runs the built CLI with piped stdio (so it is never a TTY). */
function run(args: string[]) {
  const result = spawnSync('node', [cli, ...args], { encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('dash CLI', () => {
  test('--help prints usage and exits 0', () => {
    const { code, stdout } = run(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('--help');
    expect(stdout).toContain('--version');
  });

  test('--version prints the package version and exits 0', () => {
    const { code, stdout } = run(['--version']);
    expect(code).toBe(0);
    expect(stdout.trim()).toBe(pkg.version);
  });

  test('unknown flag exits 2 and names the flag', () => {
    const { code, stderr } = run(['--nope']);
    expect(code).toBe(2);
    expect(stderr).toContain('--nope');
  });

  test('--help lists the commands', () => {
    const { stdout } = run(['--help']);
    expect(stdout).toContain('\nCommands\n');
    expect(stdout).toMatch(/^ {2}help\s+Show help/m);
  });

  test('dash help --json prints one JSON document', () => {
    const { code, stdout } = run(['help', '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toContainEqual(expect.objectContaining({ name: 'help' }));
  });

  test('an unknown command exits 2 and suggests a close one', () => {
    const { code, stderr, stdout } = run(['hlep']);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('hlep is not a dash command.');
    expect(stderr).toContain('Did you mean: help?');
  });

  test('--config with a missing file exits 1 and names it', () => {
    const { code, stderr } = run(['--config', './missing.yaml']);
    expect(code).toBe(1);
    expect(stderr).toContain('./missing.yaml');
  });

  test('without a terminal it exits 1 and explains why', () => {
    const { code, stderr } = run([]);
    expect(code).toBe(1);
    expect(stderr).toContain('interactive terminal');
  });
});
