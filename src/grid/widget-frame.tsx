import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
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
  children: (size: Size) => ReactNode;
};

/** A bordered, titled box at an exact position. The focused frame is drawn bold and in color. */
export function WidgetFrame({ title, focused, rect, minSize, children }: WidgetFrameProps) {
  const size = innerSize(rect);
  const place = {
    position: 'absolute',
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
  } as const;

  // Not even room for the border: show the title in whatever space there is.
  if (rect.w < 4 || rect.h < 3) {
    return (
      <Box {...place} overflow="hidden">
        <Text dimColor wrap="truncate">
          {title}
        </Text>
      </Box>
    );
  }

  const tooSmall = size.h < (minSize?.h ?? 1) || size.w < (minSize?.w ?? 1);
  return (
    <Box
      {...place}
      flexDirection="column"
      borderStyle={focused ? 'bold' : 'round'}
      borderColor={focused ? 'cyan' : 'gray'}
      overflow="hidden"
    >
      <Text bold={focused} color={focused ? 'cyan' : undefined} wrap="truncate">
        {title}
      </Text>
      <Box width={size.w} height={size.h} flexDirection="column" overflow="hidden">
        {tooSmall ? (
          <Text dimColor wrap="truncate">
            too small
          </Text>
        ) : (
          children(size)
        )}
      </Box>
    </Box>
  );
}
