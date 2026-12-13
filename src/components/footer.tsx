import { Box, Text } from 'ink';

import { useTheme } from '../theme/context.js';
import type { KeyHint } from '../widgets/types.js';

export type { KeyHint };

export function Footer({ hints, width }: { hints: readonly KeyHint[]; width: number }) {
  const ui = useTheme();
  return (
    // One line under the border: hints that do not fit are cut off rather than wrapped,
    // which would push the grid out of place.
    <Box
      width={width}
      height={2}
      overflow="hidden"
      gap={2}
      borderStyle="single"
      borderColor={ui.color.border}
      borderBottom={false}
      borderLeft={false}
      borderRight={false}
    >
      {hints.map((hint) =>
        hint.disabled === undefined ? (
          <Box key={hint.key} flexShrink={0}>
            <Text>
              <Text bold color={ui.color.accent}>
                {hint.key}
              </Text>
              <Text color={ui.color.muted} dimColor={ui.monochrome}>
                {' '}
                {hint.label}
              </Text>
            </Text>
          </Box>
        ) : (
          // A key that does nothing here: dimmed and struck through, with the reason.
          <Box key={hint.key} flexShrink={0}>
            <Text color={ui.color.muted} dimColor>
              <Text strikethrough>
                {hint.key} {hint.label}
              </Text>{' '}
              ({hint.disabled})
            </Text>
          </Box>
        ),
      )}
    </Box>
  );
}
