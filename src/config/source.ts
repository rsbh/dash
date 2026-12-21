import { statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { builtinCatalog, loadThemeCatalog, themeNames, type ThemeCatalog } from '../theme/load.js';
import { widgetTypes as builtInTypes } from '../widgets/registry.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import {
  loadUserWidgets,
  userWidgetsDir,
  type UserWidgetProblem,
  type UserWidgets,
} from '../user-widgets/load.js';
import { defaultConfig } from './default.js';
import { loadConfigFile, type ConfigIssue } from './load.js';
import { CONFIG_NAMES, findConfig, type ConfigLocation } from './paths.js';
import type { DashConfig } from './schema.js';
import { watchDirectory } from './watch.js';

export type SourceResult =
  | {
      ok: true;
      config: DashConfig;
      themes: ThemeCatalog;
      /** The widget types the config was checked against: built-in and user. */
      widgetTypes?: readonly AnyWidgetDef[];
    }
  | { ok: false; issues: ConfigIssue[] };

/** Where the app gets its config and themes, and how it hears about changes. Tests pass their own. */
export type ConfigSource = {
  location: ConfigLocation;
  load: () => SourceResult;
  /**
   * Does the slow part of a load (importing user widgets), for `load` to use.
   * Called before the first load and before a reload; `watch` calls it itself.
   */
  prepare?: () => Promise<void>;
  /** Starts watching; returns a function that stops. */
  watch?: (onChange: () => void) => () => void;
};

export type FileConfigSourceOptions = {
  widgetTypes?: readonly AnyWidgetDef[];
  /** Looks for a config file again; used while none exists. Defaults to the standard lookup. */
  find?: () => ConfigLocation;
  /** Loads the user widgets in a folder. Defaults to importing them. */
  loadWidgets?: (dir: string, builtins: readonly AnyWidgetDef[]) => Promise<UserWidgets>;
};

/** The folder the config file is in (or would be, while there is none yet). */
const configDir = (location: ConfigLocation) =>
  location.kind === 'file' ? dirname(location.path) : location.dir;

/** The `themes/` folder next to the config file (or in the config directory when there is none yet). */
export function themesDir(location: ConfigLocation): string {
  return join(configDir(location), 'themes');
}

/** The `widgets/` folder of user widgets next to the config file. */
export function widgetsDir(location: ConfigLocation): string {
  return userWidgetsDir(configDir(location));
}

/** How a config that names a user widget which did not load reports it. */
export function brokenWidgetMessage(problem: UserWidgetProblem): string {
  return `user widget ${problem.type} did not load (${problem.file}): ${problem.message}`;
}

/** A folder's inode; undefined when it is missing, not a folder, or cannot be read. */
function dirIno(path: string): number | undefined {
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    return stat?.isDirectory() ? stat.ino : undefined;
  } catch {
    // Watching is best effort: loading reports what is wrong with the folder.
    return undefined;
  }
}

/**
 * Loads custom themes, then the config (whose `theme:` must name one of them
 * or a built-in). While there is no config file, every load (for example `R`)
 * looks for one again and shows the default layout until it appears. Once
 * found, the file is loaded and watched from then on, along with `themes/`.
 */
export function fileConfigSource(
  initial: ConfigLocation,
  options: FileConfigSourceOptions = {},
): ConfigSource {
  const widgetTypes = options.widgetTypes ?? builtInTypes;
  const find = options.find ?? (() => findConfig());
  const loadWidgets =
    options.loadWidgets ?? ((dir, builtins) => loadUserWidgets(dir, { builtins }));
  /** The user widgets from the last prepare. */
  let user: UserWidgets = { widgets: [], problems: [] };
  /** Counts prepares, so a slow one that finishes after a newer one is dropped. */
  let prepared = 0;
  const prepare = async () => {
    const run = ++prepared;
    const loaded = await loadWidgets(widgetsDir(location), widgetTypes);
    if (run === prepared) user = loaded;
  };

  let location = initial;
  let onChange: (() => void) | undefined;
  let stopFile: (() => void) | undefined;
  let stopThemes: (() => void) | undefined;
  /** The inode of the themes/ folder being watched; a replaced folder has a new one. */
  let themesIno: number | undefined;
  let stopWidgets: (() => void) | undefined;
  let widgetsIno: number | undefined;
  /**
   * While there is no config: watchers on the config folder, on its nearest existing
   * ancestor, and on the folder above that one.
   */
  let stopWaitDir: (() => void) | undefined;
  let waitDirIno: number | undefined;
  let stopWaitAncestor: (() => void) | undefined;
  let waitAncestor: string | undefined;

  const stopWaiting = () => {
    stopWaitDir?.();
    stopWaitAncestor?.();
    stopWaitDir = stopWaitAncestor = waitDirIno = waitAncestor = undefined;
  };

  // With no config yet, a new config file, or any folder on the way to it, reloads, and the
  // reload looks for the file and moves the watchers on. The config folder is watched once
  // it exists (again whenever the folder above sees it change); until then, the nearest
  // folder above it that does.
  const startWaiting = () => {
    if (location.kind !== 'none' || !onChange || location.dir === '') return;
    const { dir } = location;
    const ino = dirIno(dir);
    if (ino !== waitDirIno) {
      stopWaitDir?.();
      const names = new Set<string>(CONFIG_NAMES);
      stopWaitDir =
        ino === undefined
          ? undefined
          : watchDirectory(dir, onChange, undefined, (n) => names.has(n));
      waitDirIno = ino;
    }
    let child = dir;
    let ancestor = dirname(dir);
    while (ancestor !== child && dirIno(ancestor) === undefined) {
      child = ancestor;
      ancestor = dirname(ancestor);
    }
    const key = `${ancestor}\0${dirIno(ancestor)}`;
    if (key !== waitAncestor) {
      stopWaitAncestor?.();
      const next = basename(child);
      const changed = onChange;
      // The config folder came, went or was replaced: watch it afresh on the reload. Its
      // inode cannot tell (Linux often gives a recreated folder the same number).
      const onFolder = () => {
        stopWaitDir?.();
        stopWaitDir = waitDirIno = undefined;
        changed();
      };
      // The watched folder itself can go too (a watcher on it then hears nothing more): the
      // folder above it hears that, and every waiting watcher starts over.
      const onAbove = () => {
        stopWaiting();
        changed();
      };
      const above = dirname(ancestor);
      const watchers = [
        watchDirectory(ancestor, onFolder, undefined, (n) => n === next),
        above === ancestor
          ? () => {}
          : watchDirectory(above, onAbove, undefined, (n) => n === basename(ancestor)),
      ];
      stopWaitAncestor = () => {
        for (const stop of watchers) stop();
      };
      waitAncestor = key;
    }
  };

  // The config folder is watched for the config file and for themes/ itself, so creating
  // themes/ later triggers a reload, and that reload starts watching the files inside it.
  const startWatching = () => {
    if (location.kind === 'none') return startWaiting();
    stopWaiting();
    if (!onChange) return;
    const dir = themesDir(location);
    const widgets = widgetsDir(location);
    if (!stopFile) {
      const names = new Set([basename(location.path), basename(dir), basename(widgets)]);
      stopFile = watchDirectory(dirname(location.path), onChange, undefined, (n) => names.has(n));
    }
    // fs.watch follows the folder's inode, so a removed or replaced themes/ needs a new watcher.
    const ino = dirIno(dir);
    if (ino !== themesIno) {
      stopThemes?.();
      stopThemes = ino === undefined ? undefined : watchDirectory(dir, onChange);
      themesIno = ino;
    }
    // widgets/ holds a folder per widget: watch it all the way down.
    const wIno = dirIno(widgets);
    if (wIno !== widgetsIno) {
      stopWidgets?.();
      stopWidgets =
        wIno === undefined
          ? undefined
          : watchDirectory(widgets, onChange, undefined, undefined, true);
      widgetsIno = wIno;
    }
  };
  const stopWatching = () => {
    stopWaiting();
    stopFile?.();
    stopThemes?.();
    stopWidgets?.();
    stopFile = stopThemes = themesIno = stopWidgets = widgetsIno = undefined;
  };

  return {
    get location() {
      return location;
    },
    load() {
      if (location.kind === 'none') {
        const found = find();
        if (found.kind === 'file') location = found;
      }
      startWatching();
      const themes = loadThemeCatalog(themesDir(location));
      if (!themes.ok) return themes;
      if (location.kind === 'none') {
        return { ok: true, config: defaultConfig(location.suggested), themes: themes.catalog };
      }
      const types = [...widgetTypes, ...user.widgets.map((w) => w.def)];
      const broken = new Map(user.problems.map((p) => [p.type, brokenWidgetMessage(p)]));
      const result = loadConfigFile(location.path, types, themeNames(themes.catalog), broken);
      return result.ok ? { ...result, themes: themes.catalog, widgetTypes: types } : result;
    },
    prepare,
    watch(listener) {
      // A change may be to a widget: load the widgets again before the listener reloads.
      onChange = () => {
        void prepare().then(listener, listener);
      };
      startWatching();
      // A config saved between the first load and now made no event: look once more.
      if (location.kind === 'none' && find().kind === 'file') onChange();
      return () => {
        stopWatching();
        onChange = undefined;
      };
    },
  };
}

export { builtinCatalog };
