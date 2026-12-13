import { z } from 'zod';

export const optionsSchema = z.strictObject({
  file: z
    .string()
    .regex(/^(~$|~\/|\/)/, 'use an absolute path or one starting with ~/')
    .optional()
    .describe(
      'The JSON file the list lives in. Defaults to todo.json in the dash config folder (~/.config/dash/todo.json).',
    ),
  showDone: z.boolean().default(true).describe('Show finished items, at the bottom of the list.'),
});

export type TodoOptions = z.infer<typeof optionsSchema>;
