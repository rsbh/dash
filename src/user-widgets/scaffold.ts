/**
 * `dash widgets new <type>`: a working user widget to start from, and
 * `dash-widget.d.ts`, the types of the widget API for editors and agents.
 */
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CliError } from '../cli/errors.js';
import { PROJECT_ID } from '../projects/schema.js';
import { COLOR_TOKENS, PRIORITY_TOKENS, STATUS_TOKENS } from '../theme/tokens.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import { USER_WIDGET_API } from './api.js';
import { USER_WIDGET_FILE, USER_WIDGET_FIXTURE } from './load.js';

export const TYPES_FILE = 'dash-widget.d.ts';

/** "on-call" → "On call". */
const titleOf = (type: string) => {
  const words = type.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The starting widget: the lines a command prints. */
export function widgetSource(type: string): string {
  return `// @ts-check
// A dash widget. dash passes in everything it needs: this file imports nothing.
// Types: ../${TYPES_FILE}. Check it with: dash widgets check ${type}

/** @type {import('../dash-widget').UserWidgetModule} */
export default ({ defineWidget, h, Box, Text, z, useTheme, ResourceView }) =>
  defineWidget({
    api: ${USER_WIDGET_API},
    type: '${type}',
    title: '${titleOf(type)}',
    description: 'The lines a command prints',
    platforms: ['darwin', 'linux'],
    requires: {},
    // The program it runs must be installed: dash checks before loading data.
    requiresFor: (options) => ({ bins: [options.command[0]] }),
    options: z.strictObject({
      command: z
        .array(z.string())
        .min(1)
        .default(['uptime'])
        .describe('The program and its arguments; the lines it prints are shown'),
      limit: z.number().int().positive().default(10).describe('The most lines to show'),
    }),
    example: { position: { col: 0, row: 0 }, refresh: '1m', options: { command: ['uptime'] } },
    // Loads the data. Reach programs and the network only through ctx (ctx.exec, ctx.fetch).
    data: (options, ctx) => ({
      async load(signal) {
        const [program, ...args] = options.command;
        const output = await ctx.exec(program, args, { signal });
        return output
          .split('\\n')
          .filter((line) => line.trim() !== '')
          .slice(0, options.limit);
      },
    }),
    // Draws it. ResourceView shows loading, empty and error; colors come from the theme.
    Component: ({ data, size }) => {
      const ui = useTheme();
      return h(ResourceView, { resource: data, empty: 'No output.' }, (lines) =>
        h(
          Box,
          { flexDirection: 'column' },
          lines
            .slice(0, size.h)
            .map((line, i) => h(Text, { key: i, color: ui.color.text, wrap: 'truncate' }, line)),
        ),
      );
    },
    minSize: { w: 10, h: 1 },
  });
`;
}

/** What `dash widgets check` shows the widget with: options and the data `load` would return. */
export function fixtureSource(): string {
  const fixture = {
    options: { command: ['uptime'] },
    data: ['10:42  up 3 days,  2:11, 2 users, load averages: 1.52 1.61 1.70'],
  };
  return `${JSON.stringify(fixture, null, 2)}\n`;
}

const union = (names: readonly string[]) => names.map((n) => `'${n}'`).join(' | ');

/** The widget API's types, for editors and agents. Written for the dash that wrote it. */
export function typesSource(): string {
  return `// Written by dash: the types of dash's user widget API, version ${USER_WIDGET_API}.
// dash widgets new writes it again, so edits here are lost. Docs: docs/user-widgets.md

/** An element, as \`h\` makes it. */
export type Node = unknown;
type Props = Record<string, unknown> | null;
type Component<P> = (props: P) => Node;

export type Size = { w: number; h: number };
export type Platform = 'darwin' | 'linux';

/** What a widget needs on the machine. dash checks it before loading data. */
export type Requirements = {
  /** Programs found on PATH, such as \`kubectl\`. */
  bins?: string[];
  /** Environment variables that must be set. Credentials go here, never in options. */
  env?: string[];
  /** Terminals the widget works in; any one of them is enough. */
  adapters?: ('rex' | 'herdr')[];
};

/** How a widget reaches the outside world. */
export type DataContext = {
  /** Runs a program (no shell) and resolves with its stdout. Times out after 5 s. */
  exec(
    command: string,
    args: readonly string[],
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<string>;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  env: Readonly<Record<string, string | undefined>>;
};

export type DataSource<D> = {
  /** Loads the data. \`signal\` aborts when the widget reloads or goes away. */
  load(signal: AbortSignal): Promise<D>;
  /** Tells dash when the data changed without a refresh; returns a function that stops. */
  subscribe?(onChange: () => void): () => void;
};

export type ResourceState<D> =
  | { status: 'loading' }
  | { status: 'ready'; data: D; refreshing: boolean }
  | { status: 'empty'; refreshing: boolean }
  | { status: 'error'; error: string; refreshing: boolean };

export type KeyHint = { key: string; label: string; disabled?: string };

/** What the grid gives a widget besides its options. */
export type WidgetCtx = {
  id: string;
  refreshMs?: number;
  setKeyHints(hints: readonly KeyHint[]): void;
  /** Opens an http(s) link in the browser. */
  openUrl(url: string): Promise<void>;
  /** Puts text on the clipboard. */
  copy(text: string): Promise<void>;
  /** Shows the terminal tab named \`name\`, or opens one in \`cwd\` running \`argv\`. */
  openTab(tab: { name: string; cwd: string; argv?: string[]; group?: string }): Promise<string>;
};

export type WidgetProps<O, D> = {
  options: O;
  focused: boolean;
  /** Inner size, inside the frame. */
  size: Size;
  ctx: WidgetCtx;
  data: ResourceState<D>;
  /** Loads the data again. */
  reload(): void;
};

export type ColorToken = ${union(COLOR_TOKENS)};

/** The theme: pass these as \`color\`, never color literals. */
export type UiTheme = {
  name: string;
  /** NO_COLOR is set: colors are undefined. */
  monochrome: boolean;
  color: Record<ColorToken, string | undefined>;
  priority: Record<${union(PRIORITY_TOKENS)}, string | undefined>;
  status: Record<${union(STATUS_TOKENS)}, string | undefined>;
};

/** A zod schema (dash passes zod as \`z\`). */
export type Schema<O> = { parse(value: unknown): O; safeParse(value: unknown): unknown };

export type WidgetDef<O, D> = {
  /** The widget API version this widget is written for. */
  api: ${USER_WIDGET_API};
  /** kebab-case, the same as the widget's folder; what \`type:\` in the config names. */
  type: string;
  title: string;
  /** One line: what the widget shows. */
  description: string;
  platforms: Platform[];
  requires: Requirements;
  /** The requirements of one configured widget, when they depend on its options. */
  requiresFor?(options: O): Requirements;
  /** The options schema. Describe every field with .describe('…'). */
  options: Schema<O>;
  /** A sample config entry; \`dash widgets check\` validates it. */
  example: {
    position: { col: number; row: number; colSpan?: number; rowSpan?: number };
    title?: string;
    refresh?: string;
    options?: Record<string, unknown>;
  };
  /** Reload timing: durations such as \`30s\` or \`2m\`. */
  refresh?: { default?: string; min?: string };
  data?(options: O, ctx: DataContext): DataSource<D>;
  isEmpty?(data: D): boolean;
  Component: Component<WidgetProps<O, D>>;
  keyHints?: KeyHint[];
  capturesArrows?: boolean;
  /** Smallest inner size it can draw in; below it the frame shows "too small". */
  minSize?: Size;
};

/** What dash passes to the function \`widget.js\` exports. */
export type WidgetApi = {
  api: ${USER_WIDGET_API};
  /** React's createElement: h(Text, { color }, 'text'). */
  h(type: unknown, props?: Props, ...children: unknown[]): Node;
  Fragment: unknown;
  /** Ink's Box: flexDirection, gap, padding, width, height… */
  Box: Component<Record<string, unknown>>;
  /** Ink's Text: color, bold, dimColor, inverse, wrap ('truncate')… */
  Text: Component<Record<string, unknown>>;
  /** zod 4. */
  z: any;
  useTheme(): UiTheme;
  ResourceView: Component<{
    resource: ResourceState<any>;
    empty?: string;
    children: (data: any) => Node;
  }>;
  useState<S>(initial: S | (() => S)): [S, (next: S | ((previous: S) => S)) => void];
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useRef<T>(initial: T): { current: T };
  defineWidget<O, D>(def: WidgetDef<O, D>): WidgetDef<O, D>;
};

/** The default export of \`widget.js\`. */
export type UserWidgetModule = (api: WidgetApi) => WidgetDef<any, any>;
`;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** Writes a new widget in `<dir>/<type>/`, and the API types in `dir`. Resolves with the files written. */
export async function scaffoldWidget(
  dir: string,
  type: string,
  builtins: readonly AnyWidgetDef[],
): Promise<string[]> {
  if (!PROJECT_ID.test(type)) {
    throw new CliError('bad_type', `${type} is not a widget type: use kebab-case, like on-call`);
  }
  if (builtins.some((b) => b.type === type)) {
    throw new CliError('type_taken', `${type} is a built-in widget type: pick another name`);
  }
  const folder = join(dir, type);
  if (await exists(folder)) {
    throw new CliError('exists', `${folder} already exists: edit it, or pick another name`);
  }
  await mkdir(folder, { recursive: true });
  const files: [string, string][] = [
    [join(folder, USER_WIDGET_FILE), widgetSource(type)],
    [join(folder, USER_WIDGET_FIXTURE), fixtureSource()],
    [join(dir, TYPES_FILE), typesSource()],
  ];
  for (const [path, text] of files) await writeFile(path, text);
  return files.map(([path]) => path);
}
