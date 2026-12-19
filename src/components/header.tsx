import { Box, Text } from 'ink';
import { useTheme } from '../theme/context.js';
import { StatusLine, type Status } from './status-line.js';

/**
 * The top line: dash and its version, what the last action did, and the
 * terminal dash controls on the right. One row, with no rule under it: the
 * widgets' borders start right below.
 */
export function Header({
  version,
  width,
  terminal,
  status,
}: {
  version: string;
  width: number;
  /** The active terminal adapter: rex, herdr or none. */
  terminal?: string;
  status?: Status;
}) {
  const ui = useTheme();
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  return (
    <Box width={width} height={1} overflow="hidden">
      <Text wrap="truncate">
        <Text bold color={ui.color.accent}>
          dash
        </Text>
        <Text {...muted}> v{version}</Text>
      </Text>
      <Box flexGrow={1} flexShrink={1} marginX={2} overflow="hidden">
        <StatusLine status={status} width={width} />
      </Box>
      {terminal === undefined ? null : (
        <Text {...muted} wrap="truncate">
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
