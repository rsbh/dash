import { Box, Text } from 'ink';
import { useEffect, type ReactNode } from 'react';
import { useTheme, type UiTheme } from '../theme/context.js';
import type { BorderStyle } from '../theme/tokens.js';
import type { Size } from '../widgets/types.js';
import type { Rect } from './layout.js';

/** Border (2) and title line (1) take this much from the widget's area. */
export const FRAME_COLUMNS = 2;
export const FRAME_ROWS = 3;

export function innerSize(rect: Rect): Size {
  return { w: Math.max(0, rect.w - FRAME_COLUMNS), h: Math.max(0, rect.h - FRAME_ROWS) };
}

type WidgetFrameProps = {
  title: string;
  focused: boolean;
  rect: Rect;
  minSize?: Size;
  /** Told when the cell is too small to show the widget (it is not mounted then). */
  onTooSmall?: () => void;
  children: (size: Size) => ReactNode;
};

/** Reports, once shown, that the widget did not fit. */
function TooSmall({ onShown }: { onShown?: () => void }) {
  useEffect(() => onShown?.(), [onShown]);
  return null;
}

type InkBorderStyle = Exclude<BorderStyle, 'none'>;

/**
 * How focus shows. With colors, the focused frame keeps the theme's border
 * style and uses `borderFocused`. Without colors (NO_COLOR), it switches to a
 * heavier line (bold, or double when the theme is already bold) and an
 * inverse title. With `borderStyle: none` the title carries the focus.
 */
function frameStyle(ui: UiTheme, focused: boolean): InkBorderStyle | undefined {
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
}: WidgetFrameProps) {
  const ui = useTheme();
  const size = innerSize(rect);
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
  const marker = ui.borderStyle === 'none' ? (focused ? '▸ ' : '  ') : '';
  return (
    <Box
      {...place}
      flexDirection="column"
      borderStyle={style}
      borderColor={focused ? ui.color.borderFocused : ui.color.border}
      padding={style ? 0 : 1}
      overflow="hidden"
    >
      <Text
        bold={focused}
        inverse={focused && ui.monochrome}
        color={focused ? ui.color.borderFocused : ui.color.title}
        wrap="truncate"
      >
        {marker}
        {title}
      </Text>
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
    </Box>
  );
}
