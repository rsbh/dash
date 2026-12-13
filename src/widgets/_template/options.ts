import { z } from 'zod';

export const optionsSchema = z.strictObject({
  url: z
    .url({ protocol: /^https$/ })
    .default('https://example.com/my-widget.json')
    .describe('HTTPS address of a JSON list of items, each with a `title`.'),
  limit: z.int().min(1).max(100).default(10).describe('Show at most this many items.'),
});

export type MyWidgetOptions = z.infer<typeof optionsSchema>;
