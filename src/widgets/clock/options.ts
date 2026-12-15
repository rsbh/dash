import { z } from 'zod';

function isTimeZone(zone: string): boolean {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone !== '';
  } catch {
    return false;
  }
}

export const optionsSchema = z.strictObject({
  hour24: z
    .boolean()
    .optional()
    .describe("Show 13:05 instead of 1:05 PM. Defaults to the locale's preference."),
  seconds: z.boolean().default(false).describe('Show seconds, updated every second.'),
  timeZone: z
    .string()
    .refine(isTimeZone, { message: 'unknown time zone' })
    .optional()
    .describe('IANA time zone, such as Europe/Berlin. Defaults to the system time zone.'),
  zones: z
    .array(z.string().refine(isTimeZone, { message: 'unknown time zone' }))
    .max(6)
    .default([])
    .describe(
      'More time zones, such as [UTC, Asia/Tokyo]: a YYYY/MM/DD HH:mm line for your own zone and each of these, in place of the date line. At most 6.',
    ),
});

export type ClockOptions = z.infer<typeof optionsSchema>;
