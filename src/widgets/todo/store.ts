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
  realpath,
  rename,
  stat,
  unlink,
  utimes,
} from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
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

/**
 * The file a path names, following symlinks, so a change replaces the target
 * and keeps the link. Relative links resolve against the folder they are
 * really in (not the path spelled through another link); the target may not
 * exist yet.
 */
export async function resolveTarget(file: string): Promise<string> {
  let path = resolve(file);
  for (let hops = 0; hops < 40; hops++) {
    try {
      return await realpath(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // Missing, or a link to something missing: resolve its folder, then its last step.
    const folder = await realpath(dirname(path)).catch(() => dirname(path));
    const named = join(folder, basename(path));
    const info = await lstat(named).catch(() => undefined);
    if (!info?.isSymbolicLink()) return named;
    path = resolve(folder, await readlink(named));
  }
  throw new Error(`${file}: too many symbolic links`);
}

/**
 * Whether the dash that wrote `owner` (host:pid:token) has surely exited: only
 * when it ran on this machine and no such process exists. Another machine's
 * lock, or one that cannot be read, is never assumed abandoned.
 */
function ownerGone(owner: string | undefined): boolean {
  const [host, pid] = owner?.split(':') ?? [];
  if (host !== hostname() || !pid || !/^\d+$/.test(pid)) return false;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    // EPERM: it runs, as another user.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

const readOwner = (lock: string) =>
  readFile(lock, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    return undefined;
  });

/** Creates `path` holding `content`, failing with EEXIST when it is there. */
async function createExclusive(path: string, content: string) {
  const handle = await open(path, 'wx');
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}

/**
 * Removes the lock at `lock` if its owner `owner` has exited. Recovery is
 * exclusive: it runs holding `<lock>.break`, and checks the lock again there,
 * so two dashes that both found the same dead owner cannot remove a lock one
 * of them took meanwhile. Resolves with whether it removed the lock.
 */
async function breakStaleLock(lock: string, owner: string, me: string): Promise<boolean> {
  const breaker = `${lock}.break`;
  try {
    await createExclusive(breaker, me);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // Another dash is recovering; if it died doing so, clear its marker.
    if (ownerGone(await readOwner(breaker))) await unlink(breaker).catch(() => {});
    return false;
  }
  try {
    if ((await readOwner(lock)) !== owner || !ownerGone(owner)) return false;
    await unlink(lock);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw new Error(`Could not remove the stale lock ${lock}: ${(error as Error).message}`, {
      cause: error,
    });
  } finally {
    await unlink(breaker).catch(() => {});
  }
}

/**
 * Runs `work` holding `<file>.lock`, which every dash process honours. The
 * holder keeps the lock fresh while it works; it is taken over only when it is
 * stale and its owner, on this machine, has exited. `work` must call
 * `stillHeld` right before it publishes, as a last check.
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
      await createExclusive(lock, me);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const owner = await readOwner(lock);
    const age = await stat(lock).then(
      (s) => Date.now() - s.mtimeMs,
      () => 0,
    );
    if (
      owner &&
      age > STALE_LOCK_MS &&
      ownerGone(owner) &&
      (await breakStaleLock(lock, owner, me))
    ) {
      continue;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `${file} is busy (another dash is changing it): try again, or remove ${lock} if no dash is running`,
      );
    }
    await sleep(10 + Math.random() * 20);
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(lock, now, now).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const stillHeld = async () => {
    if ((await readOwner(lock)) !== me) {
      throw new Error(`${file}: another dash took over the change; nothing was saved, try again`);
    }
  };
  try {
    return await work(stillHeld);
  } finally {
    clearInterval(heartbeat);
    if ((await readOwner(lock)) === me) await unlink(lock).catch(() => {});
  }
}

/**
 * The mode for a new version of `file`: the current file's permissions, so a
 * private list stays private; for a new file, what the umask allows.
 */
async function fileMode(file: string): Promise<number> {
  try {
    return (await stat(file)).mode & 0o777;
  } catch {
    return 0o666 & ~process.umask();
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
      // Private while it is written, then given the file's own permissions.
      await unlink(temp).catch(() => {});
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(`${JSON.stringify({ ...current, items }, null, 2)}\n`);
        await handle.chmod(await fileMode(target));
      } finally {
        await handle.close();
      }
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
