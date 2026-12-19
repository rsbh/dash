import { Text } from 'ink';
import { useTheme } from '../theme/context.js';

/**
 * Puts text on one line: each run of whitespace that contains a line break
 * becomes one space; other runs stay as they are. `\s+` takes each run whole,
 * so this is one linear pass, however long the runs are.
 */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, (run) => (run.includes('\n') ? ' ' : run));
}

export type Status = { tone: 'info' | 'success' | 'error'; text: string };

/** What the last action did, in the header between dash's name and the terminal. */
export function StatusLine({ status, width }: { status?: Status; width: number }) {
  const ui = useTheme();
  if (!status) return null;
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
