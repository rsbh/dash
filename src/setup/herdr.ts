import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliError } from '../cli/errors.js';
import { parseJson, type Exec } from '../terminal/exec.js';
import {
  dashTerminalIn,
  dockPanel,
  HOME_LAYOUT,
  HOME_STACK,
  homeStack,
  LayoutError,
  PANEL_LAYOUT,
  DASH_NODE,
  type LayoutNode,
  type PanelSide,
} from './herdr-layout.js';
import { StepRunner } from './steps.js';

type Env = Record<string, string | undefined>;

/** The name of the persistent terminal dash runs in. */
export const DASH_TERMINAL = 'dash';

export type HerdrMode = { kind: 'panel'; side: PanelSide } | { kind: 'home' };

export type HerdrSetupDeps = {
  exec: Exec;
  env: Env;
  /** How to start dash: the program and its arguments. */
  dashArgv: readonly string[];
  home?: string;
  /** Reads a layout file; defaults to the file in Herdr's home folder. */
  readLayout?: (name: string) => Promise<LayoutNode>;
  /** Whether a layout file exists. */
  layoutExists?: (name: string) => Promise<boolean>;
};

export type SetupOptions = { force: boolean; print: boolean };

type HerdrStatus = { layout?: string };
type HcList = { terminals: { address: string; name?: string; state?: string }[] };

/** Herdr's home folder, where layouts live. */
export function herdrHome(env: Env, home = homedir()): string {
  return env.HERDR_APP_HOME || join(home, '.config/herdr-app');
}

/** One `herdr-app do` call with one JSON argument, so nothing needs escaping. */
export const herdrDo = (command: string, args: Record<string, unknown>) => [
  'do',
  command,
  JSON.stringify(args),
];

/** The keys.json lines that switch the home view, for the layout setup makes. */
const selectChild = (child: string) =>
  JSON.stringify({ command: 'layout.select', args: { stack: HOME_STACK, child } });

export function homeKeysSnippet(tabs: string): string {
  return [
    `"layout:${HOME_LAYOUT}": {`,
    `  "cmd-shift-h": ${selectChild(DASH_NODE)},`,
    `  "cmd-shift-t": ${selectChild(tabs)}`,
    '}',
  ].join('\n');
}

/** Asks the Herdr window what it shows; fails with exit 1 when it does not answer. */
async function reachHerdr(exec: Exec): Promise<HerdrStatus> {
  try {
    return parseJson<HerdrStatus>(await exec('herdrApp', ['status']), '`herdr-app status`');
  } catch (error) {
    throw new CliError(
      'not_reachable',
      `The Herdr window could not be reached: open Herdr and try again (${(error as Error).message})`,
    );
  }
}

/** The address of the live terminal named `dash`, or undefined. */
async function findDashTerminal(exec: Exec): Promise<string | undefined> {
  const list = parseJson<HcList>(await exec('hc', ['ls', '--json']), '`hc ls`');
  return list.terminals.find((t) => t.name === DASH_TERMINAL && (t.state ?? 'live') === 'live')
    ?.address;
}

/**
 * Makes sure a terminal named `dash` runs dash, kept alive on its own (no
 * parent, recovered after a core restart). Returns its address, or a
 * placeholder when printing.
 */
async function ensureDashTerminal(runner: StepRunner, exec: Exec, deps: HerdrSetupDeps) {
  const found = await findDashTerminal(exec);
  if (found) {
    runner.note(`Use the running dash terminal (${found})`);
    return found;
  }
  const output = await runner.run(`Start dash in a Herdr terminal named ${DASH_TERMINAL}`, 'hc', [
    'run',
    '--bg',
    '--json',
    '--name',
    DASH_TERMINAL,
    '--no-parent',
    '--keep',
    '--cwd',
    deps.home ?? homedir(),
    '--',
    ...deps.dashArgv,
  ]);
  if (output === undefined) return `<${DASH_TERMINAL}>`;
  const address = parseJson<{ address?: string }>(output, '`hc run`').address;
  if (!address) throw new CliError('bad_output', '`hc run` did not say which terminal it started');
  return address;
}

/**
 * `dash setup herdr`: dash in a persistent terminal, shown in a new layout
 * made from the current one (docked panel, or a home view). The user's own
 * layouts are only read.
 */
export async function setupHerdr(
  mode: HerdrMode,
  options: SetupOptions,
  deps: HerdrSetupDeps,
): Promise<StepRunner> {
  const { exec } = deps;
  const layouts = join(herdrHome(deps.env, deps.home), 'layouts');
  const readLayout =
    deps.readLayout ??
    (async (name: string) =>
      parseJson<LayoutNode>(await readFile(join(layouts, `${name}.json`), 'utf8'), `${name}.json`));
  const layoutExists =
    deps.layoutExists ??
    ((name: string) =>
      access(join(layouts, `${name}.json`)).then(
        () => true,
        () => false,
      ));
  const runner = new StepRunner(exec, options.print);
  const status = await reachHerdr(exec);
  const target = mode.kind === 'panel' ? PANEL_LAYOUT : HOME_LAYOUT;

  if ((await layoutExists(target)) && !options.force) {
    const address = await ensureDashTerminal(runner, exec, deps);
    const shown = dashTerminalIn(await readLayout(target).catch((): LayoutNode => ({})));
    if (shown === undefined) {
      // A setup cut short (layout.clone ran, layout.set did not) leaves a copy without dash.
      runner.note(
        `${target} has no dash in it (an earlier setup did not finish): run again with --force to rebuild it`,
      );
    } else if (shown !== address && !options.print) {
      runner.note(
        `${target} shows terminal ${shown}, not the dash terminal (${address}): run again with --force to rebuild it`,
      );
    }
    await runner.run(`Show the ${target} layout (it exists; --force rebuilds it)`, 'herdrApp', [
      ...herdrDo('layout.switch', { name: target }),
    ]);
    if (mode.kind === 'home') {
      runner.snippet(
        'Keys to switch the home view (add them yourself; setup never edits keys.json)',
        join(herdrHome(deps.env, deps.home), 'keys.json'),
        homeKeysSnippet(await homeTabsId(readLayout, target)),
      );
    }
    return runner;
  }

  const source = status.layout;
  if (!source) throw new CliError('bad_output', '`herdr-app status` did not name the layout');
  if (source === PANEL_LAYOUT || source === HOME_LAYOUT) {
    throw new CliError(
      'setup_layout_shown',
      `Herdr shows ${source}, which setup made: switch to your own layout first (cmd-shift-l), then run setup again`,
    );
  }
  const tree = await readLayout(source).catch((error: Error) => {
    throw new CliError(
      'layout_unreadable',
      `Could not read the ${source} layout: ${error.message}`,
    );
  });
  const build = (terminal: string) => {
    try {
      return mode.kind === 'panel'
        ? { tree: dockPanel(tree, mode.side, terminal), tabs: '' }
        : homeStack(tree, terminal);
    } catch (error) {
      if (error instanceof LayoutError) {
        throw new CliError(
          'layout_unsupported',
          `Cannot change the ${source} layout: ${error.message}`,
        );
      }
      throw error;
    }
  };
  // Check the layout before starting anything.
  build('t0');
  const address = await ensureDashTerminal(runner, exec, deps);
  const built = build(address);

  if (await layoutExists(target)) {
    await runner.run(`Show ${target}, to rebuild it`, 'herdrApp', [
      ...herdrDo('layout.switch', { name: target }),
    ]);
  } else {
    await runner.run(
      `Copy your ${source} layout as ${target} and show it (${source} is not changed)`,
      'herdrApp',
      [...herdrDo('layout.clone', { name: source, as: target })],
    );
  }
  const where = mode.kind === 'panel' ? `docked ${mode.side}` : 'in a stack with the tabs';
  // layout.set changes whichever layout is shown: make sure it is still ours. (Herdr has no
  // way to name the layout, so a switch in between this check and the set can still slip by.)
  if (!options.print) {
    const now = (await reachHerdr(exec)).layout;
    if (now !== target) {
      throw new CliError(
        'layout_switched',
        `Herdr now shows ${now ?? 'another layout'}, not ${target}, so setup stopped before changing it: run setup again`,
      );
    }
  }
  await runner.run(
    `Put dash (${address}) ${where} in ${target}`,
    'herdrApp',
    [...herdrDo('layout.set', { layout: built.tree })],
    `herdr-app do layout.set '<the ${source} tree, with dash ${where}>'`,
  );
  if (mode.kind === 'home') {
    runner.snippet(
      'Keys to switch the home view (add them yourself; setup never edits keys.json)',
      join(herdrHome(deps.env, deps.home), 'keys.json'),
      homeKeysSnippet(built.tabs),
    );
  }
  return runner;
}

/** The id of the tab-area child in an existing home layout's stack. */
const findHomeStack = (node: LayoutNode): LayoutNode | undefined =>
  node.id === HOME_STACK ? node : (node.children ?? []).map(findHomeStack).find(Boolean);

async function homeTabsId(
  readLayout: (name: string) => Promise<LayoutNode>,
  name: string,
): Promise<string> {
  const stack = await readLayout(name).then(findHomeStack, () => undefined);
  const tabs = stack?.children?.find((c) => c.id !== DASH_NODE)?.id;
  return typeof tabs === 'string' ? tabs : 'main';
}
