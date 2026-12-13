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

/** The action with every placeholder filled; each command word stays one argument. */
export function prepareAction(action: Action, item: ActionItem) {
  // Split first, then fill: a value with spaces, quotes or `;` stays inside its word.
  const words = action.command === undefined ? undefined : splitWords(action.command);
  return {
    name: action.name === undefined ? undefined : fill(action.name, item),
    cwd: action.cwd === undefined ? undefined : expandHome(fill(action.cwd, item)),
    argv: words?.map((word) => fill(word, item)),
    send: action.send === undefined ? undefined : fill(action.send, item),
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
      // A tab with this name is already open: show it rather than opening a second one.
      if (prepared.name !== undefined && adapter.supports.list && adapter.supports.focus) {
        const existing = await adapter.findTab(prepared.name);
        if (existing) {
          await adapter.focus(existing.ref);
          return `${actionName}: showed the open tab ${prepared.name}`;
        }
      }
      const pane = await adapter.openTab({
        name: prepared.name,
        cwd: prepared.cwd,
        argv: prepared.argv,
        focus: action.focus,
      });
      if (prepared.send !== undefined) await adapter.send(pane, prepared.send);
      return `${actionName}: opened ${prepared.name === undefined ? 'a tab' : `tab ${prepared.name}`}`;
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
