import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import chalk, { Chalk } from 'chalk';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../src/app.js';
import { fileConfigSource } from '../src/config/source.js';
import { builtinThemes } from '../src/theme/builtins.js';
import { isAnsiColor, toInkColor } from '../src/theme/colors.js';
import { builtinCatalog, loadThemeCatalog, themeNames } from '../src/theme/load.js';
import { resolveTheme, type ThemeFileEntry } from '../src/theme/resolve.js';
import { swatches } from '../src/theme/swatch.js';
import { COLOR_TOKENS, themeSchema, tokenOverridesSchema } from '../src/theme/tokens.js';
import { memorySource, testTypes, noTerminal } from './fixtures/widgets.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dash-theme-')));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

// Ink colors through chalk; force truecolor so frames carry color codes.
const previousLevel = chalk.level;
beforeAll(() => {
  chalk.level = 3;
});
afterAll(() => {
  chalk.level = previousLevel;
});
afterEach(() => cleanup());

const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
/** Truecolor foreground code for a hex color, as chalk writes it. */
const fg = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `\u001B[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
};
const ESC = String.fromCodePoint(27);
/** Whether text has any foreground color code (16-color, bright, 256 or truecolor). */
const hasColor = (text: string) =>
  text.split(ESC).some((part) => /^\[(?:3[0-7]|9[0-7]|38;)/.test(part));

function dir(name: string, files: Record<string, string>) {
  const path = join(temp, name);
  mkdirSync(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
  return path;
}

const entry = (data: ThemeFileEntry['data'], file = 'x.yaml'): ThemeFileEntry => ({ file, data });

describe('theme model', () => {
  test('every built-in theme is complete and valid', () => {
    expect([...builtinThemes.keys()].toSorted()).toEqual([
      'dark',
      'default',
      'high-contrast',
      'light',
    ]);
    for (const theme of builtinThemes.values())
      expect(themeSchema.safeParse(theme).success).toBe(true);
  });

  test('default uses only ANSI colors, so it follows the terminal scheme', () => {
    const theme = builtinThemes.get('default')!;
    const colors = [
      ...COLOR_TOKENS.map((t) => theme[t]),
      ...Object.values(theme.priority),
      ...Object.values(theme.status),
    ];
    for (const color of colors) expect(isAnsiColor(color)).toBe(true);
  });

  test('colors convert to what Ink accepts', () => {
    expect(toInkColor('#89b4fa')).toBe('#89b4fa');
    expect(toInkColor('brightBlack')).toBe('blackBright');
    expect(toInkColor('grey')).toBe('gray');
    expect(toInkColor(208)).toBe('ansi256(208)');
    expect(toInkColor('default')).toBeUndefined();
  });

  test('inherited object keys such as toString are not color names', () => {
    for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(isAnsiColor(name)).toBe(false);
      expect(tokenOverridesSchema.safeParse({ accent: name }).success).toBe(false);
    }
  });

  test('a theme file with accent: toString is reported, not drawn', () => {
    const path = dir('proto-name', { 'odd.yaml': 'accent: toString\n' });
    const result = loadThemeCatalog(path);
    expect(result).toMatchObject({ ok: false, issues: [{ path: 'accent', line: 1 }] });
  });

  test('a hex color becomes the nearest 256-color value on a 256-color terminal', () => {
    const limited = new Chalk({ level: 2 }).hex('#89b4fa')('x');
    expect(limited).toContain('\u001B[38;5;');
    expect(limited).not.toContain('38;2;');
  });
});

describe('resolveTheme', () => {
  test('a partial override keeps every other token from its parent', () => {
    const files = new Map([['night', entry({ extends: 'dark', accent: '#ff00ff' })]]);
    const result = resolveTheme('night', files);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.theme.accent).toBe('#ff00ff');
    expect({ ...result.theme, accent: undefined }).toEqual({
      ...builtinThemes.get('dark')!,
      accent: undefined,
    });
  });

  test('nested priority and status merge key by key', () => {
    const files = new Map([['n', entry({ priority: { urgent: 'magenta' } })]]);
    const result = resolveTheme('n', files);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.theme.priority).toEqual({
      ...builtinThemes.get('default')!.priority,
      urgent: 'magenta',
    });
  });

  test('a theme without extends builds on default', () => {
    const result = resolveTheme('n', new Map([['n', entry({ accent: 'red' })]]));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.theme.border).toBe(builtinThemes.get('default')!.border);
  });

  test('a file can extend the built-in it replaces', () => {
    const files = new Map([['dark', entry({ extends: 'dark', accent: 'red' })]]);
    const result = resolveTheme('dark', files);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.theme.accent).toBe('red');
    expect(result.theme.text).toBe(builtinThemes.get('dark')!.text);
  });

  test('a cycle is an error naming both themes', () => {
    const files = new Map([
      ['a', entry({ extends: 'b' }, 'a.yaml')],
      ['b', entry({ extends: 'a' }, 'b.yaml')],
    ]);
    const result = resolveTheme('a', files);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('a → b → a');
  });

  test('an unknown parent is an error', () => {
    const result = resolveTheme('a', new Map([['a', entry({ extends: 'solar' }, 'a.yaml')]]));
    expect(result).toMatchObject({
      ok: false,
      error: { file: 'a.yaml', message: expect.stringContaining('solar') },
    });
  });
});

describe('theme files', () => {
  test('loads yaml, yml and json themes; a custom theme replaces a built-in', () => {
    const path = dir('catalog', {
      'night.yaml': 'extends: dark\naccent: "#f5c2e7"\n',
      'paper.yml': 'extends: light\n',
      'mono.json': '{ "accent": "white" }',
      'dark.yaml': 'extends: dark\nborderStyle: double\n',
      'notes.txt': 'ignored',
    });
    const result = loadThemeCatalog(path);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(themeNames(result.catalog)).toEqual([
      'dark',
      'default',
      'high-contrast',
      'light',
      'mono',
      'night',
      'paper',
    ]);
    expect(result.catalog.themes.get('night')!.accent).toBe('#f5c2e7');
    expect(result.catalog.themes.get('dark')!.borderStyle).toBe('double');
    expect(result.catalog.sources.get('dark')).toBe(join(path, 'dark.yaml'));
  });

  test('a missing themes folder means only built-ins', () => {
    const result = loadThemeCatalog(join(temp, 'nope'));
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(themeNames(result.catalog)).toEqual(themeNames(builtinCatalog));
  });

  test('an invalid color names the theme file, line and token', () => {
    const path = dir('bad-color', { 'night.yaml': 'extends: dark\naccent: "#12"\n' });
    const result = loadThemeCatalog(path);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]).toMatchObject({
      file: join(path, 'night.yaml'),
      path: 'accent',
      line: 2,
    });
  });

  test('ANSI-256 indexes must be 0-255, and unknown tokens are rejected', () => {
    const path = dir('bad-index', { 'a.yaml': 'accent: 256\n', 'b.yaml': 'acent: red\n' });
    const result = loadThemeCatalog(path);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => i.file)).toEqual([join(path, 'a.yaml'), join(path, 'b.yaml')]);
  });

  test('an unknown parent is reported with the line of extends', () => {
    const path = dir('missing-parent', {
      'night.yaml': '# night\naccent: red\nextends: missing\n',
    });
    const result = loadThemeCatalog(path);
    expect(result).toMatchObject({
      ok: false,
      issues: [{ file: join(path, 'night.yaml'), path: 'extends', line: 3 }],
    });
  });

  test('a cycle between theme files is reported', () => {
    const path = dir('cycle', { 'a.yaml': 'extends: b\n', 'b.yaml': 'extends: a\n' });
    const result = loadThemeCatalog(path);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.issues[0]).toMatchObject({
        message: expect.stringContaining('cycle'),
        line: 1,
      });
  });
});

describe('config theme selection', () => {
  const twoTexts = (theme?: string, boardTheme?: string) => `
${theme ? `theme: ${theme}` : ''}
grid: { columns: 2, rows: 1 }
widgets:
  - { id: board, type: text, position: { col: 0, row: 0 }, options: { text: BOARD }${boardTheme ? `, theme: ${boardTheme}` : ''} }
  - { id: notes, type: text, position: { col: 1, row: 0 }, options: { text: NOTES } }
`;

  test('an unknown theme lists the available themes', () => {
    const result = memorySource(twoTexts('solar')).source.load();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]).toMatchObject({
      path: 'theme',
      message: 'unknown theme "solar". Available themes: dark, default, high-contrast, light',
    });
  });

  test('the configured theme colors the UI', () => {
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memorySource(twoTexts('dark')).source}
        widgetTypes={testTypes}
        monochrome={false}
      />,
    );
    expect(app.lastFrame()).toContain(fg(builtinThemes.get('dark')!.borderFocused as string));
  });

  test('a per-widget override applies only inside that widget', () => {
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memorySource(twoTexts('dark', '{ text: "#ff0000" }')).source}
        widgetTypes={testTypes}
        monochrome={false}
      />,
    );
    const lines = (app.lastFrame() ?? '').split('\n');
    const line = lines.find((l) => l.includes('BOARD'))!;
    const board = line.slice(0, line.indexOf('BOARD') + 5);
    const notes = line.slice(line.indexOf('NOTES') - 25);
    expect(board).toContain(fg('#ff0000'));
    expect(notes).not.toContain(fg('#ff0000'));
    expect(notes).toContain(fg(builtinThemes.get('dark')!.text as string));
  });

  test('T cycles themes for the session, in sorted order', async () => {
    const memory = memorySource(twoTexts());
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memory.source}
        widgetTypes={testTypes}
        monochrome={false}
      />,
    );
    await tick();
    const accentOf = (name: string) => toInkColor(builtinThemes.get(name)!.accent);
    // default → high-contrast: the header's "dash" turns from blue to bright yellow.
    expect(accentOf('default')).toBe('blue');
    app.stdin.write('T');
    await tick();
    expect(app.lastFrame()).toContain('\u001B[93m');
    app.stdin.write('T');
    await tick();
    expect(app.lastFrame()).toContain(fg(builtinThemes.get('light')!.accent as string));
  });

  test('a T choice does not come back after the config theme changes and changes back', async () => {
    const memory = memorySource(twoTexts());
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memory.source}
        widgetTypes={testTypes}
        monochrome={false}
      />,
    );
    await tick();
    app.stdin.write('T'); // default → high-contrast
    await tick();
    expect(app.lastFrame()).toContain('\u001B[93m');
    memory.save(twoTexts('dark'));
    await tick();
    memory.save(twoTexts('default'));
    await tick();
    const frame = app.lastFrame() ?? '';
    expect(frame).not.toContain('\u001B[93m');
    expect(frame).toContain('\u001B[34m'); // default's blue accent
  });

  test('a T choice survives a reload that keeps the config theme', async () => {
    const memory = memorySource(twoTexts());
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memory.source}
        widgetTypes={testTypes}
        monochrome={false}
      />,
    );
    await tick();
    app.stdin.write('T');
    await tick();
    memory.save(twoTexts().replace('NOTES', 'MEMO'));
    await tick();
    expect(app.lastFrame()).toContain('MEMO');
    expect(app.lastFrame()).toContain('\u001B[93m');
  });

  test('the session theme is dropped when the config theme changes', async () => {
    const memory = memorySource(twoTexts());
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memory.source}
        widgetTypes={testTypes}
        monochrome={false}
      />,
    );
    await tick();
    app.stdin.write('T');
    await tick();
    memory.save(twoTexts('dark'));
    await tick();
    expect(app.lastFrame()).toContain(fg(builtinThemes.get('dark')!.accent as string));
  });
});

describe('drawing', () => {
  const textOnly = (theme: string) => `
theme: ${theme}
grid: { columns: 2, rows: 1 }
widgets:
  - { id: a, type: text, title: First, position: { col: 0, row: 0 }, options: { text: alpha } }
  - { id: b, type: text, title: Second, position: { col: 1, row: 0 }, options: { text: beta } }
`;
  const frame = (theme: string, monochrome = false) =>
    render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={memorySource(textOnly(theme)).source}
        widgetTypes={testTypes}
        monochrome={monochrome}
      />,
    ).lastFrame() ?? '';

  test('dark theme snapshot', () => {
    expect(frame('dark')).toMatchSnapshot();
  });

  test('NO_COLOR snapshot: no color codes, focus in bold', () => {
    const output = frame('dark', true);
    expect(hasColor(output)).toBe(false);
    expect(output).toContain('┏');
    expect(output).toMatchSnapshot();
  });

  test('a custom theme next to the config draws double borders', () => {
    const configDir = join(temp, 'double-home');
    mkdirSync(join(configDir, 'themes'), { recursive: true });
    writeFileSync(join(configDir, 'themes', 'twin.yaml'), 'borderStyle: double\n');
    writeFileSync(join(configDir, 'config.yaml'), textOnly('twin'));
    const app = render(
      <App
        terminal={noTerminal}
        version="0.1.0"
        source={fileConfigSource({
          kind: 'file',
          path: join(configDir, 'config.yaml'),
          explicit: true,
        })}
        monochrome={false}
      />,
    );
    expect(app.lastFrame()).toContain('╔');
  });

  test('borderStyle none still shows titles and focus', () => {
    const output =
      render(
        <App
          terminal={noTerminal}
          version="0.1.0"
          source={{
            ...memorySource(textOnly('default')).source,
            load: () => {
              const loaded = memorySource(textOnly('default')).source.load();
              if (!loaded.ok) return loaded;
              const none = { ...builtinThemes.get('default')!, borderStyle: 'none' as const };
              return {
                ...loaded,
                themes: { ...builtinCatalog, themes: new Map([['default', none]]) },
              };
            },
          }}
          widgetTypes={testTypes}
          monochrome
        />,
      ).lastFrame() ?? '';
    expect(output).not.toContain('╭');
    expect(output).toContain('▸ First');
    expect(output).toContain('Second');
  });
});

describe('live theme reload', () => {
  test('saving a theme file re-themes the UI within 2 seconds', async () => {
    const configDir = join(temp, 'live');
    mkdirSync(join(configDir, 'themes'), { recursive: true });
    writeFileSync(join(configDir, 'themes', 'night.yaml'), 'extends: dark\naccent: "#111111"\n');
    writeFileSync(
      join(configDir, 'config.yaml'),
      'theme: night\ngrid: { columns: 1, rows: 1 }\nwidgets:\n  - { id: c, type: text, position: { col: 0, row: 0 }, options: { text: hi } }\n',
    );
    const source = fileConfigSource({
      kind: 'file',
      path: join(configDir, 'config.yaml'),
      explicit: true,
    });
    const app = render(
      <App terminal={noTerminal} version="0.1.0" source={source} monochrome={false} />,
    );
    expect(app.lastFrame()).toContain(fg('#111111'));
    // The app starts watching in an effect, after the first frame: a save before
    // then is never seen. A slow runner can take that long.
    await tick(300);
    writeFileSync(join(configDir, 'themes', 'night.yaml'), 'extends: dark\naccent: "#222222"\n');
    const end = Date.now() + 2000;
    while (Date.now() < end && !(app.lastFrame() ?? '').includes(fg('#222222'))) await tick(25);
    expect(app.lastFrame()).toContain(fg('#222222'));
  });
});

describe('themes folder created later', () => {
  test('a themes/ folder made after startup is watched from then on', async () => {
    const configDir = join(temp, 'late-themes');
    mkdirSync(configDir, { recursive: true });
    const config = (theme: string) =>
      `theme: ${theme}\ngrid: { columns: 1, rows: 1 }\nwidgets:\n  - { id: c, type: text, position: { col: 0, row: 0 }, options: { text: hi } }\n`;
    writeFileSync(join(configDir, 'config.yaml'), config('dark'));
    const source = fileConfigSource({
      kind: 'file',
      path: join(configDir, 'config.yaml'),
      explicit: true,
    });
    const app = render(
      <App terminal={noTerminal} version="0.1.0" source={source} monochrome={false} />,
    );
    const waitFor = async (hex: string) => {
      const end = Date.now() + 2500;
      while (Date.now() < end && !(app.lastFrame() ?? '').includes(fg(hex))) await tick(25);
      expect(app.lastFrame()).toContain(fg(hex));
    };

    // As above: let the app start watching before anything changes.
    await tick(300);
    // Create themes/ with a theme, then point the config at it: no R pressed.
    mkdirSync(join(configDir, 'themes'));
    writeFileSync(join(configDir, 'themes', 'late.yaml'), 'extends: dark\naccent: "#333333"\n');
    await tick(400);
    writeFileSync(join(configDir, 'config.yaml'), config('late'));
    await waitFor('#333333');

    // Later saves of the theme file are picked up too.
    writeFileSync(join(configDir, 'themes', 'late.yaml'), 'extends: dark\naccent: "#444444"\n');
    await waitFor('#444444');
  });
});

describe('themes folder replaced or broken', () => {
  test('a themes/ folder that is removed and created again is still watched', async () => {
    const configDir = join(temp, 'replaced-themes');
    mkdirSync(join(configDir, 'themes'), { recursive: true });
    writeFileSync(join(configDir, 'themes', 'r.yaml'), 'extends: dark\naccent: "#555555"\n');
    writeFileSync(
      join(configDir, 'config.yaml'),
      'theme: r\ngrid: { columns: 1, rows: 1 }\nwidgets:\n  - { id: c, type: text, position: { col: 0, row: 0 }, options: { text: hi } }\n',
    );
    const source = fileConfigSource({
      kind: 'file',
      path: join(configDir, 'config.yaml'),
      explicit: true,
    });
    const app = render(
      <App terminal={noTerminal} version="0.1.0" source={source} monochrome={false} />,
    );
    const waitFor = async (hex: string) => {
      const end = Date.now() + 2500;
      while (Date.now() < end && !(app.lastFrame() ?? '').includes(fg(hex))) await tick(25);
      expect(app.lastFrame()).toContain(fg(hex));
    };
    expect(app.lastFrame()).toContain(fg('#555555'));

    rmSync(join(configDir, 'themes'), { recursive: true });
    await tick(150);
    mkdirSync(join(configDir, 'themes'));
    writeFileSync(join(configDir, 'themes', 'r.yaml'), 'extends: dark\naccent: "#666666"\n');
    await waitFor('#666666');

    // Saves inside the new folder still reload.
    writeFileSync(join(configDir, 'themes', 'r.yaml'), 'extends: dark\naccent: "#777777"\n');
    await waitFor('#777777');
  });

  test('a themes path that is not a folder is reported, not ignored', () => {
    const configDir = join(temp, 'themes-file');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, 'themes'), 'not a folder');
    const result = loadThemeCatalog(join(configDir, 'themes'));
    expect(result).toMatchObject({ ok: false, issues: [{ file: join(configDir, 'themes') }] });
  });
});

describe('dash themes', () => {
  // The caller's color settings must not leak into these runs.
  const uncolored = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== 'NO_COLOR' && key !== 'FORCE_COLOR'),
  );
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [join(repo, 'src/cli.tsx'), 'themes', ...args], {
      encoding: 'utf8',
      env: { ...uncolored, XDG_CONFIG_HOME: join(temp, 'cli-empty'), ...env },
    });

  test('--json lists every theme with its resolved tokens', () => {
    const result = run(['--json']);
    expect(result.status).toBe(0);
    const themes = JSON.parse(result.stdout) as { name: string; source: string; tokens: unknown }[];
    expect(themes.map((t) => t.name)).toEqual(['dark', 'default', 'high-contrast', 'light']);
    for (const theme of themes) expect(themeSchema.safeParse(theme.tokens).success).toBe(true);
    expect(themes[0]!.source).toBe('built-in');
  });

  test('text output lists names with samples', () => {
    const result = run([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('high-contrast');
    expect(result.stdout).toContain('accent=yellowBright');
  });

  test('FORCE_COLOR=3 colors the swatches even when piped; FORCE_COLOR=0 turns them off', () => {
    const forced = run([], { FORCE_COLOR: '3' });
    expect(forced.stdout).toContain(fg('#89b4fa'));
    const off = run([], { FORCE_COLOR: '0' });
    expect(hasColor(off.stdout)).toBe(false);
    expect(off.stdout).toContain('accent=#89b4fa');
  });

  test('the example theme next to examples/config.yaml is listed', () => {
    const result = run(['--json', '--config', join(repo, 'examples/config.yaml')]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).map((t: { name: string }) => t.name)).toContain('night');
  });

  test('swatches are colored when colors are on', () => {
    expect(swatches(builtinThemes.get('dark')!, true)).toContain(fg('#89b4fa'));
    expect(hasColor(swatches(builtinThemes.get('dark')!, false))).toBe(false);
  });
});

describe('lint rule', () => {
  test('literal colors fail lint outside src/theme', () => {
    const file = join(dir('lint', {}), 'probe.tsx');
    writeFileSync(
      file,
      'import { Text } from \'ink\';\nexport const A = () => <Text color="red">x</Text>;\n',
    );
    const result = spawnSync(
      process.execPath,
      ['lint', '--no-script', '-c', join(repo, '.oxlintrc.json'), file],
      {
        cwd: repo,
        encoding: 'utf8',
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('no-literal-colors');
  });
});
