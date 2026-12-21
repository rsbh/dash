import { parseJson, type Exec } from './exec.js';
import {
  allCapabilities,
  TerminalError,
  type OpenTabOptions,
  type SplitDirection,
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
type HcGet = { cols?: number; rows?: number };

/** How far the first resize moves the border, to learn how many pixels a cell is. */
export const PROBE_PX = 100;

/** The way to move a new pane's border to grow it, by where the pane is. */
const GROW: Record<SplitDirection, 'left' | 'right' | 'up' | 'down'> = {
  right: 'left',
  left: 'right',
  below: 'up',
  above: 'down',
};
const SHRINK = { left: 'right', right: 'left', up: 'down', down: 'up' } as const;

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
  /** A tab in the shown space, or in the space with id `space` (shown unless focus is false). */
  openTab: (o: OpenTabOptions, space?: string) =>
    doArgs('tab.new', {
      name: o.name,
      space,
      folder: o.cwd,
      argv: o.argv?.length ? o.argv : undefined,
      focus: o.focus === false ? false : undefined,
    }),
  /** A space named after the workspace, whose first tab is the one asked for. */
  openSpace: (group: string, o: OpenTabOptions) =>
    doArgs('space.new', {
      name: group,
      folder: o.cwd,
      tab: o.name,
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
  resize: (pane: string, direction: 'left' | 'right' | 'up' | 'down', px: number) =>
    doArgs('pane.resize', { direction, pane, px }),
  size: (terminal: string) => ['get', terminal, '--json'],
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

type Created = { pane?: string; terminal?: string; tab?: string; space?: string };

/**
 * Herdr, through `herdr-app do` (the window: tabs, panes) and `hc` (the
 * terminals: typing). Pane refs are terminal addresses such as `t7`.
 */
export function createHerdrAdapter(
  exec: Exec,
  env: Env,
  deps: { sleep?: (ms: number) => Promise<void> } = {},
): TerminalAdapter {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const self = () => {
    if (!env.HC_TERMINAL_ID) {
      throw new TerminalError('failed', 'HC_TERMINAL_ID is not set: is dash running in Herdr?');
    }
    return env.HC_TERMINAL_ID;
  };
  const ls = async () => exec('herdrApp', herdrArgs.ls());
  /**
   * Opens into one workspace, one at a time, from any caller of this adapter (widgets,
   * start work): the second finds the space the first made instead of making another.
   */
  const workspaceQueue = new Map<string, Promise<unknown>>();
  const inWorkspace = async <T>(group: string, work: () => Promise<T>) => {
    const current = (workspaceQueue.get(group) ?? Promise.resolve())
      .catch(() => undefined)
      .then(work);
    workspaceQueue.set(group, current);
    try {
      return await current;
    } finally {
      if (workspaceQueue.get(group) === current) workspaceQueue.delete(group);
    }
  };

  /** Where a terminal is shown: its pane and tab, or undefined when no pane shows it. */
  const locate = async (terminal: string) => {
    for (const space of parseJson<HerdrLs>(await ls(), '`herdr-app ls`').spaces) {
      for (const tab of space.tabs) {
        const found = tab.terminals.find((t) => t.terminal === terminal);
        if (found) return { pane: found.pane, tab: tab.id, space: space.id };
      }
    }
    return undefined;
  };
  const paneOf = async (terminal: string) => {
    const where = await locate(terminal);
    if (!where)
      throw new TerminalError('failed', `terminal ${terminal} is not in the Herdr window`);
    return where.pane;
  };

  /** A terminal's size in cells, from `hc` (which may lag behind the window). */
  const hcSize = async (terminal: string) => {
    const got = parseJson<HcGet>(await exec('hc', herdrArgs.size(terminal)), '`hc get`');
    if (typeof got.cols !== 'number' || typeof got.rows !== 'number') {
      throw new TerminalError('bad_output', '`hc get` gave no size');
    }
    return { columns: got.cols, rows: got.rows };
  };

  /**
   * Herdr moves a border by pixels, and a split starts even: move the border a
   * little, see how many cells that was, then move it the rest of the way.
   * Resolves with a note when the size could not be set.
   */
  const resize = async (
    created: { pane: string; terminal: string },
    direction: SplitDirection,
    percent: number,
    measure: () => Promise<{ columns: number; rows: number }>,
  ): Promise<string | undefined> => {
    const across = direction === 'left' || direction === 'right';
    const cells = async () => {
      const size = await measure();
      return across ? size.columns : size.rows;
    };
    const start = await cells();
    // An even split: the two panes share twice the new one's cells.
    const want = Math.round((start * 2 * percent) / 100);
    if (want === start) return undefined;
    const way = want > start ? GROW[direction] : SHRINK[GROW[direction]];
    await exec('herdrApp', herdrArgs.resize(created.pane, way, PROBE_PX));
    // The program sees its new size a moment after the border moves.
    let now = start;
    for (let i = 0; i < 20 && now === start; i++) {
      await sleep(100);
      now = await cells();
    }
    if (now === start) return 'Herdr did not resize the pane, so it has an even split';
    const left = want - now;
    if (left === 0) return undefined;
    const px = Math.round((Math.abs(left) * PROBE_PX) / Math.abs(now - start));
    await exec(
      'herdrApp',
      herdrArgs.resize(created.pane, left > 0 ? GROW[direction] : SHRINK[GROW[direction]], px),
    );
    // A neighbour at its limit stops the border short, and the probe's scale
    // with it: check where it ended.
    let end = now;
    for (let i = 0; i < 20 && end === now; i++) {
      await sleep(100);
      end = await cells();
    }
    if (Math.abs(end - want) <= 1) return undefined;
    return `Herdr stopped the border early: the pane has ${end} of ${start * 2} ${across ? 'columns' : 'rows'}, not ${want}`;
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
      const { group } = options;
      const open = async () => {
        let args = herdrArgs.openTab(options);
        let what = '`tab.new`';
        if (group !== undefined) {
          // The workspace is the first space with that name; a missing one comes with the tab.
          const spaces = parseJson<HerdrLs>(await ls(), '`herdr-app ls`').spaces;
          const space = spaces.find((s) => s.name === group);
          if (space) args = herdrArgs.openTab(options, space.id);
          else [args, what] = [herdrArgs.openSpace(group, options), '`space.new`'];
        }
        const result = parseJson<Created>(await exec('herdrApp', args), what);
        if (!result.terminal) throw new TerminalError('bad_output', `${what} returned no terminal`);
        return {
          kind: 'pane' as const,
          adapter: 'herdr' as const,
          id: result.terminal,
          tab: result.tab,
          ...(group !== undefined && result.space ? { group: result.space } : {}),
        };
      };
      return group === undefined ? open() : inWorkspace(group, open);
    },
    async split(options) {
      const beside = options.target?.id ?? self();
      const direction = options.direction ?? 'right';
      const result = parseJson<Created>(
        await exec('herdrApp', herdrArgs.split(await paneOf(beside), options)),
        '`pane.split`',
      );
      if (!result.terminal || !result.pane) {
        throw new TerminalError('bad_output', '`pane.split` returned no pane');
      }
      const created = { pane: result.pane, terminal: result.terminal };
      const notes: string[] = [];
      if (direction === 'left' || direction === 'above') {
        // Herdr splits right or down only: then the new pane trades places.
        await exec(
          'herdrApp',
          herdrArgs.swap(created.pane, direction === 'left' ? 'left' : 'up'),
        ).then(
          () => undefined,
          () =>
            notes.push(
              `Herdr could not move the pane ${direction}, so it is ${direction === 'left' ? 'right' : 'below'}`,
            ),
        );
      }
      // Focus first: Herdr resizes only what is on screen.
      await exec(
        'herdrApp',
        herdrArgs.focusPane(options.focus === false ? self() : created.terminal),
      );
      if (options.size !== undefined) {
        const swapped = notes.length === 0 ? direction : direction === 'left' ? 'right' : 'below';
        const measure = options.measure ?? (() => hcSize(created.terminal));
        const note = await resize(created, swapped, options.size, measure).catch(
          (error: Error) => `the size was not set: ${error.message}`,
        );
        if (note) notes.push(note);
      }
      return {
        kind: 'pane',
        adapter: 'herdr',
        id: created.terminal,
        ...(notes.length > 0 ? { note: notes.join('; ') } : {}),
      };
    },
    async callerPane() {
      const terminal = env.HC_TERMINAL_ID;
      if (!terminal) return undefined;
      const where = await locate(terminal).catch(() => undefined);
      return { kind: 'pane', adapter: 'herdr', id: terminal, tab: where?.tab, group: where?.space };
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
