import type { AdapterId } from './types.js';

type Env = Record<string, string | undefined>;

/** `auto` detects; the others force an adapter. */
export type AdapterSetting = AdapterId | 'auto';

/**
 * Detectors in order. The innermost multiplexer wins, so Rex comes first: a
 * Rex pane inside a Herdr terminal sets REX_BLOCK itself. To add a terminal
 * (tmux: TMUX, Warp: TERM_PROGRAM=WarpTerminal), add a detector here and an
 * adapter file (see docs/terminal-adapters.md).
 */
export const DETECTORS: readonly { id: AdapterId; detect: (env: Env) => boolean }[] = [
  { id: 'rex', detect: (env) => Boolean(env.REX_BLOCK) },
  { id: 'herdr', detect: (env) => Boolean(env.HC_TERMINAL_ID) },
];

export function detectAdapter(env: Env, setting: AdapterSetting = 'auto'): AdapterId {
  if (setting !== 'auto') return setting;
  return DETECTORS.find((d) => d.detect(env))?.id ?? 'none';
}
