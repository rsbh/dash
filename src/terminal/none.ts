import { allCapabilities, TerminalError, type TerminalAdapter } from './types.js';

export const NEEDS_TERMINAL = 'needs Rex or Herdr';

const unsupported = (what: string) => () =>
  Promise.reject(new TerminalError('unsupported', `${what} ${NEEDS_TERMINAL}`));

/** Outside a supported terminal: nothing can be controlled, and every call says why. */
export function createNoneAdapter(): TerminalAdapter {
  return {
    id: 'none',
    supports: allCapabilities(false),
    openTab: unsupported('Opening a tab'),
    split: unsupported('Splitting a pane'),
    callerPane: () => Promise.resolve(undefined),
    send: unsupported('Sending text'),
    focus: unsupported('Focusing a tab'),
    listTabs: unsupported('Listing tabs'),
    findTab: unsupported('Finding a tab'),
    renameTab: unsupported('Renaming a tab'),
    closeTab: unsupported('Closing a tab'),
  };
}
