import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ADAPTER_IDS } from '../terminal/types.js';

/** A running dashboard, as `dash ctl` and `dash pane` find it. */
export const instanceSchema = z.object({
  id: z.string().regex(/^d-[0-9a-f]{4,12}$/),
  pid: z.number().int().positive(),
  adapter: z.enum(ADAPTER_IDS),
  /** The pane it runs in (Rex block, Herdr terminal), when known. */
  pane: z.string().optional(),
  /** Its window (Rex) or tab (Herdr), when known. */
  group: z.string().optional(),
  startedAt: z.string(),
  socket: z.string(),
  version: z.string().optional(),
});
export type Instance = z.infer<typeof instanceSchema>;

/** The id a new instance takes: `DASH_INSTANCE` when `dash pane` set one, else a new one. */
export function instanceId(env: Readonly<Record<string, string | undefined>> = process.env) {
  const given = env.DASH_INSTANCE;
  return given && /^d-[0-9a-f]{4,12}$/.test(given) ? given : newInstanceId();
}

/** 32 random bits: two dashboards all but never draw the same id (and one never takes a running one's). */
export const newInstanceId = () => `d-${randomBytes(4).toString('hex')}`;

const folder = (dir: string) => join(dir, 'instances');
const entryPath = (dir: string, id: string) => join(folder(dir), `${id}.json`);
export const socketPath = (dir: string, id: string) => join(dir, `${id}.sock`);

/** Writes this instance's entry, readable by this user only. */
export function register(dir: string, instance: Instance): void {
  mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
  writeFileSync(entryPath(dir, instance.id), `${JSON.stringify(instance)}\n`, { mode: 0o600 });
}

/** Removes an instance's entry and socket. */
export function unregister(dir: string, id: string): void {
  rmSync(entryPath(dir, id), { force: true });
  rmSync(socketPath(dir, id), { force: true });
}

/** Removes an instance's entry if it is still the one process `pid` wrote. */
export function removeOwnEntry(dir: string, id: string, pid: number): void {
  try {
    const entry = instanceSchema.safeParse(JSON.parse(readFileSync(entryPath(dir, id), 'utf8')));
    if (entry.success && entry.data.pid === pid) rmSync(entryPath(dir, id), { force: true });
  } catch {
    // No entry, or not one we can read: not ours to remove.
  }
}

/** Whether a process lives: signal 0 checks without sending anything. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Someone else's process: alive, but not one of ours to control.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The running instances, newest first. Entries of processes that are gone
 * (killed without cleaning up) are removed with their sockets; unreadable
 * entries are skipped.
 */
export function listInstances(dir: string, alive: (pid: number) => boolean = pidAlive): Instance[] {
  let names: string[];
  try {
    names = readdirSync(folder(dir));
  } catch {
    return [];
  }
  const found: Instance[] = [];
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    let entry: Instance;
    try {
      const parsed = instanceSchema.safeParse(
        JSON.parse(readFileSync(join(folder(dir), name), 'utf8')),
      );
      if (!parsed.success) continue;
      entry = parsed.data;
    } catch {
      continue;
    }
    if (`${entry.id}.json` !== name) continue;
    if (!alive(entry.pid)) {
      try {
        unregister(dir, entry.id);
      } catch {
        // Cleaning up is a courtesy: a folder we cannot change still lists.
      }
      continue;
    }
    found.push(entry);
  }
  return found.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
}
