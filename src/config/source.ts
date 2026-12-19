import { statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { builtinCatalog, loadThemeCatalog, themeNames, type ThemeCatalog } from '../theme/load.js';
import { widgetTypes as builtInTypes } from '../widgets/registry.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import { defaultConfig } from './default.js';
import { loadConfigFile, type ConfigIssue } from './load.js';
import { CONFIG_NAMES, findConfig, type ConfigLocation } from './paths.js';
import type { DashConfig } from './schema.js';
import { watchDirectory } from './watch.js';

export type SourceResult =
  { ok: true; config: DashConfig; themes: ThemeCatalog } | { ok: false; issues: ConfigIssue[] };

/** Where the app gets its config and themes, and how it hears about changes. Tests pass their own. */
export type ConfigSource = {
  location: ConfigLocation;
  load: () => SourceResult;
  /** Starts watching; returns a function that stops. */
  watch?: (onChange: () => void) => () => void;
};

export type FileConfigSourceOptions = {
  widgetTypes?: readonly AnyWidgetDef[];
  /** Looks for a config file again; used while none exists. Defaults to the standard lookup. */
  find?: () => ConfigLocation;
};

/** The `themes/` folder next to the config file (or in the config directory when there is none yet). */
export function themesDir(location: ConfigLocation): string {
  return join(location.kind === 'file' ? dirname(location.path) : location.dir, 'themes');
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

  let location = initial;
  let onChange: (() => void) | undefined;
  let stopFile: (() => void) | undefined;
  let stopThemes: (() => void) | undefined;
  /** The inode of the themes/ folder being watched; a replaced folder has a new one. */
  let themesIno: number | undefined;
  /** While there is no config: watchers on the config folder and on the folder above it. */
  let stopWaitDir: (() => void) | undefined;
  let stopWaitParent: (() => void) | undefined;

  const stopWaiting = () => {
    stopWaitDir?.();
    stopWaitParent?.();
    stopWaitDir = stopWaitParent = undefined;
  };

  // With no config yet, a new config file (or the config folder itself) reloads, and the
  // reload finds it. The folder is watched once it exists, so creating it then saving the
  // file both count.
  const startWaiting = () => {
    if (location.kind !== 'none' || !onChange) return;
    const { dir } = location;
    stopWaitParent ??= watchDirectory(
      dirname(dir),
      onChange,
      undefined,
      (n) => n === basename(dir),
    );
    if (!stopWaitDir && statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      const names = new Set<string>(CONFIG_NAMES);
      stopWaitDir = watchDirectory(dir, onChange, undefined, (n) => names.has(n));
    }
  };

  // The config folder is watched for the config file and for themes/ itself, so creating
  // themes/ later triggers a reload, and that reload starts watching the files inside it.
  const startWatching = () => {
    if (location.kind === 'none') return startWaiting();
    stopWaiting();
    if (!onChange) return;
    const dir = themesDir(location);
    if (!stopFile) {
      const names = new Set([basename(location.path), basename(dir)]);
      stopFile = watchDirectory(dirname(location.path), onChange, undefined, (n) => names.has(n));
    }
    // fs.watch follows the folder's inode, so a removed or replaced themes/ needs a new watcher.
    const stat = statSync(dir, { throwIfNoEntry: false });
    const ino = stat?.isDirectory() ? stat.ino : undefined;
    if (ino !== themesIno) {
      stopThemes?.();
      stopThemes = ino === undefined ? undefined : watchDirectory(dir, onChange);
      themesIno = ino;
    }
  };
  const stopWatching = () => {
    stopWaiting();
    stopFile?.();
    stopThemes?.();
    stopFile = stopThemes = themesIno = undefined;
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
      const result = loadConfigFile(location.path, widgetTypes, themeNames(themes.catalog));
      return result.ok ? { ...result, themes: themes.catalog } : result;
    },
    watch(listener) {
      onChange = listener;
      startWatching();
      return () => {
        stopWatching();
        onChange = undefined;
      };
    },
  };
}

export { builtinCatalog };
