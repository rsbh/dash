import type { TerminalAdapter } from '../terminal/types.js';
import { startControlServer, type ControlHandler } from './protocol.js';
import { register, removeOwnEntry, socketPath } from './registry.js';
import { ensureRuntimeDir } from './runtime.js';

/**
 * Starts remote control (`dash ctl`) for a dashboard: answers requests with
 * `handler` and registers the instance. Returns a function that stops and
 * unregisters. `onError` hears why remote control is off.
 */
export type ControlStarter = (
  handler: ControlHandler,
  adapter: TerminalAdapter,
  onError: (message: string) => void,
) => () => void;

/**
 * Remote control for one dashboard: a socket in the runtime folder, and a
 * registry entry with where it runs (pane and window or tab), written once
 * the socket listens. Stopping closes the socket and removes the entry.
 */
export function controlStarter(options: {
  dir: string;
  id: string;
  version: string;
  pid?: number;
  now?: () => Date;
}): ControlStarter {
  const { dir, id } = options;
  const pid = options.pid ?? process.pid;
  return (handler, adapter, onError) => {
    let stopped = false;
    let close: (() => Promise<void>) | undefined;
    // Only what this dashboard made is removed: a socket it listens on (the
    // server removes it on close), and its own registry entry. Another dash
    // with the same id keeps its files.
    const stop = () => {
      stopped = true;
      void close?.();
      removeOwnEntry(dir, id, pid);
    };
    void (async () => {
      ensureRuntimeDir(dir);
      const path = socketPath(dir, id);
      const server = await startControlServer(path, handler, { id });
      let closed = false;
      close = () => {
        if (closed) return Promise.resolve();
        closed = true;
        return server.close();
      };
      if (stopped) return void close();
      const pane = await adapter.callerPane().catch(() => undefined);
      if (stopped) return;
      try {
        register(dir, {
          id,
          pid,
          adapter: adapter.id,
          ...(pane ? { pane: pane.id } : {}),
          ...(pane?.tab ? { group: pane.tab } : {}),
          startedAt: (options.now?.() ?? new Date()).toISOString(),
          socket: path,
          version: options.version,
        });
      } catch (error) {
        // Not found by dash ctl, so not listening either.
        await close();
        throw error;
      }
    })().catch((error: unknown) => {
      if (!stopped) onError(error instanceof Error ? error.message : String(error));
    });
    return stop;
  };
}
