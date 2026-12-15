import type { TerminalAdapter } from '../terminal/types.js';
import { startControlServer, type ControlHandler } from './protocol.js';
import { register, socketPath, unregister } from './registry.js';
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
  return (handler, adapter, onError) => {
    let stopped = false;
    let close: (() => Promise<void>) | undefined;
    const stop = () => {
      stopped = true;
      void close?.();
      unregister(dir, id);
    };
    void (async () => {
      ensureRuntimeDir(dir);
      const path = socketPath(dir, id);
      const server = await startControlServer(path, handler, { id });
      close = server.close;
      if (stopped) return void server.close();
      const pane = await adapter.callerPane().catch(() => undefined);
      if (stopped) return;
      register(dir, {
        id,
        pid: options.pid ?? process.pid,
        adapter: adapter.id,
        ...(pane ? { pane: pane.id } : {}),
        ...(pane?.tab ? { group: pane.tab } : {}),
        startedAt: (options.now?.() ?? new Date()).toISOString(),
        socket: path,
        version: options.version,
      });
    })().catch((error: unknown) => {
      if (!stopped) onError(error instanceof Error ? error.message : String(error));
    });
    return stop;
  };
}
