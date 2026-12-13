/**
 * The todo list on disk: a JSON file `{ "items": [{ id, text, status, created }] }`.
 * A change takes a lock (`<file>.lock`), reads the file again, applies the
 * change and renames a temporary file over it, so several dash processes can
 * share the list without losing each other's changes, an edit made in an
 * editor meanwhile is kept, and the file is never half-written. A file that
 * is not valid is never overwritten.
 */
import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readlink,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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

const fileSchema = z
  .object({ items: z.array(itemSchema) })
  .loose()
  // Each change names an item by id: two items with one id would change together.
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.items.forEach((item, index) => {
      if (seen.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'id'],
          message: `duplicate id "${item.id}": give each item its own id`,
        });
      }
      seen.add(item.id);
    });
  });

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
/** How often a holder marks its lock as still in use. */
const HEARTBEAT_MS = 2000;
/** A lock not marked for this long may be left by a dash that died mid-change. */
const STALE_LOCK_MS = 10_000;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The file a path names, following symlinks, so a change replaces the target and keeps the link. */
export async function resolveTarget(file: string): Promise<string> {
  let path = resolve(file);
  for (let hops = 0; hops < 40; hops++) {
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isSymbolicLink()) return path;
    path = resolve(dirname(path), await readlink(path));
  }
  throw new Error(`${file}: too many symbolic links`);
}

/** Whether the dash that wrote `owner` (host:pid:token) has surely exited. */
function ownerGone(owner: string): boolean {
  const [host, pid] = owner.split(':');
  // Another machine sharing the folder, or an unreadable lock: only its age counts.
  if (host !== hostname() || !pid || !/^\d+$/.test(pid)) return true;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    // EPERM: it runs, as another user.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/**
 * Runs `work` holding `<file>.lock`, which every dash process honours. The
 * holder keeps the lock fresh while it works; it is taken over only when it is
 * stale and its owner has exited. `work` must call `stillHeld` right before it
 * publishes, so a holder whose lock was taken over anyway never overwrites the
 * new holder's change.
 */
export async function withLock<T>(
  file: string,
  work: (stillHeld: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const lock = `${file}.lock`;
  const me = `${hostname()}:${process.pid}:${randomUUID()}`;
  await mkdir(dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const handle = await open(lock, 'wx');
      await handle.writeFile(me);
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = await readFile(lock, 'utf8').catch(() => '');
      const age = await stat(lock).then(
        (s) => Date.now() - s.mtimeMs,
        () => 0,
      );
      if (age > STALE_LOCK_MS && ownerGone(owner)) {
        // Remove it only if it is still the lock we judged stale.
        if ((await readFile(lock, 'utf8').catch(() => '')) === owner) {
          await unlink(lock).catch(() => {});
        }
      } else if (Date.now() > deadline) {
        throw new Error(`${file} is busy (another dash is changing it): try again`, {
          cause: error,
        });
      } else await sleep(10 + Math.random() * 20);
    }
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(lock, now, now).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const stillHeld = async () => {
    if ((await readFile(lock, 'utf8').catch(() => '')) !== me) {
      throw new Error(`${file}: another dash took over the change; nothing was saved, try again`);
    }
  };
  try {
    return await work(stillHeld);
  } finally {
    clearInterval(heartbeat);
    if ((await readFile(lock, 'utf8').catch(() => '')) === me) await unlink(lock).catch(() => {});
  }
}

/** Changes run one at a time per file within this process, and under the lock across processes. */
const queues = new Map<string, Promise<unknown>>();

/** Reads the file, applies `change` to its items and writes it back. Resolves with the new items. */
export function updateTodos(
  file: string,
  change: (items: TodoItem[]) => TodoItem[],
): Promise<TodoItem[]> {
  const run = async () => {
    const target = await resolveTarget(file);
    return withLock(target, async (stillHeld) => {
      const current = await readTodoFile(target);
      const items = change(current.items);
      const temp = `${target}.${process.pid}.tmp`;
      await writeFile(temp, `${JSON.stringify({ ...current, items }, null, 2)}\n`);
      try {
        await stillHeld();
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
      await rename(temp, target);
      return items;
    });
  };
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
