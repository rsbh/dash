/**
 * The daily check for a newer dash. At most once every 24 hours it asks the
 * npm registry for the latest version (one small JSON document, nothing sent
 * about the user) and remembers the answer in the cache folder. It never
 * throws: offline, slow or broken, the answer is just "no update".
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;

export const LATEST_URL = 'https://registry.npmjs.org/@rsbh/dash/latest';
export const CHECK_INTERVAL_MS = 24 * 3_600_000;
export const CHECK_TIMEOUT_MS = 3000;

type Cache = { checkedAt: number; latest?: string };

/** `$XDG_CACHE_HOME/dash/update.json`, else `~/.cache/dash/update.json`. */
export function updateCachePath(env: Env = process.env, home = homedir()): string {
  const xdg = env.XDG_CACHE_HOME;
  return join(xdg && xdg.startsWith('/') ? xdg : join(home, '.cache'), 'dash', 'update.json');
}

/** `DASH_NO_UPDATE_CHECK=1` (any value but empty or 0) turns the check off. */
export function updateCheckDisabled(env: Env = process.env): boolean {
  const value = env.DASH_NO_UPDATE_CHECK;
  return value !== undefined && value !== '' && value !== '0';
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?$/;

/** Whether `latest` is a newer release than `current` (a pre-release is older than its release). */
export function isNewer(latest: string, current: string): boolean {
  const a = VERSION.exec(latest.trim());
  const b = VERSION.exec(current.trim());
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff > 0;
  }
  // Same numbers: a release beats its pre-release; otherwise no update.
  return a[4] === undefined && b[4] !== undefined;
}

async function readCache(path: string): Promise<Cache | undefined> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8')) as Partial<Cache>;
    if (typeof data.checkedAt !== 'number') return undefined;
    return {
      checkedAt: data.checkedAt,
      latest: typeof data.latest === 'string' ? data.latest : undefined,
    };
  } catch {
    return undefined;
  }
}

export type UpdateCheckOptions = {
  current: string;
  cachePath: string;
  fetch?: typeof fetch;
  now?: () => number;
};

/**
 * The newer version to tell the user about, or undefined. Asks the registry
 * only when the last check is a day old (a failed attempt counts, so an
 * offline machine does not ask on every start).
 */
export async function checkForUpdate(options: UpdateCheckOptions): Promise<string | undefined> {
  const now = (options.now ?? Date.now)();
  try {
    const cached = await readCache(options.cachePath);
    let latest = cached?.latest;
    if (!cached || now - cached.checkedAt >= CHECK_INTERVAL_MS || now < cached.checkedAt) {
      latest = await (options.fetch ?? fetch)(LATEST_URL, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
        .then(async (response) => {
          if (!response.ok) return latest;
          const body = (await response.json()) as { version?: unknown };
          return typeof body.version === 'string' ? body.version : latest;
        })
        .catch(() => latest);
      await mkdir(dirname(options.cachePath), { recursive: true });
      await writeFile(options.cachePath, `${JSON.stringify({ checkedAt: now, latest })}\n`);
    }
    return latest !== undefined && isNewer(latest, options.current) ? latest : undefined;
  } catch {
    return undefined;
  }
}
