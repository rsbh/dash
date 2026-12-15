/**
 * The installer (install.sh, attached to releases as dash-installer.sh)
 * against a local stand-in for GitHub Releases: a fixture archive (the real
 * launcher, and a fake program that prints its version) served at
 * `/latest/download/…` and `/download/v<version>/…`, with `uname` faked so
 * every platform can be tried on any machine.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderInstaller } from '../scripts/build-binaries.js';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../install.sh', import.meta.url));
const launcher = fileURLToPath(new URL('../bin/dash', import.meta.url));

const VERSION = '1.2.3';
const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'];

let root: string;
let server: ReturnType<typeof Bun.serve>;
/** What the fixture server serves, by path; tests change it. */
let files = new Map<string, Uint8Array | string>();
/** The paths asked for, in order. */
let requests: string[] = [];
let cases = 0;

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function writeExecutable(path: string, body: string) {
  await writeFile(path, body);
  await chmod(path, 0o755);
}

/** dash-<target>.tar.gz with bin/dash (the launcher) and a fake libexec/dash/dash. */
async function fixtureArchive(
  target: string,
  program = `#!/bin/sh\necho "${VERSION}"\n# ${target}\n`,
): Promise<Uint8Array> {
  const work = join(root, 'pack', `${target}-${sha256(new TextEncoder().encode(program))}`);
  await mkdir(join(work, 'bin'), { recursive: true });
  await mkdir(join(work, 'libexec', 'dash'), { recursive: true });
  await copyFile(launcher, join(work, 'bin', 'dash'));
  await chmod(join(work, 'bin', 'dash'), 0o755);
  await writeExecutable(join(work, 'libexec', 'dash', 'dash'), program);
  const out = join(work, `dash-${target}.tar.gz`);
  await exec('tar', ['-czf', out, '-C', work, 'bin', 'libexec'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return new Uint8Array(await readFile(out));
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Serves a release (archives and checksums.txt) both as latest and as v<VERSION>. */
async function serveRelease() {
  files = new Map();
  const sums: string[] = [];
  for (const target of TARGETS) {
    const data = await fixtureArchive(target);
    const name = `dash-${target}.tar.gz`;
    sums.push(`${sha256(data)}  ${name}`);
    for (const base of ['/latest/download', `/download/v${VERSION}`]) {
      files.set(`${base}/${name}`, data);
    }
  }
  for (const base of ['/latest/download', `/download/v${VERSION}`]) {
    files.set(`${base}/checksums.txt`, `${sums.join('\n')}\n`);
  }
}

type Platform = { system: string; machine: string };
const linuxX64: Platform = { system: 'Linux', machine: 'x86_64' };

/**
 * Runs the installer as a user with a fresh HOME (or `home`) on `platform`.
 * PATH is the fake uname and the system folders, so ~/.local/bin is not on it
 * unless `env.PATH` says so.
 */
async function install(
  options: {
    platform?: Platform;
    env?: Record<string, string>;
    args?: string[];
    home?: string;
    installer?: string;
  } = {},
) {
  const dir = join(root, `case-${cases++}`);
  const home = options.home ?? join(dir, 'home');
  const shims = join(dir, 'shims');
  await mkdir(home, { recursive: true });
  await mkdir(shims, { recursive: true });
  const platform = options.platform ?? linuxX64;
  await writeExecutable(
    join(shims, 'uname'),
    `#!/bin/sh\ncase "$1" in -s) echo "${platform.system}" ;; -m) echo "${platform.machine}" ;; esac\n`,
  );
  requests = [];
  const result = await exec('/bin/sh', [options.installer ?? script, ...(options.args ?? [])], {
    // A stalled download fails the test instead of hanging the suite.
    timeout: 30_000,
    env: {
      HOME: home,
      PATH: `${shims}:/usr/bin:/bin`,
      SHELL: '/bin/sh',
      DASH_RELEASES_URL: `http://127.0.0.1:${server.port}`,
      ...options.env,
    },
  }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (error: { code: number; stdout: string; stderr: string }) => ({
      code: error.code,
      stdout: error.stdout,
      stderr: error.stderr,
    }),
  );
  return { ...result, home, dir };
}

const read = (path: string) => readFile(path, 'utf8').catch(() => undefined);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dash-install-'));
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(path);
      const body = files.get(path);
      return body === undefined ? new Response('not found', { status: 404 }) : new Response(body);
    },
  });
  await serveRelease();
});

afterAll(async () => {
  await server.stop(true);
  await rm(root, { recursive: true, force: true });
});

describe('installer: installing', () => {
  test('installs the latest release for this machine into ~/.local', async () => {
    const result = await install();
    expect(result.code).toBe(0);
    const bin = join(result.home, '.local', 'bin', 'dash');
    expect(await read(bin)).toBe(await read(launcher));
    expect(await read(join(result.home, '.local', 'libexec', 'dash', 'dash'))).toContain(
      '# linux-x64',
    );
    expect(requests).toEqual([
      '/latest/download/dash-linux-x64.tar.gz',
      '/latest/download/checksums.txt',
    ]);
    // The launcher runs the program installed beside it.
    expect((await exec(bin, ['--version'])).stdout.trim()).toBe(VERSION);
    expect(result.stdout).toContain(`dash ${VERSION}`);
    expect(result.stdout).toContain("everything's installed!");
  });

  test("a release's installer installs that release", async () => {
    const installer = join(root, 'dash-installer.sh');
    await writeFile(installer, await renderInstaller(VERSION));
    const result = await install({ installer });
    expect(result.code).toBe(0);
    expect(requests[0]).toBe(`/download/v${VERSION}/dash-linux-x64.tar.gz`);
  });

  test('DASH_VERSION and DASH_INSTALL_DIR pick the release and the folder', async () => {
    const dir = join(root, 'custom', 'tools', 'bin');
    const result = await install({ env: { DASH_VERSION: `v${VERSION}`, DASH_INSTALL_DIR: dir } });
    expect(result.code).toBe(0);
    expect(requests[0]).toBe(`/download/v${VERSION}/dash-linux-x64.tar.gz`);
    expect(await exists(join(dir, 'dash'))).toBe(true);
    expect(await exists(join(root, 'custom', 'tools', 'libexec', 'dash', 'dash'))).toBe(true);
  });

  test('XDG_BIN_HOME is the default folder when set', async () => {
    const xdg = join(root, 'xdg', 'bin');
    const result = await install({ env: { XDG_BIN_HOME: xdg } });
    expect(result.code).toBe(0);
    expect(await exists(join(xdg, 'dash'))).toBe(true);
    expect(await exists(join(root, 'xdg', 'libexec', 'dash', 'dash'))).toBe(true);
  });

  test.each([
    ['Darwin', 'arm64', 'darwin-arm64'],
    ['Darwin', 'x86_64', 'darwin-x64'],
    ['Linux', 'aarch64', 'linux-arm64'],
    ['Linux', 'amd64', 'linux-x64'],
  ])('%s %s downloads %s', async (system, machine, target) => {
    const result = await install({ platform: { system, machine } });
    expect(result.code).toBe(0);
    expect(requests[0]).toBe(`/latest/download/dash-${target}.tar.gz`);
  });
});

describe('installer: where files go', () => {
  test('an install folder that is a link puts the program where the launcher looks', async () => {
    const real = join(root, 'linked', 'real', 'bin');
    await mkdir(real, { recursive: true });
    await mkdir(join(root, 'linked', 'elsewhere'), { recursive: true });
    const link = join(root, 'linked', 'elsewhere', 'bin');
    await symlink(real, link);
    const result = await install({ env: { DASH_INSTALL_DIR: link }, args: ['--no-modify-path'] });
    expect(result.code).toBe(0);
    expect(await exists(join(root, 'linked', 'real', 'libexec', 'dash', 'dash'))).toBe(true);
    expect((await exec(join(link, 'dash'), ['--version'])).stdout.trim()).toBe(VERSION);
  });

  test('a folder where dash goes stops the install', async () => {
    const home = join(root, 'dir-in-the-way');
    await mkdir(join(home, '.local', 'bin', 'dash'), { recursive: true });
    const result = await install({ home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('.local/bin/dash is a folder');
    expect(await exists(join(home, '.local', 'libexec', 'dash', 'dash'))).toBe(false);
  });
});

describe('installer: failures', () => {
  test('an installed dash that does not run is a failure, not success', async () => {
    const broken = await fixtureArchive(
      'linux-x64',
      '#!/bin/sh\necho "cannot start" >&2\nexit 3\n',
    );
    files.set('/download/v6.6.6/dash-linux-x64.tar.gz', broken);
    files.set('/download/v6.6.6/checksums.txt', `${sha256(broken)}  dash-linux-x64.tar.gz\n`);
    const result = await install({ env: { DASH_VERSION: '6.6.6' }, args: ['--no-modify-path'] });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('does not run: cannot start');
    expect(result.stdout).not.toContain("everything's installed!");
  });

  test('a checksum mismatch installs nothing and exits non-zero', async () => {
    const good = files.get('/latest/download/checksums.txt') as string;
    files.set(
      '/latest/download/checksums.txt',
      good.replace(/^[0-9a-f]{64}(?= {2}dash-linux-x64)/m, '0'.repeat(64)),
    );
    try {
      const result = await install();
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('checksum mismatch for dash-linux-x64.tar.gz');
      expect(result.stderr).toContain('nothing was installed');
      expect(await exists(join(result.home, '.local'))).toBe(false);
    } finally {
      files.set('/latest/download/checksums.txt', good);
    }
  });

  test('a release that does not exist fails without installing', async () => {
    const result = await install({ env: { DASH_VERSION: '9.9.9' } });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('could not download');
    expect(await exists(join(result.home, '.local'))).toBe(false);
  });

  test.each([
    ['MINGW64_NT-10.0', 'x86_64', 'MINGW64_NT-10.0 is not supported'],
    ['Linux', 'riscv64', 'linux on riscv64 is not supported'],
  ])('%s %s is refused, naming the supported platforms', async (system, machine, message) => {
    const result = await install({ platform: { system, machine } });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain('darwin-arm64, darwin-x64, linux-x64, linux-arm64');
    expect(requests).toEqual([]);
  });

  test('--help prints the options; an unknown option exits 2', async () => {
    const help = await install({ args: ['--help'] });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('--no-modify-path');
    expect(requests).toEqual([]);
    const wrong = await install({ args: ['--nope'] });
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain('unknown option --nope');
  });
});

describe('installer: PATH', () => {
  test('writes ~/.local/bin/env and sources it from the startup files', async () => {
    const home = join(root, 'path-home');
    await mkdir(home, { recursive: true });
    await writeFile(join(home, '.bashrc'), 'alias ll="ls -l"\n');
    const result = await install({ home, env: { SHELL: '/bin/zsh' } });
    expect(result.code).toBe(0);
    const line = '. "$HOME/.local/bin/env"';
    expect(await read(join(home, '.profile'))).toContain(line);
    expect(await read(join(home, '.bashrc'))).toBe(`alias ll="ls -l"\n\n${line}\n`);
    expect(await read(join(home, '.zshrc'))).toContain(line);
    // No .bash_profile before: none made.
    expect(await exists(join(home, '.bash_profile'))).toBe(false);
    expect(result.stdout).toContain('. "');

    // The env file puts the folder on PATH, once.
    const { stdout } = await exec(
      '/bin/sh',
      ['-c', '. "$HOME/.local/bin/env"; . "$HOME/.local/bin/env"; printf %s "$PATH"'],
      { env: { HOME: home, PATH: '/usr/bin:/bin' } },
    );
    expect(stdout).toBe(`${home}/.local/bin:/usr/bin:/bin`);

    // Installing again adds nothing.
    await install({ home, env: { SHELL: '/bin/zsh' } });
    const profile = (await read(join(home, '.profile')))!;
    expect(profile.split(line).length - 1).toBe(1);
  });

  test('fish gets a conf.d file', async () => {
    const result = await install({ env: { SHELL: '/usr/local/bin/fish' } });
    expect(await read(join(result.home, '.config', 'fish', 'conf.d', 'dash.env.fish'))).toBe(
      '\nsource "$HOME/.local/bin/env.fish"\n',
    );
    expect(await read(join(result.home, '.local', 'bin', 'env.fish'))).toContain(
      'set -x PATH "$HOME/.local/bin" $PATH',
    );
  });

  test.each([
    ['--no-modify-path', { args: ['--no-modify-path'] }],
    ['DASH_NO_MODIFY_PATH=1', { env: { DASH_NO_MODIFY_PATH: '1' } }],
  ])('%s leaves the startup files alone', async (_name, options) => {
    const result = await install(options);
    expect(result.code).toBe(0);
    expect(await exists(join(result.home, '.profile'))).toBe(false);
    expect(await exists(join(result.home, '.local', 'bin', 'env'))).toBe(false);
    expect(result.stdout).toContain('is not on your PATH');
  });

  test('a folder already on PATH needs nothing', async () => {
    const dir = join(root, 'on-path', 'bin');
    const result = await install({
      env: { DASH_INSTALL_DIR: dir, PATH: `${dir}:/usr/bin:/bin` },
    });
    expect(result.code).toBe(0);
    expect(await exists(join(result.home, '.profile'))).toBe(false);
    expect(await exists(join(dir, 'env'))).toBe(false);
  });

  test('folders with quotes, $ and backticks are written literally', async () => {
    const home = join(root, 'odd-home');
    const dir = join(home, 'we"ird $USER `x`', 'bin');
    const result = await install({ home, env: { DASH_INSTALL_DIR: dir } });
    expect(result.code).toBe(0);
    // Sourcing the startup file puts exactly that folder on PATH.
    const { stdout } = await exec('/bin/sh', ['-c', '. "$HOME/.profile"; printf %s "$PATH"'], {
      env: { HOME: home, USER: 'someone', PATH: '/usr/bin:/bin' },
    });
    expect(stdout).toBe(`${dir}:/usr/bin:/bin`);
  });

  test('--quiet prints nothing on success', async () => {
    const result = await install({ args: ['--quiet', '--no-modify-path'] });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });
});
