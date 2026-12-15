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

/** `2026/12/15 14:05` (with `:ss` when `seconds`), in 24-hour time, in `timeZone`. */
export function stamp(now: Date, timeZone: string | undefined, seconds: boolean): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: seconds ? '2-digit' : undefined,
      hourCycle: 'h23',
      timeZone,
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const time = `${parts.hour}:${parts.minute}${seconds ? `:${parts.second}` : ''}`;
  return `${parts.year}/${parts.month}/${parts.day} ${time}`;
}

/**
 * With `zones`, the lines under the time: the clock's own zone first (`Local`,
 * or its `timeZone`'s name), then each zone, all with their full date, so a
 * zone already on another day is plain to see.
 */
export function formatZones(now: Date, options: ClockOptions) {
  if (options.zones.length === 0) return [];
  const own = {
    zone: options.timeZone ?? 'local',
    label: options.timeZone ? zoneLabel(options.timeZone) : 'Local',
    stamp: stamp(now, options.timeZone, options.seconds),
  };
  return [
    own,
    ...options.zones.map((zone) => ({
      zone,
      label: zoneLabel(zone),
      stamp: stamp(now, zone, options.seconds),
    })),
  ];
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
      {zones.length === 0 ? (
        <Text color={ui.color.muted} dimColor={ui.monochrome} wrap="truncate">
          {date}
        </Text>
      ) : (
        <>
          <Text> </Text>
          {zones.map((z) => (
            <Text key={z.zone} wrap="truncate">
              <Text color={ui.color.muted} dimColor={ui.monochrome}>
                {z.label.padEnd(width)}
              </Text>{' '}
              {z.stamp}
            </Text>
          ))}
        </>
      )}
    </Box>
  );
}
