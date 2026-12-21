import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../src/app.js';
import { findConfig } from '../src/config/paths.js';
import { fileConfigSource } from '../src/config/source.js';
import { watchConfig } from '../src/config/watch.js';
import { noTerminal } from './fixtures/widgets.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-watch-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
afterEach(() => cleanup());

const config = (text: string) => `
grid: { columns: 2, rows: 1 }
widgets:
  - { id: clock, type: clock, position: { col: 0, row: 0 } }
  - { id: note, type: text, position: { col: 1, row: 0 }, options: { text: "${text}" } }
`;

/** Polls until `check` passes or two seconds pass (the spec's reload budget). */
async function within2s(check: () => boolean) {
  const end = Date.now() + 2000;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

describe('watchConfig', () => {
  test('calls back once per burst of saves, including atomic renames', async () => {
    const dir = join(temp, 'burst');
    mkdirSync(dir);
    const file = join(dir, 'config.yaml');
    writeFileSync(file, 'a');
    let calls = 0;
    const stop = watchConfig(file, () => calls++, 100);
    writeFileSync(file, 'b');
    writeFileSync(file, 'c');
    writeFileSync(join(dir, 'config.yaml.tmp'), 'd');
    renameSync(join(dir, 'config.yaml.tmp'), file);
    expect(await within2s(() => calls === 1)).toBe(true);
    writeFileSync(join(dir, 'other.txt'), 'x');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(calls).toBe(1);
    stop();
  });
});

describe('live reload from disk', () => {
  test('a saved edit re-renders; an invalid save keeps the layout with a banner', async () => {
    const xdg = join(temp, 'xdg');
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    const file = join(xdg, 'dash', 'config.yaml');
    writeFileSync(file, config('first'));

    const location = findConfig({ env: { XDG_CONFIG_HOME: xdg } });
    expect(location).toEqual({ kind: 'file', path: file, explicit: false });
    const app = render(
      <App terminal={noTerminal} version="0.1.0" source={fileConfigSource(location)} />,
    );
    expect(app.lastFrame()).toContain('first');

    writeFileSync(file, config('second'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('second'))).toBe(true);

    writeFileSync(file, config('third').replace('type: text', 'type: no-such-widget'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('Config not applied'))).toBe(true);
    expect(app.lastFrame()).toContain('second');
  });
});

describe('review fixes: first config file', () => {
  test('R finds a config created after start, and it is watched from then on', async () => {
    const xdg = join(temp, 'later');
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    const env = { XDG_CONFIG_HOME: xdg };
    const location = findConfig({ env });
    expect(location.kind).toBe('none');
    const source = fileConfigSource(location, { find: () => findConfig({ env }) });
    const app = render(<App terminal={noTerminal} version="0.1.0" source={source} />);
    expect(app.lastFrame()).toContain('Welcome to dash');

    const file = join(xdg, 'dash', 'config.yaml');
    writeFileSync(file, config('created later'));
    app.stdin.write('R');
    expect(await within2s(() => (app.lastFrame() ?? '').includes('created later'))).toBe(true);

    writeFileSync(file, config('and watched'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('and watched'))).toBe(true);
  });
});

describe('no config yet', () => {
  /** A dashboard started with no config under `xdg`. */
  async function startWithout(xdg: string) {
    const env = { XDG_CONFIG_HOME: xdg };
    const location = findConfig({ env });
    expect(location.kind).toBe('none');
    const source = fileConfigSource(location, { find: () => findConfig({ env }) });
    const app = render(<App terminal={noTerminal} version="0.1.0" source={source} />);
    expect(app.lastFrame()).toContain('Welcome to dash');
    // The app starts watching in an effect, after the first frame.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return app;
  }

  test('saving a config in the existing folder loads it, without R', async () => {
    const xdg = join(temp, 'saved');
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    const app = await startWithout(xdg);
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('saved, no key'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('saved, no key'))).toBe(true);
  });

  test('a config folder created later, then a config saved in it, loads too', async () => {
    const xdg = join(temp, 'no-folder');
    mkdirSync(xdg);
    const app = await startWithout(xdg);
    mkdirSync(join(xdg, 'dash'));
    // The folder's creation reloads (still no config) and starts watching inside it.
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('folder made later'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('folder made later'))).toBe(true);
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('then watched'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('then watched'))).toBe(true);
  });

  test('with no config folder above either, making the whole path and saving loads it', async () => {
    const xdg = join(temp, 'deep', 'xdg');
    const app = await startWithout(xdg);
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    // Each new folder reloads and moves the watch one folder down.
    await new Promise((resolve) => setTimeout(resolve, 900));
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('whole path made'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('whole path made'))).toBe(true);
  });

  test('a config folder replaced while waiting is watched again', async () => {
    const xdg = join(temp, 'replaced');
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    const app = await startWithout(xdg);
    rmSync(join(xdg, 'dash'), { recursive: true });
    mkdirSync(join(xdg, 'dash'));
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('after replace'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('after replace'))).toBe(true);
  });

  test('a config saved before watching starts is picked up when it does', async () => {
    const xdg = join(temp, 'early');
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    const env = { XDG_CONFIG_HOME: xdg };
    const source = fileConfigSource(findConfig({ env }), { find: () => findConfig({ env }) });
    source.load();
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('early'));
    let calls = 0;
    const stop = source.watch!(() => calls++);
    // The reload first loads the user widgets, so it is called back a moment later.
    const called = () => calls > 0;
    for (let i = 0; i < 100 && !called(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(1);
    stop();
  });

  test('a config folder that cannot be read does not break watching', () => {
    const locked = join(temp, 'locked');
    mkdirSync(join(locked, 'xdg'), { recursive: true });
    chmodSync(locked, 0o000);
    try {
      const dir = join(locked, 'xdg', 'dash');
      const none = { kind: 'none', dir, suggested: join(dir, 'config.yaml') } as const;
      const source = fileConfigSource(none, { find: () => none });
      expect(() => source.watch!(() => {})()).not.toThrow();
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  test('the folder it waits in deleted and made again: a config saved there still loads', async () => {
    const xdg = join(temp, 'parent-gone', 'xdg');
    mkdirSync(xdg, { recursive: true });
    const app = await startWithout(xdg);
    // dash waits in xdg for a dash/ folder; xdg itself goes, then comes back.
    rmSync(xdg, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    mkdirSync(join(xdg, 'dash'), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 900));
    writeFileSync(join(xdg, 'dash', 'config.yaml'), config('parent made again'));
    expect(await within2s(() => (app.lastFrame() ?? '').includes('parent made again'))).toBe(true);
  });
});
