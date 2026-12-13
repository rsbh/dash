import { widgetTypes as builtInTypes } from '../widgets/registry.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import { defaultConfig } from './default.js';
import { loadConfigFile, type ConfigIssue } from './load.js';
import type { ConfigLocation } from './paths.js';
import type { DashConfig } from './schema.js';
import { watchConfig } from './watch.js';

/** Where the app gets its config, and how it hears about changes. Tests pass their own. */
export type ConfigSource = {
  location: ConfigLocation;
  load: () => { ok: true; config: DashConfig } | { ok: false; issues: ConfigIssue[] };
  /** Starts watching; returns a function that stops. */
  watch?: (onChange: () => void) => () => void;
};

export function fileConfigSource(
  location: ConfigLocation,
  widgetTypes: readonly AnyWidgetDef[] = builtInTypes,
): ConfigSource {
  if (location.kind === 'none') {
    return { location, load: () => ({ ok: true, config: defaultConfig(location.suggested) }) };
  }
  return {
    location,
    load: () => loadConfigFile(location.path, widgetTypes),
    watch: (onChange) => watchConfig(location.path, onChange),
  };
}
