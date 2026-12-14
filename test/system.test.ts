import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyCommand, isWebUrl, openCommand } from '../src/system/commands.js';
import { run } from '../src/system/run.js';

/** A folder holding an executable `name` with `script` as its body, to put on PATH. */
function stub(name: string, script: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'dash-system-'));
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return { PATH: `${dir}:/usr/bin:/bin` };
}

describe('opening links and copying', () => {
  test('macOS uses open and pbcopy', () => {
    expect(openCommand('https://github.com/a/b/pull/1', 'darwin')).toEqual({
      bin: 'open',
      args: ['https://github.com/a/b/pull/1'],
    });
    expect(copyCommand('darwin')).toEqual({ bin: 'pbcopy', args: [] });
  });

  test('Linux uses xdg-open and xclip', () => {
    expect(openCommand('https://x.dev', 'linux')).toEqual({
      bin: 'xdg-open',
      args: ['https://x.dev'],
    });
    expect(copyCommand('linux')).toEqual({ bin: 'xclip', args: ['-selection', 'clipboard'] });
  });

  test('other platforms say they are not supported', () => {
    expect(() => openCommand('https://x.dev', 'win32')).toThrow('not supported on win32');
    expect(() => copyCommand('win32')).toThrow('not supported on win32');
  });

  test('only http(s) links open', () => {
    expect(isWebUrl('https://github.com')).toBe(true);
    expect(isWebUrl('http://localhost:3000')).toBe(true);
    expect(isWebUrl('file:///etc/passwd')).toBe(false);
    expect(isWebUrl('-a Calculator')).toBe(false);
  });
});

describe('running a helper', () => {
  test('succeeds when it exits, though a background child keeps stderr open (xclip)', async () => {
    // Like xclip: fork a child that holds stderr for a while, then exit 0.
    const env = stub('fake-xclip', 'cat >/dev/null\n(sleep 8) &\nexit 0');
    const started = Date.now();
    await run({ bin: 'fake-xclip', args: [] }, env, 'text');
    // Well under the 5 s it would wait for the pipe to close.
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test('a helper that exits without reading its input is a failure, not a crash', async () => {
    const env = stub('fake-copy', 'exit 0');
    // More than a pipe holds, so the write is still going when the helper is gone.
    const outcome = await run({ bin: 'fake-copy', args: [] }, env, 'x'.repeat(4_000_000)).then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    expect(outcome === 'resolved' || outcome.includes('EPIPE')).toBe(true);
  });

  test('without input, stdin is closed without a write that could fail', async () => {
    // Like an opener that exits at once. A zero-length write could fail with EPIPE
    // (rarely: about 1 in 500); closing without one cannot.
    const env = stub('fake-open-ok', 'exit 0');
    // 200 runs, 10 at a time: all at once could run out of file descriptors.
    const failures: unknown[] = [];
    for (let batch = 0; batch < 20; batch++) {
      const runs = Array.from({ length: 10 }, () => run({ bin: 'fake-open-ok', args: [] }, env));
      for (const result of await Promise.allSettled(runs)) {
        if (result.status === 'rejected') failures.push(result.reason);
      }
    }
    expect(failures).toEqual([]);
  });

  test("a failure gives the helper's first line of stderr", async () => {
    const env = stub('fake-open', 'echo "no browser found" >&2\nexit 3');
    await expect(run({ bin: 'fake-open', args: [] }, env)).rejects.toThrow(
      '`fake-open` failed: no browser found',
    );
  });
});
