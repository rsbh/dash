import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { defaultConfig } from '../src/config/default.js';
import { formatIssue, loadConfigFile, parseConfig } from '../src/config/load.js';
import { fileConfigSource } from '../src/config/source.js';
import { configDir, displayPath, findConfig } from '../src/config/paths.js';
import { parseDuration } from '../src/config/schema.js';
import { widgetTypes } from '../src/widgets/registry.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-config-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('config paths', () => {
  const home = '/home/me';
  const existing =
    (...paths: string[]) =>
    (path: string) =>
      paths.includes(path);

  test('uses ~/.config/dash when XDG_CONFIG_HOME is unset', () => {
    expect(configDir({}, home)).toBe('/home/me/.config/dash');
    expect(configDir({ XDG_CONFIG_HOME: '' }, home)).toBe('/home/me/.config/dash');
  });

  test('prefers config.yaml, then config.yml, then config.json', () => {
    const dir = '/home/me/.config/dash';
    const all = existing(`${dir}/config.yaml`, `${dir}/config.yml`, `${dir}/config.json`);
    expect(findConfig({ env: {}, home, exists: all })).toMatchObject({
      path: `${dir}/config.yaml`,
    });
    const ymlAndJson = existing(`${dir}/config.yml`, `${dir}/config.json`);
    expect(findConfig({ env: {}, home, exists: ymlAndJson })).toMatchObject({
      path: `${dir}/config.yml`,
    });
    expect(findConfig({ env: {}, home, exists: existing(`${dir}/config.json`) })).toMatchObject({
      path: `${dir}/config.json`,
      explicit: false,
    });
  });

  test('XDG_CONFIG_HOME overrides the location', () => {
    const found = findConfig({
      env: { XDG_CONFIG_HOME: '/tmp/x' },
      home,
      exists: existing('/tmp/x/dash/config.yaml'),
    });
    expect(found).toEqual({ kind: 'file', path: '/tmp/x/dash/config.yaml', explicit: false });
  });

  test('an explicit path is used as given, relative to the cwd', () => {
    expect(findConfig({ explicit: './my.yaml', cwd: '/work', env: {}, home })).toEqual({
      kind: 'file',
      path: '/work/my.yaml',
      explicit: true,
    });
  });

  test('without a config it suggests config.yaml', () => {
    expect(findConfig({ env: {}, home, exists: () => false })).toEqual({
      kind: 'none',
      suggested: '/home/me/.config/dash/config.yaml',
      dir: '/home/me/.config/dash',
    });
  });

  test('displayPath uses ~ for the home directory', () => {
    expect(displayPath('/home/me/.config/dash/config.yaml', home)).toBe(
      '~/.config/dash/config.yaml',
    );
    expect(displayPath('/etc/dash.yaml', home)).toBe('/etc/dash.yaml');
  });
});

const valid = `
grid:
  columns: 4
  rows: [1, 2]
widgets:
  - id: clock
    type: clock
    position: { col: 0, row: 0 }
  - id: note
    type: text
    title: Notes
    refresh: 5m
    position: { col: 1, row: 0, colSpan: 3, rowSpan: 2 }
    options: { text: hello }
`;

const parse = (text: string, file = 'config.yaml') => parseConfig(text, file, widgetTypes);
function issuesOf(text: string) {
  const result = parse(text);
  if (result.ok) throw new Error('expected the config to be invalid');
  return result.issues;
}

describe('config validation', () => {
  test('a valid config parses with defaults filled in', () => {
    const result = parse(valid);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.grid).toEqual({ columns: 4, rows: [1, 2], gap: 0 });
    expect(result.config.widgets[0]).toMatchObject({
      id: 'clock',
      position: { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      options: { seconds: false },
    });
    expect(result.config.widgets[1]).toMatchObject({
      title: 'Notes',
      refreshMs: 300_000,
      options: { text: 'hello', align: 'left' },
    });
  });

  test('the mouse is on unless turned off', () => {
    const on = parse(valid);
    const off = parse(`mouse: false\n${valid}`);
    expect(on.ok && on.config.mouse).toBe(true);
    expect(off.ok && off.config.mouse).toBe(false);
    expect(issuesOf(`mouse: maybe\n${valid}`)[0]?.path).toBe('mouse');
  });

  test('JSON configs work the same', () => {
    const json = JSON.stringify({
      grid: { columns: 1, rows: 1 },
      widgets: [{ id: 'c', type: 'clock', position: { col: 0, row: 0 } }],
    });
    expect(parse(json, 'config.json').ok).toBe(true);
  });

  test('a YAML syntax error names the file and line', () => {
    const [issue] = issuesOf('grid:\n  columns: 4\n  rows: 2\nwidgets: : x\n');
    expect(issue?.file).toBe('config.yaml');
    expect(issue?.line).toBe(4);
    expect(formatIssue(issue!)).toStartWith('config.yaml:4: ');
  });

  test('an unknown type names the field path and lists the known types', () => {
    const text = `${valid}  - id: w\n    type: no-such-widget\n    position: { col: 0, row: 1 }\n`;
    const issues = issuesOf(text);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: 'widgets[2].type',
        message: `unknown widget type "no-such-widget". Known types: ${widgetTypes.map((w) => w.type).join(', ')}`,
        line: 16,
      }),
    );
  });

  test('a duplicate id names both entries', () => {
    const text = `${valid}  - id: clock\n    type: clock\n    position: { col: 0, row: 1 }\n`;
    expect(issuesOf(text)).toContainEqual(
      expect.objectContaining({
        path: 'widgets[2].id',
        message: 'duplicate widget id "clock" (also used by widgets[0])',
      }),
    );
  });

  test('widget options are checked against the widget type', () => {
    const text = valid.replace('options: { text: hello }', 'options: { text: 5 }');
    expect(issuesOf(text)).toContainEqual(
      expect.objectContaining({ path: 'widgets[1].options.text' }),
    );
  });

  test('a widget outside the grid is an error', () => {
    const text = valid.replace('colSpan: 3', 'colSpan: 4');
    expect(issuesOf(text)).toContainEqual(
      expect.objectContaining({
        path: 'widgets[1].position',
        message: expect.stringContaining('exceeds the grid width'),
      }),
    );
  });

  test('overlapping widgets are an error naming both', () => {
    const text = valid.replace('col: 1, row: 0', 'col: 0, row: 0');
    expect(issuesOf(text)).toContainEqual(
      expect.objectContaining({ message: 'widgets "clock" and "note" overlap' }),
    );
  });

  test('unknown keys and bad durations are reported', () => {
    expect(issuesOf(valid.replace('rows: [1, 2]', 'rows: [1, 2]\n  cols: 3'))).toContainEqual(
      expect.objectContaining({ path: 'grid' }),
    );
    expect(issuesOf(valid.replace('refresh: 5m', 'refresh: soon'))).toContainEqual(
      expect.objectContaining({ path: 'widgets[1].refresh' }),
    );
  });

  test('durations', () => {
    expect(parseDuration('30s')).toBe(30_000);
    expect(parseDuration('5m')).toBe(300_000);
    expect(parseDuration('1h')).toBe(3_600_000);
    expect(parseDuration('250ms')).toBe(250);
    expect(parseDuration(90)).toBe(90_000);
    expect(parseDuration('0s')).toBeUndefined();
    expect(parseDuration('soon')).toBeUndefined();
  });

  test('a missing file is reported with its path', () => {
    const file = join(temp, 'missing.yaml');
    expect(loadConfigFile(file, widgetTypes)).toEqual({
      ok: false,
      issues: [{ file, path: '', message: 'file not found' }],
    });
  });

  test('files are read from disk', () => {
    const file = join(temp, 'config.yaml');
    writeFileSync(file, valid);
    expect(loadConfigFile(file, widgetTypes).ok).toBe(true);
  });

  test('the default layout is valid and names the suggested path', () => {
    const config = defaultConfig('/home/me/.config/dash/config.yaml', '/home/me');
    // startWork is resolved (every default filled in), not something a file holds.
    const result = parse(JSON.stringify({ ...config, startWork: undefined }));
    expect(result.ok).toBe(true);
    expect(JSON.stringify(config)).toContain('~/.config/dash/config.yaml');
  });

  test('the default layout gives each widget its options with every default filled in', () => {
    // It skips the option schemas, so a new option with a default must be written here too:
    // a widget given options without it would read undefined.
    const config = defaultConfig('/home/me/.config/dash/config.yaml', '/home/me');
    for (const widget of config.widgets) {
      const def = widgetTypes.find((w) => w.type === widget.type)!;
      expect(widget.options).toEqual(def.options.parse(widget.options ?? {}));
    }
  });
});

describe('shipped examples', () => {
  test('examples/config.yaml is valid', () => {
    // Loaded the way dash loads it, so the example's custom theme in examples/themes/ counts.
    const file = new URL('../examples/config.yaml', import.meta.url).pathname;
    const source = fileConfigSource({ kind: 'file', path: file, explicit: true });
    expect(source.load()).toMatchObject({ ok: true, config: { theme: 'night' } });
  });

  test('the terminal and actions examples in docs/config.md are valid', () => {
    const docs = readFileSync(new URL('../docs/config.md', import.meta.url), 'utf8');
    const section = (heading: string) =>
      /```yaml\n([\s\S]*?)```/.exec(docs.slice(docs.indexOf(heading)))?.[1] ?? '';
    const yaml = `${section('## `terminal`')}${section('## `actions`')}grid: { columns: 1, rows: 1 }\n`;
    const result = parseConfig(yaml, 'docs.yaml', widgetTypes);
    expect(result).toMatchObject({ ok: true, config: { actions: { checkout: { kind: 'tab' } } } });
  });

  test('the JSON example in docs/config.md is valid', () => {
    const docs = readFileSync(new URL('../docs/config.md', import.meta.url), 'utf8');
    const json = /```json\n([\s\S]*?)```/.exec(docs)?.[1] ?? '';
    expect(parseConfig(json, 'config.json', widgetTypes)).toMatchObject({ ok: true });
  });
});

describe('review fixes: parsing', () => {
  test('an unresolved YAML alias is a config issue, not a crash', () => {
    const result = parse('grid: *missing\n');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toContain('Unresolved alias');
  });

  test('.json files are parsed as strict JSON', () => {
    const result = parse('grid: { columns: 2, rows: 1 }\n', 'config.json');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]).toMatchObject({ file: 'config.json', path: '' });
    expect(result.issues[0]?.message).toStartWith('not valid JSON');
  });

  test('valid JSON still gets line numbers for validation errors', () => {
    const json =
      '{\n  "grid": { "columns": 1, "rows": 1 },\n  "widgets": [\n    { "id": "w", "type": "no-such-widget", "position": { "col": 0, "row": 0 } }\n  ]\n}\n';
    const result = parse(json, 'config.json');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]).toMatchObject({ path: 'widgets[0].type', line: 4 });
  });
});
