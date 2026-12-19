import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { CliError } from '../cli/errors.js';
import { parseJson, type Exec } from '../terminal/exec.js';
import { StepRunner } from './steps.js';

type Env = Record<string, string | undefined>;

/** The label of the tab dash runs in. */
export const HOME_TAB = 'home';
/** The key setup suggests: the user's prefix, then h. */
export const HOME_KEY = 'ctrl+w>h';

export type RexSetupDeps = {
  exec: Exec;
  env: Env;
  /** How to start dash: the program and its arguments. */
  dashArgv: readonly string[];
  home?: string;
};

type RexWindows = {
  session_id: string;
  windows: {
    window_id: string;
    label?: string;
    layers?: { blocks?: { block_id: string }[] }[];
  }[];
};
type RexProcess = { foreground?: { name?: string; path?: string } };

/** Every Rex call setup makes: none may start a server just to set it up. */
export const NO_AUTOSTART = '--autostart=false';

/** What dash runs as: its program (node, bun, or the dash binary), or `dash` itself. */
function isDash(process: RexProcess, dashArgv: readonly string[]): boolean {
  const ours = new Set(['dash', basename(dashArgv[0] ?? 'dash')]);
  const running = process.foreground;
  return [running?.name, running?.path && basename(running.path)].some(
    (name) => name !== undefined && ours.has(name),
  );
}

/** The init.lua line that jumps to the first tab, where setup puts home. */
export const homeBindSnippet = () =>
  `rex.bind("${HOME_KEY}", "client.tab.goto", { index = 1 }) -- dash home tab`;

/**
 * `dash setup rex`: a tab named `home` running dash, first in the session
 * (the one dash runs in, or Rex's default), and a key snippet to jump to it.
 */
export async function setupRex(print: boolean, deps: RexSetupDeps): Promise<StepRunner> {
  const { exec } = deps;
  const runner = new StepRunner(exec, print);
  try {
    await exec('rex', [NO_AUTOSTART, 'whoami']);
  } catch (error) {
    throw new CliError(
      'not_reachable',
      `Rex could not be reached: open Rex and try again (${(error as Error).message})`,
    );
  }
  const session = parseJson<RexWindows>(
    await exec('rex', [NO_AUTOSTART, 'window', 'ls', '--json', '--short=false']),
    '`rex window ls`',
  );
  const sessionArg = `--session=${session.session_id}`;
  const index = session.windows.findIndex((w) => w.label === HOME_TAB);
  let id: string;
  if (index !== -1) {
    const tab = session.windows[index]!;
    id = tab.window_id;
    // The label alone could be anyone's tab: reuse it only when it runs dash.
    const block = tab.layers?.flatMap((l) => l.blocks ?? [])[0]?.block_id;
    const running = block
      ? await exec('rex', [
          NO_AUTOSTART,
          'do',
          `--block=${block}`,
          '--json',
          'com.superlogical.terminal.process',
        ])
          .then((text) => parseJson<RexProcess>(text, 'the home tab'))
          .catch(() => undefined)
      : undefined;
    if (!running || !isDash(running, deps.dashArgv)) {
      const what = running?.foreground?.name;
      throw new CliError(
        'home_tab_taken',
        `There is already a ${HOME_TAB} tab, and it ${what ? `runs ${what}` : 'may not run dash'}, not dash: close or rename it, then run setup again`,
      );
    }
    runner.note(`Use the ${HOME_TAB} tab already running dash (${id})`);
  } else {
    const output = await runner.run(`Open a tab named ${HOME_TAB} running dash`, 'rex', [
      NO_AUTOSTART,
      'window',
      'new',
      sessionArg,
      '--json',
      '--focus=false',
      `--cwd=${deps.home ?? homedir()}`,
      HOME_TAB,
      '--',
      ...deps.dashArgv,
    ]);
    if (output === undefined) id = HOME_TAB;
    else {
      const created = parseJson<{ window_id?: string }>(output, '`rex window new`').window_id;
      if (!created) throw new CliError('bad_output', '`rex window new` returned no window');
      id = created;
    }
  }
  if (index === 0) runner.note(`The ${HOME_TAB} tab is already first`);
  else {
    await runner.run(`Move the ${HOME_TAB} tab to the front`, 'rex', [
      NO_AUTOSTART,
      'window',
      'move',
      sessionArg,
      '--index=1',
      '--',
      id,
    ]);
  }
  runner.snippet(
    `A key to jump to the ${HOME_TAB} tab (add it yourself; setup never edits init.lua)`,
    join(deps.home ?? homedir(), '.config/rex/init.lua'),
    homeBindSnippet(),
  );
  return runner;
}
