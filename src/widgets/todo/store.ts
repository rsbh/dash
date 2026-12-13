/**
 * The todo list on disk: a JSON file `{ "items": [{ id, text, status, created }] }`.
 * A change takes a lock (`<file>.lock`), reads the file again, applies the
 * change and renames a temporary file over it, so several dash processes can
 * share the list without losing each other's changes, an edit made in an
 * editor meanwhile is kept, and the file is never half-written. A file that
 * is not valid is never overwritten.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';

export const STATUSES = ['todo', 'doing', 'done'] as const;
export type TodoStatus = (typeof STATUSES)[number];

const itemSchema = z
  .object({
    id: z.string().min(1),
    text: z.string(),
    status: z.enum(STATUSES),
    /** When it was added, as an ISO date. */
    created: z.string().optional(),
  })
  // Keep fields other tools add.
  .loose();

const fileSchema = z.object({ items: z.array(itemSchema) }).loose();

export type TodoItem = z.infer<typeof itemSchema>;
type TodoFile = z.infer<typeof fileSchema>;

/**
 * What the widget loads: the file it read, and its items. Fixtures leave out
 * `file`: then changes stay in memory (the playground never writes to disk).
 */
export type TodoData = { file?: string; items: TodoItem[] };

type Env = Readonly<Record<string, string | undefined>>;

/** The file to use: `file` from the options (with ~ expanded), else todo.json in the dash config folder. */
export function todoPath(file: string | undefined, env: Env): string {
  const home = env.HOME || homedir();
  if (file === '~') return home;
  if (file?.startsWith('~/')) return join(home, file.slice(2));
  if (file) return file;
  const config = env.XDG_CONFIG_HOME || join(home, '.config');
  return join(config, 'dash', 'todo.json');
}

async function readTodoFile(file: string): Promise<TodoFile> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { items: [] };
    throw new Error(`Could not read ${file}: ${(error as Error).message}`, { cause: error });
  }
  if (text.trim() === '') return { items: [] };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${file} is not valid JSON (${(error as Error).message}): fix it or move it away`,
      { cause: error },
    );
  }
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`${file}: ${issue?.path.join('.') || 'the file'}: ${issue?.message}`);
  }
  return parsed.data;
}

/** The items in `file`; none when it does not exist yet. */
export async function readTodos(file: string): Promise<TodoItem[]> {
  return (await readTodoFile(file)).items;
}

const LOCK_WAIT_MS = 3000;
/** A lock older than this was left by a dash that died mid-change. */
const STALE_LOCK_MS = 10_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `work` holding `<file>.lock`, which every dash process honours. */
async function withLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  await mkdir(dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const handle = await open(lock, 'wx');
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const age = await stat(lock).then(
        (s) => Date.now() - s.mtimeMs,
        () => 0,
      );
      if (age > STALE_LOCK_MS) await unlink(lock).catch(() => {});
      else if (Date.now() > deadline) {
        throw new Error(`${file} is busy (another dash is changing it): try again`, {
          cause: error,
        });
      } else await sleep(10 + Math.random() * 20);
    }
  }
  try {
    return await work();
  } finally {
    await unlink(lock).catch(() => {});
  }
}

/** Changes run one at a time per file within this process, and under the lock across processes. */
const queues = new Map<string, Promise<unknown>>();

/** Reads the file, applies `change` to its items and writes it back. Resolves with the new items. */
export function updateTodos(
  file: string,
  change: (items: TodoItem[]) => TodoItem[],
): Promise<TodoItem[]> {
  const run = () =>
    withLock(file, async () => {
      const current = await readTodoFile(file);
      const items = change(current.items);
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, `${JSON.stringify({ ...current, items }, null, 2)}\n`);
      await rename(temp, file);
      return items;
    });
  const next = (queues.get(file) ?? Promise.resolve()).then(run, run);
  queues.set(
    file,
    next.catch(() => {}),
  );
  return next;
}

export function newItem(text: string, now = new Date()): TodoItem {
  return { id: randomUUID().slice(0, 8), text, status: 'todo', created: now.toISOString() };
}

/** todo → doing → done → todo. */
export function nextStatus(status: TodoStatus): TodoStatus {
  return STATUSES[(STATUSES.indexOf(status) + 1) % STATUSES.length]!;
}

/** The changes the widget makes, as pure functions of the list. */
export const changes = {
  add: (text: string) => (items: TodoItem[]) => [...items, newItem(text)],
  setText: (id: string, text: string) => (items: TodoItem[]) =>
    items.map((i) => (i.id === id ? { ...i, text } : i)),
  advance: (id: string) => (items: TodoItem[]) =>
    items.map((i) => (i.id === id ? { ...i, status: nextStatus(i.status) } : i)),
  remove: (id: string) => (items: TodoItem[]) => items.filter((i) => i.id !== id),
};

export const advance = (file: string, id: string) => updateTodos(file, changes.advance(id));
