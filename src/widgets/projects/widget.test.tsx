import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../../app.js';
import { fixtureContext, readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import { findProjects } from '../../projects/load.js';
import { fileProjectsStore, staticProjectsStore } from '../../projects/store.js';
import { fakeMouse, memorySource, recordingAdapter } from '../../../test/fixtures/widgets.js';
import { widgetTypes } from '../registry.js';
import { createSource, type ProjectsData } from './data.js';
import projects from './index.js';
import { filterRows } from './widget.js';

afterEach(() => cleanup());
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name)!;
const rows = (fixture('default').data as ProjectsData).rows;
const signal = new AbortController().signal;
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

const temp = mkdtempSync(join(tmpdir(), 'dash-projects-widget-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

async function eventually(check: () => void, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await tick(25);
    }
  }
}

const project = (id: string, path: string, tags: string[] = []) => ({
  id,
  name: id.toUpperCase(),
  repo: `acme/${id}`,
  path,
  tags,
  defaultBranch: 'main',
  workspace: 'default',
});

describe('projects widget', () => {
  test('shows each project with its tags, and its branch or what is wrong', () => {
    const lines = (renderWidget(projects, { fixture: fixture('default') }).lastFrame() ?? '').split(
      '\n',
    );
    const line = (text: string) => lines.find((l) => l.includes(text)) ?? '';
    expect(line('Acme API')).toContain('#backend #payments');
    expect(line('Acme API')).toContain('main');
    expect(line('Acme Web')).toContain('fix-login');
    expect(line('Docs')).toContain('! folder not found');
  });

  test('with no projects it says how to add one', () => {
    const frame = renderWidget(projects, { fixture: fixture('empty'), state: 'empty' }).lastFrame();
    expect(frame).toContain('dash projects add');
  });

  test('j and Enter open the selected project; / filters by name, id or tag', async () => {
    const ui = renderWidget(projects, { fixture: fixture('default') });
    await tick();
    ui.stdin.write('j');
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).toContain('opened tab web');

    for (const key of ['/', 'p', 'a', 'y']) ui.stdin.write(key);
    await tick();
    expect(ui.lastFrame()).toContain('/pay');
    expect(ui.lastFrame()).toContain('Acme API');
    expect(ui.lastFrame()).not.toContain('Acme Web');
    ui.stdin.write('\u001B');
    await tick();
    expect(ui.lastFrame()).toContain('Acme Web');
  });

  test('a click selects a project; a second click opens it', async () => {
    const ui = renderWidget(projects, { fixture: fixture('default') });
    await tick();
    ui.mouse({ kind: 'click', x: 2, y: 1 });
    await tick();
    expect(ui.lastFrame()).not.toContain('opened tab');
    ui.mouse({ kind: 'click', x: 2, y: 1 });
    await tick();
    expect(ui.lastFrame()).toContain('opened tab web');
  });

  test('unfocused, a click only selects; a double-click opens', async () => {
    const ui = renderWidget(projects, { fixture: fixture('default'), focused: false });
    await tick();
    // API is selected, but the widget is not focused: a click there selects it again.
    ui.mouse({ kind: 'click', x: 0, y: 0 });
    expect(ui.enters()).toBe(0);
    ui.mouse({ kind: 'click', x: 0, y: 2 });
    expect(ui.enters()).toBe(0);
    ui.mouse({ kind: 'double', x: 0, y: 2 });
    expect(ui.enters()).toBe(1);
  });

  test('a click on a scrolled list picks the row drawn there; the wheel moves the selection', async () => {
    const ui = renderWidget(projects, { fixture: fixture('default'), size: { w: 40, h: 4 } });
    await tick();
    ui.mouse({ kind: 'wheel', direction: 'down', x: 0, y: 0 });
    ui.mouse({ kind: 'wheel', direction: 'down', x: 0, y: 0 });
    await tick();
    // Docs is selected, so the list scrolled one row: web is drawn first.
    expect(ui.lastFrame()).not.toContain('Acme API');
    ui.mouse({ kind: 'click', x: 0, y: 0 });
    ui.mouse({ kind: 'click', x: 0, y: 0 });
    await tick();
    expect(ui.lastFrame()).toContain('opened tab web');
  });

  test('a double-click acts on the row its first click picked, though the list scrolled between', async () => {
    const ui = renderWidget(projects, { fixture: fixture('default'), size: { w: 40, h: 4 } });
    await tick();
    for (const key of ['j', 'j']) ui.stdin.write(key);
    await tick();
    // Web and Docs are drawn; a click on Web scrolls it down a row.
    expect(ui.lastFrame()).not.toContain('Acme API');
    ui.mouse({ kind: 'click', x: 0, y: 0 });
    await tick();
    expect(ui.lastFrame()).toContain('Acme API');
    ui.mouse({ kind: 'double', x: 0, y: 0 });
    await tick();
    expect(ui.lastFrame()).toContain('opened tab web');
  });

  test('while filtering, clicks are left alone', async () => {
    const ui = renderWidget(projects, { fixture: fixture('default') });
    await tick();
    ui.stdin.write('/');
    await tick();
    ui.mouse({ kind: 'double', x: 0, y: 1 });
    await tick();
    expect(ui.lastFrame()).toContain('/▏');
    expect(ui.lastFrame()).not.toContain('opened tab');
  });

  test('filtering matches name, id and tags, ignoring case', () => {
    expect(filterRows(rows, 'WEB').map((r) => r.id)).toEqual(['web']);
    expect(filterRows(rows, 'front').map((r) => r.id)).toEqual(['web']);
    expect(filterRows(rows, 'doc').map((r) => r.id)).toEqual(['docs']);
    expect(filterRows(rows, '  ').map((r) => r.id)).toEqual(['api', 'web', 'docs']);
  });
});

describe('projects data', () => {
  test("each project gets its folder's branch, or a warning", async () => {
    const repo = join(temp, 'repo');
    const plain = join(temp, 'plain');
    mkdirSync(repo, { recursive: true });
    mkdirSync(plain, { recursive: true });
    const ctx = fixtureContext({
      projects: staticProjectsStore([
        project('api', repo, ['backend']),
        project('plain', plain),
        project('gone', join(temp, 'missing')),
      ]),
      exec: {
        [`git -C ${repo} rev-parse --is-inside-work-tree`]: 'true\n',
        [`git -C ${repo} branch --show-current`]: 'retry-webhooks\n',
        [`git -C ${plain} rev-parse --is-inside-work-tree`]: new Error(
          'fatal: not a git repository',
        ),
      },
    });
    const data = await createSource(projects.options.parse({}), ctx).load(signal);
    expect(data.rows.map((r) => [r.id, r.branch, r.warnings])).toEqual([
      ['api', 'retry-webhooks', []],
      ['plain', undefined, ['not a git repo']],
      ['gone', undefined, ['folder not found']],
    ]);

    const tagged = await createSource(projects.options.parse({ tags: ['Backend'] }), ctx).load(
      signal,
    );
    expect(tagged.rows.map((r) => r.id)).toEqual(['api']);
  });
});

/** One line of a projects file. */
const entry = (id: string) => `  - { id: ${id}, name: ${id}-name, repo: acme/${id}, path: . }\n`;

describe('projects in dash', () => {
  const yaml = `grid: { columns: 1, rows: 1 }
widgets:
  - { id: projects, type: projects, position: { col: 0, row: 0 } }
`;

  test('Enter shows or opens a tab named after the project, in its folder', async () => {
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        terminal={() => adapter}
        env={{ PATH: '/usr/bin:/bin' }}
        projects={staticProjectsStore([project('api', temp)])}
      />,
    );
    await eventually(() => expect(ui.lastFrame()).toContain('API'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    ui.stdin.write('\r');
    await eventually(() =>
      expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
        name: 'api',
        cwd: temp,
        group: 'default',
      }),
    );
  });

  test('after its project goes away, the selection follows the one that took its place', async () => {
    const dir = mkdtempSync(join(temp, 'select-'));
    const file = join(dir, 'projects.yaml');
    const save = (...ids: string[]) => writeFileSync(file, `projects:\n${ids.map(entry).join('')}`);
    save('api', 'web', 'docs');
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        terminal={() => adapter}
        env={{ PATH: '/usr/bin:/bin' }}
        projects={fileProjectsStore(() =>
          findProjects({ kind: 'file', path: join(dir, 'config.yaml'), explicit: false }),
        )}
      />,
    );
    await eventually(() => expect(ui.lastFrame()).toContain('api-name'));
    save('web', 'docs');
    await eventually(() => expect(ui.lastFrame()).not.toContain('api-name'));
    await tick(100);
    save('docs', 'web');
    await eventually(() => expect(ui.lastFrame()).toMatch(/docs-name[\s\S]*web-name/));
    await tick(100);
    ui.stdin.write('\r');
    await eventually(() =>
      expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({ name: 'web' }),
    );
  });

  test('in dash, a second click runs the action bound to Enter on that project', async () => {
    const bound = `actions:
  show: { kind: tab, name: '{{id}}' }
grid: { columns: 1, rows: 1 }
widgets:
  - { id: projects, type: projects, position: { col: 0, row: 0 }, actions: { enter: show } }
`;
    const { adapter, calls } = recordingAdapter();
    const mouse = fakeMouse();
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(bound, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        terminal={() => adapter}
        env={{ PATH: '/usr/bin:/bin' }}
        projects={staticProjectsStore([project('api', temp), project('web', temp)])}
        mouse={mouse}
      />,
    );
    mouse.typeInto = (keys) => ui.stdin.write(keys);
    await eventually(() => expect(ui.lastFrame()).toContain('WEB'));
    await tick(100);
    const lines = (ui.lastFrame() ?? '').split('\n');
    const y = lines.findIndex((l) => l.includes('WEB'));
    const x = lines[y]!.indexOf('WEB');
    mouse.click(x, y);
    await tick();
    expect(calls.filter((c) => c.op === 'openTab')).toEqual([]);
    mouse.click(x, y);
    await eventually(() =>
      expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({ name: 'web' }),
    );
  });

  test('with an action bound to Enter, keys faster than redraws act on the right project', async () => {
    const bound = `actions:
  show: { kind: tab, name: '{{id}}' }
grid: { columns: 1, rows: 1 }
widgets:
  - { id: projects, type: projects, position: { col: 0, row: 0 }, actions: { enter: show } }
`;
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(bound, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        terminal={() => adapter}
        env={{ PATH: '/usr/bin:/bin' }}
        projects={staticProjectsStore([project('api', temp), project('web', temp)])}
      />,
    );
    await eventually(() => expect(ui.lastFrame()).toContain('WEB'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    const opened = () =>
      calls.filter((c) => c.op === 'openTab').map((c) => (c.args[0] as { name: string }).name);

    ui.stdin.write('j');
    ui.stdin.write('\r');
    await eventually(() => expect(opened()).toEqual(['web']));

    ui.stdin.write('k');
    for (const key of ['/', 'a', 'p', 'i', '\r']) ui.stdin.write(key);
    await tick(150);
    expect(opened()).toEqual(['web']);
    expect(ui.lastFrame()).toContain('/api');
    expect(ui.lastFrame()).not.toContain('▏');
    ui.stdin.write('\r');
    await eventually(() => expect(opened()).toEqual(['web', 'api']));
  });

  test('saving the projects file updates the list; a bad save keeps it and says why', async () => {
    const dir = mkdtempSync(join(temp, 'config-'));
    const file = join(dir, 'projects.yaml');
    writeFileSync(file, `projects:\n${entry('api')}`);
    const store = fileProjectsStore(() =>
      findProjects({ kind: 'file', path: join(dir, 'config.yaml'), explicit: false }),
    );
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        env={{ PATH: '/usr/bin:/bin' }}
        projects={store}
      />,
    );
    await eventually(() => expect(ui.lastFrame()).toContain('api-name'));

    writeFileSync(file, `projects:\n${entry('api')}${entry('web')}`);
    await eventually(() => expect(ui.lastFrame()).toContain('web-name'));

    writeFileSync(file, `projects:\n${entry('api')}  - { id: Bad }\n`);
    await eventually(() => expect(ui.lastFrame()).toContain('Projects not applied'));
    expect(ui.lastFrame()).toContain('web-name');
  });
});
