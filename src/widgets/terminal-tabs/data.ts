import type { DataContext, DataSource } from '../types.js';
import { isSelf, toRow, type TabRow } from './model.js';
import type { TerminalTabsOptions } from './options.js';

export type TerminalTabsData = { rows: TabRow[] };

/** Every tab in the terminal, without dash's own unless `hideSelf` is off. */
export function createSource(
  options: TerminalTabsOptions,
  ctx: DataContext,
): DataSource<TerminalTabsData> {
  return {
    async load() {
      const [tabs, caller] = await Promise.all([
        ctx.adapter.listTabs(),
        options.hideSelf ? ctx.adapter.callerPane() : Promise.resolve(undefined),
      ]);
      const self = caller && { pane: caller.id, tab: caller.tab };
      return {
        rows: tabs.filter((tab) => !isSelf(tab, self)).map(toRow),
      };
    },
  };
}
