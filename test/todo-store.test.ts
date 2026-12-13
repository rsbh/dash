import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The todo store across processes. It lives here, not in the widget folder,
 * because it starts processes, which widget tests may not.
 */
const store = fileURLToPath(new URL('../src/widgets/todo/store.ts', import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-todo-store-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const items = (file: string) =>
  (JSON.parse(readFileSync(file, 'utf8')) as { items: unknown[] }).items;

describe('todo store', () => {
  test('two dash processes adding at once lose nothing', () => {
    const file = join(temp, 'todo.json');
    const script = (name: string) =>
      `import { updateTodos } from ${JSON.stringify(store)};
       for (let i = 0; i < 15; i++) {
         await updateTodos(${JSON.stringify(file)}, (list) => [...list, { id: '${name}' + i, text: 'x', status: 'todo' }]);
       }`;
    const writers = ['a', 'b'].map((name) =>
      Bun.spawn([process.execPath, '-e', script(name)], { stderr: 'pipe' }),
    );
    return Promise.all(writers.map((w) => w.exited)).then((codes) => {
      expect(codes).toEqual([0, 0]);
      expect(items(file)).toHaveLength(30);
      expect(existsSync(`${file}.lock`)).toBe(false);
    });
  });
});
