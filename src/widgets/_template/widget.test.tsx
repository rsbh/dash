import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup } from 'ink-testing-library';
import { fixtureContext, readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import { createSource } from './data.js';
import myWidget from './index.js';

afterEach(() => cleanup());
const [fixture] = readFixtures(import.meta.dir);
const options = myWidget.options.parse({});
const signal = new AbortController().signal;

describe('my-widget', () => {
  test('shows the items from the fixture', () => {
    const frame = renderWidget(myWidget, { fixture }).lastFrame() ?? '';
    expect(frame).toContain('First item');
    expect(frame).toContain('Third item');
  });

  test('loads the items from its address, up to the limit', async () => {
    const ctx = fixtureContext({ fetch: { [options.url]: fixture!.data } });
    const items = await createSource({ ...options, limit: 2 }, ctx).load(signal);
    expect(items.map((i) => i.title)).toEqual(['First item', 'Second item']);
  });

  test('an unexpected answer is an error, not a crash', async () => {
    const ctx = fixtureContext({ fetch: { [options.url]: { items: [] } } });
    expect(createSource(options, ctx).load(signal)).rejects.toThrow('not a list of items');
  });

  test('an error status is reported with the address', async () => {
    const ctx = fixtureContext({ fetch: { [options.url]: new Response('', { status: 503 }) } });
    expect(createSource(options, ctx).load(signal)).rejects.toThrow(`${options.url} answered 503`);
  });
});
