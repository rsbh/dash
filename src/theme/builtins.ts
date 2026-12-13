import type { Theme } from './tokens.js';

/** ANSI colors only, so it follows the terminal's (Rex, Herdr, iTerm2) color scheme. */
const defaultTheme: Theme = {
  text: 'default',
  muted: 'gray',
  accent: 'blue',
  border: 'gray',
  borderFocused: 'cyan',
  title: 'default',
  selectionFg: 'black',
  selectionBg: 'cyan',
  success: 'green',
  warning: 'yellow',
  error: 'red',
  info: 'blue',
  priority: { urgent: 'red', high: 'yellow', medium: 'blue', low: 'gray' },
  status: { working: 'cyan', idle: 'gray', done: 'green', attention: 'magenta' },
  borderStyle: 'round',
};

/** Soft pastels on a dark background. */
const dark: Theme = {
  text: '#cdd6f4',
  muted: '#7f849c',
  accent: '#89b4fa',
  border: '#45475a',
  borderFocused: '#89b4fa',
  title: '#bac2de',
  selectionFg: '#1e1e2e',
  selectionBg: '#89b4fa',
  success: '#a6e3a1',
  warning: '#f9e2af',
  error: '#f38ba8',
  info: '#89dceb',
  priority: { urgent: '#f38ba8', high: '#fab387', medium: '#89b4fa', low: '#7f849c' },
  status: { working: '#89dceb', idle: '#7f849c', done: '#a6e3a1', attention: '#f5c2e7' },
  borderStyle: 'round',
};

/** Deeper colors that keep their contrast on a light background. */
const light: Theme = {
  text: '#4c4f69',
  muted: '#8c8fa1',
  accent: '#1e66f5',
  border: '#bcc0cc',
  borderFocused: '#1e66f5',
  title: '#5c5f77',
  selectionFg: '#eff1f5',
  selectionBg: '#1e66f5',
  success: '#40a02b',
  warning: '#df8e1d',
  error: '#d20f39',
  info: '#04a5e5',
  priority: { urgent: '#d20f39', high: '#fe640b', medium: '#1e66f5', low: '#8c8fa1' },
  status: { working: '#04a5e5', idle: '#8c8fa1', done: '#40a02b', attention: '#ea76cb' },
  borderStyle: 'round',
};

/** Bright ANSI colors and bold borders. */
const highContrast: Theme = {
  text: 'whiteBright',
  muted: 'white',
  accent: 'yellowBright',
  border: 'white',
  borderFocused: 'yellowBright',
  title: 'whiteBright',
  selectionFg: 'black',
  selectionBg: 'yellowBright',
  success: 'greenBright',
  warning: 'yellowBright',
  error: 'redBright',
  info: 'cyanBright',
  priority: { urgent: 'redBright', high: 'yellowBright', medium: 'cyanBright', low: 'white' },
  status: { working: 'cyanBright', idle: 'white', done: 'greenBright', attention: 'magentaBright' },
  borderStyle: 'bold',
};

export const DEFAULT_THEME = 'default';

export const builtinThemes: ReadonlyMap<string, Theme> = new Map([
  ['default', defaultTheme],
  ['dark', dark],
  ['light', light],
  ['high-contrast', highContrast],
]);
