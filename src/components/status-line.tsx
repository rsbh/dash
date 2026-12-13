import { Text } from 'ink';
import { useTheme } from '../theme/context.js';

/**
 * Joins lines with one space, trimming the space around each line break. Each
 * piece is trimmed once, so long runs of spaces cost linear time, not more.
 */
export function oneLine(text: string): string {
  const lines = text.split(/\r?\n/);
  if (lines.length === 1) return text;
  return lines
    .map((line, i) => {
      const start = i === 0 ? line : line.trimStart();
      return i === lines.length - 1 ? start : start.trimEnd();
    })
    .join(' ');
}

export type Status = { tone: 'info' | 'success' | 'error'; text: string };

/** One line above the footer for what the last action did. Empty lines keep the layout still. */
export function StatusLine({ status, width }: { status?: Status; width: number }) {
  const ui = useTheme();
  if (!status) return <Text> </Text>;
  const color =
    status.tone === 'error'
      ? ui.color.error
      : status.tone === 'success'
        ? ui.color.success
        : ui.color.info;
  return (
    <Text color={color} bold={ui.monochrome && status.tone === 'error'} wrap="truncate">
      {/* One row: a CLI error with newlines would otherwise take several. */}
      {oneLine(status.text).slice(0, Math.max(0, width))}
    </Text>
  );
}
