import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli, type RouterIO } from '../src/cli/router.js';
import { commands } from '../src/commands/index.gen.js';
import { fileConfigSource } from '../src/config/source.js';
import { loadUserWidgets } from '../src/user-widgets/load.js';

const root = await realpath(await mkdtemp(join(tmpdir(), 'dash-user-widgets-')));
afterAll(() => rm(root, { recursive: true, force: true }));

let n = 0;
/** A fresh widgets folder holding `files` (folder/file → text). */
async function widgets(files: Record<string, string>): Promise<string> {
  const dir = join(root, `w${n++}`);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

/** A valid widget.js for `type`, with `extra` merged into its definition. */
const widget = (type: string, extra = '') => `
export default ({ defineWidget, h, Text, z }) => defineWidget({
  api: 1,
  type: '${type}',
  title: 'Hello',
  description: 'Says hello',
  platforms: ['darwin', 'linux'],
  requires: {},
  options: z.strictObject({ name: z.string().default('you').describe('Who to greet') }),
  example: { position: { col: 0, row: 0 }, options: { name: 'dash' } },
  Component: ({ options }) => h(Text, null, 'hello ' + options.name),
  ${extra}
});
`;

describe('loadUserWidgets', () => {
  test('loads a valid widget, with dash API objects', async () => {
    const dir = await widgets({ 'hello/widget.js': widget('hello') });
    const { widgets: loaded, problems } = await loadUserWidgets(dir);
    expect(problems).toEqual([]);
    expect(loaded.map((w) => w.def.type)).toEqual(['hello']);
    expect(loaded[0]!.folder).toBe(join(dir, 'hello'));
  });

  test('no folder: no widgets and no problems', async () => {
    expect(await loadUserWidgets(join(root, 'missing'))).toEqual({ widgets: [], problems: [] });
  });

  test('skips files and folders starting with _ or .', async () => {
    const dir = await widgets({
      '_draft/widget.js': 'syntax error (',
      '.cache/widget.js': 'syntax error (',
      'README.md': '# mine',
      'dash-widget.d.ts': 'export {};',
    });
    expect(await loadUserWidgets(dir)).toEqual({ widgets: [], problems: [] });
  });

  const problemOf = async (files: Record<string, string>) => {
    const { widgets: loaded, problems } = await loadUserWidgets(await widgets(files));
    expect(loaded).toEqual([]);
    expect(problems).toHaveLength(1);
    return problems[0]!;
  };

  test('a syntax error is a problem naming the file', async () => {
    const problem = await problemOf({ 'oncall/widget.js': 'export default (' });
    expect(problem.type).toBe('oncall');
    expect(problem.file).toEndWith(join('oncall', 'widget.js'));
    expect(problem.message).toStartWith('it does not load: ');
  });

  test('an export that throws', async () => {
    const problem = await problemOf({
      'oncall/widget.js': "export default () => { throw new Error('boom'); };",
    });
    expect(problem.message).toBe('its exported function threw: boom');
  });

  test('a default export that is not a function', async () => {
    const problem = await problemOf({ 'oncall/widget.js': 'export default { type: 1 };' });
    expect(problem.message).toContain('default export must be a function');
  });

  test('a folder without widget.js', async () => {
    const problem = await problemOf({ 'oncall/notes.txt': 'x' });
    expect(problem.message).toBe('there is no widget.js: dash widgets new oncall makes one');
  });

  test('a newer API says to update dash', async () => {
    const problem = await problemOf({
      'hello/widget.js': widget('hello').replace('api: 1', 'api: 2'),
    });
    expect(problem.message).toBe('it needs widget API 2, and this dash offers 1: update dash');
  });

  test('no api says which to add', async () => {
    const problem = await problemOf({
      'hello/widget.js': widget('hello').replace('api: 1,', ''),
    });
    expect(problem.message).toBe('it does not say which API it uses: add api: 1');
  });

  test('a built-in type is refused', async () => {
    const problem = await problemOf({ 'clock/widget.js': widget('clock') });
    expect(problem.message).toBe('clock is a built-in widget type: rename the folder and the type');
  });

  test('the folder and the type must match', async () => {
    const problem = await problemOf({ 'oncall/widget.js': widget('on-call') });
    expect(problem.message).toContain('folder oncall/ exports type "on-call": they must match');
  });

  test('a folder name that is not kebab-case', async () => {
    const problem = await problemOf({ 'On_Call/widget.js': widget('On_Call') });
    expect(problem.message).toContain('kebab-case');
  });

  test('an example that is not a valid config entry', async () => {
    const problem = await problemOf({
      'hello/widget.js': widget('hello').replace(
        "options: { name: 'dash' }",
        'options: { name: 3 }',
      ),
    });
    expect(problem.message).toContain('the example is not a valid config entry');
  });

  test('a fixture that is not JSON', async () => {
    const problem = await problemOf({
      'hello/widget.js': widget('hello'),
      'hello/fixture.json': '{ nope',
    });
    expect(problem.message).toStartWith('fixture.json is not valid JSON');
  });

  test('a widget that never finishes loading is cut off', async () => {
    const problem = await (async () => {
      const dir = await widgets({ 'slow/widget.js': 'await new Promise(() => {});' });
      const { problems } = await loadUserWidgets(dir, { timeoutMs: 50 });
      return problems[0]!;
    })();
    expect(problem.message).toBe('it does not load: loading it took longer than 0.05 s');
  });

  test('one broken widget leaves the others loaded', async () => {
    const dir = await widgets({
      'hello/widget.js': widget('hello'),
      'broken/widget.js': 'export default (',
    });
    const { widgets: loaded, problems } = await loadUserWidgets(dir);
    expect(loaded.map((w) => w.def.type)).toEqual(['hello']);
    expect(problems.map((p) => p.type)).toEqual(['broken']);
  });

  test('an edited file loads its new version', async () => {
    const dir = await widgets({ 'hello/widget.js': widget('hello') });
    const first = await loadUserWidgets(dir);
    expect(first.widgets[0]!.def.title).toBe('Hello');
    // A different size, so the module URL changes even within one mtime tick.
    await writeFile(
      join(dir, 'hello', 'widget.js'),
      widget('hello').replace("'Hello'", "'Hi there'"),
    );
    const second = await loadUserWidgets(dir);
    expect(second.widgets[0]!.def.title).toBe('Hi there');
  });

  test('reads fixture.json as the fixture', async () => {
    const dir = await widgets({
      'hello/widget.js': widget('hello'),
      'hello/fixture.json': JSON.stringify({ options: { name: 'x' }, data: [1] }),
    });
    const { widgets: loaded } = await loadUserWidgets(dir);
    expect(loaded[0]!.fixture).toEqual({ name: 'fixture.json', options: { name: 'x' }, data: [1] });
  });
});

describe('a config using user widgets', () => {
  /** A config folder with `config.yaml` using `widget`, and the user widgets in `files`. */
  async function source(widgetEntry: string, files: Record<string, string>) {
    const dir = await widgets(
      Object.fromEntries(Object.entries(files).map(([k, v]) => [`widgets/${k}`, v])),
    );
    const path = join(dir, 'config.yaml');
    await writeFile(
      path,
      `grid: { columns: 1, rows: 1 }\nwidgets:\n  - { id: w, position: { col: 0, row: 0 }, ${widgetEntry} }\n`,
    );
    const s = fileConfigSource({ kind: 'file', path, explicit: true });
    await s.prepare!();
    return { result: s.load(), path };
  }

  test('a loaded user widget type is valid, with its options', async () => {
    const { result } = await source("type: hello, options: { name: 'x' }", {
      'hello/widget.js': widget('hello'),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.widgets[0]!.options).toEqual({ name: 'x' });
    expect(result.widgetTypes?.map((w) => w.type)).toContain('hello');
    expect(result.widgetTypes?.map((w) => w.type)).toContain('clock');
  });

  test("options are checked against the widget's schema", async () => {
    const { result } = await source('type: hello, options: { name: 3 }', {
      'hello/widget.js': widget('hello'),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.path).toBe('widgets[0].options.name');
  });

  test('a widget that did not load is named in the error, not "unknown type"', async () => {
    const { result, path } = await source('type: oncall', {
      'oncall/widget.js': 'export default (',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]!.file).toBe(path);
    expect(result.issues[0]!.path).toBe('widgets[0].type');
    expect(result.issues[0]!.message).toStartWith(
      `user widget oncall did not load (${join(path, '..', 'widgets', 'oncall', 'widget.js')}): it does not load: `,
    );
  });

  test('a broken widget the config does not use leaves the config valid', async () => {
    const { result } = await source('type: hello', {
      'hello/widget.js': widget('hello'),
      'broken/widget.js': 'export default (',
    });
    expect(result.ok).toBe(true);
  });
});

describe('watching user widgets', () => {
  /** Resolves once `check` holds, polling for up to 5 s. */
  async function until(check: () => boolean) {
    for (let i = 0; i < 250 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(check()).toBe(true);
  }

  const typesOf = (result: ReturnType<ReturnType<typeof fileConfigSource>['load']>) =>
    result.ok ? (result.widgetTypes ?? []).map((w) => `${w.type}:${w.title}`) : [];

  test('a widgets folder made after start, and a saved widget, reload', async () => {
    const dir = await widgets({ 'config.yaml': 'grid: { columns: 1, rows: 1 }\n' });
    const s = fileConfigSource({ kind: 'file', path: join(dir, 'config.yaml'), explicit: true });
    await s.prepare!();
    expect(typesOf(s.load())).not.toContain('hello:Hello');
    let calls = 0;
    const stop = s.watch!(() => calls++);
    try {
      await mkdir(join(dir, 'widgets', 'hello'), { recursive: true });
      await writeFile(join(dir, 'widgets', 'hello', 'widget.js'), widget('hello'));
      await until(() => typesOf(s.load()).includes('hello:Hello'));

      const before = calls;
      await writeFile(
        join(dir, 'widgets', 'hello', 'widget.js'),
        widget('hello').replace("'Hello'", "'Hello again'"),
      );
      await until(() => calls > before && typesOf(s.load()).includes('hello:Hello again'));
    } finally {
      stop();
    }
  });
});

/** Runs dash with its config in `dir` (XDG_CONFIG_HOME=dir, so widgets are in dir/dash/widgets). */
async function dash(args: string[], dir: string) {
  const out: string[] = [];
  const err: string[] = [];
  const io: RouterIO = {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: { XDG_CONFIG_HOME: dir, PATH: process.env.PATH ?? '', HOME: dir, NO_COLOR: '1' },
    version: '0.1.0',
    commands,
    ask: () => Promise.resolve(false),
  };
  const outcome = await runCli(args, io);
  return {
    code: outcome.kind === 'exit' ? outcome.code : -1,
    stdout: out.join(''),
    stderr: err.join(''),
  };
}

describe('dash widgets new and check', () => {
  test('new writes a widget that check passes, and shows the config entry', async () => {
    const dir = await widgets({});
    const made = await dash(['widgets', 'new', 'oncall'], dir);
    expect(made.code).toBe(0);
    expect(made.stdout).toContain('type: oncall');
    expect(made.stdout).toContain('dash widgets check oncall');
    const checked = await dash(['widgets', 'check', 'oncall', '--json'], dir);
    expect(checked.code).toBe(0);
    const [result] = JSON.parse(checked.stdout) as { ok: boolean; rendered: string }[];
    expect(result!.ok).toBe(true);
    expect(result!.rendered).toContain('Oncall');
    expect(result!.rendered).toContain('load averages');
  });

  test('new refuses a built-in type, a bad name and an existing folder', async () => {
    const dir = await widgets({});
    const builtin = await dash(['widgets', 'new', 'clock'], dir);
    expect(builtin.code).toBe(1);
    expect(builtin.stderr).toContain('clock is a built-in widget type');
    const bad = await dash(['widgets', 'new', 'On_Call'], dir);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('kebab-case');
    expect((await dash(['widgets', 'new', 'oncall'], dir)).code).toBe(0);
    const again = await dash(['widgets', 'new', 'oncall'], dir);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('already exists');
  });

  test('check reports a load problem and exits 1', async () => {
    const dir = await widgets({ 'dash/widgets/broken/widget.js': 'export default (' });
    const checked = await dash(['widgets', 'check'], dir);
    expect(checked.code).toBe(1);
    expect(checked.stdout).toContain('✗ broken');
    expect(checked.stdout).toContain('it does not load');
  });

  test('check reports a widget that throws while drawing', async () => {
    const dir = await widgets({
      'dash/widgets/hello/widget.js': widget('hello').replace(
        "Component: ({ options }) => h(Text, null, 'hello ' + options.name),",
        "Component: () => { throw new Error('no luck'); },",
      ),
    });
    const checked = await dash(['widgets', 'check', '--json'], dir);
    expect(checked.code).toBe(1);
    const [result] = JSON.parse(checked.stdout) as { problems: string[] }[];
    expect(result!.problems).toEqual(['it threw while drawing: no luck']);
  });

  test('hooks from the API keep state, as in a built-in widget', async () => {
    const hooks = `
export default (api) =>
  api.defineWidget({
    api: 1,
    type: 'hello',
    title: 'Hello',
    description: 'Counts',
    platforms: ['darwin', 'linux'],
    requires: {},
    options: api.z.strictObject({}),
    example: { position: { col: 0, row: 0 } },
    Component: () => {
      const [n] = api.useState(() => 41);
      const one = api.useRef(1);
      return api.h(api.Text, null, 'n=' + (n + one.current));
    },
  });
`;
    const dir = await widgets({ 'dash/widgets/hello/widget.js': hooks });
    const checked = await dash(['widgets', 'check', 'hello', '--size', '20x3'], dir);
    expect(checked.stdout).toContain('n=42');
    expect(checked.code).toBe(0);
  });

  test('a data widget without fixture data is a check problem', async () => {
    const dir = await widgets({});
    await dash(['widgets', 'new', 'oncall'], dir);
    await rm(join(dir, 'dash', 'widgets', 'oncall', 'fixture.json'));
    const checked = await dash(['widgets', 'check', 'oncall'], dir);
    expect(checked.code).toBe(1);
    expect(checked.stdout).toContain('fixture.json needs "data"');
  });

  test('check with no widgets says how to make one; naming a missing one fails', async () => {
    const dir = await widgets({});
    const none = await dash(['widgets', 'check'], dir);
    expect(none.code).toBe(0);
    expect(none.stdout).toContain('dash widgets new <type>');
    expect((await dash(['widgets', 'check', 'nope'], dir)).code).toBe(1);
  });

  test('a bad --size is a usage error', async () => {
    const dir = await widgets({});
    expect((await dash(['widgets', 'check', '--size', 'big'], dir)).code).toBe(2);
  });
});

describe('dash widgets lists user widgets', () => {
  test('a loaded one with its folder, a broken one with its problem', async () => {
    const dir = await widgets({
      'dash/widgets/hello/widget.js': widget('hello'),
      'dash/widgets/broken/widget.js': 'export default (',
    });
    const listed = await dash(['widgets'], dir);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(/hello +Says hello {2}\(user widget, .*hello\)/);
    expect(listed.stdout).toMatch(/broken +✗ user widget did not load .*it does not load/);
    const json = JSON.parse((await dash(['widgets', '--json'], dir)).stdout) as {
      type: string;
      folder?: string;
      problem?: string;
      ready: boolean;
    }[];
    expect(json.find((w) => w.type === 'clock')?.folder).toBeUndefined();
    expect(json.find((w) => w.type === 'hello')?.folder).toBe(
      join(dir, 'dash', 'widgets', 'hello'),
    );
    expect(json.find((w) => w.type === 'broken')).toMatchObject({ ready: false });
    expect(json.find((w) => w.type === 'broken')?.problem).toStartWith('it does not load');
  });
});
