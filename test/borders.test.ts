import { describe, expect, test } from 'bun:test';
import { drawBorders, type BorderBox } from '../src/grid/borders.js';
import { computeLayout } from '../src/grid/layout.js';
import type { Rect } from '../src/grid/layout.js';

const box = (rect: Rect, title: string, more: Partial<BorderBox> = {}): BorderBox => ({
  rect,
  title,
  style: 'single',
  focused: false,
  ...more,
});

const text = (width: number, height: number, boxes: BorderBox[]) =>
  drawBorders(width, height, boxes).map((row) => row.map((cell) => cell?.char ?? ' ').join(''));

describe('shared borders', () => {
  test('a 2×2 grid shares its inner lines and joins them', () => {
    const grid = { columns: 2, rows: 2, gap: 0 };
    const widgets = ['a', 'b', 'c', 'd'].map((id, i) => ({
      id,
      position: { col: i % 2, row: Math.floor(i / 2), colSpan: 1, rowSpan: 1 },
    }));
    const layout = computeLayout(grid, widgets, { width: 21, height: 7 }, { shareBorders: true });
    // Neighbours overlap by one cell, and the grid still ends at the edge.
    expect(layout.get('a')).toEqual({ x: 0, y: 0, w: 11, h: 4 });
    expect(layout.get('d')).toEqual({ x: 10, y: 3, w: 11, h: 4 });
    const boxes = widgets.map((w) => box(layout.get(w.id)!, w.id.toUpperCase()));
    expect(text(21, 7, boxes)).toEqual([
      '┌─ A ─────┬─ B ─────┐',
      '│         │         │',
      '│         │         │',
      '├─ C ─────┼─ D ─────┤',
      '│         │         │',
      '│         │         │',
      '└─────────┴─────────┘',
    ]);
  });

  test('without shareBorders, or with a gap, boxes stay apart', () => {
    const widgets = [
      { id: 'a', position: { col: 0, row: 0, colSpan: 1, rowSpan: 1 } },
      { id: 'b', position: { col: 1, row: 0, colSpan: 1, rowSpan: 1 } },
    ];
    const size = { width: 20, height: 3 };
    expect(computeLayout({ columns: 2, rows: 1, gap: 0 }, widgets, size).get('b')?.x).toBe(10);
    expect(
      computeLayout({ columns: 2, rows: 1, gap: 1 }, widgets, size, { shareBorders: true }).get('b')
        ?.x,
    ).toBe(11);
  });

  test('the focused box draws the shared edge, in its own style and color', () => {
    const canvas = drawBorders(11, 3, [
      box({ x: 0, y: 0, w: 6, h: 3 }, 'A', { style: 'bold', focused: true, color: 'blue' }),
      box({ x: 5, y: 0, w: 6, h: 3 }, 'B', { color: 'gray' }),
    ]);
    expect(canvas[1]![5]).toEqual({ char: '┃', color: 'blue' });
    expect(canvas[0]![5]!.char).toBe('┳');
    expect(canvas[1]![10]).toEqual({ char: '│', color: 'gray' });
  });

  test('a long title is cut short, and a narrow box has none', () => {
    expect(text(10, 2, [box({ x: 0, y: 0, w: 10, h: 2 }, 'Pull requests')])[0]).toBe('┌─ Pull ─┐');
    expect(text(5, 2, [box({ x: 0, y: 0, w: 5, h: 2 }, 'Notes')])[0]).toBe('┌───┐');
  });

  test('round boxes keep round outer corners and join with straight lines', () => {
    const lines = text(9, 3, [
      box({ x: 0, y: 0, w: 5, h: 3 }, '', { style: 'round' }),
      box({ x: 4, y: 0, w: 5, h: 3 }, '', { style: 'round' }),
    ]);
    expect(lines).toEqual(['╭───┬───╮', '│   │   │', '╰───┴───╯']);
  });

  test('boxes too small for a border, or off the canvas, draw nothing there', () => {
    expect(text(3, 1, [box({ x: 0, y: 0, w: 3, h: 1 }, 'x')])).toEqual(['   ']);
    expect(text(4, 2, [box({ x: 2, y: 0, w: 6, h: 2 }, '')])).toEqual(['  ┌─', '  └─']);
  });
});
