/**
 * Builds the standalone `dash` binaries (no Node needed) with `bun build
 * --compile`, one per release target, and packs each as a release archive:
 *
 *   dash-<target>.tar.gz
 *     bin/dash              the shell launcher (bin/dash): the shell guard in sh
 *     libexec/dash/dash     the binary, which the launcher runs for dash itself
 *
 * plus `dash-installer.sh` (install.sh with this version filled in) and
 * `checksums.txt` with the SHA-256 of each file. The Homebrew formula and the
 * installer install an archive's two files as they are.
 *
 *   bun scripts/build-binaries.ts                 every target, into dist-bin/
 *   bun scripts/build-binaries.ts --target darwin-arm64 --out some/dir
 *
 * Bun cross-compiles, so one machine builds them all. Each binary is marked
 * `DASH_INSTALL_KIND=binary` at build time: doctor and the update hint read it.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import type { BunPlugin } from 'bun';

export const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const;
export type Target = (typeof TARGETS)[number];

/** The release archive of a target. */
export const archiveName = (target: Target) => `dash-${target}.tar.gz`;

/** The installer attached to each release. */
export const INSTALLER_NAME = 'dash-installer.sh';

/** install.sh with `version` filled in, so the installer of a release installs that release. */
export async function renderInstaller(version: string): Promise<string> {
  const script = await readFile(join(root, 'install.sh'), 'utf8');
  const blank = "INSTALLER_VERSION=''";
  if (!script.includes(`\n${blank}\n`)) throw new Error(`install.sh has no ${blank} line`);
  if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) throw new Error(`not a version: ${version}`);
  return script.replace(`\n${blank}\n`, `\nINSTALLER_VERSION='${version}'\n`);
}

const root = resolve(import.meta.dir, '..');

/**
 * Ink imports `react-devtools-core` only when DEV=true and the package is
 * installed. A compiled binary has no node_modules to find it in, and Bun
 * bundles the import anyway, so it gets an empty module instead.
 */
const noDevtools: BunPlugin = {
  name: 'no-react-devtools',
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: 'react-devtools-core',
      namespace: 'dash-empty',
    }));
    build.onLoad({ filter: /.*/, namespace: 'dash-empty' }, () => ({
      contents: 'export default {};',
      loader: 'js',
    }));
  },
};

/** Builds one target's binary at `outfile`. */
export async function buildBinary(target: Target, outfile: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(root, 'src', 'binary.ts')],
    // trim: leave out the bun CLI (install, test, build…), which Bun 1.5 otherwise
    // puts in every executable: about half the size, and dash never runs it.
    compile: { target: `bun-${target}`, outfile, trim: true },
    define: { 'process.env.DASH_INSTALL_KIND': JSON.stringify('binary') },
    plugins: [noDevtools],
    minify: true,
    sourcemap: 'none',
  });
  if (!result.success) {
    throw new AggregateError(result.logs, `building ${target} failed`);
  }
}

const sha256 = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

/**
 * Packs a built binary with the launcher as `archive`: `bin/dash` and
 * `libexec/dash/dash`, both executable.
 */
export async function packArchive(binary: string, archive: string, work: string): Promise<void> {
  await rm(work, { recursive: true, force: true });
  await mkdir(join(work, 'bin'), { recursive: true });
  await mkdir(join(work, 'libexec', 'dash'), { recursive: true });
  await copyFile(join(root, 'bin', 'dash'), join(work, 'bin', 'dash'));
  await copyFile(binary, join(work, 'libexec', 'dash', 'dash'));
  await chmod(join(work, 'bin', 'dash'), 0o755);
  await chmod(join(work, 'libexec', 'dash', 'dash'), 0o755);
  // No macOS resource forks (._ files) in the archive.
  await promisify(execFile)('tar', ['-czf', archive, '-C', work, 'bin', 'libexec'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
}

/** `checksums.txt`: one `<sha256>  <file>` line per archive, as `shasum -a 256 -c` reads it. */
export async function checksums(dir: string, files: readonly string[]): Promise<string> {
  const sums = await Promise.all(files.map((file) => sha256(join(dir, file))));
  return files.map((file, n) => `${sums[n]}  ${file}\n`).join('');
}

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string', multiple: true },
      out: { type: 'string', default: 'dist-bin' },
    },
  });
  const wanted = (values.target ?? [...TARGETS]) as string[];
  const unknown = wanted.filter((t) => !(TARGETS as readonly string[]).includes(t));
  if (unknown.length > 0) {
    throw new Error(`unknown target ${unknown.join(', ')}: one of ${TARGETS.join(', ')}`);
  }
  const out = resolve(values.out);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const work = join(out, '.work');
  const files: string[] = [];
  for (const target of wanted as Target[]) {
    const binary = join(work, target, 'dash');
    await mkdir(join(work, target), { recursive: true });
    await buildBinary(target, binary);
    const file = archiveName(target);
    await packArchive(binary, join(out, file), join(work, target, 'pack'));
    files.push(file);
    console.log(`built ${file}`);
  }
  await rm(work, { recursive: true, force: true });
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  await writeFile(join(out, INSTALLER_NAME), await renderInstaller(version), { mode: 0o755 });
  files.push(INSTALLER_NAME);
  await writeFile(join(out, 'checksums.txt'), await checksums(out, files));
  console.log(`wrote checksums.txt (${files.length} files) in ${out}`);
}

if (import.meta.main) await main();
