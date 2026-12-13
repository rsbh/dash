import { Chalk } from 'chalk';
import { toInkColor } from './colors.js';
import type { Theme } from './tokens.js';

/** The tokens `dash themes` shows a sample of, with short labels. */
export const SAMPLE_TOKENS = [
  ['accent', (t: Theme) => t.accent],
  ['focus', (t: Theme) => t.borderFocused],
  ['muted', (t: Theme) => t.muted],
  ['success', (t: Theme) => t.success],
  ['warning', (t: Theme) => t.warning],
  ['error', (t: Theme) => t.error],
  ['info', (t: Theme) => t.info],
] as const;

/** Paints `text` in a theme color, the way Ink would. */
export function paint(text: string, color: Theme['accent'], chalk: InstanceType<typeof Chalk>) {
  const ink = toInkColor(color);
  if (ink === undefined) return text;
  if (ink.startsWith('#')) return chalk.hex(ink)(text);
  const ansi256 = /^ansi256\((\d+)\)$/.exec(ink);
  if (ansi256) return chalk.ansi256(Number(ansi256[1]))(text);
  const method = (chalk as unknown as Record<string, (s: string) => string>)[ink];
  return typeof method === 'function' ? method(text) : text;
}

/**
 * One line of samples: `■ accent ■ focus …` in each token's color, or the
 * plain values (`accent=blue focus=cyan …`) without colors.
 */
export function swatches(theme: Theme, color: boolean, level: 1 | 2 | 3 = 3): string {
  if (!color) return SAMPLE_TOKENS.map(([label, get]) => `${label}=${get(theme)}`).join(' ');
  const chalk = new Chalk({ level });
  return SAMPLE_TOKENS.map(([label, get]) => `${paint('■', get(theme), chalk)} ${label}`).join(
    '  ',
  );
}
