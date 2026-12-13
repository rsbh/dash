import { Box, Text } from 'ink';
import { useTheme } from '../../theme/context.js';
import type { WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { MyWidgetItem } from './data.js';
import type { MyWidgetOptions } from './options.js';

/**
 * Draws the items. dash loads the data and passes its state in `data`:
 * ResourceView shows loading, empty and error, and calls back with the items.
 * Colors come from the theme only (useTheme), never literals.
 */
export function MyWidget({ data, size }: WidgetProps<MyWidgetOptions, MyWidgetItem[]>) {
  const ui = useTheme();
  return (
    <ResourceView resource={data} empty="No items.">
      {(items) => (
        <Box flexDirection="column">
          {items.slice(0, size.h).map((item, i) => (
            <Text key={i} color={ui.color.text} wrap="truncate">
              {item.title}
            </Text>
          ))}
        </Box>
      )}
    </ResourceView>
  );
}
