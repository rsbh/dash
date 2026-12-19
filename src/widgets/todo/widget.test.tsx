import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import {
  lstatSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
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
import { WidgetInputContext } from '../input.js';
import { widgetTypes } from '../registry.js';
import todo from './index.js';
import { advance, nextStatus, readTodos, todoPath, updateTodos, withLock } from './store.js';
import { dropLastCharacter } from './widget.js';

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

  test("another machine's or an unreadable lock is never assumed abandoned", async () => {
    for (const owner of ['other-host:1:x', 'not a lock']) {
      const file = freshFile();
      await updateTodos(file, () => []);
      writeFileSync(`${file}.lock`, owner);
      const old = new Date(Date.now() - 60_000);
      utimesSync(`${file}.lock`, old, old);
      const add = updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
      expect(add).rejects.toThrow('busy');
      await add.catch(() => {});
      expect(readFileSync(`${file}.lock`, 'utf8')).toBe(owner);
    }
  }, 10_000);

  test('recovering a stale lock is exclusive: it waits for a recovery under way', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    const dead = `${hostname()}:4194999:dead`;
    writeFileSync(`${file}.lock`, dead);
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    // A live dash is recovering it: this one does not remove it as well.
    writeFileSync(`${file}.lock.break`, `${hostname()}:${process.pid}:recovering`);
    const add = updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
    expect(add).rejects.toThrow('busy');
    await add.catch(() => {});
    expect(readFileSync(`${file}.lock`, 'utf8')).toBe(dead);
    // A recovery left by a dash that died is cleared, and recovery goes on.
    writeFileSync(`${file}.lock.break`, `${hostname()}:4194999:died`);
    await updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
    expect(items(file)).toHaveLength(1);
    expect(existsSync(`${file}.lock.break`)).toBe(false);
  });

  test('a stale lock that cannot be removed fails the change instead of hanging', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    writeFileSync(`${file}.lock`, `${hostname()}:4194999:dead`);
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    chmodSync(dirname(file), 0o555);
    try {
      const add = updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
      expect(add).rejects.toThrow();
      await add.catch(() => {});
    } finally {
      chmodSync(dirname(file), 0o755);
    }
  });

  test("a save keeps the file's permissions", async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    chmodSync(file, 0o600);
    await updateTodos(file, (list) => [...list, { id: 'a', text: 'a', status: 'todo' }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test('a relative link resolves against the folder it is really in', async () => {
    const root = dirname(freshFile());
    mkdirSync(join(root, 'real', 'subdir'), { recursive: true });
    await updateTodos(join(root, 'real', 'todo.json'), () => [
      { id: 'a', text: 'a', status: 'todo' },
    ]);
    symlinkSync('../todo.json', join(root, 'real', 'subdir', 'todo.link'));
    symlinkSync(join(root, 'real', 'subdir'), join(root, 'alias'));
    await updateTodos(join(root, 'alias', 'todo.link'), (list) => [
      ...list,
      { id: 'b', text: 'b', status: 'todo' },
    ]);
    expect(items(join(root, 'real', 'todo.json')).map((i) => i.id)).toEqual(['a', 'b']);
    expect(existsSync(join(root, 'todo.json'))).toBe(false);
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

  test('a click selects an item, so keys act on it; a second click presses Enter', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    ui.mouse({ kind: 'click', x: 4, y: 2 });
    expect(ui.enters()).toBe(0);
    for (const key of ['d', 'd']) ui.stdin.write(key);
    await tick(80);
    expect(ui.lastFrame()).not.toContain('Reply to the CodeRabbit comments');
    ui.mouse({ kind: 'click', x: 4, y: 0 });
    ui.mouse({ kind: 'click', x: 4, y: 0 });
    expect(ui.enters()).toBe(1);
  });

  test('a click picks the item drawn there, though a delete is not drawn yet', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    // The first item is deleted, but the screen still shows it, so the second
    // line still shows "Write the weather widget".
    ui.stdin.write('d');
    ui.stdin.write('d');
    await new Promise((resolve) => setImmediate(resolve));
    expect(ui.lastFrame()).toContain('Review the widget contract PR');
    ui.mouse({ kind: 'click', x: 4, y: 1 });
    await tick(80);
    ui.stdin.write('e');
    await tick();
    expect(ui.lastFrame()).toContain('edit: Write the weather widget');
  });

  test('the wheel moves the selection; clicks wait while typing', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    ui.mouse({ kind: 'wheel', direction: 'down', x: 0, y: 0 });
    for (const key of ['d', 'd']) ui.stdin.write(key);
    await tick(80);
    expect(ui.lastFrame()).not.toContain('Write the weather widget');
    ui.stdin.write('a');
    await tick();
    ui.mouse({ kind: 'double', x: 0, y: 0 });
    expect(ui.enters()).toBe(0);
  });

  test('Backspace removes a whole character', () => {
    expect(dropLastCharacter('Call 🚀')).toBe('Call ');
    expect(dropLastCharacter('café')).toBe('caf');
    expect(dropLastCharacter('👍🏽')).toBe('');
    expect(dropLastCharacter('')).toBe('');
  });

  test('while typing, renderWidget sends it every key, as dash does', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    for (const key of ['a', 'q', 'r', 'x', '\r']) {
      ui.stdin.write(key);
      await tick();
    }
    expect(ui.lastFrame()).toContain('[ ] qrx');
    for (const key of ['a', 'z', '\u001B']) {
      ui.stdin.write(key);
      await tick(80);
    }
    expect(ui.lastFrame()).not.toContain('new:');
    expect(ui.lastFrame()).not.toContain('[ ] z');
  });

  test('keys faster than redraws still move and delete the right item', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    // No redraw between these: each key must build on the one before.
    for (const key of ['j', 'j', 'd', 'd']) ui.stdin.write(key);
    await tick(80);
    const frame = ui.lastFrame() ?? '';
    expect(frame).not.toContain('Reply to the CodeRabbit comments');
    expect(frame).toContain('Review the widget contract PR');
    expect(frame).toContain('Write the weather widget');
  });

  test('e then d d before a redraw types into the editor, not a delete', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    for (const key of ['e', 'd', 'd']) ui.stdin.write(key);
    await tick(80);
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('edit: Review the widget contract PRdd');
  });

  test('two quick deletes in memory both stick', async () => {
    const ui = renderWidget(todo, { fixture: fixture('default') });
    await tick();
    // Delete the first; the second takes its place; move down; delete the third.
    for (const key of ['d', 'd', 'j', 'd', 'd']) ui.stdin.write(key);
    await tick(80);
    const frame = ui.lastFrame() ?? '';
    expect(frame).not.toContain('Review the widget contract PR');
    expect(frame).toContain('Write the weather widget');
    expect(frame).not.toContain('Reply to the CodeRabbit comments');
  });

  test('a reload that reorders the list does not move what a key acts on', async () => {
    const loaded = (fixture('default')!.data as { items: { id: string; status: string }[] }).items;
    const view = (list: typeof loaded) => (
      <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
        <WidgetInputContext.Provider value={{ focused: true, capturesArrows: true }}>
          <WidgetPreview
            def={todo}
            options={{ showDone: true }}
            data={{ status: 'ready', data: { items: list }, refreshing: false }}
            size={{ w: 60, h: 8 }}
            ctx={previewCtx('todo')}
          />
        </WidgetInputContext.Provider>
      </ThemeProvider>
    );
    const [a, b, c] = loaded as [(typeof loaded)[0], (typeof loaded)[0], (typeof loaded)[0]];
    const ui = render(view([a, b, c]));
    await tick();
    ui.stdin.write('j'); // the weather widget
    await tick();
    // The same items, the last one reopened so it comes first; then space at once.
    ui.rerender(view([{ ...c, status: 'todo' }, a, b]));
    ui.stdin.write(' ');
    await tick(80);
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('[~] Write the weather widget');
    expect(frame).toContain('[~] Review the widget contract PR');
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
    // Ink starts listening for keys just after the first paint.
    await tick(100);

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

  test('quick deletes in the file act on the list as the keys left it', async () => {
    const file = freshFile();
    await updateTodos(file, () =>
      ['A', 'B', 'C'].map((text) => ({ id: text, text, status: 'todo' as const })),
    );
    const { ui, frame } = start(file);
    await eventually(() => expect(frame()).toContain('[ ] C'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    // Delete A; B takes its place; j moves to C; delete C. All before any write ends.
    for (const key of ['d', 'd', 'j', 'd', 'd']) ui.stdin.write(key);
    await eventually(() => expect(items(file).map((i) => i.text)).toEqual(['B']));
  });

  test('Enter twice before the redraw adds the item once', async () => {
    const file = freshFile();
    const { ui, type, frame } = start(file);
    await eventually(() => expect(frame()).toContain('Press a to add an item'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    await type('a', 'X');
    ui.stdin.write('\r');
    ui.stdin.write('\r');
    await eventually(() => expect(frame()).toContain('[ ] X'));
    await tick(200);
    expect(items(file).map((i) => i.text)).toEqual(['X']);
  });

  test('deleting an item selects the one that took its place', async () => {
    const file = freshFile();
    await updateTodos(file, () =>
      ['A', 'B', 'C', 'D'].map((text) => ({ id: text, text, status: 'todo' as const })),
    );
    const { type, frame } = start(file);
    await eventually(() => expect(frame()).toContain('[ ] D'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    await type('j', 'j', 'd', 'd');
    await eventually(() => expect(items(file).map((i) => i.text)).toEqual(['A', 'B', 'D']));
    // D is selected now, not A: space advances D.
    await type(' ');
    await eventually(() =>
      expect(items(file).map((i) => i.status)).toEqual(['todo', 'todo', 'doing']),
    );
  });

  test('a failed save keeps the editor open with its text, to try again', async () => {
    const file = freshFile();
    await updateTodos(file, () => []);
    const { type, frame } = start(file);
    await eventually(() => expect(frame()).toContain('Press a to add an item'));
    // Ink starts listening for keys just after the first paint.
    await tick(100);
    chmodSync(dirname(file), 0o555);
    try {
      await type('a', 'Keep me', '\r');
      await eventually(() => expect(frame()).toContain('new: Keep me'));
      await tick(100);
      expect(frame()).toContain('new: Keep me');
    } finally {
      chmodSync(dirname(file), 0o755);
    }
    await type('\r');
    await eventually(() => expect(items(file).map((i) => i.text)).toEqual(['Keep me']));
    await eventually(() => expect(frame()).not.toContain('new:'));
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
