import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup } from 'ink-testing-library';
import { readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import clock from './index.js';
import type { ClockOptions } from './options.js';
import { formatClock } from './widget.js';

afterEach(() => cleanup());
const [fixture] = readFixtures(import.meta.dir);

/**
 * Renders, and expects the time and date from just before or just after: a
 * minute (or a day) may turn while it renders, but the clock is right either way.
 */
function expectShowsNow(render: () => string, options: ClockOptions) {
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
  });
});
