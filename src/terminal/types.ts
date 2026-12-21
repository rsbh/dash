/**
 * The terminals dash can drive: the one list every other place (detection,
 * the config schema, `--terminal`, help) derives from. `none` is any other
 * terminal: nothing to control. Add a new adapter's id here.
 */
export const ADAPTER_IDS = ['rex', 'herdr', 'none'] as const;
export type AdapterId = (typeof ADAPTER_IDS)[number];

/** What `terminal.adapter` and `--terminal` accept: `auto` detects, the rest force one. */
export const ADAPTER_SETTINGS = ['auto', ...ADAPTER_IDS] as const;
export type AdapterSetting = (typeof ADAPTER_SETTINGS)[number];

export function isAdapterSetting(value: string): value is AdapterSetting {
  return (ADAPTER_SETTINGS as readonly string[]).includes(value);
}

/** A pane (Rex block, Herdr terminal). Opaque outside its adapter. */
export type PaneRef = {
  kind: 'pane';
  adapter: AdapterId;
  id: string;
  /** The tab holding the pane, when known. */
  tab?: string;
  group?: string;
};
/** A tab (Rex window, Herdr tab), with the session or space that holds it. */
export type TabRef = { kind: 'tab'; adapter: AdapterId; id: string; group?: string };

export type SplitDirection = 'right' | 'left' | 'above' | 'below';

/**
 * What an adapter can do. `group`: open a tab in a named space or session (a project's
 * workspace); without it the tab opens where tabs open, so no action needs it.
 */
export const CAPABILITIES = [
  'tab',
  'split',
  'send',
  'focus',
  'list',
  'rename',
  'close',
  'group',
] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type Capabilities = Record<Capability, boolean>;

export type OpenTabOptions = {
  name?: string;
  cwd?: string;
  /** The program and its arguments; a shell when left out. */
  argv?: readonly string[];
  /** Show the new tab (default true); false leaves the current one shown. */
  focus?: boolean;
  /**
   * The space or session to open it in, by name, made when missing (a project's
   * workspace). Ignored by an adapter without the `group` capability.
   */
  group?: string;
};

export type SplitOptions = {
  direction?: SplitDirection;
  /** The pane to split beside; default the caller's own (the pane this process runs in). */
  target?: PaneRef;
  /** The new pane's share of the split, in percent (1-99); default an even split. */
  size?: number;
  /**
   * The new pane's size in cells, as its program sees it. Herdr sizes a pane
   * by measuring it; without this it asks `hc`, which can lag behind.
   */
  measure?: () => Promise<{ columns: number; rows: number }>;
  cwd?: string;
  argv?: readonly string[];
  /** Focus the new pane (default true); false keeps dash focused. */
  focus?: boolean;
};

/** What a split did: the new pane, and anything it could not do as asked. */
export type SplitResult = PaneRef & { note?: string };

export type PaneInfo = { ref: PaneRef; cwd?: string; program?: string; agentStatus?: string };

export type TabInfo = {
  ref: TabRef;
  name: string;
  /** The session (Rex) or space (Herdr) holding the tab. */
  group: string;
  active: boolean;
  panes: PaneInfo[];
};

export interface TerminalAdapter {
  id: AdapterId;
  /** What this adapter can do; actions needing anything else are disabled. */
  supports: Capabilities;
  openTab(options: OpenTabOptions): Promise<PaneRef>;
  /** Splits the pane this process runs in (or `target`). */
  split(options: SplitOptions): Promise<SplitResult>;
  /**
   * The pane this process runs in, with its tab (Herdr) or window (Rex) as
   * `tab`; undefined outside a terminal dash can drive.
   */
  callerPane(): Promise<PaneRef | undefined>;
  /** Types text into a pane and presses Enter. */
  send(ref: PaneRef, text: string): Promise<void>;
  /**
   * Focuses a tab or pane, in any session or space. Resolves to whether it is
   * now on screen: false when it was focused in a session the app is not showing.
   */
  focus(ref: PaneRef | TabRef): Promise<boolean>;
  /** Every tab in the terminal, across sessions or spaces. */
  listTabs(): Promise<TabInfo[]>;
  /** The tab with exactly this name, in any session or space. */
  findTab(name: string): Promise<TabInfo | undefined>;
  renameTab(ref: TabRef, name: string): Promise<void>;
  closeTab(ref: TabRef): Promise<void>;
}

/** Why a terminal operation failed. `message` is ready for the status line. */
export type TerminalErrorCode = 'unsupported' | 'not_found' | 'timeout' | 'failed' | 'bad_output';

export class TerminalError extends Error {
  constructor(
    readonly code: TerminalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TerminalError';
  }
}

export const allCapabilities = (value: boolean): Capabilities =>
  Object.fromEntries(CAPABILITIES.map((c) => [c, value])) as Capabilities;
