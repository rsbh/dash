import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { builtinThemes, DEFAULT_THEME } from './builtins.js';
import { toInkColor } from './colors.js';
import {
  COLOR_TOKENS,
  PRIORITY_TOKENS,
  STATUS_TOKENS,
  mergeTheme,
  type BorderStyle,
  type ColorToken,
  type Theme,
  type TokenOverrides,
} from './tokens.js';

type InkColor = string | undefined;

/** A theme ready for Ink: every token as a value for `color` props (undefined = no color). */
export type UiTheme = {
  name: string;
  theme: Theme;
  /** NO_COLOR: no colors at all; focus and selection use bold, inverse and border style. */
  monochrome: boolean;
  borderStyle: BorderStyle;
  color: Record<ColorToken, InkColor>;
  priority: Record<(typeof PRIORITY_TOKENS)[number], InkColor>;
  status: Record<(typeof STATUS_TOKENS)[number], InkColor>;
};

export function toUiTheme(name: string, theme: Theme, monochrome: boolean): UiTheme {
  const ink = (value: Theme[ColorToken]) => (monochrome ? undefined : toInkColor(value));
  return {
    name,
    theme,
    monochrome,
    borderStyle: theme.borderStyle,
    color: Object.fromEntries(COLOR_TOKENS.map((t) => [t, ink(theme[t])])) as UiTheme['color'],
    priority: Object.fromEntries(
      PRIORITY_TOKENS.map((t) => [t, ink(theme.priority[t])]),
    ) as UiTheme['priority'],
    status: Object.fromEntries(
      STATUS_TOKENS.map((t) => [t, ink(theme.status[t])]),
    ) as UiTheme['status'],
  };
}

const ThemeContext = createContext<UiTheme>(
  toUiTheme(DEFAULT_THEME, builtinThemes.get(DEFAULT_THEME)!, false),
);

export function ThemeProvider({
  name,
  theme,
  monochrome = false,
  children,
}: {
  name: string;
  theme: Theme;
  monochrome?: boolean;
  children: ReactNode;
}) {
  const value = useMemo(() => toUiTheme(name, theme, monochrome), [name, theme, monochrome]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** Applies a widget's `theme:` overrides to everything inside it, and nowhere else. */
export function ThemeOverride({
  overrides,
  children,
}: {
  overrides: TokenOverrides | undefined;
  children: ReactNode;
}) {
  const parent = useContext(ThemeContext);
  const value = useMemo(
    () =>
      overrides
        ? toUiTheme(parent.name, mergeTheme(parent.theme, overrides), parent.monochrome)
        : parent,
    [parent, overrides],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): UiTheme {
  return useContext(ThemeContext);
}
