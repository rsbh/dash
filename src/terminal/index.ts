import { detectAdapter, type AdapterSetting } from './detect.js';
import { createExec, type BinaryPaths, type Exec } from './exec.js';
import { createHerdrAdapter } from './herdr.js';
import { createNoneAdapter } from './none.js';
import { createRexAdapter } from './rex.js';
import type { AdapterId, TerminalAdapter } from './types.js';

type Env = Record<string, string | undefined>;

export function createAdapter(
  id: AdapterId,
  options: { env?: Env; bin?: BinaryPaths; exec?: Exec } = {},
): TerminalAdapter {
  const env = options.env ?? process.env;
  const exec = options.exec ?? createExec({ configured: options.bin, env });
  switch (id) {
    case 'rex':
      return createRexAdapter(exec, env);
    case 'herdr':
      return createHerdrAdapter(exec, env);
    case 'none':
      return createNoneAdapter();
  }
}

/**
 * A factory for the app: `--terminal` (when given) wins over the config's
 * `terminal.adapter`, which wins over detection.
 */
export function terminalFactory(override?: AdapterSetting, env: Env = process.env, exec?: Exec) {
  return (settings: { adapter?: AdapterSetting; bin?: BinaryPaths } = {}) =>
    terminalAdapter({ ...settings, adapter: override ?? settings.adapter }, env, exec);
}

/** The adapter for the terminal dash runs in, or the one the config forces. */
export function terminalAdapter(
  settings: { adapter?: AdapterSetting; bin?: BinaryPaths } = {},
  env: Env = process.env,
  exec?: Exec,
): TerminalAdapter {
  return createAdapter(detectAdapter(env, settings.adapter), { env, bin: settings.bin, exec });
}
