import { z } from 'zod';

export const optionsSchema = z.strictObject({
  group: z
    .enum(['session', 'none'])
    .default('session')
    .describe('`session`: tabs under their Rex session or Herdr space. `none`: one list.'),
  hideSelf: z.boolean().default(true).describe("Leave out dash's own tab."),
});

export type TerminalTabsOptions = z.infer<typeof optionsSchema>;
