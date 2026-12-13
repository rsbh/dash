import { afterEach, describe, expect, test } from 'bun:test';
import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import { cleanup, render } from 'ink-testing-library';
import { WidgetFrame } from '../src/grid/widget-frame.js';
import { builtinThemes } from '../src/theme/builtins.js';
import { ThemeProvider } from '../src/theme/context.js';
import clock, { formatClock } from '../src/widgets/clock/index.js';
import text from '../src/widgets/text/index.js';
import type { WidgetCtx } from '../src/widgets/types.js';
import { ResourceView, useResource } from '../src/widgets/use-resource.js';

afterEach(() => cleanup());
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeCtx(refreshMs?: number) {
  const refreshers: (() => void)[] = [];
  const ctx: WidgetCtx = {
    id: 'w',
    refreshMs,
    registerRefresh: (reload) => {
      refreshers.push(reload);
      return () => {};
    },
    setSelection: () => {},
    setKeyHints: () => {},
  };
  return { ctx, refresh: () => refreshers.forEach((r) => r()) };
}

describe('WidgetFrame', () => {
  const rect = { x: 0, y: 0, w: 20, h: 5 };
  /** Frames are absolutely positioned, so they need a sized parent, as in the grid. */
  const inGrid = (frame: ReactNode) => (
    <Box width={20} height={5}>
      {frame}
    </Box>
  );

  test('shows the title and the content', () => {
    const { lastFrame } = render(
      inGrid(
        <WidgetFrame title="Pull requests" focused={false} rect={rect}>
          {() => <Text>body</Text>}
        </WidgetFrame>,
      ),
    );
    expect(lastFrame()).toContain('Pull requests');
    expect(lastFrame()).toContain('body');
  });

  test('without colors the focused frame uses a heavier border', () => {
    const frame = (focused: boolean) =>
      render(
        inGrid(
          <ThemeProvider name="default" theme={builtinThemes.get('default')!} monochrome>
            <WidgetFrame title="t" focused={focused} rect={rect}>
              {() => null}
            </WidgetFrame>
          </ThemeProvider>,
        ),
      ).lastFrame() ?? '';
    expect(frame(true)).toContain('┏');
    expect(frame(false)).toContain('╭');
  });

  test('gives the content its inner size', () => {
    const { lastFrame } = render(
      inGrid(
        <WidgetFrame title="t" focused={false} rect={rect}>
          {(size) => <Text>{`${size.w}x${size.h}`}</Text>}
        </WidgetFrame>,
      ),
    );
    expect(lastFrame()).toContain('18x2');
  });

  test('shows "too small" when the area is below the widget minimum', () => {
    const { lastFrame } = render(
      inGrid(
        <WidgetFrame title="t" focused={false} rect={rect} minSize={{ w: 30, h: 1 }}>
          {() => <Text>content</Text>}
        </WidgetFrame>,
      ),
    );
    expect(lastFrame()).toContain('too small');
    expect(lastFrame()).not.toContain('content');
  });
});

function ResourceProbe({ fetcher, ctx }: { fetcher: () => Promise<unknown>; ctx: WidgetCtx }) {
  const resource = useResource(fetcher, { ctx });
  return (
    <ResourceView resource={resource} empty="No items.">
      {(data) => <Text>data:{String(data)}</Text>}
    </ResourceView>
  );
}

describe('useResource', () => {
  test('loading, then ready', async () => {
    let resolve: (v: string) => void = () => {};
    const fetcher = () => new Promise<string>((r) => (resolve = r));
    const { lastFrame } = render(<ResourceProbe fetcher={fetcher} ctx={fakeCtx().ctx} />);
    expect(lastFrame()).toContain('Loading');
    resolve('42');
    await tick();
    expect(lastFrame()).toContain('data:42');
  });

  test('empty data shows the empty message', async () => {
    const { lastFrame } = render(<ResourceProbe fetcher={async () => []} ctx={fakeCtx().ctx} />);
    await tick();
    expect(lastFrame()).toContain('No items.');
  });

  test('a failure shows the error without throwing', async () => {
    const fetcher = async () => {
      throw new Error('GitHub is down');
    };
    const { lastFrame } = render(<ResourceProbe fetcher={fetcher} ctx={fakeCtx().ctx} />);
    await tick();
    expect(lastFrame()).toContain('GitHub is down');
  });

  test('reloads when refresh is requested and on the interval', async () => {
    let calls = 0;
    const fetcher = async () => ++calls;
    const manual = fakeCtx();
    render(<ResourceProbe fetcher={fetcher} ctx={manual.ctx} />);
    await tick();
    manual.refresh();
    await tick();
    expect(calls).toBe(2);

    let timed = 0;
    render(<ResourceProbe fetcher={async () => ++timed} ctx={fakeCtx(40).ctx} />);
    await tick(130);
    expect(timed).toBeGreaterThanOrEqual(3);
  });
});

describe('review fixes: slow requests', () => {
  test('a request slower than the refresh interval still finishes and shows its data', async () => {
    let started = 0;
    const slow = () => {
      started += 1;
      return new Promise<string>((resolve) => setTimeout(() => resolve('done'), 80));
    };
    const { lastFrame } = render(<ResourceProbe fetcher={slow} ctx={fakeCtx(20).ctx} />);
    await tick(250);
    expect(lastFrame()).toContain('data:done');
    expect(started).toBeLessThanOrEqual(4);
  });
});

describe('built-in widgets', () => {
  const size = { w: 40, h: 5 };

  test('text shows its text', () => {
    const { lastFrame } = render(
      <text.Component
        options={{ text: 'hello', align: 'left' }}
        focused={false}
        size={size}
        ctx={fakeCtx().ctx}
      />,
    );
    expect(lastFrame()).toContain('hello');
  });

  test('clock shows the time and date', () => {
    const { lastFrame } = render(
      <clock.Component
        options={{ seconds: false }}
        focused={false}
        size={size}
        ctx={fakeCtx().ctx}
      />,
    );
    const { time, date } = formatClock(new Date(), { seconds: false });
    expect(lastFrame()).toContain(time);
    expect(lastFrame()).toContain(date);
  });

  test('formatClock honours hour24, seconds and time zone', () => {
    const noon = new Date('2026-01-02T12:34:56Z');
    const { time, date } = formatClock(noon, { hour24: true, seconds: true, timeZone: 'UTC' });
    expect(time).toContain('12:34:56');
    expect(date).toContain('2026');
  });

  test('clock rejects an unknown time zone', () => {
    expect(clock.optionsSchema.safeParse({ timeZone: 'Mars/Base' }).success).toBe(false);
  });
});
