import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../src/app.js';
import { controlStarter } from '../src/control/instance.js';
import { plainNotice } from '../src/control/notice.js';
import { sendCommand } from '../src/control/protocol.js';
import { listInstances, socketPath } from '../src/control/registry.js';
import { staticProjectsStore } from '../src/projects/store.js';
import type { PrData } from '../src/widgets/_github/api.js';
import githubPrs from '../src/widgets/github-prs/index.js';
import type { Board } from '../src/widgets/linear-board/board.js';
import linearBoard from '../src/widgets/linear-board/index.js';
import { widgetTypes } from '../src/widgets/registry.js';
import { defineWidget } from '../src/widgets/types.js';
import { memorySource, recordingAdapter } from './fixtures/widgets.js';

afterEach(() => cleanup());
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dl-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

const fixture = <T,>(path: string) =>
  JSON.parse(readFileSync(new URL(`../src/widgets/${path}`, import.meta.url), 'utf8')).data as T;
const board = fixture<Board>('linear-board/fixtures/default.json');
const prData = fixture<PrData>('github-prs/fixtures/default.json');

const types = [
  ...widgetTypes.filter((w) => w.type !== 'linear-board' && w.type !== 'github-prs'),
  defineWidget({ ...linearBoard, data: () => ({ load: () => Promise.resolve(board) }) }),
  defineWidget({ ...githubPrs, data: () => ({ load: () => Promise.resolve(prData) }) }),
];

const CONFIG = `
grid: { columns: 2, rows: 2 }
widgets:
  - id: board
    type: linear-board
    position: { col: 0, row: 0, colSpan: 2 }
  - id: prs
    type: github-prs
    position: { col: 0, row: 1 }
  - id: notes
    type: text
    title: Notes
    position: { col: 1, row: 1 }
    options: { text: "remember the milk" }
`;

let n = 0;
/** A dashboard with remote control in a fresh runtime folder, and a way to send it commands. */
async function dash(config = CONFIG) {
  const dir = join(temp, String(n++));
  const id = 'd-00aa';
  const memory = memorySource(config, types);
  const { adapter, calls } = recordingAdapter({
    caller: { kind: 'pane', adapter: 'rex', id: 'block:5', tab: 'window:2' },
  });
  const ui = render(
    <App
      version="0.1.0"
      source={memory.source}
      widgetTypes={types}
      monochrome
      terminal={() => adapter}
      env={{ LINEAR_API_KEY: 'x', GITHUB_TOKEN: 'x', PATH: process.env.PATH }}
      projects={staticProjectsStore(
        ['api', 'web'].map((name) => ({
          id: name,
          name: name === 'api' ? 'API' : 'Web',
          repo: `acme/${name}`,
          path: `/code/${name}`,
          tags: [],
          defaultBranch: 'main',
          workspace: 'default',
        })),
      )}
      run={() => Promise.resolve('{"project":"api","reason":"test"}')}
      control={controlStarter({ dir, id, version: '0.1.0' })}
    />,
  );
  // Until it is registered: the socket listens first.
  for (let i = 0; i < 50 && listInstances(dir).length === 0; i++) await tick(20);
  await tick(100);
  const ctl = (cmd: string, args: Record<string, unknown> = {}) =>
    sendCommand(socketPath(dir, id), cmd, args);
  const frame = () => ui.lastFrame() ?? '';
  return { ui, ctl, dir, id, frame, calls, save: memory.save };
}

describe('remote control of a running dashboard', () => {
  test('it registers where it runs, and unregisters when it quits', async () => {
    const { dir, ctl } = await dash();
    expect(listInstances(dir)).toEqual([
      expect.objectContaining({ id: 'd-00aa', adapter: 'rex', pane: 'block:5', group: 'window:2' }),
    ]);
    expect(await ctl('quit')).toEqual({ quitting: true });
    await tick(100);
    expect(listInstances(dir)).toEqual([]);
  });

  test('status: the widgets with their states, the focus, zoom and theme', async () => {
    const { ctl } = await dash();
    const status = (await ctl('status')) as Record<string, unknown>;
    expect(status).toMatchObject({
      theme: 'default',
      focused: 'board',
      zoomed: null,
      widgets: [
        { id: 'board', type: 'linear-board', title: 'Linear', state: 'ready' },
        { id: 'prs', type: 'github-prs', state: 'ready' },
        { id: 'notes', type: 'text', title: 'Notes', state: 'ready' },
      ],
    });
  });

  test('zoom fills the body with one widget; unzoom brings the grid back', async () => {
    const { ctl, frame } = await dash();
    expect(frame()).toContain('Notes');
    expect(await ctl('zoom', { widget: 'prs' })).toEqual({ zoomed: 'prs' });
    await tick();
    expect(frame()).not.toContain('Notes');
    expect(frame()).not.toContain('ENG-123');
    expect(frame()).toContain('acme/api#42');
    expect(await ctl('status')).toMatchObject({ zoomed: 'prs', focused: 'prs' });
    await ctl('unzoom');
    await tick();
    expect(frame()).toContain('Notes');
    expect(frame()).toContain('ENG-123');
    // The footer offers zoom, then how to get back (Notes: a short footer, nothing cut off).
    await ctl('focus', { widget: 'notes' });
    await tick();
    expect(frame().split('\n').at(-1)).toContain('z zoom');
    await ctl('zoom', { widget: 'notes' });
    await tick();
    expect(frame().split('\n').at(-1)).toContain('z unzoom');
  });

  test('a widget whose cell is too small says so, also after zoom and unzoom', async () => {
    // The clock gets a 10-column cell: 8 inside the frame is its minimum, so a
    // 7-wide cell (5 inside) is too small, but zoomed it shows.
    const { ctl } = await dash(`
grid: { columns: 14, rows: 1 }
widgets:
  - id: notes
    type: text
    position: { col: 0, row: 0, colSpan: 13 }
    options: { text: "hello" }
  - id: clock
    type: clock
    position: { col: 13, row: 0 }
`);
    const stateOf = async () =>
      ((await ctl('status')) as { widgets: { id: string; state: string }[] }).widgets.find(
        (w) => w.id === 'clock',
      )?.state;
    expect(await stateOf()).toBe('too_small');
    await ctl('zoom', { widget: 'clock' });
    await tick();
    expect(await stateOf()).toBe('ready');
    await ctl('unzoom');
    await tick();
    expect(await stateOf()).toBe('too_small');
  });

  test('a zoomed widget taken out of the config is unzoomed for good, even if it comes back', async () => {
    const { ctl, save } = await dash();
    await ctl('zoom', { widget: 'prs' });
    const without = CONFIG.replace(/  - id: prs\n[^\n]*\n[^\n]*\n/, '');
    expect(without).not.toContain('prs');
    save(without);
    await tick(150);
    await ctl('focus', { widget: 'notes' });
    save(CONFIG);
    await tick(150);
    const status = (await ctl('status')) as { focused: string; zoomed: string | null };
    expect(status).toMatchObject({ focused: 'notes', zoomed: null });
  });

  test('notify: a ttl longer than a day is refused, not cut short by the timer limit', async () => {
    const { ctl } = await dash();
    await expect(ctl('notify', { text: 'hello', ttl: '720h' })).rejects.toMatchObject({
      code: 'bad_args',
    });
    expect(await ctl('notify', { text: 'hello', ttl: '24h' })).toMatchObject({
      ttlMs: 86_400_000,
    });
  });

  test('focus and an unknown widget, which lists the ids', async () => {
    const { ctl } = await dash();
    expect(await ctl('focus', { widget: 'notes' })).toEqual({ focused: 'notes' });
    expect(await ctl('status')).toMatchObject({ focused: 'notes' });
    await expect(ctl('focus', { widget: 'nope' })).rejects.toMatchObject({
      code: 'unknown_widget',
      message: 'No widget nope. Widgets: board, prs, notes',
    });
  });

  test('select: a card by its Linear id, a PR by owner/repo#n; Enter then acts on it', async () => {
    const { ctl, frame, ui } = await dash();
    expect(await ctl('select', { widget: 'board', key: 'eng-101' })).toEqual({
      widget: 'board',
      selected: 'eng-101',
    });
    await tick();
    ui.stdin.write('s');
    await tick(150);
    // s starts work on the selected card: it is ENG-101 now.
    expect(frame()).toContain('Start work on ENG-101');
    ui.stdin.write('\u001B');
    await tick(120);
    await ctl('select', { widget: 'prs', key: 'acme/web#318' });
    expect(await ctl('status')).toMatchObject({ focused: 'prs' });
    await expect(ctl('select', { widget: 'prs', key: 'acme/api#999' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'prs has no acme/api#999',
    });
    await expect(ctl('select', { widget: 'notes', key: 'x' })).rejects.toMatchObject({
      code: 'cannot_select',
      message: 'notes has no rows to select',
    });
  });

  test('notify: a banner with the level, plain text only, gone after its ttl', async () => {
    const { ctl, frame } = await dash();
    await ctl('notify', {
      text: 'PR \u001B[31m#42\u001B[0m ready\u001B]0;pwned\u0007 for review\u0007',
      level: 'success',
      ttl: '300ms',
    });
    await tick();
    expect(frame()).toContain('✓ PR #42 ready for review');
    expect(frame()).not.toContain('pwned');
    await tick(400);
    expect(frame()).not.toContain('PR #42 ready');
    await expect(ctl('notify', { text: 'x', level: 'loud' })).rejects.toMatchObject({
      code: 'bad_args',
    });
    await expect(ctl('notify', { text: 'x', ttl: 'soon' })).rejects.toMatchObject({
      code: 'bad_args',
    });
  });

  test('theme, refresh and reload; an unknown theme or command lists the choices', async () => {
    const { ctl } = await dash();
    expect(await ctl('theme', { name: 'light' })).toEqual({ theme: 'light' });
    expect(await ctl('status')).toMatchObject({ theme: 'light' });
    await expect(ctl('theme', { name: 'neon' })).rejects.toMatchObject({ code: 'unknown_theme' });
    expect(await ctl('refresh')).toEqual({ refreshed: ['board', 'prs'] });
    expect(await ctl('refresh', { widget: 'prs' })).toEqual({ refreshed: ['prs'] });
    expect(await ctl('reload')).toEqual({ reloaded: true });
    await expect(ctl('dance')).rejects.toMatchObject({ code: 'unknown_command' });
  });
});

describe('select in the projects widget', () => {
  test('a project by id, clearing a filter that hid it', async () => {
    const { ctl, ui, frame, calls } = await dash(`
grid: { columns: 1, rows: 1 }
widgets:
  - id: projects
    type: projects
    position: { col: 0, row: 0 }
`);
    // Filter to "api": web is hidden.
    for (const key of ['/', 'a', 'p', 'i', '\r']) {
      ui.stdin.write(key);
      await tick(20);
    }
    expect(frame()).not.toContain('Web');
    await ctl('select', { widget: 'projects', key: 'WEB' });
    await tick();
    expect(frame()).toContain('Web');
    // Enter opens the selected project's tab: web's.
    ui.stdin.write('\r');
    await tick(120);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'web',
      cwd: '/code/web',
    });
    await expect(ctl('select', { widget: 'projects', key: 'nope' })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('zoom from the keyboard', () => {
  test('z zooms the focused widget, z again or Esc unzooms; Esc then quits', async () => {
    const { ui, frame, ctl } = await dash();
    ui.stdin.write('z');
    await tick();
    expect(frame()).not.toContain('Notes');
    ui.stdin.write('z');
    await tick();
    expect(frame()).toContain('Notes');
    ui.stdin.write('z');
    await tick();
    ui.stdin.write('\u001B');
    await tick(120);
    expect(frame()).toContain('Notes');
    expect(await ctl('status')).toMatchObject({ zoomed: null });
  });

  test('zoomed, Tab does not move the focus off the widget on screen', async () => {
    const { ui, ctl } = await dash();
    await ctl('zoom', { widget: 'notes' });
    ui.stdin.write('\t');
    await tick();
    expect(await ctl('status')).toMatchObject({ focused: 'notes', zoomed: 'notes' });
  });
});

describe('plain notice text', () => {
  test('escape sequences and controls removed, lines joined, capped at 500', () => {
    expect(plainNotice('a\u001B[1mb\u001B[0m\u009Bc\r\nd\te\u0000')).toBe(
      'ab\u009Bc d e'.replace('\u009B', ''),
    );
    expect([...plainNotice('é'.repeat(600))].length).toBe(500);
    expect(plainNotice('\u001B]8;;http://x\u001B\\link\u001B]8;;\u001B\\')).toBe('link');
  });
});
