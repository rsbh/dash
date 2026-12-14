import { z } from 'zod';

export const optionsSchema = z.strictObject({
  tags: z
    .array(z.string().trim().min(1))
    .default([])
    .describe('Only projects with one of these tags. Empty: every project.'),
});

export type ProjectsOptions = z.infer<typeof optionsSchema>;
