import { z } from 'zod';
import { colorSchema } from './colors.js';

export const BORDER_STYLES = ['round', 'single', 'double', 'bold', 'none'] as const;
export type BorderStyle = (typeof BORDER_STYLES)[number];

/** Every color token the UI uses. Components never use literal colors. */
export const COLOR_TOKENS = [
  'text',
  'muted',
  'accent',
  'border',
  'borderFocused',
  'title',
  'selectionFg',
  'selectionBg',
  'success',
  'warning',
  'error',
  'info',
] as const;
export const PRIORITY_TOKENS = ['urgent', 'high', 'medium', 'low'] as const;
export const STATUS_TOKENS = ['working', 'idle', 'done', 'attention'] as const;

export type ColorToken = (typeof COLOR_TOKENS)[number];

const colorShape = Object.fromEntries(COLOR_TOKENS.map((t) => [t, colorSchema])) as Record<
  ColorToken,
  typeof colorSchema
>;
const priorityShape = Object.fromEntries(PRIORITY_TOKENS.map((t) => [t, colorSchema])) as Record<
  (typeof PRIORITY_TOKENS)[number],
  typeof colorSchema
>;
const statusShape = Object.fromEntries(STATUS_TOKENS.map((t) => [t, colorSchema])) as Record<
  (typeof STATUS_TOKENS)[number],
  typeof colorSchema
>;

/** A complete theme, as the built-ins define it and as every resolved theme ends up. */
export const themeSchema = z.strictObject({
  ...colorShape,
  priority: z.strictObject(priorityShape),
  status: z.strictObject(statusShape),
  borderStyle: z.enum(BORDER_STYLES),
});

export type Theme = z.infer<typeof themeSchema>;

/** Token overrides: any subset of a theme. Used by theme files and per-widget `theme:`. */
const optionalColorShape = Object.fromEntries(
  COLOR_TOKENS.map((t) => [t, colorSchema.optional()]),
) as Record<ColorToken, z.ZodOptional<typeof colorSchema>>;

export const tokenOverridesSchema = z.strictObject({
  ...optionalColorShape,
  priority: z.strictObject(priorityShape).partial().optional(),
  status: z.strictObject(statusShape).partial().optional(),
  borderStyle: z.enum(BORDER_STYLES).optional(),
});

export type TokenOverrides = z.infer<typeof tokenOverridesSchema>;

/** A theme file: overrides plus an optional parent theme. */
export const themeFileSchema = tokenOverridesSchema.extend({
  extends: z.string().optional(),
});

export type ThemeFile = z.infer<typeof themeFileSchema>;

/** Applies overrides on top of a theme; nested priority and status maps merge key by key. */
export function mergeTheme(base: Theme, overrides: TokenOverrides | undefined): Theme {
  if (!overrides) return base;
  const { priority, status, ...rest } = overrides;
  const defined = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  return {
    ...base,
    ...defined,
    priority: { ...base.priority, ...priority },
    status: { ...base.status, ...status },
  } as Theme;
}
