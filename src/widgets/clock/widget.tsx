import { Box, Text } from 'ink';
import { useEffect, useState } from 'react';
import { useTheme } from '../../theme/context.js';
import type { WidgetProps } from '../types.js';
import type { ClockOptions } from './options.js';

export function formatClock(now: Date, options: Omit<ClockOptions, 'zones'>) {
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

/** `UTC` stays as it is; `America/New_York` shows as `New York`. */
export function zoneLabel(zone: string): string {
  return (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');
}

const dayKey = (now: Date, timeZone: string | undefined) =>
  new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).format(now);

/**
 * The extra zones' lines: label, time, and +1 or -1 when that zone is on
 * another day than the clock's own zone.
 */
export function formatZones(now: Date, options: ClockOptions) {
  const own = dayKey(now, options.timeZone);
  return options.zones.map((zone) => {
    const { time } = formatClock(now, { ...options, timeZone: zone });
    const other = dayKey(now, zone);
    const day = other === own ? '' : other > own ? '+1' : '-1';
    return { zone, label: zoneLabel(zone), time, day };
  });
}

export function Clock({ options }: WidgetProps<ClockOptions>) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), options.seconds ? 1000 : 10_000);
    return () => clearInterval(timer);
  }, [options.seconds]);
  const { time, date } = formatClock(now, options);
  const zones = formatZones(now, options);
  const width = Math.max(0, ...zones.map((z) => z.label.length));
  const ui = useTheme();
  return (
    <Box flexDirection="column" alignItems="center" justifyContent="center" flexGrow={1}>
      <Text bold color={ui.color.accent}>
        {time}
      </Text>
      <Text color={ui.color.muted} dimColor={ui.monochrome} wrap="truncate">
        {date}
      </Text>
      {zones.length > 0 && <Text> </Text>}
      {zones.map((z) => (
        <Text key={z.zone} wrap="truncate">
          <Text color={ui.color.muted} dimColor={ui.monochrome}>
            {z.label.padEnd(width)}
          </Text>{' '}
          {z.time}
          {z.day && (
            <Text color={ui.color.muted} dimColor={ui.monochrome}>
              {' '}
              {z.day}
            </Text>
          )}
        </Text>
      ))}
    </Box>
  );
}
