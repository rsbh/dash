import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';

/** Bumped when a request or answer changes shape; `hello` exchanges it. */
export const PROTOCOL_VERSION = 1;
/** The longest request or answer, in bytes, newline included. */
export const MAX_MESSAGE = 64 * 1024;
export const REQUEST_TIMEOUT_MS = 5000;

export type Request = { id: number; cmd: string; args?: Record<string, unknown> };
export type ControlErrorBody = { code: string; message: string };
export type Response =
  | { id: number | null; ok: true; result: unknown }
  | { id: number | null; ok: false; error: ControlErrorBody };

/** A failed request, with a code a script can test (`unknown_widget`, `timeout`, …). */
export class ControlError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ControlError';
  }
}

/**
 * Answers one request. Throw a ControlError for a clear failure; anything
 * else becomes `failed`. `afterReply` runs once the answer is written (quit).
 */
export type ControlHandler = (
  cmd: string,
  args: Record<string, unknown>,
) => Promise<unknown> | unknown;

/** Splits a stream into lines, refusing one longer than MAX_MESSAGE. */
function lineReader(socket: Socket, onLine: (line: string) => void, onTooLong: () => void) {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (Buffer.byteLength(line) + 1 > MAX_MESSAGE) return onTooLong();
      if (line.trim() !== '') onLine(line);
    }
    if (Buffer.byteLength(buffer) > MAX_MESSAGE) onTooLong();
  });
}

const write = (socket: Socket, response: Response, then?: () => void) => {
  if (!socket.writable) return then?.();
  let line = `${JSON.stringify(response)}\n`;
  // Too long for the client to read: a short error in its place.
  if (Buffer.byteLength(line) > MAX_MESSAGE) {
    line = `${JSON.stringify({
      id: response.id,
      ok: false,
      error: { code: 'too_large', message: `the answer is over ${MAX_MESSAGE / 1024} kB` },
    } satisfies Response)}\n`;
  }
  socket.write(line, () => then?.());
};

/**
 * Makes `lock` (with our pid) unless another process holds it. A lock whose
 * process is gone is taken over.
 */
function takeLock(lock: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holder = Number(readFileSync(lock, 'utf8'));
      let alive = holder > 0;
      try {
        if (alive) process.kill(holder, 0);
      } catch (probe) {
        alive = (probe as NodeJS.ErrnoException).code === 'EPERM';
      }
      if (alive) return false;
      rmSync(lock, { force: true });
    }
  }
  return false;
}

/** Whether a dash answers `hello` at `path` in time: a listener that only accepts is not one. */
export function dashAnswers(path: string, timeoutMs = 1000): Promise<boolean> {
  return sendCommand(path, 'hello', {}, timeoutMs).then(
    () => true,
    () => false,
  );
}

/** Whether a server answers at `path` (one that does not answer in time counts as running). */
function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const done = (answers: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(answers);
    };
    const timer = setTimeout(() => done(true), 1000);
    socket.once('connect', () => done(true));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      done(error.code !== 'ECONNREFUSED' && error.code !== 'ENOENT'),
    );
  });
}

/**
 * Listens on a Unix socket (mode 0600, in the 0700 runtime folder; never a
 * network port) and answers requests with `handle`. Binding the path claims
 * the id: a socket a running dash listens on is never taken (`in_use`); one
 * left by a crashed dash is removed and the path claimed again.
 */
export async function startControlServer(
  path: string,
  handle: ControlHandler,
  info: Record<string, unknown> = {},
): Promise<{ close: () => Promise<void> }> {
  if (existsSync(path) && !lstatSync(path).isSocket()) {
    throw new ControlError('failed', `${path} exists and is not a socket`);
  }
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    // A client that says nothing is let go.
    socket.setTimeout(REQUEST_TIMEOUT_MS * 6, () => socket.destroy());
    lineReader(
      socket,
      (line) => {
        let request: Request;
        try {
          request = JSON.parse(line) as Request;
          if (typeof request !== 'object' || request === null || typeof request.cmd !== 'string') {
            throw new Error('not a request');
          }
        } catch {
          return write(socket, {
            id: null,
            ok: false,
            error: {
              code: 'bad_request',
              message: 'a request is one JSON object per line: {"id":1,"cmd":"status"}',
            },
          });
        }
        const id = typeof request.id === 'number' ? request.id : null;
        if (request.cmd === 'hello') {
          return write(socket, { id, ok: true, result: { protocol: PROTOCOL_VERSION, ...info } });
        }
        const args = typeof request.args === 'object' && request.args !== null ? request.args : {};
        Promise.resolve()
          .then(() => handle(request.cmd, args))
          .then(
            (result: unknown) => {
              const after = (result as { afterReply?: () => void } | undefined)?.afterReply;
              const body =
                after === undefined ? result : { ...(result as object), afterReply: undefined };
              write(socket, { id, ok: true, result: body ?? null }, after);
            },
            (error: unknown) =>
              write(socket, {
                id,
                ok: false,
                error:
                  error instanceof ControlError
                    ? { code: error.code, message: error.message }
                    : {
                        code: 'failed',
                        message: error instanceof Error ? error.message : String(error),
                      },
              }),
          );
      },
      () => {
        write(
          socket,
          {
            id: null,
            ok: false,
            error: { code: 'too_large', message: `a request is at most ${MAX_MESSAGE / 1024} kB` },
          },
          () => socket.destroy(),
        );
      },
    );
  });
  const listen = () =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.off('error', reject);
        resolve();
      });
    });
  try {
    await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    // A socket left by a crash. Two dashes may find it at once: the one that
    // makes the lock file replaces it, the others are refused.
    const lock = `${path}.lock`;
    if (!takeLock(lock)) throw new ControlError('in_use', `a dash is starting at ${path}`);
    try {
      if (await socketAnswers(path)) {
        throw new ControlError('in_use', `a dash already runs at ${path}`);
      }
      rmSync(path, { force: true });
      await listen();
    } finally {
      rmSync(lock, { force: true });
    }
  }
  chmodSync(path, 0o600);
  // Removed on close only while it is still the socket this server made.
  const made = statSync(path).ino;
  return {
    close: () =>
      new Promise<void>((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
        try {
          if (statSync(path).ino === made) rmSync(path, { force: true });
        } catch {
          // Already gone.
        }
      }),
  };
}

/**
 * Sends one command to the dashboard at `path` and resolves with its result:
 * `hello` first (the protocol must match), then the command. Rejects with a
 * ControlError: the dashboard's own, `not_running`, `timeout`, `protocol`, or
 * `too_large`.
 */
export function sendCommand(
  path: string,
  cmd: string,
  args: Record<string, unknown> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = `${JSON.stringify({ id: 2, cmd, args })}\n`;
    if (Buffer.byteLength(request) > MAX_MESSAGE) {
      return reject(new ControlError('too_large', `a request is at most ${MAX_MESSAGE / 1024} kB`));
    }
    let settled = false;
    let helloDone = false;
    const socket = createConnection(path);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(new ControlError('timeout', `dash gave no answer in ${timeoutMs / 1000} s`)),
        ),
      timeoutMs,
    );
    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish(() =>
        reject(
          error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
            ? new ControlError('not_running', 'that dash is no longer running')
            : new ControlError('failed', error.message),
        ),
      ),
    );
    socket.on('close', () =>
      finish(() =>
        reject(new ControlError('failed', 'dash closed the connection without answering')),
      ),
    );
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 1, cmd: 'hello' })}\n`));
    lineReader(
      socket,
      (line) => {
        let response: Response;
        try {
          response = JSON.parse(line) as Response;
        } catch {
          return finish(() =>
            reject(new ControlError('protocol', 'dash answered with something that is not JSON')),
          );
        }
        // One answer at a time, to the request sent: hello (1), then the command (2).
        const expected = helloDone ? 2 : 1;
        const shaped =
          typeof response === 'object' &&
          response !== null &&
          ((response.ok === true && 'result' in response) ||
            (response.ok === false &&
              typeof response.error?.code === 'string' &&
              typeof response.error.message === 'string'));
        if (
          !shaped ||
          (response.id !== expected && !(response.ok === false && response.id === null))
        ) {
          return finish(() =>
            reject(
              new ControlError('protocol', 'dash answered out of turn or in an unknown shape'),
            ),
          );
        }
        if (!response.ok) {
          return finish(() =>
            reject(new ControlError(response.error.code, response.error.message)),
          );
        }
        if (!helloDone) {
          helloDone = true;
          const version = (response.result as { protocol?: unknown } | null)?.protocol;
          if (version !== PROTOCOL_VERSION) {
            return finish(() =>
              reject(
                new ControlError(
                  'protocol',
                  `that dash speaks control protocol ${String(version)}, this one ${PROTOCOL_VERSION}: restart it`,
                ),
              ),
            );
          }
          return socket.write(request);
        }
        finish(() => resolve(response.result));
      },
      () => finish(() => reject(new ControlError('too_large', 'the answer was too long'))),
    );
  });
}
