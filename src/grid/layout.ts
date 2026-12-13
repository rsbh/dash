import { trackCount, type GridConfig, type Position } from '../config/schema.js';

export type Rect = { x: number; y: number; w: number; h: number };

/**
 * Splits `total` cells into tracks by weight, using largest-remainder
 * rounding so the tracks always add up to exactly `total`.
 */
export function splitTracks(weights: readonly number[], total: number): number[] {
  const available = Math.max(0, total);
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((w) => (w / sum) * available);
  const sizes = exact.map(Math.floor);
  let left = available - sizes.reduce((a, b) => a + b, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    sizes[index]! += 1;
    left -= 1;
  }
  return sizes;
}

function weightsOf(spec: GridConfig['columns']): number[] {
  return typeof spec === 'number' ? Array.from({ length: spec }, () => 1) : [...spec];
}

/** Track sizes with the gaps between tracks taken out of the total. */
function tracksFor(spec: GridConfig['columns'], total: number, gap: number): number[] {
  const count = trackCount(spec);
  return splitTracks(weightsOf(spec), total - gap * (count - 1));
}

function offsets(sizes: readonly number[], gap: number): number[] {
  const result: number[] = [];
  let at = 0;
  for (const size of sizes) {
    result.push(at);
    at += size + gap;
  }
  return result;
}

/** Where each widget goes in a body of `width` × `height` cells. */
export function computeLayout(
  grid: GridConfig,
  widgets: readonly { id: string; position: Position }[],
  size: { width: number; height: number },
): Map<string, Rect> {
  const gap = grid.gap ?? 0;
  const cols = tracksFor(grid.columns, size.width, gap);
  const rows = tracksFor(grid.rows, size.height, gap);
  const colAt = offsets(cols, gap);
  const rowAt = offsets(rows, gap);
  const span = (sizes: number[], start: number, count: number) =>
    sizes.slice(start, start + count).reduce((a, b) => a + b, 0) + gap * (count - 1);

  const layout = new Map<string, Rect>();
  for (const { id, position } of widgets) {
    const { col, row, colSpan = 1, rowSpan = 1 } = position;
    if (col + colSpan > cols.length || row + rowSpan > rows.length) continue;
    layout.set(id, {
      x: colAt[col]!,
      y: rowAt[row]!,
      w: span(cols, col, colSpan),
      h: span(rows, row, rowSpan),
    });
  }
  return layout;
}
