import { builtinThemes } from './builtins.js';
import { mergeTheme, type Theme, type ThemeFile } from './tokens.js';

export type ThemeFileEntry = {
  file: string;
  data: ThemeFile;
  /** The line of `extends:` in the file, for error messages. */
  extendsLine?: number;
};

export type ResolveError = { theme: string; file?: string; message: string };

/**
 * Resolves a theme by name. A custom theme file wins over a built-in with the
 * same name. It builds on its `extends` parent, or on `default` without one;
 * a file that extends its own name builds on the built-in of that name
 * (dark.yaml with `extends: dark`). Cycles and unknown parents are errors.
 */
export function resolveTheme(
  name: string,
  files: ReadonlyMap<string, ThemeFileEntry>,
  builtins: ReadonlyMap<string, Theme> = builtinThemes,
): { ok: true; theme: Theme } | { ok: false; error: ResolveError } {
  const chain: string[] = [];

  const visit = (current: string): Theme | ResolveError => {
    const entry = files.get(current);
    if (!entry) {
      const builtin = builtins.get(current);
      if (builtin) return builtin;
      const child = chain.at(-1);
      return child === undefined
        ? { theme: current, message: `unknown theme "${current}"` }
        : {
            theme: child,
            file: files.get(child)?.file,
            message: `extends unknown theme "${current}"`,
          };
    }
    if (chain.includes(current)) {
      const cycle = [...chain.slice(chain.indexOf(current)), current];
      return {
        theme: current,
        file: entry.file,
        message: `themes extend each other in a cycle: ${cycle.join(' → ')}`,
      };
    }
    chain.push(current);
    const { extends: parentRef, ...overrides } = entry.data;
    const parentName = parentRef ?? 'default';
    const parent =
      parentName === current
        ? (builtins.get(current) ?? { theme: current, file: entry.file, message: 'extends itself' })
        : visit(parentName);
    if ('message' in parent) return parent;
    return mergeTheme(parent, overrides);
  };

  const result = visit(name);
  return 'message' in result ? { ok: false, error: result } : { ok: true, theme: result };
}
