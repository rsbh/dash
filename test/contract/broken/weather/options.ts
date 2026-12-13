import { z } from 'zod';

export const optionsSchema = z.strictObject({
  city: z.string().default('Bengaluru').describe('City to show.'),
  apiToken: z.string().optional(),
});
