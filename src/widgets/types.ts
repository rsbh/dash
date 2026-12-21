import type { ReactNode } from 'react';
import type { Project } from '../projects/load.js';
import type { ProjectsStore } from '../projects/store.js';
import type { ZodType } from 'zod';
import type { ActionItem } from '../actions/template.js';
import type { AdapterId, TabRef, TerminalAdapter } from '../terminal/types.js';
import type { ResourceState } from './use-resource.js';
import type { Story } from '../start-work/story.js';

export type KeyHint = {
  key: string;
  label: string;
  /** Why the key does nothing here (for example "needs Rex or Herdr"); shown dimmed. */
  disabled?: string;
};

export type Size = { w: number; h: number };

/** What the grid gives every widget besides its options. */
export type WidgetCtx = {
  id: string;
  /** Refresh interval from the config, in milliseconds. */
  refreshMs?: number;
  /** Registers the function `r` calls while this widget has focus. Returns an unregister function. */
  registerRefresh: (reload: () => void) => () => void;
  /**
   * Registers how `dash ctl select <widget> <key>` selects a row or card by its
   * key (a Linear id, `owner/repo#42`, a project id): select it and return
   * true, or return false when no row has that key. Returns an unregister
   * function. Optional for a widget: without one, `select` says it has nothing
   * to select.
   */
  registerSelect: (select: (key: string) => boolean) => () => void;
  /** Replaces this widget's key hints in the footer while it has focus. */
  setKeyHints: (hints: readonly KeyHint[]) => void;
  /**
   * Sets the item actions use for `{{placeholders}}`, such as the highlighted PR
   * (`{ number: 42, branch: 'fix' }`). Undefined when nothing is selected.
   */
  setSelection: (item: ActionItem | undefined) => void;
  /**
   * While true, this widget gets every key, for typing: q, r, Tab, Esc and keys
   * bound to actions included (Ctrl+C still quits). Set it back to false when
   * the text is done; dash also clears it when the widget's view goes away
   * (it crashed, became too small, or remounted with new options). It is the
   * same function for as long as the widget's cell lives.
   */
  setTextEntry: (active: boolean) => void;
  /** Opens an http(s) link in the default browser. Widgets never start programs themselves. */
  openUrl: (url: string) => Promise<void>;
  /** Puts text on the clipboard. */
  copy: (text: string) => Promise<void>;
  /**
   * Shows the terminal tab named `name`, or opens one in `cwd` (running `argv`,
   * else a shell). Resolves with what happened, for the widget to show; rejects
   * when the terminal cannot open tabs.
   */
  openTab: (tab: {
    name: string;
    cwd: string;
    argv?: string[];
    /** The workspace (a Herdr space; Rex ignores it) to open it in, made when missing. */
    group?: string;
  }) => Promise<string>;
  /**
   * Why `openTab` cannot work here ("Needs Rex or Herdr"), or undefined when
   * it can, so a widget can show the choice disabled before it is picked.
   */
  tabsUnavailable: () => string | undefined;
  /**
   * The terminal's tabs, for a widget that lists them (from `listTabs` in its
   * data source): show one, rename it, close it. Each rejects with the
   * terminal's message when it fails.
   */
  tabs: {
    /** Shows the tab; resolves to whether it is now on screen. */
    focus: (ref: TabRef) => Promise<boolean>;
    rename: (ref: TabRef, name: string) => Promise<void>;
    close: (ref: TabRef) => Promise<void>;
  };
  /** The project from the projects list whose `repo` is `repo` (owner/name), ignoring case. */
  findProject: (query: { repo: string }) => Project | undefined;
  /**
   * Starts work on a story (the `s` key): shows its tab, or picks the project
   * and branch, asks, and opens a tab with the coding agent. dash reports the
   * steps in the status line.
   */
  startWork: (story: Story) => void;
};

export type WidgetProps<O, D = undefined> = {
  options: O;
  focused: boolean;
  /** Inner size, inside the frame and below the title. */
  size: Size;
  ctx: WidgetCtx;
  /**
   * What the widget's data source loaded: loading, ready, empty or error.
   * Always ready with `undefined` for a widget without a data source.
   */
  data: ResourceState<D>;
  /** Loads the data again, such as after the widget changed it. Does nothing without a source. */
  reload: () => void;
};

/** The operating systems dash runs on, as `process.platform` names them. */
export const PLATFORMS = ['darwin', 'linux'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Terminal adapters a widget can require (any one of them is enough). */
export type RequiredAdapter = Exclude<AdapterId, 'none'>;

/** What a widget needs on the user's machine. dash checks it before loading data. */
export type Requirements = {
  /** Programs found on PATH, such as `gh`. */
  bins?: readonly string[];
  /** Environment variables that must be set, such as `LINEAR_API_KEY`. Credentials go here, never in options. */
  env?: readonly string[];
  /** Terminals the widget works in; any one of them is enough. */
  adapters?: readonly RequiredAdapter[];
};

/** How a widget reaches the outside world. Tests get a fixture context instead. */
export type DataContext = {
  /** Runs a program (no shell) and resolves with its stdout. Times out after 5 s. */
  exec: (
    command: string,
    args: readonly string[],
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<string>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  env: Readonly<Record<string, string | undefined>>;
  /** The terminal dash runs in, for widgets that list or open tabs. */
  adapter: TerminalAdapter;
  /** The user's projects (projects.yaml), kept up to date while dash runs. */
  projects: ProjectsStore;
};

/** Loads a widget's data. `signal` aborts when the widget reloads or goes away. */
export type DataSource<D> = {
  load: (signal: AbortSignal) => Promise<D>;
  /**
   * Tells dash when the data changed without a refresh (a file was saved):
   * calls `onChange`, and dash loads again. Returns a function that stops.
   */
  subscribe?: (onChange: () => void) => () => void;
};

/** A sample config entry for the widget, shown in docs and validated in CI. */
export type WidgetExample = {
  position: { col: number; row: number; colSpan?: number; rowSpan?: number };
  title?: string;
  /** How often to reload, as in the config: `30s`, `5m`. */
  refresh?: string;
  options?: Readonly<Record<string, unknown>>;
};

export type WidgetDef<O = unknown, D = undefined> = {
  /** kebab-case, the same as the widget's folder; what `type:` in the config names. */
  type: string;
  /** Default frame title; `title:` in the config replaces it. */
  title: string;
  /** One line: what the widget shows. */
  description: string;
  platforms: readonly Platform[];
  requires: Requirements;
  /**
   * The requirements for one configured widget, when they depend on its
   * options (say, a token per host). `requires` stays what `dash widgets` and
   * the docs list.
   */
  requiresFor?: (options: O) => Requirements;
  /** Fix hints for requirements, by name, where the built-in ones don't fit. */
  fixHints?: Readonly<Record<string, string>>;
  /** The options schema. Describe every field: the docs table comes from it. */
  options: ZodType<O>;
  example: WidgetExample;
  /**
   * Reload timing: `default` applies when the config sets no `refresh`; a
   * configured `refresh` below `min` is a config error (say, an API's rate limit).
   * Durations such as `30s` or `2m`.
   */
  refresh?: { default?: string; min?: string };
  /** Makes the data source; omit for a widget that needs no data. */
  data?: (options: O, ctx: DataContext) => DataSource<D>;
  /** Whether loaded data counts as empty. Defaults to null, undefined or an empty array. */
  isEmpty?: (data: D) => boolean;
  Component: (props: WidgetProps<O, D>) => ReactNode;
  /** Key hints shown while the widget has focus (the widget can change them with ctx.setKeyHints). */
  keyHints?: readonly KeyHint[];
  /** The widget uses arrows and h/j/k/l itself; then only Tab / Shift+Tab move focus. */
  capturesArrows?: boolean;
  /** Smallest inner size the widget can draw in; below it the frame shows "too small". */
  minSize?: Size;
};

// eslint-disable-next-line typescript/no-explicit-any -- the registry holds widgets with different option and data types
export type AnyWidgetDef = WidgetDef<any, any>;

/** Declares a widget. The options type flows from the schema into the component's props. */
export function defineWidget<O, D = undefined>(def: WidgetDef<O, D>): WidgetDef<O, D> {
  return def;
}
