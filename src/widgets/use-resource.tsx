import { Text } from 'ink';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTheme } from '../theme/context.js';
import type { WidgetCtx } from './types.js';

export type ResourceState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T; refreshing: boolean }
  | { status: 'empty'; refreshing: boolean }
  | { status: 'error'; error: string; refreshing: boolean };

export type UseResourceOptions<T> = {
  ctx: Pick<WidgetCtx, 'refreshMs' | 'registerRefresh'>;
  /** Defaults to: null, undefined or an empty array. */
  isEmpty?: (data: T) => boolean;
};

const defaultIsEmpty = (data: unknown) =>
  data === null || data === undefined || (Array.isArray(data) && data.length === 0);

/**
 * Loads data for a widget (a widget with a `data` source gets this done for it): loading before the first result, then ready, empty
 * or error. Reloads on the configured refresh interval and when `r` is pressed
 * while the widget has focus. Keeps showing the last result while reloading.
 */
export function useResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  { ctx, isEmpty = defaultIsEmpty }: UseResourceOptions<T>,
): ResourceState<T> & { reload: () => void } {
  const [state, setState] = useState<ResourceState<T>>({ status: 'loading' });
  const fetcherRef = useRef(fetcher);
  const isEmptyRef = useRef(isEmpty);
  /** Bumped on every load and on unmount, so a stale result never overwrites a newer one. */
  const latest = useRef(0);
  /** A request is running; interval ticks are skipped until it settles. */
  const inFlight = useRef(false);
  /** Aborts the running request when a newer one starts or the widget goes away. */
  const controller = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    fetcherRef.current = fetcher;
    isEmptyRef.current = isEmpty;
  });

  const run = useCallback(() => {
    const id = ++latest.current;
    inFlight.current = true;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const settle = () => {
      if (id === latest.current) inFlight.current = false;
    };
    // A fetcher that throws before returning a promise, and an isEmpty that
    // throws, are errors like any other: shown in the widget, never unhandled.
    new Promise<T>((resolve) => resolve(fetcherRef.current(current.signal)))
      .then((data): ResourceState<T> =>
        isEmptyRef.current(data)
          ? { status: 'empty', refreshing: false }
          : { status: 'ready', data, refreshing: false },
      )
      .catch((error: unknown): ResourceState<T> => ({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        refreshing: false,
      }))
      .then((next) => {
        settle();
        if (id === latest.current) setState(next);
      });
  }, []);

  const reload = useCallback(() => {
    setState((s) => (s.status === 'loading' ? s : { ...s, refreshing: true }));
    run();
  }, [run]);

  useEffect(() => {
    run();
    return () => {
      latest.current += 1;
      controller.current?.abort();
    };
  }, [run]);

  useEffect(() => ctx.registerRefresh(reload), [ctx, reload]);

  useEffect(() => {
    if (!ctx.refreshMs) return;
    // A slow request must finish before the next poll, or it would never be seen.
    const timer = setInterval(() => {
      if (!inFlight.current) reload();
    }, ctx.refreshMs);
    return () => clearInterval(timer);
  }, [ctx.refreshMs, reload]);

  return { ...state, reload };
}

/** Standard rendering of the loading, empty and error states. */
export function ResourceView<T>({
  resource,
  empty = 'Nothing here.',
  children,
}: {
  resource: ResourceState<T>;
  empty?: string;
  children: (data: T) => ReactNode;
}) {
  const ui = useTheme();
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  switch (resource.status) {
    case 'loading':
      return <Text {...muted}>Loading…</Text>;
    case 'empty':
      return <Text {...muted}>{empty}</Text>;
    case 'error':
      return <Text color={ui.color.error}>{resource.error}</Text>;
    case 'ready':
      return <>{children(resource.data)}</>;
  }
}
