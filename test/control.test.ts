import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  ControlError,
  MAX_MESSAGE,
  type ControlHandler,
  PROTOCOL_VERSION,
  sendCommand,
  startControlServer,
} from '../src/control/protocol.js';
import {
  instanceId,
  listInstances,
  register,
  socketPath,
  unregister,
  type Instance,
} from '../src/control/registry.js';
import { controlStarter } from '../src/control/instance.js';
import { ensureRuntimeDir, runtimeDir } from '../src/control/runtime.js';
import type { TerminalAdapter } from '../src/terminal/types.js';
import { instanceHere, pickInstance } from '../src/control/target.js';

// Short: a socket path must fit in 104 bytes on macOS.
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(temp, String(n++));
  mkdirSync(dir, { mode: 0o700 });
  return dir;
};

const instance = (over: Partial<Instance> = {}): Instance => ({
  id: 'd-0001',
  pid: process.pid,
  adapter: 'herdr',
  pane: 't7',
  group: 'tb1',
  startedAt: '2026-12-15T10:00:00.000Z',
  socket: '/x.sock',
  ...over,
});

describe('the runtime folder', () => {
  test('XDG_RUNTIME_DIR/dash when set, else ~/.cache/dash/run', () => {
    expect(runtimeDir({ XDG_RUNTIME_DIR: '/run/user/501' }, '/home/sam')).toBe(
      '/run/user/501/dash',
    );
    expect(runtimeDir({}, '/home/sam')).toBe('/home/sam/.cache/dash/run');
    expect(runtimeDir({ XDG_RUNTIME_DIR: 'relative' }, '/home/sam')).toBe(
      '/home/sam/.cache/dash/run',
    );
  });

  test('DASH_RUNTIME_DIR first: dash pane hands its own folder to the dash it starts', () => {
    // A pane may start without XDG_RUNTIME_DIR (Herdr's environment), and the
    // caller then waits for the new dash in a folder it never registers in.
    expect(
      runtimeDir(
        { DASH_RUNTIME_DIR: '/run/user/501/dash', XDG_RUNTIME_DIR: '/other' },
        '/home/sam',
      ),
    ).toBe('/run/user/501/dash');
    expect(runtimeDir({ DASH_RUNTIME_DIR: 'relative' }, '/home/sam')).toBe(
      '/home/sam/.cache/dash/run',
    );
  });

  test('a folder of ours we cannot write in (0500) is opened to us again', () => {
    const dir = join(fresh(), 'dash');
    mkdirSync(dir, { mode: 0o500 });
    ensureRuntimeDir(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  test('made with mode 0700; a folder of ours open to others is closed again', () => {
    const dir = join(fresh(), 'a', 'dash');
    ensureRuntimeDir(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    chmodSync(dir, 0o755);
    ensureRuntimeDir(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  test("another user's folder, a link or a file: refused", () => {
    const dir = fresh();
    expect(() => ensureRuntimeDir(dir, 12345)).toThrow('belongs to another user');
    const file = join(fresh(), 'file');
    writeFileSync(file, '');
    expect(() => ensureRuntimeDir(file)).toThrow();
    const link = join(fresh(), 'link');
    symlinkSync(fresh(), link);
    expect(() => ensureRuntimeDir(link)).toThrow('is not a folder');
  });
});

describe('the instance registry', () => {
  test('entries are listed newest first, mode 0600; an exit removes its entry', () => {
    const dir = fresh();
    register(dir, instance({ id: 'd-0001', startedAt: '2026-12-15T10:00:00.000Z' }));
    register(dir, instance({ id: 'd-0002', startedAt: '2026-12-15T11:00:00.000Z' }));
    expect(listInstances(dir).map((i) => i.id)).toEqual(['d-0002', 'd-0001']);
    expect(statSync(join(dir, 'instances', 'd-0001.json')).mode & 0o777).toBe(0o600);
    unregister(dir, 'd-0002');
    expect(listInstances(dir).map((i) => i.id)).toEqual(['d-0001']);
  });

  test('a crashed instance (its pid is gone): not listed, and its entry and socket removed', () => {
    const dir = fresh();
    register(dir, instance({ id: 'd-dead', pid: 999_999 }));
    writeFileSync(socketPath(dir, 'd-dead'), '');
    expect(listInstances(dir, (pid) => pid !== 999_999)).toEqual([]);
    expect(() => statSync(join(dir, 'instances', 'd-dead.json'))).toThrow();
    expect(() => statSync(socketPath(dir, 'd-dead'))).toThrow();
  });

  test('a crashed entry that cannot be removed does not hide the running ones', () => {
    const dir = fresh();
    register(dir, instance({ id: 'd-dead', pid: 999_999 }));
    register(dir, instance({ id: 'd-0001' }));
    chmodSync(join(dir, 'instances'), 0o500);
    try {
      expect(listInstances(dir, (pid) => pid !== 999_999).map((i) => i.id)).toEqual(['d-0001']);
    } finally {
      chmodSync(join(dir, 'instances'), 0o700);
    }
  });

  test('unreadable or misnamed entries are skipped; no folder is no instances', () => {
    const dir = fresh();
    register(dir, instance());
    writeFileSync(join(dir, 'instances', 'junk.json'), '{not json');
    writeFileSync(
      join(dir, 'instances', 'd-9999.json'),
      JSON.stringify(instance({ id: 'd-0001' })),
    );
    expect(listInstances(dir).map((i) => i.id)).toEqual(['d-0001']);
    expect(listInstances(join(dir, 'nope'))).toEqual([]);
  });

  test('the id: DASH_INSTANCE when well formed, else a new one', () => {
    expect(instanceId({ DASH_INSTANCE: 'd-7f3a' })).toBe('d-7f3a');
    expect(instanceId({ DASH_INSTANCE: '../x' })).toMatch(/^d-[0-9a-f]{8}$/);
    // 32 random bits: two dashboards all but never draw the same one.
    expect(instanceId({})).toMatch(/^d-[0-9a-f]{8}$/);
  });
});

/** A socket file whose server is gone, as a crashed process leaves it: killed while listening. */
function staleSocket(path: string) {
  spawnSync(process.execPath, [
    '-e',
    `require('net').createServer().listen(${JSON.stringify(path)}, () => process.kill(process.pid, 'SIGKILL'))`,
  ]);
  if (!statSync(path).isSocket()) throw new Error(`no socket left at ${path}`);
}

describe('an id already taken', () => {
  const adapter = {
    id: 'herdr',
    callerPane: () => Promise.resolve({ kind: 'pane', adapter: 'herdr', id: 't1', tab: 'w1' }),
  } as unknown as TerminalAdapter;
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  };

  test("a running dash's socket is not taken over: the second is refused, the first answers", async () => {
    const dir = fresh();
    const path = socketPath(dir, 'd-0001');
    const first = await startControlServer(path, () => 'first');
    await expect(startControlServer(path, () => 'second')).rejects.toMatchObject({
      code: 'in_use',
    });
    expect(await sendCommand(path, 'x')).toBe('first');
    await first.close();
  });

  test('two dashes taking over the same crashed socket: one wins, the other is refused', async () => {
    const dir = fresh();
    const path = socketPath(dir, 'd-0001');
    staleSocket(path);
    const results = await Promise.allSettled(
      ['a', 'b', 'c', 'd'].map((name) => startControlServer(path, () => name)),
    );
    const won = results.filter((r) => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'in_use' });
    }
    const winner = await (won[0] as PromiseFulfilledResult<{ close: () => Promise<void> }>).value;
    expect(['a', 'b', 'c', 'd']).toContain((await sendCommand(path, 'x')) as string);
    await winner.close();
  });

  test('a socket left by a crash is taken over', async () => {
    const dir = fresh();
    const path = socketPath(dir, 'd-0001');
    staleSocket(path);
    const server = await startControlServer(path, () => 'ok');
    expect(await sendCommand(path, 'x')).toBe('ok');
    await server.close();
  });

  test('a dash that cannot register stops listening too: remote control is off, not half on', async () => {
    const dir = fresh();
    writeFileSync(join(dir, 'instances'), 'not a folder');
    const errors: string[] = [];
    const stop = controlStarter({ dir, id: 'd-0001', version: '1' })(
      () => 'up',
      adapter,
      (message) => errors.push(message),
    );
    await until(() => errors.length > 0);
    expect(errors).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 50));
    await expect(sendCommand(socketPath(dir, 'd-0001'), 'x')).rejects.toMatchObject({
      code: 'not_running',
    });
    stop();
  });

  test("a second dash with the same id stays off, and stopping it leaves the first one's files", async () => {
    const dir = fresh();
    const stopFirst = controlStarter({ dir, id: 'd-0001', version: '1', pid: process.pid })(
      () => 'first',
      adapter,
      () => {},
    );
    await until(() => listInstances(dir).length === 1);
    const errors: string[] = [];
    const stopSecond = controlStarter({ dir, id: 'd-0001', version: '1', pid: process.ppid })(
      () => 'second',
      adapter,
      (message) => errors.push(message),
    );
    await until(() => errors.length > 0);
    expect(errors).toEqual([expect.stringContaining('already')]);
    stopSecond();
    await new Promise((r) => setTimeout(r, 50));
    expect(listInstances(dir)).toEqual([
      expect.objectContaining({ id: 'd-0001', pid: process.pid }),
    ]);
    expect(await sendCommand(socketPath(dir, 'd-0001'), 'x')).toBe('first');
    stopFirst();
    await until(() => listInstances(dir).length === 0);
    expect(listInstances(dir)).toEqual([]);
  });
});

describe('the control socket', () => {
  const echo = async (
    dir: string,
    handle: ControlHandler = (cmd: string, args: Record<string, unknown>) => ({ cmd, args }),
  ) => {
    const path = join(dir, 's.sock');
    const server = await startControlServer(path, handle, { id: 'd-0001' });
    return { path, server };
  };

  test('a command and its answer; the socket is 0600', async () => {
    const { path, server } = await echo(fresh());
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await sendCommand(path, 'zoom', { widget: 'reviews' })).toEqual({
      cmd: 'zoom',
      args: { widget: 'reviews' },
    });
    await server.close();
    expect(() => statSync(path)).toThrow();
  });

  test('an error keeps its code; any other failure is `failed`', async () => {
    const { path, server } = await echo(fresh(), (cmd) => {
      if (cmd === 'focus') throw new ControlError('unknown_widget', 'No widget nope');
      throw new Error('boom');
    });
    await expect(sendCommand(path, 'focus')).rejects.toMatchObject({
      code: 'unknown_widget',
      message: 'No widget nope',
    });
    await expect(sendCommand(path, 'other')).rejects.toMatchObject({
      code: 'failed',
      message: 'boom',
    });
    await server.close();
  });

  test('hello gives the protocol version; a different one is refused by the client', async () => {
    const dir = fresh();
    const { path, server } = await echo(dir);
    const raw = await rawExchange(path, '{"id":1,"cmd":"hello"}\n');
    expect(JSON.parse(raw)).toEqual({
      id: 1,
      ok: true,
      result: { protocol: PROTOCOL_VERSION, id: 'd-0001' },
    });
    await server.close();
    const old = join(dir, 'old.sock');
    const fake = Bun.listen({
      unix: old,
      socket: {
        data(socket) {
          socket.write('{"id":1,"ok":true,"result":{"protocol":0}}\n');
        },
      },
    });
    await expect(sendCommand(old, 'status')).rejects.toMatchObject({ code: 'protocol' });
    fake.stop(true);
  });

  test('a request over 64 kB: refused, and the connection closed', async () => {
    const { path, server } = await echo(fresh());
    await expect(
      sendCommand(path, 'notify', { text: 'x'.repeat(MAX_MESSAGE) }),
    ).rejects.toMatchObject({
      code: 'too_large',
    });
    const raw = await rawExchange(path, 'y'.repeat(MAX_MESSAGE + 10));
    expect(JSON.parse(raw).error.code).toBe('too_large');
    // The client stays: the server is the one to close.
    const closed = await new Promise<boolean>((resolve) => {
      const socket = createConnection(path, () => socket.write('y'.repeat(MAX_MESSAGE + 10)));
      socket.on('data', () => {});
      socket.on('close', () => resolve(true));
      socket.on('error', () => {});
      setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 1000);
    });
    expect(closed).toBe(true);
    await server.close();
  });

  test('an answer over 64 kB is not sent: a short too_large error with the request id instead', async () => {
    const { path, server } = await echo(fresh(), () => ({ title: 't'.repeat(MAX_MESSAGE) }));
    const raw = await rawExchange(path, '{"id":7,"cmd":"status"}\n');
    expect(Buffer.byteLength(raw)).toBeLessThan(MAX_MESSAGE);
    expect(JSON.parse(raw)).toMatchObject({ id: 7, ok: false, error: { code: 'too_large' } });
    await expect(sendCommand(path, 'status')).rejects.toMatchObject({ code: 'too_large' });
    await server.close();
  });

  test('an answer of the wrong shape, or for the command before hello: protocol errors', async () => {
    const dir = fresh();
    for (const [name, answer] of [
      ['null.sock', 'null'],
      ['early.sock', '{"id":2,"ok":true,"result":"too soon"}'],
      ['other.sock', '{"id":9,"ok":true,"result":{"protocol":1}}'],
      // A good hello, then a success with no result.
      [
        'noresult.sock',
        `{"id":1,"ok":true,"result":{"protocol":${PROTOCOL_VERSION}}}\n{"id":2,"ok":true}`,
      ],
    ] as const) {
      const path = join(dir, name);
      const fake = Bun.listen({
        unix: path,
        socket: {
          data(socket) {
            socket.write(`${answer}\n`);
          },
        },
      });
      await expect(sendCommand(path, 'status', {}, 1000)).rejects.toMatchObject({
        code: 'protocol',
      });
      fake.stop(true);
    }
  });

  test('a line that is not a request: bad_request, and the connection stays usable', async () => {
    const { path, server } = await echo(fresh());
    const raw = await rawExchange(path, 'hi\n{"id":3,"cmd":"x"}\n', 2);
    const [first, second] = raw
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(first.error.code).toBe('bad_request');
    expect(second).toMatchObject({ id: 3, ok: true });
    await server.close();
  });

  test('a dashboard that does not answer: timeout; none there: not_running', async () => {
    const dir = fresh();
    const { path, server } = await echo(dir, () => new Promise(() => {}));
    await expect(sendCommand(path, 'status', {}, 200)).rejects.toMatchObject({ code: 'timeout' });
    await server.close();
    await expect(sendCommand(join(dir, 'gone.sock'), 'status')).rejects.toMatchObject({
      code: 'not_running',
    });
  });

  test('a stale socket file from a crash is replaced; a non-socket file is not', async () => {
    const dir = fresh();
    const first = await echo(dir);
    // Left behind as a crash would: closed without removing the file.
    const path = first.path;
    await first.server.close();
    writeFileSync(join(dir, 'plain.sock'), '');
    await expect(startControlServer(join(dir, 'plain.sock'), () => 1)).rejects.toThrow(
      'not a socket',
    );
    const again = await startControlServer(path, () => 'ok');
    expect(await sendCommand(path, 'x')).toBe('ok');
    await again.close();
  });
});

/** Writes raw text to a socket and resolves with what comes back (`lines` lines). */
function rawExchange(path: string, text: string, lines = 1): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket: Socket = createConnection(path);
    let got = '';
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      got += chunk.toString();
      if (got.split('\n').length > lines) {
        socket.destroy();
        resolve(got);
      }
    });
    socket.on('close', () => resolve(got));
    socket.write(text);
  });
}

describe('targeting an instance', () => {
  const list = [
    instance({ id: 'd-0003', group: 'tb9', startedAt: '2026-12-15T12:00:00.000Z' }),
    instance({ id: 'd-0002', group: 'tb1', startedAt: '2026-12-15T11:00:00.000Z' }),
    instance({ id: 'd-0001', group: 'tb1', startedAt: '2026-12-15T10:00:00.000Z' }),
  ];

  test("the caller's tab wins over a newer one elsewhere; else the newest", () => {
    expect(pickInstance(list, { group: 'tb1', adapter: 'herdr' }).id).toBe('d-0002');
    expect(pickInstance(list, { group: 'tb5', adapter: 'herdr' }).id).toBe('d-0003');
    expect(pickInstance(list, { group: 'tb1', adapter: 'rex' }).id).toBe('d-0003');
    expect(pickInstance(list).id).toBe('d-0003');
  });

  test('--instance picks one, or says which are running', () => {
    expect(pickInstance(list, { explicit: 'd-0001', group: 'tb9' }).id).toBe('d-0001');
    expect(() => pickInstance(list, { explicit: 'd-ffff' })).toThrow(
      'No running dash d-ffff (running: d-0003, d-0002, d-0001)',
    );
  });

  test('none running: an error that suggests dash pane', () => {
    expect(() => pickInstance([])).toThrow(
      'No dash is running: open one beside you with dash pane',
    );
    try {
      pickInstance([]);
    } catch (error) {
      expect((error as ControlError).code).toBe('no_instance');
    }
  });

  test('the instance here, for reuse: only one in the same tab and terminal', () => {
    expect(instanceHere(list, { group: 'tb1', adapter: 'herdr' })?.id).toBe('d-0002');
    expect(instanceHere(list, { group: 'tb5', adapter: 'herdr' })).toBeUndefined();
    expect(instanceHere(list, {})).toBeUndefined();
  });
});
