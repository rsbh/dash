import { z } from 'zod';

/** The 16 ANSI colors, as Ink and chalk name them. They follow the terminal's color scheme. */
export const ANSI_NAMES = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'gray',
  'blackBright',
  'redBright',
  'greenBright',
  'yellowBright',
  'blueBright',
  'magentaBright',
  'cyanBright',
  'whiteBright',
] as const;

export type AnsiName = (typeof ANSI_NAMES)[number];

/** `brightBlack` → `blackBright`, `grey` → `gray`: the spellings people use for the same colors. */
const ALIASES: Record<string, AnsiName> = {
  grey: 'gray',
  ...Object.fromEntries(
    ANSI_NAMES.filter((n) => n.endsWith('Bright')).map((n) => {
      const base = n.slice(0, -'Bright'.length);
      return [`bright${base[0]!.toUpperCase()}${base.slice(1)}`, n];
    }),
  ),
};

/** `default` means the terminal's own foreground or background: no color is set. */
export const DEFAULT_COLOR = 'default';

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * A color in a theme: a hex color (`#89b4fa` or `#abc`), an ANSI name
 * (`blue`, `brightBlack`), an ANSI-256 index (0–255), or `default`.
 */
export const colorSchema = z.union(
  [
    z.number().int().min(0).max(255),
    z.string().refine((value) => value === DEFAULT_COLOR || HEX.test(value) || isAnsiName(value), {
      message: 'use a hex color (#89b4fa), an ANSI name (blue, brightBlack) or a number 0-255',
    }),
  ],
  { error: 'use a hex color (#89b4fa), an ANSI name (blue, brightBlack) or a number 0-255' },
);

export type Color = z.infer<typeof colorSchema>;

export function isAnsiName(value: string): boolean {
  // Own keys only: `toString` and other inherited names are not colors.
  return (ANSI_NAMES as readonly string[]).includes(value) || Object.hasOwn(ALIASES, value);
}

/** Whether a color is one of the terminal's 16 ANSI colors (or the terminal default). */
export function isAnsiColor(color: Color): boolean {
  return typeof color === 'string' && (color === DEFAULT_COLOR || isAnsiName(color));
}

/**
 * The value Ink's `color` props take, or undefined for "no color". Hex is
 * passed through: chalk reduces it to the nearest 256 or 16 colors when the
 * terminal lacks truecolor.
 */
export function toInkColor(color: Color | undefined): string | undefined {
  if (color === undefined || color === DEFAULT_COLOR) return undefined;
  if (typeof color === 'number') return `ansi256(${color})`;
  return Object.hasOwn(ALIASES, color) ? ALIASES[color] : color;
}
