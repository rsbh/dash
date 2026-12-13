import { Box, Text } from 'ink';
import { z } from 'zod';
import { defineWidget } from '../types.js';

const optionsSchema = z.strictObject({
  text: z.string(),
  align: z.enum(['left', 'center']).default('left'),
});

export default defineWidget({
  type: 'text',
  defaultTitle: 'Note',
  optionsSchema,
  Component: ({ options }) => (
    <Box
      flexDirection="column"
      flexGrow={1}
      alignItems={options.align === 'center' ? 'center' : 'flex-start'}
      justifyContent={options.align === 'center' ? 'center' : 'flex-start'}
    >
      <Text>{options.text}</Text>
    </Box>
  ),
});
