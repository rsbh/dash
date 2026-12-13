import { z } from 'zod';
import type { DataContext, DataSource } from '../types.js';
import type { MyWidgetOptions } from './options.js';

const itemSchema = z.object({ title: z.string() });
export type MyWidgetItem = z.infer<typeof itemSchema>;

/** Checks the answer's shape, so a changed API shows an error instead of a crash. */
export function parseItems(json: unknown, limit: number): MyWidgetItem[] {
  const parsed = z.array(itemSchema).safeParse(json);
  if (!parsed.success) throw new Error('The answer is not a list of items with a title');
  return parsed.data.slice(0, limit);
}

/**
 * Loads the items. All outside access goes through `ctx` (ctx.fetch,
 * ctx.exec, ctx.env), so tests can answer with fixtures.
 */
export function createSource(
  options: MyWidgetOptions,
  ctx: DataContext,
): DataSource<MyWidgetItem[]> {
  return {
    async load(signal) {
      const response = await ctx.fetch(options.url, { signal });
      if (!response.ok) throw new Error(`${options.url} answered ${response.status}`);
      return parseItems(await response.json(), options.limit);
    },
  };
}
