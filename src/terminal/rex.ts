import { parseJson, type Exec } from './exec.js';
import {
  allCapabilities,
  TerminalError,
  type OpenTabOptions,
  type PaneRef,
  type SplitOptions,
  type TabInfo,
  type TabRef,
  type TerminalAdapter,
} from './types.js';

type Env = Record<string, string | undefined>;

type RexCreated = { window_id?: string; block_ids?: string[] };
type RexSessions = { sessions: { session_id: string; label?: string }[] };
type RexBlock = { block_id: string; label?: string };
type RexWindows = {
  session_id: string;
  label?: string;
  active_window_id?: string;
  windows: {
    window_id: string;
    label?: string;
    focused_block_id?: string;
    layers?: { blocks?: RexBlock[] }[];
  }[];
};
type RexClients = { clients: { client_id: string; info?: { kind?: string } }[] };
type RexBlockInspect = { session_id?: string; block?: { window_id?: string } };

/** Options before `--`, the program after it, so no value is read as a Rex option. */
const program = (argv: readonly string[] | undefined) => (argv?.length ? ['--', ...argv] : []);

/** The argv of each Rex call. Exported for tests. */
export const rexArgs = {
  /** A label that looks like an option is set afterwards with `rename -- …` instead. */
  openTab: (o: OpenTabOptions) => [
    'window',
    'new',
    '--json',
    ...(o.cwd !== undefined ? [`--cwd=${o.cwd}`] : []),
    ...(o.focus === false ? ['--focus=false'] : []),
    ...(o.name !== undefined && !o.name.startsWith('-') ? [o.name] : []),
    ...program(o.argv),
  ],
  split: (block: string, o: SplitOptions) => [
    'split',
    `--block=${block}`,
    `--split=${o.direction ?? 'right'}`,
    ...(o.size !== undefined ? [`--ratio=${o.size}`] : []),
    '--json',
    ...(o.cwd !== undefined ? [`--cwd=${o.cwd}`] : []),
    ...(o.focus === false ? ['--focus=false'] : []),
    ...program(o.argv),
  ],
  send: (block: string, text: string) => ['send', `--block=${block}`, '--', text],
  enter: (block: string) => ['send-key', `--block=${block}`, 'enter'],
  focus: (id: string, session?: string) => [
    'focus',
    ...(session ? [`--session=${session}`] : []),
    '--',
    id,
  ],
  showSession: (client: string, session: string) => [
    `--client=${client}`,
    'do',
    'session.select',
    `session_id=${session}`,
  ],
  rename: (tab: TabRef, name: string) => [
    'window',
    'rename',
    ...(tab.group ? [`--session=${tab.group}`] : []),
    '--',
    tab.id,
    name,
  ],
  close: (tab: TabRef) => [
    'window',
    'close',
    ...(tab.group ? [`--session=${tab.group}`] : []),
    '--',
    tab.id,
  ],
  sessions: () => ['ls', '--json'],
  windows: (session: string) => ['window', 'ls', `--session=${session}`, '--json', '--short=false'],
  clients: () => ['client', 'ls', '--json'],
  inspectBlock: (block: string) => ['block', 'inspect', block, '--json'],
};

function created(text: string, what: string): PaneRef {
  const result = parseJson<RexCreated>(text, what);
  const block = result.block_ids?.[0];
  if (!block) throw new TerminalError('bad_output', `${what} returned no pane`);
  return { kind: 'pane', adapter: 'rex', id: block, tab: result.window_id };
}

/** Parses `rex window ls --session S --json` into tabs. Exported for tests. */
export function parseRexWindows(text: string, sessionName: string): TabInfo[] {
  const session = parseJson<RexWindows>(text, '`rex window ls`');
  return session.windows.map((w) => ({
    ref: { kind: 'tab', adapter: 'rex', id: w.window_id, group: session.session_id },
    name: w.label ?? '',
    group: sessionName,
    active: w.window_id === session.active_window_id,
    panes: (w.layers ?? []).flatMap((layer) =>
      (layer.blocks ?? []).map((b) => ({
        ref: {
          kind: 'pane' as const,
          adapter: 'rex' as const,
          id: b.block_id,
          tab: w.window_id,
          group: session.session_id,
        },
        program: b.label,
      })),
    ),
  }));
}

/** Rex, through the `rex` CLI. Commands act on the session holding `$REX_BLOCK`. */
export function createRexAdapter(exec: Exec, env: Env): TerminalAdapter {
  const self = () => {
    if (!env.REX_BLOCK)
      throw new TerminalError('failed', 'REX_BLOCK is not set: is dash running in Rex?');
    return env.REX_BLOCK;
  };

  /** Where dash's own pane is, or undefined when Rex cannot say. */
  let own: Promise<RexBlockInspect | undefined> | undefined;
  const inspectOwn = () =>
    (own ??= env.REX_BLOCK
      ? exec('rex', rexArgs.inspectBlock(env.REX_BLOCK))
          .then((text) => parseJson<RexBlockInspect>(text, '`rex block inspect`'))
          // A failed call or unreadable output: unknown, so focus asks the apps instead.
          .catch(() => undefined)
      : Promise.resolve(undefined));
  const ownSession = async () => (await inspectOwn())?.session_id;

  const listTabs = async () => {
    const { sessions } = parseJson<RexSessions>(await exec('rex', rexArgs.sessions()), '`rex ls`');
    const lists = await Promise.all(
      sessions.map(async (s) =>
        parseRexWindows(await exec('rex', rexArgs.windows(s.session_id)), s.label ?? s.session_id),
      ),
    );
    return lists.flat();
  };

  return {
    id: 'rex',
    // Workspaces wait for the command that makes a session to be checked on Rex.
    supports: { ...allCapabilities(true), group: false },
    async openTab(options) {
      const pane = created(await exec('rex', rexArgs.openTab(options)), '`rex window new`');
      if (options.name?.startsWith('-') && pane.tab) {
        await exec(
          'rex',
          rexArgs.rename({ kind: 'tab', adapter: 'rex', id: pane.tab }, options.name),
        );
      }
      return pane;
    },
    async split(options) {
      const anchor = options.target?.id ?? self();
      return created(await exec('rex', rexArgs.split(anchor, options)), '`rex split`');
    },
    async callerPane() {
      if (!env.REX_BLOCK) return undefined;
      const where = await inspectOwn();
      return {
        kind: 'pane',
        adapter: 'rex',
        id: env.REX_BLOCK,
        tab: where?.block?.window_id,
        group: where?.session_id,
      };
    },
    async send(ref, text) {
      await exec('rex', rexArgs.send(ref.id, text));
      await exec('rex', rexArgs.enter(ref.id));
    },
    async focus(ref) {
      await exec('rex', rexArgs.focus(ref.id, ref.group));
      // dash's own session is the one on screen; another session only is once a Rex
      // app shows it. Best effort: an app without Remote Control refuses, which is
      // fine as long as some app shows it.
      if (!ref.group || ref.group === (await ownSession())) return true;
      const { clients } = parseJson<RexClients>(
        await exec('rex', rexArgs.clients()),
        '`rex client ls`',
      );
      let shown = false;
      for (const client of clients.filter((c) => c.info?.kind !== 'cli')) {
        const ok = await exec('rex', rexArgs.showSession(client.client_id, ref.group)).then(
          () => true,
          () => false,
        );
        shown ||= ok;
      }
      return shown;
    },
    listTabs,
    async findTab(name) {
      return (await listTabs()).find((t) => t.name === name);
    },
    async renameTab(ref, name) {
      await exec('rex', rexArgs.rename(ref, name));
    },
    async closeTab(ref) {
      await exec('rex', rexArgs.close(ref));
    },
  };
}
