import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup } from 'ink-testing-library';
import { readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import clock from './index.js';
import { formatClock } from './widget.js';

afterEach(() => cleanup());
const [fixture] = readFixtures(import.meta.dir);

describe('clock', () => {
  test('shows the time and date', () => {
    const frame = renderWidget(clock).lastFrame() ?? '';
    const { time, date } = formatClock(new Date(), { seconds: false, hour24: true });
    expect(frame).toContain(time);
    expect(frame).toContain(date);
  });

  test('the fixture shows seconds in its time zone', () => {
    const frame = renderWidget(clock, { fixture }).lastFrame() ?? '';
    const { date } = formatClock(new Date(), fixture!.options as never);
    expect(frame).toContain(date);
    expect(frame).toMatch(/\d{1,2}:\d{2}:\d{2}/);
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
