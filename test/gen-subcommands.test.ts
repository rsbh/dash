import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'bun:test';
import { generate, staleFiles } from '../scripts/gen-subcommands.js';
import { commands } from '../src/commands/index.gen.js';
import { SUBCOMMANDS } from '../src/shell-guard.js';
import { formatTopHelp } from '../src/cli/help.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-gen-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** A copy of the files the generator reads and writes. */
function copyRepo(name: string) {
  const root = join(temp, name);
  for (const path of ['src', 'bin', 'docs', 'bunfig.toml', 'package.json', 'tsconfig.json']) {
    cpSync(join(repo, path), join(root, path), { recursive: true });
  }
  // Commands import their dependencies; link them rather than copying.
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  return root;
}

const fixtureCommand = `import { defineCommand } from '../cli/command.js';

export default defineCommand({
  name: 'sample',
  summary: 'Check the setup',
  usage: 'dash sample',
  examples: ['dash sample'],
  run: () => ({ text: 'ok' }),
});
`;

describe('generated subcommand lists', () => {
  test('the committed files are up to date', async () => {
    expect(await staleFiles(repo)).toEqual([]);
  });

  test('launcher, shell guard and index list the same commands', () => {
    const launcher = readFileSync(join(repo, 'bin/dash'), 'utf8');
    const names = commands.map((c) => c.name).toSorted();
    expect(launcher).toContain(`SUBCOMMANDS='${names.join(' ')}'`);
    expect([...SUBCOMMANDS]).toEqual(names);
  });

  test('docs/cli.md contains the current dash --help', () => {
    const docs = readFileSync(join(repo, 'docs/cli.md'), 'utf8');
    expect(docs).toContain(formatTopHelp(commands));
  });

  test('adding a command without regenerating fails the check with the fix', () => {
    const root = copyRepo('drift');
    writeFileSync(join(root, 'src/commands/sample.ts'), fixtureCommand);
    const check = spawnSync(process.execPath, [join(repo, 'scripts/generate.ts'), '--check'], {
      env: { ...process.env, DASH_GEN_ROOT: root },
      encoding: 'utf8',
    });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/commands/index.gen.ts');
    expect(check.stderr).toContain('bin/dash');
    expect(check.stderr).toContain('docs/agent-guide.md');
    expect(check.stderr).toContain('bun run generate');
  });

  test('regenerating adds the command everywhere', async () => {
    const root = copyRepo('regen');
    writeFileSync(join(root, 'src/commands/sample.ts'), fixtureCommand);
    const files = Object.fromEntries((await generate(root)).map((f) => [f.path, f.content]));
    // Every command there is, with sample added, in order.
    const names = [...commands.map((c) => c.name), 'sample'].toSorted();
    expect(files['bin/dash']).toContain(`SUBCOMMANDS='${names.join(' ')}'`);
    // The formatter may wrap the array, so look for each name in order.
    expect(files['src/shell-guard.ts']).toMatch(
      new RegExp(names.map((name) => `'${name}'`).join(',\\s*')),
    );
    expect(files['src/commands/index.gen.ts']).toContain(
      "import sampleCommand from './sample.js';",
    );
    expect(files['docs/cli.md']).toContain('### `dash sample`');
    expect(files['docs/agent-guide.md']).toContain('### `dash sample`');
  });
});
