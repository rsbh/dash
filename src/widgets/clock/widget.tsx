import { Box, Text } from 'ink';
import { useEffect, useState } from 'react';
import { useTheme } from '../../theme/context.js';
import type { WidgetProps } from '../types.js';
import type { ClockOptions } from './options.js';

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

export function Clock({ options }: WidgetProps<ClockOptions>) {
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
