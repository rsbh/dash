import { describe, expect, test } from 'bun:test';
import { cycleFocus, moveFocus } from '../src/grid/focus.js';
import { computeLayout, effectiveGap, splitTracks } from '../src/grid/layout.js';

const at = (col: number, row: number, colSpan = 1, rowSpan = 1) => ({ col, row, colSpan, rowSpan });

describe('splitTracks', () => {
  test('always adds up to the total', () => {
    for (const total of [0, 1, 7, 80, 101, 157]) {
      const sizes = splitTracks([1, 1, 1], total);
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(total);
    }
  });

  test('largest remainders get the spare cells', () => {
    expect(splitTracks([1, 1, 1], 10)).toEqual([4, 3, 3]);
    expect(splitTracks([1, 2], 10)).toEqual([3, 7]);
  });
});

describe('computeLayout', () => {
  test('equal columns: 4 columns on 120 cells are 30 wide each', () => {
    const grid = { columns: 4, rows: 1, gap: 0 };
    const widgets = [0, 1, 2, 3].map((col) => ({ id: `w${col}`, position: at(col, 0) }));
    const layout = computeLayout(grid, widgets, { width: 120, height: 10 });
    expect([...layout.values()].map((r) => [r.x, r.w])).toEqual([
      [0, 30],
      [30, 30],
      [60, 30],
      [90, 30],
    ]);
  });

  test('weighted rows: [1, 2] makes the second row twice as tall', () => {
    const grid = { columns: 1, rows: [1, 2], gap: 0 };
    const layout = computeLayout(
      grid,
      [
        { id: 'top', position: at(0, 0) },
        { id: 'bottom', position: at(0, 1) },
      ],
      { width: 10, height: 30 },
    );
    expect(layout.get('top')).toEqual({ x: 0, y: 0, w: 10, h: 10 });
    expect(layout.get('bottom')).toEqual({ x: 0, y: 10, w: 10, h: 20 });
  });

  test('a spanning widget covers the left half over the full height', () => {
    const grid = { columns: 4, rows: 3, gap: 0 };
    const layout = computeLayout(grid, [{ id: 'big', position: at(0, 0, 2, 3) }], {
      width: 81,
      height: 20,
    });
    expect(layout.get('big')).toEqual({ x: 0, y: 0, w: 41, h: 20 });
  });

  test('spans in a row add up to the full width, including gaps', () => {
    const grid = { columns: [1, 2, 1], rows: 1, gap: 1 };
    const layout = computeLayout(
      grid,
      [
        { id: 'a', position: at(0, 0) },
        { id: 'b', position: at(1, 0, 2) },
      ],
      { width: 99, height: 5 },
    );
    const a = layout.get('a')!;
    const b = layout.get('b')!;
    expect(b.x).toBe(a.x + a.w + 1);
    expect(b.x + b.w).toBe(99);
  });

  test('widgets outside the grid are left out', () => {
    const layout = computeLayout(
      { columns: 2, rows: 1, gap: 0 },
      [{ id: 'x', position: at(1, 0, 2) }],
      {
        width: 10,
        height: 5,
      },
    );
    expect(layout.size).toBe(0);
  });
});

describe('focus', () => {
  // a b
  // c d
  const layout = computeLayout(
    { columns: 2, rows: 2, gap: 0 },
    [
      { id: 'a', position: at(0, 0) },
      { id: 'b', position: at(1, 0) },
      { id: 'c', position: at(0, 1) },
      { id: 'd', position: at(1, 1) },
    ],
    { width: 80, height: 20 },
  );
  const order = ['a', 'b', 'c', 'd'];

  test('Tab cycles in config order and wraps', () => {
    expect(cycleFocus(order, 'a', 1)).toBe('b');
    expect(cycleFocus(order, 'd', 1)).toBe('a');
    expect(cycleFocus(order, 'a', -1)).toBe('d');
    expect(cycleFocus(order, undefined, 1)).toBe('a');
    expect(cycleFocus([], undefined, 1)).toBeUndefined();
  });

  test('directional moves pick the neighbour in that direction', () => {
    expect(moveFocus(layout, 'a', 'right')).toBe('b');
    expect(moveFocus(layout, 'a', 'down')).toBe('c');
    expect(moveFocus(layout, 'd', 'left')).toBe('c');
    expect(moveFocus(layout, 'd', 'up')).toBe('b');
  });

  test('no widget in that direction keeps focus', () => {
    expect(moveFocus(layout, 'a', 'left')).toBe('a');
    expect(moveFocus(layout, 'a', 'up')).toBe('a');
  });

  test('a straight neighbour wins over a diagonal one', () => {
    // a spans the left column; b top right, c bottom right
    const tall = computeLayout(
      { columns: 2, rows: 2, gap: 0 },
      [
        { id: 'b', position: at(1, 0) },
        { id: 'c', position: at(1, 1) },
        { id: 'a', position: at(0, 0, 1, 2) },
      ],
      { width: 80, height: 20 },
    );
    expect(moveFocus(tall, 'c', 'left')).toBe('a');
    expect(moveFocus(tall, 'c', 'up')).toBe('b');
  });
});

describe('review fixes: gaps', () => {
  test('gaps shrink so the grid never extends past the terminal', () => {
    const grid = { columns: 40, rows: 1, gap: 4 };
    const widgets = Array.from({ length: 40 }, (_, col) => ({
      id: `w${col}`,
      position: at(col, 0),
    }));
    const layout = computeLayout(grid, widgets, { width: 80, height: 10 });
    for (const rect of layout.values()) {
      expect(rect.x + rect.w).toBeLessThanOrEqual(80);
      expect(rect.w).toBeGreaterThanOrEqual(1);
    }
  });

  test('effectiveGap keeps the configured gap when it fits', () => {
    expect(effectiveGap(2, 4, 120)).toBe(2);
    expect(effectiveGap(4, 40, 80)).toBe(1);
    expect(effectiveGap(4, 40, 30)).toBe(0);
    expect(effectiveGap(3, 1, 10)).toBe(0);
  });
});
