import { Box, Text } from 'ink';

export type KeyHint = { key: string; label: string };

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
