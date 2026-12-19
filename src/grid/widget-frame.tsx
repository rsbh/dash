import { Box, Text } from 'ink';
import { useEffect, type ReactNode } from 'react';
import { useTheme, type UiTheme } from '../theme/context.js';
import type { BorderStyle } from '../theme/tokens.js';
import type { Size } from '../widgets/types.js';
import type { Rect } from './layout.js';

/**
 * What the frame takes from the widget's area: the border, with the title
 * drawn into its top line. Without a border (`borderStyle: none`) a padding of
 * one and a title line take the same columns and one more row.
 */
export const FRAME_COLUMNS = 2;
export const FRAME_ROWS = 2;
const UNBORDERED_ROWS = 3;

export function innerSize(rect: Rect, borderStyle?: BorderStyle): Size {
  const rows = borderStyle === 'none' ? UNBORDERED_ROWS : FRAME_ROWS;
  return { w: Math.max(0, rect.w - FRAME_COLUMNS), h: Math.max(0, rect.h - rows) };
}

/**
 * Where WidgetFrame puts the title and the widget inside `rect`: the title on
 * the top border (or on the first line inside the padding without one), the
 * widget one cell in. Too small for a border, there is no content area.
 */
export function frameAreas(
  rect: Rect,
  borderStyle?: BorderStyle,
): { titleRow: number; content?: Rect } {
  if (rect.w < 4 || rect.h < 3) return { titleRow: rect.y };
  const size = innerSize(rect, borderStyle);
  const unbordered = borderStyle === 'none';
  return {
    titleRow: unbordered ? rect.y + 1 : rect.y,
    content: { x: rect.x + 1, y: rect.y + (unbordered ? 2 : 1), w: size.w, h: size.h },
  };
}

type WidgetFrameProps = {
  title: string;
  focused: boolean;
  rect: Rect;
  minSize?: Size;
  /** Told when the cell is too small to show the widget (it is not mounted then). */
  onTooSmall?: () => void;
  /**
   * Draw only what is inside the border: the grid draws every widget's border
   * and title at once (see borders.ts), so neighbours share their edges.
   */
  bare?: boolean;
  children: (size: Size) => ReactNode;
};

/** Reports, once shown, that the widget did not fit. */
function TooSmall({ onShown }: { onShown?: () => void }) {
  useEffect(() => onShown?.(), [onShown]);
  return null;
}

type InkBorderStyle = Exclude<BorderStyle, 'none'>;

/** The top line's characters for each style, as Ink draws the rest of the box. */
const TOP_EDGE: Record<InkBorderStyle, { left: string; line: string; right: string }> = {
  round: { left: '╭', line: '─', right: '╮' },
  single: { left: '┌', line: '─', right: '┐' },
  double: { left: '╔', line: '═', right: '╗' },
  bold: { left: '┏', line: '━', right: '┓' },
};

/** The top border with the title in it, `width` wide: `╭ Title ─────╮`. */
export function topEdge(style: InkBorderStyle, title: string, width: number) {
  const edge = TOP_EDGE[style];
  const inner = Math.max(0, width - 2);
  // A line character, a space each side of the title, and one line character after it.
  const room = inner - 4;
  const shown = room >= 1 ? Array.from(title).slice(0, room).join('') : '';
  const label = shown ? ` ${shown} ` : '';
  return {
    left: edge.left + (shown ? edge.line : ''),
    label,
    right: edge.line.repeat(Math.max(0, inner - label.length - (shown ? 1 : 0))) + edge.right,
  };
}

/**
 * How focus shows. With colors, the focused frame keeps the theme's border
 * style and uses `borderFocused`. Without colors (NO_COLOR), it switches to a
 * heavier line (bold, or double when the theme is already bold) and an
 * inverse title. With `borderStyle: none` the title carries the focus.
 */
export function frameStyle(ui: UiTheme, focused: boolean): InkBorderStyle | undefined {
  if (ui.borderStyle === 'none') return undefined;
  if (focused && ui.monochrome) return ui.borderStyle === 'bold' ? 'double' : 'bold';
  return ui.borderStyle;
}

/** A titled box at an exact position, drawn in the theme's border style. */
export function WidgetFrame({
  title,
  focused,
  rect,
  minSize,
  onTooSmall,
  children,
  bare = false,
}: WidgetFrameProps) {
  const ui = useTheme();
  const size = innerSize(rect, ui.borderStyle);
  const place = {
    position: 'absolute',
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
  } as const;
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };

  // Not even room for the border: show the title in whatever space there is.
  if (rect.w < 4 || rect.h < 3) {
    return (
      <Box {...place} overflow="hidden">
        <TooSmall onShown={onTooSmall} />
        <Text {...muted} inverse={focused} wrap="truncate">
          {title}
        </Text>
      </Box>
    );
  }

  const style = frameStyle(ui, focused);
  const tooSmall = size.h < (minSize?.h ?? 1) || size.w < (minSize?.w ?? 1);
  const body = (
    <Box width={size.w} height={size.h} flexDirection="column" overflow="hidden">
      {tooSmall ? (
        <>
          <TooSmall onShown={onTooSmall} />
          <Text {...muted} wrap="truncate">
            too small
          </Text>
        </>
      ) : (
        children(size)
      )}
    </Box>
  );
  const titleColor = focused ? ui.color.borderFocused : ui.color.title;
  const borderColor = focused ? ui.color.borderFocused : ui.color.border;

  if (style && bare) {
    return (
      <Box
        position="absolute"
        left={rect.x + 1}
        top={rect.y + 1}
        width={size.w}
        height={size.h}
        overflow="hidden"
      >
        {body}
      </Box>
    );
  }

  if (!style) {
    return (
      <Box {...place} flexDirection="column" padding={1} overflow="hidden">
        <Text bold={focused} color={titleColor} wrap="truncate">
          {focused ? '▸ ' : '  '}
          {title}
        </Text>
        {body}
      </Box>
    );
  }

  const top = topEdge(style, title, rect.w);
  return (
    <Box {...place} flexDirection="column" overflow="hidden">
      <Text wrap="truncate">
        <Text color={borderColor}>{top.left}</Text>
        <Text bold={focused} inverse={focused && ui.monochrome} color={titleColor}>
          {top.label}
        </Text>
        <Text color={borderColor}>{top.right}</Text>
      </Text>
      <Box
        flexDirection="column"
        height={rect.h - 1}
        borderStyle={style}
        borderColor={borderColor}
        borderTop={false}
        overflow="hidden"
      >
        {body}
      </Box>
    </Box>
  );
}
