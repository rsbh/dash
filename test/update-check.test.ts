import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  CHECK_INTERVAL_MS,
  checkForUpdate,
  isNewer,
  LATEST_URL,
  updateCachePath,
  updateCheckDisabled,
} from '../src/install/update.js';

let root: string;
let n = 0;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dash-update-'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const cache = () => join(root, `case-${n++}`, 'dash', 'update.json');

/** A registry that answers `version`, counting requests. */
function registry(version: string | Error) {
  const calls: string[] = [];
  const fetchFn = (async (url: string | URL | Request) => {
    calls.push(String(url));
    if (version instanceof Error) throw version;
    return Response.json({ name: '@rsbh/dash', version });
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

describe('update check', () => {
  test('a newer version is reported, and remembered for a day', async () => {
    const path = cache();
    const npm = registry('0.4.0');
    const now = 1_000_000_000_000;
    expect(
      await checkForUpdate({ current: '0.3.0', cachePath: path, fetch: npm.fetch, now: () => now }),
    ).toBe('0.4.0');
    expect(npm.calls).toEqual([LATEST_URL]);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ checkedAt: now, latest: '0.4.0' });

    // Within 24 h: the cached answer, no request.
    const later = () => now + CHECK_INTERVAL_MS - 1;
    expect(
      await checkForUpdate({ current: '0.3.0', cachePath: path, fetch: npm.fetch, now: later }),
    ).toBe('0.4.0');
    expect(npm.calls).toHaveLength(1);

    // A day later: asks again.
    const dayLater = () => now + CHECK_INTERVAL_MS;
    await checkForUpdate({ current: '0.3.0', cachePath: path, fetch: npm.fetch, now: dayLater });
    expect(npm.calls).toHaveLength(2);
  });

  test('the same version is no update', async () => {
    const npm = registry('0.3.0');
    expect(
      await checkForUpdate({ current: '0.3.0', cachePath: cache(), fetch: npm.fetch }),
    ).toBeUndefined();
  });

  test('offline: no update, no error, and no retry until tomorrow', async () => {
    const path = cache();
    const offline = registry(new TypeError('fetch failed'));
    expect(
      await checkForUpdate({ current: '0.3.0', cachePath: path, fetch: offline.fetch }),
    ).toBeUndefined();
    await checkForUpdate({ current: '0.3.0', cachePath: path, fetch: offline.fetch });
    expect(offline.calls).toHaveLength(1);
  });

  test('a broken cache file is ignored', async () => {
    const path = cache();
    await rm(join(path, '..'), { recursive: true, force: true });
    await Bun.write(path, '{not json');
    const npm = registry('1.0.0');
    expect(await checkForUpdate({ current: '0.3.0', cachePath: path, fetch: npm.fetch })).toBe(
      '1.0.0',
    );
  });

  test('a cache that cannot be written is no update, not a crash', async () => {
    const file = join(root, 'a-file');
    await writeFile(file, '');
    const npm = registry('1.0.0');
    // Its folder is a file.
    expect(
      await checkForUpdate({
        current: '0.3.0',
        cachePath: join(file, 'update.json'),
        fetch: npm.fetch,
      }),
    ).toBeUndefined();
  });

  test('opting out', () => {
    expect(updateCheckDisabled({ DASH_NO_UPDATE_CHECK: '1' })).toBe(true);
    expect(updateCheckDisabled({ DASH_NO_UPDATE_CHECK: 'true' })).toBe(true);
    expect(updateCheckDisabled({ DASH_NO_UPDATE_CHECK: '0' })).toBe(false);
    expect(updateCheckDisabled({})).toBe(false);
  });

  test('the cache lives in the XDG cache folder', () => {
    expect(updateCachePath({ XDG_CACHE_HOME: '/x/cache' }, '/home/ana')).toBe(
      '/x/cache/dash/update.json',
    );
    expect(updateCachePath({}, '/home/ana')).toBe('/home/ana/.cache/dash/update.json');
  });

  test.each([
    ['0.4.0', '0.3.0', true],
    ['0.3.1', '0.3.0', true],
    ['1.0.0', '0.9.9', true],
    ['0.10.0', '0.9.0', true],
    ['0.3.0', '0.3.0', false],
    ['0.2.9', '0.3.0', false],
    ['0.3.0', '0.3.0-rc.1', true],
    ['0.3.0-rc.2', '0.3.0', false],
    ['nonsense', '0.3.0', false],
  ])('%s is newer than %s: %p', (latest, current, newer) => {
    expect(isNewer(latest, current)).toBe(newer);
  });
});
