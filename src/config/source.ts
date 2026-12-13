import { widgetTypes as builtInTypes } from '../widgets/registry.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import { defaultConfig } from './default.js';
import { loadConfigFile, type ConfigIssue } from './load.js';
import { findConfig, type ConfigLocation } from './paths.js';
import type { DashConfig } from './schema.js';
import { watchConfig } from './watch.js';

/** Where the app gets its config, and how it hears about changes. Tests pass their own. */
export type ConfigSource = {
  location: ConfigLocation;
  load: () => { ok: true; config: DashConfig } | { ok: false; issues: ConfigIssue[] };
  /** Starts watching; returns a function that stops. */
  watch?: (onChange: () => void) => () => void;
};

export type FileConfigSourceOptions = {
  widgetTypes?: readonly AnyWidgetDef[];
  /** Looks for a config file again; used while none exists. Defaults to the standard lookup. */
  find?: () => ConfigLocation;
  watchFile?: typeof watchConfig;
};

/**
 * A config source backed by files. While there is no config file, every load
 * (for example `R`) looks for one again and shows the default layout until it
 * appears. Once found, the file is loaded and watched from then on.
 */
export function fileConfigSource(
  initial: ConfigLocation,
  options: FileConfigSourceOptions = {},
): ConfigSource {
  const widgetTypes = options.widgetTypes ?? builtInTypes;
  const find = options.find ?? (() => findConfig());
  const watchFile = options.watchFile ?? watchConfig;

  let location = initial;
  let onChange: (() => void) | undefined;
  let stopWatching: (() => void) | undefined;

  const startWatching = () => {
    if (location.kind !== 'file' || !onChange || stopWatching) return;
    stopWatching = watchFile(location.path, onChange);
  };

  const source: ConfigSource = {
    get location() {
      return location;
    },
    load() {
      if (location.kind === 'none') {
        const found = find();
        if (found.kind === 'file') {
          location = found;
          startWatching();
        }
      }
      if (location.kind === 'none') {
        return { ok: true, config: defaultConfig(location.suggested) };
      }
      return loadConfigFile(location.path, widgetTypes);
    },
    watch(listener) {
      onChange = listener;
      startWatching();
      return () => {
        stopWatching?.();
        stopWatching = undefined;
        onChange = undefined;
      };
    },
  };
  return source;
}
