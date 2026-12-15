import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'bun:test';
import { SUBCOMMANDS, decide, findSystemDash, runSystemDash } from '../src/shell-guard.js';
import { guardCases, type GuardCase } from './shell-guard.cases.js';
import { buildBinary, TARGETS, type Target } from '../scripts/build-binaries.js';

const launcherSource = fileURLToPath(new URL('../bin/dash', import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'dash-guard-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * The launcher needs a few utilities but must not see the real /bin/dash on
 * PATH, so tests expose only these through a private tools folder.
 */
const toolsDir = join(root, 'tools');
mkdirSync(toolsDir);
for (const tool of ['dirname', 'basename', 'readlink']) {
  const found = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
  symlinkSync(found.stdout.trim(), join(toolsDir, tool));
}

function writeExecutable(path: string, body: string) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

/**
 * Builds a fake install: <pkg>/bin/dash (the launcher, optionally with a custom
 * SUBCOMMANDS list), <npmbin>/dash -> launcher symlink (like `npm i -g`),
 * a fake system dash and a fake node that report what they were called with.
 */
function makeInstall(name: string, subcommands?: string[]) {
  const base = join(root, name);
  const pkgBin = join(base, 'pkg', 'bin');
  const npmBin = join(base, 'npm-bin');
  const sysBin = join(base, 'sys-bin');
  const cwd = join(base, 'cwd');
  for (const dir of [pkgBin, npmBin, sysBin, cwd]) mkdirSync(dir, { recursive: true });

  const launcher = join(pkgBin, 'dash');
  const original = readFileSync(launcherSource, 'utf8');
  // Cases from the shared table list their own subcommands; otherwise keep the real list.
  const source = subcommands
    ? original.replace(/^SUBCOMMANDS='[^']*'$/m, `SUBCOMMANDS='${subcommands.join(' ')}'`)
    : original;
  writeExecutable(launcher, source);
  symlinkSync(launcher, join(npmBin, 'dash'));

  writeExecutable(join(sysBin, 'dash'), '#!/bin/sh\necho "SHELL $*"\nexit 7\n');
  const fakeNode = join(base, 'fake-node');
  writeExecutable(fakeNode, '#!/bin/sh\necho "TUI $*"\n');

  const env = {
    PATH: `${npmBin}:${sysBin}:${toolsDir}`,
    DASH_NODE: fakeNode,
    DASH_SHELL_FALLBACKS: '',
  };
  return { base, launcher, npmBin, sysBin, cwd, env, fakeNode };
}

/** Runs a command with stdin attached to a pseudo-terminal (via script(1)). */
function spawnWithTty(
  cmd: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) {
  const quoted = [cmd, ...args].map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(' ');
  const scriptArgs =
    process.platform === 'darwin'
      ? ['-q', '/dev/null', '/bin/sh', '-c', quoted]
      : ['-qec', quoted, '/dev/null'];
  return spawnSync('/usr/bin/script', scriptArgs, { ...options, encoding: 'utf8' });
}

function runLauncher(install: ReturnType<typeof makeInstall>, c: GuardCase) {
  for (const file of c.files ?? []) writeFileSync(join(install.cwd, file), 'echo from-file\n');
  const launcher = join(install.npmBin, 'dash');
  const options = { cwd: install.cwd, env: install.env };
  const result = c.stdinTty
    ? spawnWithTty(launcher, c.args, options)
    : spawnSync(launcher, c.args, { ...options, input: '', encoding: 'utf8' });
  return { status: result.status, stdout: (result.stdout ?? '').replaceAll('\r', '') };
}

describe('shell guard: bin/dash launcher', () => {
  guardCases.forEach((c, index) => {
    test(c.name, () => {
      const install = makeInstall(`case-${index}`, c.subcommands ?? []);
      const { status, stdout } = runLauncher(install, c);
      if (c.expect === 'shell') {
        expect(stdout).toContain(`SHELL ${c.args.join(' ')}`.trimEnd());
        expect(status).toBe(7);
      } else {
        expect(stdout).toContain('TUI');
        expect(stdout).toContain(join(install.base, 'pkg', 'dist', 'cli.js'));
      }
    });
  });

  test('a file named help does not hijack dash help (real subcommand list)', () => {
    const install = makeInstall('help-file');
    writeFileSync(join(install.cwd, 'help'), 'echo from-file\n');
    const result = spawnSync(join(install.npmBin, 'dash'), ['help'], {
      cwd: install.cwd,
      env: install.env,
      input: '',
      encoding: 'utf8',
    });
    expect(result.stdout).toContain('TUI');
    expect(result.stdout).toContain('cli.js help');
  });

  test('skips itself on PATH and falls back when no other dash exists', () => {
    const install = makeInstall('fallback');
    rmSync(join(install.sysBin, 'dash'));
    const fallback = join(install.base, 'fallback-dash');
    writeExecutable(fallback, '#!/bin/sh\necho "FALLBACK $*"\n');
    const result = spawnSync(join(install.npmBin, 'dash'), ['-c', 'true'], {
      cwd: install.cwd,
      env: { ...install.env, DASH_SHELL_FALLBACKS: fallback },
      encoding: 'utf8',
    });
    expect(result.stdout).toContain('FALLBACK -c true');
  });

  test('exits 127 and names the checked paths when no system dash exists', () => {
    const install = makeInstall('missing');
    rmSync(join(install.sysBin, 'dash'));
    const result = spawnSync(join(install.npmBin, 'dash'), ['-c', 'true'], {
      cwd: install.cwd,
      env: { ...install.env, DASH_SHELL_FALLBACKS: '/nope/dash' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain('/nope/dash');
  });

  test('finds a dash in the current directory from a trailing empty PATH entry', () => {
    const install = makeInstall('trailing-colon');
    rmSync(join(install.sysBin, 'dash'));
    writeExecutable(join(install.cwd, 'dash'), '#!/bin/sh\necho "CWD $*"\n');
    const result = spawnSync(join(install.npmBin, 'dash'), ['-c', 'true'], {
      cwd: install.cwd,
      env: { ...install.env, PATH: `${install.npmBin}:${root}/tools:` },
      encoding: 'utf8',
    });
    expect(result.stdout).toContain('CWD -c true');
  });

  test('resolves its own path even when CDPATH is set', () => {
    const install = makeInstall('cdpath');
    const result = spawnSync(join(install.npmBin, 'dash'), ['--help'], {
      cwd: install.cwd,
      env: { ...install.env, CDPATH: `.:${install.base}` },
      encoding: 'utf8',
    });
    expect(result.stdout.trim()).toBe(`TUI ${join(install.base, 'pkg', 'dist', 'cli.js')} --help`);
  });

  test.skipIf(!existsSync('/bin/dash'))('real /bin/dash: output and exit code pass through', () => {
    const install = makeInstall('real');
    rmSync(join(install.sysBin, 'dash'));
    const env = { ...install.env, DASH_SHELL_FALLBACKS: '/bin/dash /usr/bin/dash' };
    const run = (args: string[], input?: string) =>
      spawnSync(join(install.npmBin, 'dash'), args, {
        cwd: install.cwd,
        env,
        input: input ?? '',
        encoding: 'utf8',
      });

    const command = run(['-c', 'echo hi; exit 3']);
    expect(command.stdout).toBe('hi\n');
    expect(command.status).toBe(3);

    expect(run([], 'echo piped\n').stdout).toBe('piped\n');

    const script = join(install.cwd, 'shebang.sh');
    writeExecutable(script, '#!/usr/bin/env dash\necho "args: $*"\n');
    const shebang = spawnSync(script, ['a', 'b'], { cwd: install.cwd, env, encoding: 'utf8' });
    expect(shebang.stdout).toBe('args: a b\n');
  });

  test('launcher is executable', () => {
    expect(statSync(launcherSource).mode & 0o111).not.toBe(0);
  });
});

/** The release target this machine runs, as scripts/build-binaries.ts names it. */
const hostTarget = `${process.platform}-${process.arch}` as Target;
const canBuild = (TARGETS as readonly string[]).includes(hostTarget);

/**
 * A standalone binary built for this machine, once for both suites below
 * (`DASH_GUARD_TEST=1` makes it print `TUI <args>` instead of opening dash).
 */
let builtBinary: Promise<string> | undefined;
const binary = () =>
  (builtBinary ??= (async () => {
    const out = join(root, 'built', 'dash');
    mkdirSync(join(root, 'built'), { recursive: true });
    await buildBinary(hostTarget, out);
    return out;
  })());

/** Runs a guard case against `command`, with a fake system dash and nothing else on PATH. */
function runCase(command: string, c: GuardCase, dir: string, extraPath: string[] = []) {
  const sysBin = join(dir, 'sys-bin');
  const cwd = join(dir, 'cwd');
  mkdirSync(sysBin, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeExecutable(join(sysBin, 'dash'), '#!/bin/sh\necho "SHELL $*"\nexit 7\n');
  const fakeNode = join(dir, 'fake-node');
  writeExecutable(fakeNode, '#!/bin/sh\necho "NODE $*"\n');
  for (const file of c.files ?? []) writeFileSync(join(cwd, file), 'echo from-file\n');
  const options = {
    cwd,
    env: {
      PATH: [...extraPath, sysBin, toolsDir].join(':'),
      DASH_SHELL_FALLBACKS: '',
      DASH_GUARD_TEST: '1',
      DASH_NODE: fakeNode,
    },
  };
  const result = c.stdinTty
    ? spawnWithTty(command, c.args, options)
    : spawnSync(command, c.args, { ...options, input: '', encoding: 'utf8' });
  return { status: result.status, stdout: (result.stdout ?? '').replaceAll('\r', '') };
}

/** The shared table, minus cases with their own subcommand list (the binary has the real one). */
const realListCases = guardCases.filter((c) => c.subcommands === undefined);

describe.skipIf(!canBuild)('shell guard: standalone binary', () => {
  realListCases.forEach((c, index) => {
    test(
      c.name,
      async () => {
        const { status, stdout } = runCase(await binary(), c, join(root, `bin-case-${index}`));
        if (c.expect === 'shell') {
          expect(stdout).toContain(`SHELL ${c.args.join(' ')}`.trimEnd());
          expect(status).toBe(7);
        } else {
          expect(stdout).toContain(`TUI ${c.args.join(' ')}`.trimEnd());
        }
      },
      60_000,
    );
  });

  test.skipIf(!existsSync('/bin/dash'))(
    'real /bin/dash: output and exit code pass through',
    async () => {
      const env = { PATH: toolsDir, DASH_SHELL_FALLBACKS: '/bin/dash /usr/bin/dash' };
      const path = await binary();
      const run = (args: string[], input = '') =>
        spawnSync(path, args, { env, input, encoding: 'utf8' });
      const command = run(['-c', 'echo hi; exit 3']);
      expect(command.stdout).toBe('hi\n');
      expect(command.status).toBe(3);
      expect(run([], 'echo piped\n').stdout).toBe('piped\n');
    },
    60_000,
  );

  test('exits 127 and names the checked paths when no system dash exists', async () => {
    const result = spawnSync(await binary(), ['-c', 'true'], {
      env: { PATH: toolsDir, DASH_SHELL_FALLBACKS: '/nope/dash' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain('/nope/dash');
  }, 60_000);
});

describe.skipIf(!canBuild)('shell guard: launcher + binary (Homebrew, installer)', () => {
  /** <prefix>/bin/dash (the launcher) and <prefix>/libexec/dash/dash, linked from a PATH folder like brew does. */
  const makePair = async (dir: string) => {
    const prefix = join(dir, 'prefix');
    mkdirSync(join(prefix, 'bin'), { recursive: true });
    mkdirSync(join(prefix, 'libexec', 'dash'), { recursive: true });
    writeExecutable(join(prefix, 'bin', 'dash'), readFileSync(launcherSource, 'utf8'));
    copyFileSync(await binary(), join(prefix, 'libexec', 'dash', 'dash'));
    chmodSync(join(prefix, 'libexec', 'dash', 'dash'), 0o755);
    const linked = join(dir, 'brew-bin');
    mkdirSync(linked, { recursive: true });
    symlinkSync(join(prefix, 'bin', 'dash'), join(linked, 'dash'));
    return linked;
  };

  realListCases.forEach((c, index) => {
    test(
      c.name,
      async () => {
        const dir = join(root, `pair-case-${index}`);
        const linked = await makePair(dir);
        const { status, stdout } = runCase(join(linked, 'dash'), c, dir, [linked]);
        if (c.expect === 'shell') {
          expect(stdout).toContain(`SHELL ${c.args.join(' ')}`.trimEnd());
          expect(status).toBe(7);
        } else {
          // The binary, not Node.
          expect(stdout).toContain(`TUI ${c.args.join(' ')}`.trimEnd());
          expect(stdout).not.toContain('NODE');
        }
      },
      60_000,
    );
  });
});

describe('shell guard: src/shell-guard.ts', () => {
  test('the default subcommand list wins over a file named help', () => {
    expect(SUBCOMMANDS).toContain('help');
    expect(decide({ args: ['help'], stdinIsTty: false, isFile: () => true })).toBe('tui');
  });

  guardCases.forEach((c, index) => {
    test(c.name, () => {
      const cwd = join(root, `ts-case-${index}`);
      mkdirSync(cwd, { recursive: true });
      for (const file of c.files ?? []) writeFileSync(join(cwd, file), '');
      const decision = decide({
        args: c.args,
        stdinIsTty: c.stdinTty,
        isFile: (path) => existsSync(join(cwd, path)) && statSync(join(cwd, path)).isFile(),
        subcommands: c.subcommands ?? [],
      });
      expect(decision).toBe(c.expect);
    });
  });

  test('findSystemDash skips itself and uses the next dash on PATH', () => {
    const install = makeInstall('ts-find');
    const found = findSystemDash({
      pathEnv: install.env.PATH,
      self: install.launcher,
      fallbacks: [],
    });
    expect(found).toBe(join(install.sysBin, 'dash'));
  });

  test('findSystemDash returns undefined when only itself is found', () => {
    const install = makeInstall('ts-none');
    rmSync(join(install.sysBin, 'dash'));
    expect(
      findSystemDash({
        pathEnv: install.npmBin,
        self: install.launcher,
        fallbacks: ['/nope/dash'],
      }),
    ).toBeUndefined();
  });

  test('findSystemDash treats a trailing empty PATH entry as the current directory', () => {
    const install = makeInstall('ts-trailing');
    rmSync(join(install.sysBin, 'dash'));
    const previous = process.cwd();
    writeExecutable(join(install.cwd, 'dash'), '#!/bin/sh\n');
    process.chdir(install.cwd);
    try {
      const found = findSystemDash({
        pathEnv: `${install.npmBin}:`,
        self: install.launcher,
        fallbacks: [],
      });
      expect(found).toBe('dash');
    } finally {
      process.chdir(previous);
    }
  });

  test('runSystemDash reports death by signal as 128 + the signal number', async () => {
    const install = makeInstall('ts-signal');
    const killer = join(install.base, 'killer');
    writeExecutable(killer, '#!/bin/sh\nkill -KILL $$\n');
    expect(await runSystemDash(killer, [])).toBe(137);
  });

  test('runSystemDash returns 127 and removes its signal listeners when spawn fails', async () => {
    const before = process.listenerCount('SIGTERM');
    expect(await runSystemDash(join(root, 'does-not-exist'), [])).toBe(127);
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });

  test('runSystemDash passes args through and returns the exit code', async () => {
    const install = makeInstall('ts-run');
    expect(await runSystemDash(join(install.sysBin, 'dash'), ['-c', 'x'])).toBe(7);
  });
});
