import { Box, Text } from 'ink';

import { useTheme } from '../theme/context.js';
import type { KeyHint } from '../widgets/types.js';

export type { KeyHint };

export function Footer({ hints, width }: { hints: readonly KeyHint[]; width: number }) {
  const ui = useTheme();
  return (
    <Box
      width={width}
      gap={2}
      borderStyle="single"
      borderColor={ui.color.border}
      borderBottom={false}
      borderLeft={false}
      borderRight={false}
    >
      {hints.map((hint) => (
        <Text key={hint.key}>
          <Text bold color={ui.color.accent}>
            {hint.key}
          </Text>
          <Text color={ui.color.muted} dimColor={ui.monochrome}>
            {' '}
            {hint.label}
          </Text>
        </Text>
      ))}
    </Box>
  );
}
