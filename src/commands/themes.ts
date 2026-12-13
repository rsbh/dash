import { defineCommand } from '../cli/command.js';
import { CliError } from '../cli/errors.js';
import { formatIssue } from '../config/load.js';
import { findConfig } from '../config/paths.js';
import { themesDir } from '../config/source.js';
import { loadThemeCatalog, themeNames } from '../theme/load.js';
import { swatches } from '../theme/swatch.js';

/** chalk color level for the swatches, from the terminal's advertised support. */
function colorLevel(env: Record<string, string | undefined>): 1 | 2 | 3 {
  if (/^[123]$/.test(env.FORCE_COLOR ?? '')) return Number(env.FORCE_COLOR) as 1 | 2 | 3;
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return 3;
  if ((env.TERM ?? '').includes('256')) return 2;
  return 1;
}

export default defineCommand({
  name: 'themes',
  summary: 'List the available themes with a sample of their colors',
  usage: 'dash themes [--json]',
  examples: ['dash themes', 'dash themes --json'],
  run: ({ shared, env }) => {
    const location = findConfig({ explicit: shared.config, env });
    const loaded = loadThemeCatalog(themesDir(location));
    if (!loaded.ok) {
      throw new CliError('invalid_theme', loaded.issues.map(formatIssue).join('\n'));
    }
    const { catalog } = loaded;
    const names = themeNames(catalog);
    const width = Math.max(...names.map((n) => n.length));
    const level = colorLevel(env);
    const text = names
      .map((name) => {
        const theme = catalog.themes.get(name)!;
        const source = catalog.sources.get(name) === 'built-in' ? 'built-in' : 'custom';
        return `${name.padEnd(width)}  ${source.padEnd(8)}  ${swatches(theme, shared.color, level)}`;
      })
      .join('\n');
    const data = names.map((name) => ({
      name,
      source: catalog.sources.get(name),
      tokens: catalog.themes.get(name),
    }));
    return { text, data };
  },
});
