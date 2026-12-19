/* eslint-disable react/jsx-key -- a missing key, on purpose */
import { Box, Text } from 'ink';
import type { WidgetProps } from '../../../../src/widgets/types.js';

/** Breaks the contract on purpose: a literal color, a crash and a React warning. */
export function Weather({ data }: WidgetProps<{ city: string }, string>) {
  if (data.status === 'error') throw new Error('cannot draw errors');
  if (data.status === 'empty') {
    return (
      <Box>
        {['a', 'b'].map((d) => (
          <Text>{d}</Text>
        ))}
      </Box>
    );
  }
  return <Text color="red">sunny</Text>;
}
