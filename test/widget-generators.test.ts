import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { z } from 'zod';
import { generate as generateRegistry } from '../scripts/gen-registry.js';
import { fillReadme, optionsTable, rebaseLinks } from '../scripts/gen-widget-docs.js';
import { createWidget } from '../scripts/new-widget.js';
import clock from '../src/widgets/clock/index.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-widgets-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** A checkout to run the generators in: the sources, with node_modules linked. */
function copyRepo(name: string) {
  const root = join(temp, name);
  for (const path of [
    'src',
    'scripts',
    'test',
    'docs',
    'bin',
    'bunfig.toml',
    'package.json',
    'tsconfig.json',
    'lint',
    '.oxlintrc.json',
  ]) {
    cpSync(join(repo, path), join(root, path), { recursive: true });
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  return root;
}

function folderRoot(name: string, folders: Record<string, string>) {
  const root = join(temp, name);
  mkdirSync(root, { recursive: true });
  cpSync(join(repo, 'bunfig.toml'), join(root, 'bunfig.toml'));
  for (const [path, content] of Object.entries(folders)) {
    mkdirSync(join(root, 'src/widgets', path, '..'), { recursive: true });
    writeFileSync(join(root, 'src/widgets', path), content);
  }
  return root;
}

describe('registry generator', () => {
  test('one sorted static import per widget folder, skipping _ folders', () => {
    const root = folderRoot('registry', {
      'zeta/index.ts': '',
      'github-prs/index.ts': '',
      '_template/index.ts': '',
      'types.ts': '',
    });
    const [file] = generateRegistry(root);
    expect(file!.path).toBe('src/widgets/registry.gen.ts');
    expect(file!.content).toContain("import github_prsWidget from './github-prs/index.js';");
    expect(file!.content).toContain('[github_prsWidget, zetaWidget]');
    expect(file!.content).not.toContain('_template');
  });

  test('types that differ only by a dash get different aliases', () => {
    const [file] = generateRegistry(
      folderRoot('aliases', { 'a1/index.ts': '', 'a-1/index.ts': '' }),
    );
    expect(file!.content).toContain("import a_1Widget from './a-1/index.js';");
    expect(file!.content).toContain("import a1Widget from './a1/index.js';");
  });

  test('a folder without index.ts or with a bad name is an error, not skipped', () => {
    expect(() => generateRegistry(folderRoot('no-index', { 'weather/widget.tsx': '' }))).toThrow(
      'src/widgets/weather has no index.ts',
    );
    expect(() => generateRegistry(folderRoot('bad-name', { 'Weather/index.ts': '' }))).toThrow(
      'must be kebab-case',
    );
  });
});

describe('widget docs generator', () => {
  test('lists each option with its type, default and description', () => {
    const schema = z.strictObject({
      repo: z.string().describe('owner/name of the repository'),
      state: z.enum(['open', 'merged']).default('open').describe('Which PRs | all'),
      limit: z.int().optional().describe('At most this many'),
      labels: z.array(z.string()).default([]).describe('Only these labels'),
    });
    expect(optionsTable(schema).split('\n')).toEqual([
      '| Option | Type | Default | Description |',
      '| --- | --- | --- | --- |',
      '| `repo` | string | required | owner/name of the repository |',
      '| `state` | `open` or `merged` | `"open"` | Which PRs \\| all |',
      '| `limit` | whole number |  | At most this many |',
      '| `labels` | list of string | `[]` | Only these labels |',
    ]);
    expect(optionsTable(z.strictObject({}))).toBe('This widget has no options.');
    // A | in a default would split the table cell.
    expect(
      optionsTable(z.strictObject({ sep: z.string().default('a|b').describe('Separator') })),
    ).toContain('| `sep` | string | `"a\\|b"` | Separator |');
  });

  test('fills the marked sections and keeps the rest of the README', () => {
    const readme = [
      '# Clock',
      'Hand-written.',
      '<!-- example:start -->old<!-- example:end -->',
      '<!-- options:start --><!-- options:end -->',
      '<!-- requires:start --><!-- requires:end -->',
    ].join('\n');
    const filled = fillReadme(readme, clock, 'README.md');
    expect(filled).toContain('Hand-written.');
    expect(filled).not.toContain('old');
    expect(filled).toContain('| `seconds` | boolean | `false` |');
    expect(filled).toContain('position: { col: 0, row: 0 }');
    expect(filled).toContain('- Platforms: macOS, Linux');
    expect(() => fillReadme('# Clock', clock, 'src/widgets/clock/README.md')).toThrow(
      'src/widgets/clock/README.md needs the markers <!-- options:start -->',
    );
  });

  test('a changed default without regenerated docs fails the check with the command', () => {
    const root = copyRepo('drift');
    const options = join(root, 'src/widgets/clock/options.ts');
    writeFileSync(
      options,
      readFileSync(options, 'utf8').replace('.default(false)', '.default(true)'),
    );
    const check = spawnSync(process.execPath, [join(repo, 'scripts/generate.ts'), '--check'], {
      env: { ...process.env, DASH_GEN_ROOT: root },
      encoding: 'utf8',
    });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/widgets/clock/README.md');
    expect(check.stderr).toContain('docs/widgets/clock.md');
    expect(check.stderr).toContain('bun run generate');
  });
});

describe('the generated files check', () => {
  test('a new widget folder without the regenerated registry and docs fails, with the command', () => {
    const root = copyRepo('stale-registry');
    createWidget(root, 'zz-stale-check');
    const check = spawnSync(process.execPath, [join(repo, 'scripts/generate.ts'), '--check'], {
      env: { ...process.env, DASH_GEN_ROOT: root },
      encoding: 'utf8',
    });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/widgets/registry.gen.ts');
    // A doc that does not exist yet counts as out of date.
    expect(check.stderr).toContain('docs/widgets/zz-stale-check.md');
    expect(check.stderr).toContain('Run `bun run generate` and commit the result.');
  });
});

describe('new-widget', () => {
  const run = (root: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(root, 'scripts/new-widget.ts'), ...args], {
      cwd: root,
      env: { ...process.env, DASH_GEN_ROOT: root },
      encoding: 'utf8',
    });

  test('refuses a type that exists or is not kebab-case', () => {
    const root = copyRepo('refuse');
    expect(() => createWidget(root, 'clock')).toThrow('clock already exists');
    const bad = run(root, 'Weather_Now');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('use kebab-case');
  });

  test('creates a widget that is registered, documented and passes its tests and the contract', () => {
    const root = copyRepo('generate');
    const created = run(root, 'demo-list');
    expect(created.stderr).toBe('');
    expect(created.stdout).toContain('Created src/widgets/demo-list.');

    const index = readFileSync(join(root, 'src/widgets/demo-list/index.ts'), 'utf8');
    expect(index).toContain("type: 'demo-list'");
    expect(index).toContain("title: 'Demo list'");
    expect(index).not.toContain('author');
    expect(readFileSync(join(root, 'src/widgets/registry.gen.ts'), 'utf8')).toContain(
      "import demo_listWidget from './demo-list/index.js';",
    );
    expect(readFileSync(join(root, 'docs/widgets/demo-list.md'), 'utf8')).toContain('| `limit` |');

    // `type: demo-list` is accepted in a config.
    const config = spawnSync(
      process.execPath,
      [
        '-e',
        `import { parseConfig } from './src/config/load.ts';
         import { widgetTypes } from './src/widgets/registry.ts';
         const yaml = 'grid: { columns: 1, rows: 1 }\\nwidgets:\\n  - { id: d, type: demo-list, position: { col: 0, row: 0 } }\\n';
         const result = parseConfig(yaml, 'config.yaml', widgetTypes);
         console.log(result.ok ? 'valid' : JSON.stringify(result.issues));`,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    expect(config.stdout.trim()).toBe('valid');

    const bunTest = (...args: string[]) =>
      spawnSync(process.execPath, ['test', ...args], { cwd: root, encoding: 'utf8' }).stderr;
    const own = bunTest('src/widgets/demo-list');
    expect(own).toContain(' 4 pass');
    expect(own).toContain(' 0 fail');
    const contract = bunTest('test/contract/widgets.test.ts', '-t', 'widget demo-list');
    expect(contract).toContain(' 6 pass');
    expect(contract).toContain(' 0 fail');
  }, 60_000);
});

describe('playground', () => {
  test('keys switch the fixture, the state, the size and the theme', async () => {
    const { render, cleanup } = await import('ink-testing-library');
    const { createElement } = await import('react');
    const { Playground } = await import('../scripts/widget-dev.js');
    const { readFixtures } = await import('../src/devkit/fixtures.js');
    const text = (await import('../src/widgets/text/index.js')).default;
    const fixtures = readFixtures(join(repo, 'src/widgets/text'));
    const ui = render(createElement(Playground, { def: text, fixtures, size: { w: 40, h: 8 } }));
    const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
    const frame = () => ui.lastFrame() ?? '';
    const press = async (key: string) => {
      ui.stdin.write(key);
      await tick();
    };
    await tick();
    expect(frame()).toContain('fixture centered (1/2) · data · 40×8 · theme default');
    expect(frame()).toContain('Back at 3');
    await press('f');
    expect(frame()).toContain('fixture default (2/2)');
    expect(frame()).toContain('Ship the widget grid');
    await press('e');
    expect(frame()).toContain('· error ·');
    await press('s');
    expect(frame()).toContain('10×3');
    await press('t');
    expect(frame()).toContain('theme dark');
    cleanup();
  });
});

describe('widget docs pages', () => {
  test('relative links in a README still work from docs/widgets', () => {
    const readme =
      'See [the file](../../../docs/projects.md#fields), [a sibling](./fixtures/a.json), ' +
      '[the site](https://example.com/x), [here](#keys) and [root](/README.md).';
    expect(rebaseLinks(readme, 'projects')).toBe(
      'See [the file](../projects.md#fields), [a sibling](../../src/widgets/projects/fixtures/a.json), ' +
        '[the site](https://example.com/x), [here](#keys) and [root](/README.md).',
    );
  });
});

describe('widget READMEs', () => {
  test("every example in a widget's README is of that widget's type", () => {
    const widgets = fileURLToPath(new URL('../src/widgets/', import.meta.url));
    for (const folder of readdirSync(widgets, { withFileTypes: true })) {
      if (!folder.isDirectory() || folder.name.startsWith('_')) continue;
      const readme = readFileSync(join(widgets, folder.name, 'README.md'), 'utf8');
      const types = [...readme.matchAll(/^\s+type: (\S+)/gm)].map((m) => m[1]);
      expect({ widget: folder.name, types: [...new Set(types)] }).toEqual({
        widget: folder.name,
        types: [folder.name],
      });
    }
  });
});
