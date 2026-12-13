import { z } from 'zod';

export const optionsSchema = z.strictObject({
  text: z.string().describe('The text to show. Use a YAML block (`|`) for several lines.'),
  align: z
    .enum(['left', 'center'])
    .default('left')
    .describe('`center` centers the text both ways in the widget.'),
});

export type TextOptions = z.infer<typeof optionsSchema>;
