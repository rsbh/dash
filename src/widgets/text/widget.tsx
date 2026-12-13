import { Box, Text } from 'ink';
import { useTheme } from '../../theme/context.js';
import type { WidgetProps } from '../types.js';
import type { TextOptions } from './options.js';

export function TextWidget({ options }: WidgetProps<TextOptions>) {
  const ui = useTheme();
  const center = options.align === 'center';
  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      alignItems={center ? 'center' : 'flex-start'}
      justifyContent={center ? 'center' : 'flex-start'}
    >
      <Text color={ui.color.text}>{options.text}</Text>
    </Box>
  );
}
