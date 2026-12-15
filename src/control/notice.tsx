import { Text } from 'ink';
import { useTheme } from '../theme/context.js';

export const NOTICE_LEVELS = ['info', 'success', 'warning', 'error'] as const;
export type NoticeLevel = (typeof NOTICE_LEVELS)[number];
export type Notice = { text: string; level: NoticeLevel };

export const NOTICE_LIMIT = 500;
/** The longest a note stays: a day. */
export const MAX_NOTICE_TTL_MS = 24 * 3_600_000;
export const NOTICE_TTL_MS = 10_000;

// Escape sequences whole (CSI, OSC, and two-byte ones), then any control character left.
const SEQUENCES =
  // oxlint-disable-next-line no-control-regex -- removing control characters is the point
  /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)?|\u001B[@-_]/g;
// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROLS = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * A note's text as plain text on one line: escape sequences and other control
 * characters (C0, DEL, C1) removed, line breaks and tabs as spaces, at most
 * NOTICE_LIMIT characters.
 */
export function plainNotice(text: string): string {
  const plain = text
    .replace(SEQUENCES, '')
    .replace(/[\t\n\r]+/g, ' ')
    .replace(CONTROLS, '')
    .trim();
  const chars = [...plain];
  return chars.length > NOTICE_LIMIT ? `${chars.slice(0, NOTICE_LIMIT - 1).join('')}…` : plain;
}

/** One line above the status line, in the level's color. */
export function NoticeBanner({ notice, width }: { notice: Notice; width: number }) {
  const ui = useTheme();
  const color = {
    info: ui.color.info,
    success: ui.color.success,
    warning: ui.color.warning,
    error: ui.color.error,
  }[notice.level];
  const mark = { info: 'ℹ', success: '✓', warning: '!', error: '✗' }[notice.level];
  return (
    <Text color={color} bold={ui.monochrome} inverse={ui.monochrome} wrap="truncate">
      {` ${mark} ${notice.text}`.slice(0, Math.max(0, width))}
    </Text>
  );
}
