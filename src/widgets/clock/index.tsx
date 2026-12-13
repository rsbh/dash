import { Box, Text } from 'ink';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useTheme } from '../../theme/context.js';
import { defineWidget } from '../types.js';

const optionsSchema = z.strictObject({
  /** Show 13:05 instead of 1:05 PM. Defaults to the locale's preference. */
  hour24: z.boolean().optional(),
  seconds: z.boolean().default(false),
  /** IANA time zone such as Europe/Berlin; defaults to the system zone. */
  timeZone: z
    .string()
    .refine(
      (zone) => {
        try {
          return (
            new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone !== ''
          );
        } catch {
          return false;
        }
      },
      { message: 'unknown time zone' },
    )
    .optional(),
});

export type ClockOptions = z.infer<typeof optionsSchema>;

export function formatClock(now: Date, options: ClockOptions) {
  const time = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: options.seconds ? '2-digit' : undefined,
    hour12: options.hour24 === undefined ? undefined : !options.hour24,
    timeZone: options.timeZone,
  }).format(now);
  const date = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: options.timeZone,
  }).format(now);
  return { time, date };
}

function Clock({ options }: { options: ClockOptions }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), options.seconds ? 1000 : 10_000);
    return () => clearInterval(timer);
  }, [options.seconds]);
  const { time, date } = formatClock(now, options);
  const ui = useTheme();
  return (
    <Box flexDirection="column" alignItems="center" justifyContent="center" flexGrow={1}>
      <Text bold color={ui.color.accent}>
        {time}
      </Text>
      <Text color={ui.color.muted} dimColor={ui.monochrome} wrap="truncate">
        {date}
      </Text>
    </Box>
  );
}

export default defineWidget({
  type: 'clock',
  defaultTitle: 'Clock',
  optionsSchema,
  Component: ({ options }) => <Clock options={options} />,
  minSize: { w: 8, h: 1 },
});
