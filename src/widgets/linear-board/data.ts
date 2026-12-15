import { utf8Locale } from '../_github/api.js';
import type { DataContext, DataSource } from '../types.js';
import { fetchBoard, LinearError } from './api.js';
import { buildBoard, type Board } from './board.js';
import type { LinearOptions } from './options.js';

/**
 * The board, one request per refresh. After a rate limit, it does not ask
 * Linear again before the limit resets: until then a refresh repeats the error.
 */
export function createSource(
  options: LinearOptions,
  ctx: DataContext,
  now: () => number = Date.now,
): DataSource<Board> {
  let waitUntil = 0;
  let waiting: Error | undefined;
  return {
    async load(signal) {
      if (waiting && now() < waitUntil) throw waiting;
      try {
        const board = buildBoard(await fetchBoard(options, ctx, signal), options);
        return { ...board, ascii: !utf8Locale(ctx.env) };
      } catch (error) {
        if (error instanceof LinearError && error.kind === 'rate-limit') {
          // No reset time from Linear: wait a minute.
          waitUntil = error.retryAt ?? now() + 60_000;
          waiting = error;
        }
        throw error;
      }
    },
  };
}
