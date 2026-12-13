import { Box, Text } from 'ink';
import { useTheme } from '../theme/context.js';

export function Header({ version, width }: { version: string; width: number }) {
  const ui = useTheme();
  return (
    <Box
      width={width}
      borderStyle="single"
      borderColor={ui.color.border}
      borderTop={false}
      borderLeft={false}
      borderRight={false}
    >
      <Text bold color={ui.color.accent}>
        dash
      </Text>
      <Text color={ui.color.muted} dimColor={ui.monochrome}>
        {' '}
        v{version}
      </Text>
    </Box>
  );
}
