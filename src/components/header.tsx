import { Box, Text } from 'ink';
import { useTheme } from '../theme/context.js';

/** The top line: dash and its version, and the terminal dash controls on the right. */
export function Header({
  version,
  width,
  terminal,
}: {
  version: string;
  width: number;
  /** The active terminal adapter: rex, herdr or none. */
  terminal?: string;
}) {
  const ui = useTheme();
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  return (
    <Box
      width={width}
      justifyContent="space-between"
      borderStyle="single"
      borderColor={ui.color.border}
      borderTop={false}
      borderLeft={false}
      borderRight={false}
    >
      <Text>
        <Text bold color={ui.color.accent}>
          dash
        </Text>
        <Text {...muted}> v{version}</Text>
      </Text>
      {terminal === undefined ? null : (
        <Text {...muted}>
          terminal:{' '}
          <Text
            color={terminal === 'none' ? ui.color.muted : ui.color.info}
            bold={terminal !== 'none'}
          >
            {terminal}
          </Text>
        </Text>
      )}
    </Box>
  );
}
