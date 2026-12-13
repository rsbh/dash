import { parseJson, type Exec } from './exec.js';
import {
  allCapabilities,
  TerminalError,
  type OpenTabOptions,
  type SplitOptions,
  type TabInfo,
  type TerminalAdapter,
} from './types.js';

type Env = Record<string, string | undefined>;

type HerdrTerminal = {
  terminal: string;
  pane: string;
  status?: string | null;
  app?: string | null;
};
type HerdrLs = {
  spaces: {
    id: string;
    name: string | null;
    active: boolean;
    tabs: { id: string; name: string; active: boolean; terminals: HerdrTerminal[] }[];
  }[];
};
type HcLs = { terminals: { address: string; cwd?: string }[] };

/** Drops unset values: Herdr treats an explicit null as "use the default" anyway. */
const payload = (value: Record<string, unknown>) =>
  JSON.stringify(Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)));

/** One `herdr-app do` call: the command and one JSON argument, so nothing needs escaping. */
const doArgs = (command: string, args: Record<string, unknown>) => ['do', command, payload(args)];

/**
 * `pane.split` has no folder argument, so a split with a cwd runs a tiny sh
 * script that changes directory and then execs the program (or a shell). The
 * folder and the program stay separate arguments; nothing is parsed by sh.
 */
const IN_FOLDER =
  'cd -- "$1" || exit 1; shift; [ "$#" -gt 0 ] || set -- "${SHELL:-/bin/sh}"; exec "$@"';

export function splitArgv(cwd: string | undefined, argv: readonly string[] | undefined) {
  if (cwd === undefined) return argv?.length ? [...argv] : undefined;
  return ['/bin/sh', '-c', IN_FOLDER, 'dash-split', cwd, ...(argv ?? [])];
}

/** The argv of each Herdr call. Exported for tests. */
export const herdrArgs = {
  openTab: (o: OpenTabOptions) =>
    doArgs('tab.new', {
      name: o.name,
      folder: o.cwd,
      argv: o.argv?.length ? o.argv : undefined,
      focus: o.focus === false ? false : undefined,
    }),
  /** Herdr splits right or down; left and above are a split followed by a swap. */
  split: (pane: string, o: SplitOptions) =>
    doArgs('pane.split', {
      direction: o.direction === 'above' || o.direction === 'below' ? 'down' : 'right',
      pane,
      argv: splitArgv(o.cwd, o.argv),
    }),
  swap: (pane: string, direction: 'left' | 'up') => doArgs('pane.swap', { pane, direction }),
  focusPane: (terminal: string) => doArgs('pane.focus', { terminal }),
  focusTab: (id: string) => doArgs('tab.select', { id }),
  showSpace: (id: string) => doArgs('space.select', { id }),
  rename: (id: string, name: string) => doArgs('tab.rename', { id, name }),
  close: (id: string) => doArgs('tab.close', { id, confirmed: true }),
  send: (terminal: string, text: string) => ['send', '--', terminal, text],
  ls: () => ['ls'],
  terminals: () => ['ls', '--json'],
};

/** Parses `herdr-app ls`, adding each terminal's folder from `hc ls --json`. Exported for tests. */
export function parseHerdrTabs(lsText: string, hcText?: string): TabInfo[] {
  const ls = parseJson<HerdrLs>(lsText, '`herdr-app ls`');
  const cwds = new Map<string, string | undefined>();
  if (hcText !== undefined) {
    for (const t of parseJson<HcLs>(hcText, '`hc ls`').terminals) cwds.set(t.address, t.cwd);
  }
  return ls.spaces.flatMap((space) =>
    space.tabs.map((tab) => ({
      ref: { kind: 'tab' as const, adapter: 'herdr' as const, id: tab.id, group: space.id },
      name: tab.name,
      group: space.name ?? '',
      active: space.active && tab.active,
      panes: tab.terminals.map((t) => ({
        ref: {
          kind: 'pane' as const,
          adapter: 'herdr' as const,
          id: t.terminal,
          tab: tab.id,
          group: space.id,
        },
        cwd: cwds.get(t.terminal),
        program: t.app ?? undefined,
        agentStatus: t.status ?? undefined,
      })),
    })),
  );
}

type Created = { pane?: string; terminal?: string; tab?: string };

/**
 * Herdr, through `herdr-app do` (the window: tabs, panes) and `hc` (the
 * terminals: typing). Pane refs are terminal addresses such as `t7`.
 */
export function createHerdrAdapter(exec: Exec, env: Env): TerminalAdapter {
  const self = () => {
    if (!env.HC_TERMINAL_ID) {
      throw new TerminalError('failed', 'HC_TERMINAL_ID is not set: is dash running in Herdr?');
    }
    return env.HC_TERMINAL_ID;
  };
  const ls = async () => exec('herdrApp', herdrArgs.ls());

  /** The pane showing dash's own terminal. */
  const ownPane = async () => {
    const terminal = self();
    const spaces = parseJson<HerdrLs>(await ls(), '`herdr-app ls`').spaces;
    const pane = spaces
      .flatMap((s) => s.tabs.flatMap((t) => t.terminals))
      .find((t) => t.terminal === terminal)?.pane;
    if (!pane)
      throw new TerminalError('failed', `dash's terminal ${terminal} is not in the Herdr window`);
    return pane;
  };

  const listTabs = async () => {
    const [lsText, hcText] = await Promise.all([
      ls(),
      exec('hc', herdrArgs.terminals()).catch(() => undefined),
    ]);
    return parseHerdrTabs(lsText, hcText);
  };

  return {
    id: 'herdr',
    supports: allCapabilities(true),
    async openTab(options) {
      const result = parseJson<Created>(
        await exec('herdrApp', herdrArgs.openTab(options)),
        '`tab.new`',
      );
      if (!result.terminal) throw new TerminalError('bad_output', '`tab.new` returned no terminal');
      return { kind: 'pane', adapter: 'herdr', id: result.terminal, tab: result.tab };
    },
    async split(options) {
      const result = parseJson<Created>(
        await exec('herdrApp', herdrArgs.split(await ownPane(), options)),
        '`pane.split`',
      );
      if (!result.terminal || !result.pane) {
        throw new TerminalError('bad_output', '`pane.split` returned no pane');
      }
      if (options.direction === 'left' || options.direction === 'above') {
        await exec(
          'herdrApp',
          herdrArgs.swap(result.pane, options.direction === 'left' ? 'left' : 'up'),
        );
      }
      await exec(
        'herdrApp',
        herdrArgs.focusPane(options.focus === false ? self() : result.terminal),
      );
      return { kind: 'pane', adapter: 'herdr', id: result.terminal };
    },
    async send(ref, text) {
      await exec('hc', herdrArgs.send(ref.id, text));
    },
    async focus(ref) {
      // Herdr has one window, and these commands show what they focus.
      if (ref.kind === 'pane') {
        await exec('herdrApp', herdrArgs.focusPane(ref.id));
        return true;
      }
      if (ref.group) await exec('herdrApp', herdrArgs.showSpace(ref.group));
      await exec('herdrApp', herdrArgs.focusTab(ref.id));
      return true;
    },
    listTabs,
    async findTab(name) {
      return (await listTabs()).find((t) => t.name === name);
    },
    async renameTab(ref, name) {
      await exec('herdrApp', herdrArgs.rename(ref.id, name));
    },
    async closeTab(ref) {
      await exec('herdrApp', herdrArgs.close(ref.id));
    },
  };
}
