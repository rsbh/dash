import { Box, Text } from 'ink';

export function Header({ version, width }: { version: string; width: number }) {
  return (
    <Box
      width={width}
      borderStyle="single"
      borderTop={false}
      borderLeft={false}
      borderRight={false}
    >
      <Text bold>dash</Text>
      <Text dimColor> v{version}</Text>
    </Box>
  );
}
