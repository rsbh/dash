import { Box, Text } from 'ink';
import { z } from 'zod';
import { useTheme } from '../../theme/context.js';
import { defineWidget, type WidgetProps } from '../types.js';

const optionsSchema = z.strictObject({
  text: z.string(),
  align: z.enum(['left', 'center']).default('left'),
});

type TextOptions = z.infer<typeof optionsSchema>;

function TextWidget({ options }: WidgetProps<TextOptions>) {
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

export default defineWidget({
  type: 'text',
  defaultTitle: 'Note',
  optionsSchema,
  Component: TextWidget,
});
