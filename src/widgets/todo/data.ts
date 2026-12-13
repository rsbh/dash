import type { DataContext, DataSource } from '../types.js';
import type { TodoOptions } from './options.js';
import { readTodos, todoPath, type TodoData } from './store.js';

/** Reads the list. A file that does not exist yet is an empty list. */
export function createSource(options: TodoOptions, ctx: DataContext): DataSource<TodoData> {
  const file = todoPath(options.file, ctx.env);
  return { load: async () => ({ file, items: await readTodos(file) }) };
}
