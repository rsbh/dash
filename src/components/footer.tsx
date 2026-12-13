import { Box, Text } from 'ink';

import type { KeyHint } from '../widgets/types.js';

export type { KeyHint };

export function Footer({ hints, width }: { hints: readonly KeyHint[]; width: number }) {
  return (
    <Box
      width={width}
      gap={2}
      borderStyle="single"
      borderBottom={false}
      borderLeft={false}
      borderRight={false}
    >
      {hints.map((hint) => (
        <Text key={hint.key}>
          <Text bold>{hint.key}</Text>
          <Text dimColor> {hint.label}</Text>
        </Text>
      ))}
    </Box>
  );
}
