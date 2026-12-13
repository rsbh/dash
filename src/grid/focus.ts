import type { Rect } from './layout.js';

export type Direction = 'left' | 'right' | 'up' | 'down';

/** Next (or previous) id in config order, wrapping around. */
export function cycleFocus(order: readonly string[], current: string | undefined, step: 1 | -1) {
  if (order.length === 0) return undefined;
  const index = current === undefined ? -1 : order.indexOf(current);
  if (index === -1) return step === 1 ? order[0] : order.at(-1);
  return order[(index + step + order.length) % order.length];
}

const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/**
 * The widget nearest to `current` in `direction`: among widgets whose center
 * lies in that half-plane, the one with the smallest distance along the move,
 * counting sideways distance double so straight neighbours win.
 */
export function moveFocus(
  layout: ReadonlyMap<string, Rect>,
  current: string | undefined,
  direction: Direction,
): string | undefined {
  const from = current === undefined ? undefined : layout.get(current);
  if (!from) return current ?? layout.keys().next().value;
  const a = center(from);
  let best: { id: string; score: number } | undefined;
  for (const [id, rect] of layout) {
    if (id === current) continue;
    const b = center(rect);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const along = { left: -dx, right: dx, up: -dy, down: dy }[direction];
    if (along <= 0) continue;
    const across = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = along + 2 * across;
    if (!best || score < best.score) best = { id, score };
  }
  return best?.id ?? current;
}
