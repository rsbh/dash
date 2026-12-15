import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup } from 'ink-testing-library';
import { readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import clock from './index.js';
import type { ClockOptions } from './options.js';
import { formatClock, formatZones, zoneLabel } from './widget.js';

afterEach(() => cleanup());
const fixtures = readFixtures(import.meta.dir);
const fixture = fixtures.find((f) => f.name === 'default');
const zonesFixture = fixtures.find((f) => f.name === 'zones');

/**
 * Renders, and expects the time and date from just before or just after: a
 * minute (or a day) may turn while it renders, but the clock is right either way.
 */
function expectShowsNow(render: () => string, options: Omit<ClockOptions, 'zones'>) {
  const before = formatClock(new Date(), options);
  const frame = render();
  const after = formatClock(new Date(), options);
  const shows = (t: { time: string; date: string }) =>
    frame.includes(t.time) && frame.includes(t.date);
  expect(shows(before) || shows(after)).toBe(true);
}

describe('clock', () => {
  test('shows the time and date', () => {
    expectShowsNow(() => renderWidget(clock).lastFrame() ?? '', { seconds: false, hour24: true });
  });

  test('the fixture shows seconds in its time zone', () => {
    expectShowsNow(
      () => renderWidget(clock, { fixture }).lastFrame() ?? '',
      fixture!.options as ClockOptions,
    );
  });

  test('formatClock honours hour24, seconds and time zone', () => {
    const noon = new Date('2026-01-02T12:34:56Z');
    const { time, date } = formatClock(noon, { hour24: true, seconds: true, timeZone: 'UTC' });
    expect(time).toContain('12:34:56');
    expect(date).toContain('2026');
  });

  test('rejects an unknown time zone', () => {
    expect(clock.options.safeParse({ timeZone: 'Mars/Base' }).success).toBe(false);
    expect(clock.options.safeParse({ zones: ['UTC', 'Mars/Base'] }).success).toBe(false);
  });

  test('zones default to none', () => {
    expect(clock.options.parse({})).toMatchObject({ zones: [] });
  });

  test('zone labels: UTC as is, the city for the rest', () => {
    expect(zoneLabel('UTC')).toBe('UTC');
    expect(zoneLabel('Asia/Tokyo')).toBe('Tokyo');
    expect(zoneLabel('America/New_York')).toBe('New York');
    expect(zoneLabel('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
  });

  test('each zone gets its time, and +1 or -1 when it is on another day', () => {
    // 22:30 UTC on 2 Jan: Tokyo is on 3 Jan, Honolulu still on 2 Jan.
    const late = new Date('2026-01-02T22:30:00Z');
    const lines = formatZones(late, {
      hour24: true,
      seconds: false,
      timeZone: 'UTC',
      zones: ['Asia/Tokyo', 'Pacific/Honolulu', 'Europe/London'],
    });
    expect(lines.map((l) => [l.label, l.day])).toEqual([
      ['Tokyo', '+1'],
      ['Honolulu', ''],
      ['London', ''],
    ]);
    expect(lines[0]!.time).toContain('07:30');
    // From Tokyo's side, UTC is still on the day before.
    const fromTokyo = formatZones(late, {
      hour24: true,
      seconds: false,
      timeZone: 'Asia/Tokyo',
      zones: ['UTC'],
    });
    expect(fromTokyo[0]).toMatchObject({ label: 'UTC', day: '-1' });
  });

  test('shows a line per zone under the date', () => {
    const frame =
      renderWidget(clock, { fixture: zonesFixture, size: { w: 40, h: 9 } }).lastFrame() ?? '';
    expect(frame).toMatch(/UTC\s+\d{2}:\d{2}/);
    expect(frame).toMatch(/Tokyo\s+\d{2}:\d{2}/);
  });
});
