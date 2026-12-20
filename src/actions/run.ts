import { homedir } from 'node:os';
import { join } from 'node:path';
import { NEEDS_TERMINAL } from '../terminal/none.js';
import { TerminalError, type Capability, type TerminalAdapter } from '../terminal/types.js';
import type { Action } from './schema.js';
import { fill, type ActionItem } from './template.js';
import { splitWords } from './words.js';

/** The adapter operations an action needs. */
export function requiredCapabilities(action: Action): Capability[] {
  return [action.kind, ...(action.send !== undefined ? (['send'] as const) : [])];
}

const WHAT: Record<Capability, string> = {
  tab: 'opening tabs',
  split: 'splitting panes',
  send: 'typing into panes',
  focus: 'focusing tabs',
  list: 'listing tabs',
  rename: 'renaming tabs',
  close: 'closing tabs',
  group: 'opening tabs in a workspace',
};

/** Why the adapter cannot run the action, or undefined when it can. */
export function unsupportedReason(action: Action, adapter: TerminalAdapter): string | undefined {
  const missing = requiredCapabilities(action).find((c) => !adapter.supports[c]);
  if (!missing) return undefined;
  return adapter.id === 'none'
    ? `${WHAT[missing]} ${NEEDS_TERMINAL}`
    : `${adapter.id} cannot do ${WHAT[missing]}`;
}

/** The short form for a footer hint: "needs Rex or Herdr". */
export function disabledHint(action: Action, adapter: TerminalAdapter): string | undefined {
  const reason = unsupportedReason(action, adapter);
  if (!reason) return undefined;
  return adapter.id === 'none' ? NEEDS_TERMINAL : reason;
}

export class ActionError extends Error {}

const expandHome = (path: string) =>
  path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;

function literalSend(text: string): string {
  if (text.includes('{{')) {
    throw new Error('send cannot use {{placeholders}}; put values in command instead');
  }
  return text;
}

/**
 * Named tabs being looked up or opened, per adapter: a second press of the
 * same key waits for the first, so it finds the tab instead of opening another.
 */
const pendingTabs = new WeakMap<TerminalAdapter, Map<string, Promise<unknown>>>();

async function oneAtATime<T>(adapter: TerminalAdapter, name: string, work: () => Promise<T>) {
  const pending = pendingTabs.get(adapter) ?? new Map<string, Promise<unknown>>();
  pendingTabs.set(adapter, pending);
  const previous = pending.get(name) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(work);
  pending.set(name, current);
  try {
    return await current;
  } finally {
    if (pending.get(name) === current) pending.delete(name);
  }
}

/** A tab to open, or to show when one with its name is open. */
export type TabRequest = {
  name?: string;
  cwd?: string;
  argv?: string[];
  /** Typed into the new tab's shell, followed by Enter. */
  send?: string;
  /** Bring it on screen (default). */
  focus?: boolean;
  /** The workspace to open it in (a Herdr space, a Rex session), made when missing. */
  group?: string;
};

/**
 * Shows the open tab named `tab.name`, or opens it. Lookups and opens for one
 * name run one at a time, so a second press finds the tab the first opened.
 * Resolves with a message for the status line, starting with `label:` when given.
 */
export async function openOrFocusTab(
  adapter: TerminalAdapter,
  label: string,
  tab: TabRequest,
): Promise<string> {
  const focus = tab.focus ?? true;
  const say = (text: string) => (label ? `${label}: ${text}` : text);
  const open = async () => {
    const pane = await adapter.openTab({
      name: tab.name,
      cwd: tab.cwd,
      argv: tab.argv,
      focus,
      group: tab.group,
    });
    if (tab.send !== undefined) await adapter.send(pane, tab.send);
    return say(`opened ${tab.name === undefined ? 'a tab' : `tab ${tab.name}`}`);
  };
  const name = tab.name;
  const openOrShow = () => {
    if (name === undefined || !adapter.supports.list) return open();
    // A tab with this name is already open: reuse it rather than opening a second
    // one (and running its command twice).
    return oneAtATime(adapter, name, async () => {
      const existing = await adapter.findTab(name);
      if (!existing) return open();
      // focus: false (or a terminal that cannot focus) leaves the screen as it is.
      if (!focus || !adapter.supports.focus) return say(`tab ${name} is already open`);
      if (await adapter.focus(existing.ref)) return say(`showed the open tab ${name}`);
      return say(
        `tab ${name} is open in ${existing.group || 'another session'}, which ${adapter.id} could not bring on screen`,
      );
    });
  };
  // Two opens into a workspace not made yet: the second waits, then finds the space the
  // first made instead of making another with the same name.
  if (tab.group === undefined || !adapter.supports.group) return openOrShow();
  return oneAtATime(adapter, `\0workspace ${tab.group}`, openOrShow);
}

/** Why widgets cannot open tabs with this adapter ("Needs Rex or Herdr"), or undefined. */
export function tabsUnavailable(adapter: TerminalAdapter): string | undefined {
  const reason = unsupportedReason({ kind: 'tab', focus: true }, adapter);
  if (!reason) return undefined;
  return adapter.id === 'none' ? 'Needs Rex or Herdr' : reason;
}

/** For widgets (`ctx.openTab`): shows the named tab or opens it, focused. */
export async function openTab(
  adapter: TerminalAdapter,
  tab: { name: string; cwd: string; argv?: string[]; group?: string },
): Promise<string> {
  const reason = unsupportedReason({ kind: 'tab', focus: true }, adapter);
  if (reason) throw new ActionError(`Can't open ${tab.name}: ${reason}`);
  try {
    return await openOrFocusTab(adapter, '', { ...tab, focus: true });
  } catch (error) {
    if (error instanceof TerminalError) {
      throw new ActionError(`Could not open ${tab.name}: ${error.message}`);
    }
    throw error;
  }
}

/** The action with every placeholder filled; each command word stays one argument. */
export function prepareAction(action: Action, item: ActionItem) {
  // Split first, then fill: a value with spaces, quotes or `;` stays inside its word.
  const words = action.command === undefined ? undefined : splitWords(action.command);
  return {
    name: action.name === undefined ? undefined : fill(action.name, item),
    cwd: action.cwd === undefined ? undefined : expandHome(fill(action.cwd, item)),
    argv: words?.map((word) => fill(word, item)),
    // Never filled: the shell would read item values as code. The schema rejects
    // placeholders here; this keeps an action built in code from getting around it.
    send: action.send === undefined ? undefined : literalSend(action.send),
  };
}

/**
 * Runs a named action for the selected item and returns a message for the
 * status line. Problems are thrown as ActionError with a message for it too;
 * nothing runs unless every placeholder is filled and the terminal can do it.
 */
export async function runAction(
  actionName: string,
  action: Action,
  item: ActionItem,
  adapter: TerminalAdapter,
): Promise<string> {
  const reason = unsupportedReason(action, adapter);
  if (reason) throw new ActionError(`Can't run ${actionName}: ${reason}`);

  let prepared: ReturnType<typeof prepareAction>;
  try {
    prepared = prepareAction(action, item);
  } catch (error) {
    // An unknown placeholder or an unclosed quote in the command.
    const message = error instanceof Error ? error.message : String(error);
    throw new ActionError(`Can't run ${actionName}: ${message}`);
  }

  try {
    if (action.kind === 'tab') {
      return await openOrFocusTab(adapter, actionName, {
        name: prepared.name,
        cwd: prepared.cwd,
        argv: prepared.argv,
        send: prepared.send,
        focus: action.focus,
      });
    }
    const pane = await adapter.split({
      direction: action.direction,
      cwd: prepared.cwd,
      argv: prepared.argv,
      focus: action.focus,
    });
    if (prepared.send !== undefined) await adapter.send(pane, prepared.send);
    return `${actionName}: split ${action.direction ?? 'right'}`;
  } catch (error) {
    if (error instanceof TerminalError)
      throw new ActionError(`${actionName} failed: ${error.message}`);
    throw error;
  }
}
