/**
 * What is under a cell of the screen: a footer hint, a widget's title bar, a
 * widget's content (with the position inside it), its border, or nothing.
 */
import type { PlacedHint } from '../components/footer.js';
import type { Rect } from '../grid/layout.js';
import type { KeyHint } from '../widgets/types.js';

/** One widget as the grid draws it, in screen cells. */
export type WidgetArea = {
  id: string;
  /** The whole area, border included. Neighbours with a shared border overlap by one cell. */
  rect: Rect;
  /** The row with the title: the top border, or the title line without a border. */
  titleRow: number;
  /** Inside the border: where the widget draws. Absent when it is too small to draw. */
  content?: Rect;
};

export type Hit =
  | { kind: 'hint'; hint: KeyHint }
  | { kind: 'title'; id: string }
  | { kind: 'content'; id: string; x: number; y: number }
  | { kind: 'border'; id: string }
  | { kind: 'none' };

export type Screen = {
  areas: readonly WidgetArea[];
  footerRow: number;
  hints: readonly PlacedHint[];
};

const inside = (r: Rect, x: number, y: number) =>
  x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/** The widget a cell belongs to: on a shared edge, the one whose top or left edge it is. */
export function areaAt(areas: readonly WidgetArea[], x: number, y: number): WidgetArea | undefined {
  let best: WidgetArea | undefined;
  let bestScore = -1;
  for (const area of areas) {
    if (!inside(area.rect, x, y)) continue;
    const score = (y === area.rect.y ? 2 : 0) + (x === area.rect.x ? 1 : 0);
    if (score > bestScore) {
      best = area;
      bestScore = score;
    }
  }
  return best;
}

/** The areas moved down `dy` rows: from grid cells to screen cells. */
export function shiftAreas(areas: readonly WidgetArea[], dy: number): WidgetArea[] {
  const down = (r: Rect): Rect => ({ ...r, y: r.y + dy });
  return areas.map((a) => ({
    ...a,
    rect: down(a.rect),
    titleRow: a.titleRow + dy,
    content: a.content && down(a.content),
  }));
}

export function hitTest(screen: Screen, x: number, y: number): Hit {
  if (y === screen.footerRow) {
    const placed = screen.hints.find((p) => x >= p.x && x < p.x + p.width);
    return placed ? { kind: 'hint', hint: placed.hint } : { kind: 'none' };
  }
  const area = areaAt(screen.areas, x, y);
  if (!area) return { kind: 'none' };
  if (y === area.titleRow) return { kind: 'title', id: area.id };
  const c = area.content;
  if (c && inside(c, x, y)) return { kind: 'content', id: area.id, x: x - c.x, y: y - c.y };
  return { kind: 'border', id: area.id };
}

/** The keys a click on a hint sends, or undefined for one that names several keys (`h/l`). */
export function hintKeys(key: string): string | undefined {
  switch (key) {
    case 'enter':
      return '\r';
    case 'esc':
      return '\u001B';
    case 'tab':
      return '\t';
    case 'space':
      return ' ';
    default:
      return Array.from(key).length === 1 ? key : undefined;
  }
}
