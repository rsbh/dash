import { copyCommand, isWebUrl, openCommand } from './commands.js';
import { run } from './run.js';

type Env = Readonly<Record<string, string | undefined>>;

/** What dash does for a widget that cannot run programs itself. */
export type WidgetSystem = {
  /** Opens an http(s) link in the default browser. */
  openUrl: (url: string) => Promise<void>;
  /** Puts text on the clipboard. */
  copy: (text: string) => Promise<void>;
};

/**
 * The real one. In tests this module is replaced by one that fails (see
 * test/setup.ts): tests pass their own WidgetSystem.
 */
export function createSystem(
  env: Env = process.env,
  platform: string = process.platform,
): WidgetSystem {
  return {
    openUrl: async (url) => {
      if (!isWebUrl(url)) throw new Error(`Not a web link: ${url}`);
      await run(openCommand(url, platform), env);
    },
    copy: (text) => run(copyCommand(platform), env, text),
  };
}
