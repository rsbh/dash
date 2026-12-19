import { previewCtx } from '../src/devkit/harness.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import { cleanup, render } from 'ink-testing-library';
import { WidgetFrame } from '../src/grid/widget-frame.js';
import { builtinThemes } from '../src/theme/builtins.js';
import { ThemeProvider } from '../src/theme/context.js';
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
    registerSelect: () => () => {},
    setSelection: () => {},
    setTextEntry: () => {},
    setKeyHints: () => {},
    openUrl: () => Promise.resolve(),
    copy: () => Promise.resolve(),
    openTab: (tab) => Promise.resolve(`opened tab ${tab.name}`),
    tabsUnavailable: () => undefined,
    tabs: previewCtx().tabs,
    findProject: () => undefined,
    startWork: () => {},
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
    // The title is in the top border: 2 rows go to the frame.
    expect(lastFrame()).toContain('18x3');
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

  test('an isEmpty that throws shows as an error, and a later load recovers', async () => {
    let fail = true;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const { ctx, refresh } = fakeCtx();
    function Probe() {
      const resource = useResource(() => Promise.resolve([1]), {
        ctx,
        isEmpty: () => {
          if (fail) throw new Error('cannot classify');
          return false;
        },
      });
      return (
        <ResourceView resource={resource}>{(d) => <Text>items {d.length}</Text>}</ResourceView>
      );
    }
    const { lastFrame } = render(<Probe />);
    await tick();
    expect(lastFrame()).toContain('cannot classify');
    fail = false;
    refresh();
    await tick();
    expect(lastFrame()).toContain('items 1');
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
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
