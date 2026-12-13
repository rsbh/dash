import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../../app.js';
import { createNoneAdapter } from '../../terminal/none.js';
import { readFixtures } from '../../devkit/fixtures.js';
import { previewCtx, renderWidget, WidgetPreview } from '../../devkit/harness.js';
import { builtinThemes } from '../../theme/builtins.js';
import { ThemeProvider } from '../../theme/context.js';
import type { ResourceState } from '../use-resource.js';
import { memorySource } from '../../../test/fixtures/widgets.js';
import { widgetTypes } from '../registry.js';
import todo from './index.js';
import { advance, nextStatus, readTodos, todoPath, updateTodos, withLock } from './store.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-todo-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
afterEach(() => cleanup());
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
/** Retries `check` until it passes, for up to 2 s: file writes and reloads take a moment on slow machines. */
async function eventually(check: () => void, ms = 2000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await tick(20);
    }
  }
}
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name);
let files = 0;
const freshFile = () => join(temp, `list-${++files}`, 'todo.json');
const items = (file: string) =>
  (
    JSON.parse(readFileSync(file, 'utf8')) as {
      items: { id: string; text: string; status: string }[];
    }
  ).items;

describe('todo store', () => {
  test('the default file is todo.json in the dash config folder', () => {
    expect(todoPath(undefined, { HOME: '/home/me' })).toBe('/home/me/.config/dash/todo.json');
    expect(todoPath(undefined, { HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' })).toBe(
      '/cfg/dash/todo.json',
    );
    expect(todoPath('~/notes/todo.json', { HOME: '/home/me' })).toBe('/home/me/notes/todo.json');
    expect(todoPath('/srv/todo.json', {})).toBe('/srv/todo.json');
  });

  test('a missing file is an empty list, and the first change creates it', async () => {
    const file = freshFile();
    expect(await readTodos(file)).toEqual([]);
    await updateTodos(file, () => [{ id: 'x', text: 'one', status: 'todo' }]);
    expect(items(file)).toEqual([{ id: 'x', text: 'one', status: 'todo' }] as never);
  });

  test('status goes todo, doing, done and around', () => {
    expect([nextStatus('todo'), nextStatus('doing'), nextStatus('done')]).toEqual([
      'doing',
      'done',
      'todo',
    ]);
  });

  test('a change keeps edits made elsewhere and fields other tools added', async () => {
    const file = freshFile();
    await updateTodos(file, () => [{ id: 'a', text: 'a', status: 'todo' }]);
    // Someone else adds an item and a field meanwhile.
    writeFileSync(
      file,
      JSON.stringify({
        owner: 'me',
        items: [...items(file), { id: 'b', text: 'b', status: 'todo', due: 'friday' }],
      }),
    );
    await advance(file, 'a');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      owner: string;
      items: Record<string, string>[];
    };
    expect(saved.owner).toBe('me');
    expect(saved.items.map((i) => [i.id, i.status, i.due])).toEqual([
      ['a', 'doing', undefined],
      ['b', 'todo', 'friday'],
    ]);
  });

  test('quick changes in a row are all kept', async () => {
    const file = freshFile();
    await Promise.all(
      ['one', 'two', 'three'].map((text) =>
        updateTodos(file, (list) => [...list, { id: text, text, status: 'todo' as const }]),
      ),
    );
    expect(items(file).map((i) => i.text)).toEqual(['one', 'two', 'three']);
  });

  test('a lock left by a dash that died is taken over', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    // No process has this id (above the largest pid on macOS and Linux).
    writeFileSync(`${file}.lock`, `${hostname()}:4194999:old`);
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    await updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
    expect(items(file)).toHaveLength(1);
  });

  test('an old lock whose dash still runs is not taken over', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    writeFileSync(`${file}.lock`, `${hostname()}:${process.pid}:paused`);
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    const add = updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
    expect(add).rejects.toThrow('busy');
    await add.catch(() => {});
    expect(items(file)).toEqual([]);
    expect(readFileSync(`${file}.lock`, 'utf8')).toEndWith(':paused');
  });

  test('a holder whose lock was taken over does not publish', async () => {
    const file = freshFile();
    await updateTodos(file, () => [{ id: 'mine', text: 'mine', status: 'todo' }]);
    const late = withLock(file, async (stillHeld) => {
      // Another dash takes over meanwhile, and commits its change.
      writeFileSync(`${file}.lock`, `${hostname()}:${process.pid}:other`);
      await stillHeld();
      return 'published';
    });
    expect(late).rejects.toThrow('another dash took over');
    await late.catch(() => {});
    // The new holder's lock is left alone.
    expect(readFileSync(`${file}.lock`, 'utf8')).toEndWith(':other');
  });

  test('saving through a symlink changes its target and keeps the link', async () => {
    const target = freshFile();
    await updateTodos(target, () => [{ id: 'a', text: 'a', status: 'todo' }]);
    const link = join(dirname(target), 'link.json');
    symlinkSync(target, link);
    await updateTodos(link, (list) => [...list, { id: 'b', text: 'b', status: 'todo' }]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(items(target).map((i) => i.id)).toEqual(['a', 'b']);
  });

  test('a file with two items sharing an id is reported, not changed', async () => {
    const file = freshFile();
    const twice = `${JSON.stringify({
      items: [
        { id: 'a', text: 'one', status: 'todo' },
        { id: 'a', text: 'two', status: 'todo' },
      ],
    })}\n`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, twice);
    expect(readTodos(file)).rejects.toThrow('duplicate id "a"');
    const remove = updateTodos(file, (list) => list.filter((i) => i.id !== 'a'));
    await remove.catch(() => {});
    expect(remove).rejects.toThrow('duplicate id');
    expect(readFileSync(file, 'utf8')).toBe(twice);
  });

  test('an invalid file is reported and never overwritten', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    writeFileSync(file, '{ "items": [ oops');
    expect(readTodos(file)).rejects.toThrow('is not valid JSON');
    expect(updateTodos(file, () => [])).rejects.toThrow('fix it or move it away');
    await tick();
    expect(readFileSync(file, 'utf8')).toBe('{ "items": [ oops');
    writeFileSync(file, '{ "items": [{ "id": "a", "text": "x", "status": "later" }] }');
    expect(readTodos(file)).rejects.toThrow('items.0.status');
  });
});

describe('todo widget', () => {
  test('shows each item with its status, finished ones last', () => {
    const frame = renderWidget(todo, { fixture: fixture('default') }).lastFrame() ?? '';
    const lines = frame.split('\n');
    const at = (text: string) => lines.findIndex((l) => l.includes(text));
    expect(lines[at('Review the widget contract PR')]).toContain('[~]');
    expect(lines[at('Write the weather widget')]).toContain('[ ]');
    expect(lines[at('Reply to the CodeRabbit comments')]).toContain('[x]');
  });

  test('the selection is cleared when an error view replaces the list', () => {
    const selections: unknown[] = [];
    const ctx = { ...previewCtx(), setSelection: (s: unknown) => void selections.push(s) };
    const preview = (data: ResourceState<unknown>) => (
      <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
        <WidgetPreview
          def={todo}
          options={{ showDone: true }}
          data={data}
          size={{ w: 40, h: 8 }}
          ctx={ctx}
        />
      </ThemeProvider>
    );
    const ui = render(
      preview({ status: 'ready', data: fixture('default')!.data, refreshing: false }),
    );
    expect(selections.at(-1)).toMatchObject({ text: 'Review the widget contract PR' });
    ui.rerender(
      preview({ status: 'error', error: 'todo.json is not valid JSON', refreshing: false }),
    );
    expect(ui.lastFrame()).toContain('not valid JSON');
    expect(selections.at(-1)).toBeUndefined();
  });

  test('an empty list says how to add an item', () => {
    expect(renderWidget(todo, { fixture: fixture('empty') }).lastFrame()).toContain(
      'Press a to add an item',
    );
  });

  test('in the playground, changes stay in memory', async () => {
    const { Playground } = await import('../../../scripts/widget-dev.js');
    const ui = render(
      <Playground def={todo} fixtures={[fixture('default')!]} size={{ w: 50, h: 10 }} />,
    );
    await tick();
    for (const key of ['a', 'Try the playground', '\r']) {
      ui.stdin.write(key);
      await tick();
    }
    expect(ui.lastFrame()).toContain('[ ] Try the playground');
    ui.stdin.write(' ');
    await tick();
    expect(ui.lastFrame()).toContain('[~] Try the playground');
  });

  test('showDone: false hides finished items', () => {
    const frame =
      renderWidget(todo, { fixture: fixture('long'), size: { w: 40, h: 12 } }).lastFrame() ?? '';
    expect(frame).toContain('Item three');
    expect(frame).not.toContain('Item four');
  });
});

const start = (file: string) => {
  const yaml = `grid: { columns: 2, rows: 1 }
widgets:
  - { id: todo, type: todo, position: { col: 0, row: 0 }, options: { file: ${JSON.stringify(file)} } }
  - { id: note, type: text, position: { col: 1, row: 0 }, options: { text: hi } }
`;
  const ui = render(
    <App
      version="0.1.0"
      source={memorySource(yaml, widgetTypes).source}
      widgetTypes={widgetTypes}
      monochrome
      terminal={() => createNoneAdapter()}
      env={{ HOME: temp }}
    />,
  );
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      ui.stdin.write(key);
      await tick();
    }
  };
  return { ui, type, frame: () => ui.lastFrame() ?? '' };
};

describe('todo in dash', () => {
  test('add, advance, edit and delete items; the file follows', async () => {
    const file = freshFile();
    const { type, frame } = start(file);
    await eventually(() => expect(frame()).toContain('Press a to add an item'));

    // q and Tab while typing are text, not quit and focus.
    await type('a', 'Buy milk', ' ', 'q', '\t', '\r');
    await eventually(() => {
      expect(items(file).map((i) => [i.text, i.status])).toEqual([['Buy milk q', 'todo']]);
      expect(frame()).toContain('[ ] Buy milk q');
    });

    await type('a', 'Call Sam', '\r');
    await eventually(() => expect(frame()).toContain('[ ] Call Sam'));
    await type('k', ' ');
    await eventually(() => expect(items(file).map((i) => i.status)).toEqual(['doing', 'todo']));

    await type('e', '\u007F\u007F', '\r');
    await eventually(() => expect(items(file)[0]!.text).toBe('Buy milk'));

    await type('a', 'never mind', '\u001B');
    await tick(100);
    expect(items(file)).toHaveLength(2);

    await type('j', 'd');
    expect(frame()).toContain('Press d again to delete');
    await tick(100);
    expect(items(file)).toHaveLength(2);
    await type('d');
    await eventually(() => expect(items(file).map((i) => i.text)).toEqual(['Buy milk']));
  });

  test('deleting an item selects the one that took its place', async () => {
    const file = freshFile();
    await updateTodos(file, () =>
      ['A', 'B', 'C', 'D'].map((text) => ({ id: text, text, status: 'todo' as const })),
    );
    const { type, frame } = start(file);
    await eventually(() => expect(frame()).toContain('[ ] D'));
    await type('j', 'j', 'd', 'd');
    await eventually(() => expect(items(file).map((i) => i.text)).toEqual(['A', 'B', 'D']));
    // D is selected now, not A: space advances D.
    await type(' ');
    await eventually(() =>
      expect(items(file).map((i) => i.status)).toEqual(['todo', 'todo', 'doing']),
    );
  });

  test('an invalid file shows the error and stays as it was', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    writeFileSync(file, 'not json');
    const { frame, type } = start(file);
    await tick();
    // The todo frame's text as one line: the message wraps where the temp path ends.
    const todoText = frame()
      .split('\n')
      .map((line) => line.split(/[┃│║]/)[1] ?? '')
      .join(' ')
      .replaceAll(/\s+/g, ' ');
    expect(todoText).toContain('is not valid JSON');
    expect(todoText).toContain('fix it or move it away');
    await type('a', 'x', '\r');
    expect(readFileSync(file, 'utf8')).toBe('not json');
  });
});
