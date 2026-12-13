import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup } from 'ink-testing-library';
import { readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import text from './index.js';

afterEach(() => cleanup());
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name);

describe('text', () => {
  test('shows its text, line by line', () => {
    const frame = renderWidget(text, { fixture: fixture('default') }).lastFrame() ?? '';
    expect(frame).toContain('- Review open pull requests');
    expect(frame).toContain('- Ship the widget grid');
  });

  test('center puts the text in the middle', () => {
    const frame =
      renderWidget(text, { fixture: fixture('centered'), size: { w: 30, h: 7 } }).lastFrame() ?? '';
    const line = frame.split('\n').find((l) => l.includes('Back at 3'))!;
    expect(line.indexOf('Back at 3')).toBeGreaterThan(5);
    expect(frame.split('\n').indexOf(line)).toBeGreaterThan(1);
  });

  test('the text option is required', () => {
    expect(text.options.safeParse({}).success).toBe(false);
  });
});
