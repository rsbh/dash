/**
 * The terminal tabs list, without the drawing: which tabs to show, in what
 * order and groups, what each one runs, and its agent's status.
 */
import type { TabInfo, TabRef } from '../../terminal/types.js';

/** How an agent is doing, as far as the terminal says (Herdr does; Rex does not). */
export type StatusKind = 'working' | 'needs-input' | 'done' | 'idle';

/**
 * Herdr's `working`, `idle` and `done`; anything else it reports (waiting for
 * a question or a permission) needs the person, so it counts as needs input.
 */
export function statusKind(status: string | undefined): StatusKind | undefined {
  if (!status) return undefined;
  const s = status.toLowerCase();
  if (s === 'working') return 'working';
  if (s === 'idle') return 'idle';
  if (s === 'done') return 'done';
  return 'needs-input';
}

/** Most urgent first: a tab shows the status of the pane that most needs a look. */
const URGENCY: readonly StatusKind[] = ['needs-input', 'working', 'done', 'idle'];

export type TabRow = {
  /** Unique across groups: the adapter's tab id. */
  key: string;
  ref: TabRef;
  name: string;
  group: string;
  active: boolean;
  /** The program in its first pane that names one. */
  program?: string;
  status?: StatusKind;
  /** The status as the terminal said it, for the row. */
  statusText?: string;
  cwd?: string;
};

export function toRow(tab: TabInfo): TabRow {
  const withStatus = tab.panes
    .map((pane) => ({ pane, kind: statusKind(pane.agentStatus) }))
    .filter((p) => p.kind !== undefined)
    .toSorted((a, b) => URGENCY.indexOf(a.kind!) - URGENCY.indexOf(b.kind!));
  const top = withStatus[0];
  const program = (top?.pane.program ? top.pane : tab.panes.find((p) => p.program))?.program;
  return {
    key: tab.ref.id,
    ref: tab.ref,
    name: tab.name || '(unnamed)',
    group: tab.group,
    active: tab.active,
    program,
    status: top?.kind,
    statusText: top?.pane.agentStatus,
    cwd: tab.panes[0]?.cwd,
  };
}

/** Whether `tab` holds the pane dash runs in. */
export function isSelf(tab: TabInfo, self: { pane: string; tab?: string } | undefined): boolean {
  if (!self) return false;
  if (self.tab !== undefined && tab.ref.id === self.tab) return true;
  return tab.panes.some((p) => p.ref.id === self.pane);
}

/** Rows whose tab name, group or program contains `query`, ignoring case. */
export function filterRows(rows: readonly TabRow[], query: string): TabRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((row) =>
    [row.name, row.group, row.program ?? ''].some((text) => text.toLowerCase().includes(q)),
  );
}

/** Which group a row is in: the session or space id, as two can share a name. */
const groupKey = (row: TabRow) => row.ref.group ?? row.group;

/**
 * The rows in the order they are drawn: with `group: session`, each group's
 * tabs together, groups in the order the terminal first listed them. Keys move
 * through this order too, so it must match the screen.
 */
export function inDisplayOrder(rows: readonly TabRow[], group: 'session' | 'none'): TabRow[] {
  if (group === 'none') return [...rows];
  const groups = new Map<string, TabRow[]>();
  for (const row of rows) {
    const list = groups.get(groupKey(row)) ?? [];
    list.push(row);
    groups.set(groupKey(row), list);
  }
  return [...groups.values()].flat();
}

/** A line of the list: a group's header, or a tab. */
export type Line =
  { kind: 'group'; key: string; name: string; count: number } | { kind: 'tab'; row: TabRow };

/**
 * The lines to draw: with `group: session`, each group's header, then its
 * tabs, in the order the terminal listed them; otherwise just the tabs.
 */
export function toLines(rows: readonly TabRow[], group: 'session' | 'none'): Line[] {
  if (group === 'none') return rows.map((row) => ({ kind: 'tab', row }));
  const lines: Line[] = [];
  let header: Extract<Line, { kind: 'group' }> | undefined;
  for (const row of inDisplayOrder(rows, group)) {
    if (header?.key !== groupKey(row)) {
      header = { kind: 'group', key: groupKey(row), name: row.group || '(no name)', count: 0 };
      lines.push(header);
    }
    header.count += 1;
    lines.push({ kind: 'tab', row });
  }
  return lines;
}
