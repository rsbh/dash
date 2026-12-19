/**
 * The grid's borders, drawn once for every widget: where two widgets meet they
 * share one line, joined with the right character (`├`, `┬`, `┼`…), and each
 * widget's title sits in its top edge. Pure: the grid renders the result.
 */
import type { BorderStyle } from '../theme/tokens.js';
import type { Rect } from './layout.js';

export type LineStyle = Exclude<BorderStyle, 'none'>;

/** One widget's box: where it is, its title and how to draw it. */
export type BorderBox = {
  rect: Rect;
  title: string;
  style: LineStyle;
  color?: string;
  titleColor?: string;
  /** Drawn over its neighbours where they share an edge; the title is bold. */
  focused: boolean;
  /** Without colors: the focused title is shown inverse. */
  inverse?: boolean;
};

export type BorderCell = {
  char: string;
  color?: string;
  bold?: boolean;
  inverse?: boolean;
};

const UP = 1;
const DOWN = 2;
const LEFT = 4;
const RIGHT = 8;

/** The character for each set of directions a line goes from a cell. */
function chars(
  h: string,
  v: string,
  [tl, tr, bl, br]: string,
  [t, b, l, r, x]: string,
): Record<number, string> {
  return {
    [LEFT | RIGHT]: h,
    [LEFT]: h,
    [RIGHT]: h,
    [UP | DOWN]: v,
    [UP]: v,
    [DOWN]: v,
    [RIGHT | DOWN]: tl!,
    [LEFT | DOWN]: tr!,
    [RIGHT | UP]: bl!,
    [LEFT | UP]: br!,
    [LEFT | RIGHT | DOWN]: t!,
    [LEFT | RIGHT | UP]: b!,
    [UP | DOWN | RIGHT]: l!,
    [UP | DOWN | LEFT]: r!,
    [UP | DOWN | LEFT | RIGHT]: x!,
  };
}

const CHARS: Record<LineStyle, Record<number, string>> = {
  single: chars('─', '│', '┌┐└┘', '┬┴├┤┼'),
  round: chars('─', '│', '╭╮╰╯', '┬┴├┤┼'),
  bold: chars('━', '┃', '┏┓┗┛', '┳┻┣┫╋'),
  double: chars('═', '║', '╔╗╚╝', '╦╩╠╣╬'),
};

/**
 * The borders of `boxes` on a `width` × `height` canvas: one cell per
 * character, `undefined` where there is no border.
 */
export function drawBorders(
  width: number,
  height: number,
  boxes: readonly BorderBox[],
): (BorderCell | undefined)[][] {
  const lines = Array.from({ length: height }, () => Array.from({ length: width }, () => 0));
  // Which box draws each cell: the focused one wins a shared edge.
  const owner = Array.from({ length: height }, () =>
    Array.from({ length: width }, (): BorderBox | undefined => undefined),
  );
  const mark = (x: number, y: number, bits: number, box: BorderBox) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    lines[y]![x]! |= bits;
    const was = owner[y]![x];
    if (!was || (box.focused && !was.focused)) owner[y]![x] = box;
  };

  for (const box of boxes) {
    const { x, y, w, h } = box.rect;
    if (w < 2 || h < 2) continue;
    const right = x + w - 1;
    const bottom = y + h - 1;
    for (let cx = x; cx <= right; cx++) {
      const across = (cx > x ? LEFT : 0) | (cx < right ? RIGHT : 0);
      mark(cx, y, across | (cx === x || cx === right ? DOWN : 0), box);
      mark(cx, bottom, across | (cx === x || cx === right ? UP : 0), box);
    }
    for (let cy = y + 1; cy < bottom; cy++) {
      mark(x, cy, UP | DOWN, box);
      mark(right, cy, UP | DOWN, box);
    }
  }

  const canvas = lines.map((row, cy) =>
    row.map((bits, cx): BorderCell | undefined => {
      const box = owner[cy]![cx];
      if (!bits || !box) return undefined;
      return { char: CHARS[box.style][bits] ?? ' ', color: box.color };
    }),
  );

  // Titles last, the focused one over the rest: `├─ Title ───`.
  const titled = boxes.toSorted((a, b) => Number(a.focused) - Number(b.focused));
  for (const box of titled) {
    const { x, y, w, h } = box.rect;
    if (w < 2 || h < 2 || y < 0 || y >= height) continue;
    // A line character, a space each side, and one line character after it.
    const room = w - 2 - 4;
    if (room < 1) continue;
    const label = ` ${Array.from(box.title).slice(0, room).join('')} `;
    Array.from(label).forEach((char, i) => {
      const cx = x + 2 + i;
      if (cx >= width) return;
      canvas[y]![cx] = {
        char,
        color: box.titleColor,
        bold: box.focused,
        inverse: box.focused && box.inverse && char !== ' ',
      };
    });
  }
  return canvas;
}
