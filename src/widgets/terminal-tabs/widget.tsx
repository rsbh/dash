import { Box, Text } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useListMouse, useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { TerminalTabsData } from './data.js';
import { filterRows, inDisplayOrder, toLines, type StatusKind, type TabRow } from './model.js';
import type { TerminalTabsOptions } from './options.js';

export const LIST_HINTS: readonly KeyHint[] = [
  { key: 'enter', label: 'show' },
  { key: 'n', label: 'rename' },
  { key: 'x', label: 'close' },
  { key: '/', label: 'filter' },
];
const TYPING_HINTS: readonly KeyHint[] = [
  { key: 'enter', label: 'done' },
  { key: 'esc', label: 'cancel' },
];
const CONFIRM_HINTS: readonly KeyHint[] = [
  { key: 'y', label: 'close' },
  { key: 'n', label: 'keep' },
];

const MARKS: Record<StatusKind, string> = {
  working: '●',
  'needs-input': '!',
  done: '✓',
  idle: '○',
};

function statusColor(ui: UiTheme, kind: StatusKind): string | undefined {
  if (kind === 'working') return ui.color.accent;
  if (kind === 'needs-input') return ui.color.warning;
  if (kind === 'done') return ui.color.success;
  return ui.color.muted;
}

type Mode =
  | { kind: 'list' }
  | { kind: 'filter' }
  | { kind: 'rename'; row: TabRow; draft: string }
  | { kind: 'close'; row: TabRow };

type Notice = { text: string; error: boolean };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What bound actions see: `{{name}}`, `{{group}}`, `{{program}}`, `{{cwd}}`. */
const itemOf = (row: TabRow) => ({
  id: row.key,
  name: row.name,
  group: row.group,
  program: row.program ?? '',
  cwd: row.cwd ?? '',
});

function List({
  rows: listed,
  options,
  ctx,
  focused,
  size,
  reload,
}: Omit<WidgetProps<TerminalTabsOptions, TerminalTabsData>, 'data'> & { rows: TabRow[] }) {
  const ui = useTheme();
  // In the order drawn, so j and k move down the screen.
  const all = useMemo(() => inDisplayOrder(listed, options.group), [listed, options.group]);
  const [filter, setFilterState] = useState('');
  const [mode, setModeState] = useState<Mode>({ kind: 'list' });
  const rows = filterRows(all, filter);
  const [selection, setSelection] = useState<{ key?: string; index: number }>(() => ({
    key: rows[0]?.key,
    index: 0,
  }));
  const [notice, setNotice] = useState<Notice>();

  // The selection follows its tab across refreshes; if it closed, the tab that took its place.
  const found = rows.findIndex((r) => r.key === selection.key);
  const index = found === -1 ? Math.max(0, Math.min(selection.index, rows.length - 1)) : found;
  const selected = rows[index];
  // Its tab moved or closed: note where it is now, so the next close picks the
  // tab that took its place on screen, not one from where it used to be.
  if (selected && (selection.key !== selected.key || selection.index !== index)) {
    setSelection({ key: selected.key, index });
  }
  // What keys build on, ahead of the next redraw (keys can come faster). Only keys write it.
  const pending = useRef({ key: selected?.key, index, filter, mode });

  const publish = (row: TabRow | undefined) => ctx.setSelection(row && itemOf(row));
  const setMode = (next: Mode) => {
    pending.current.mode = next;
    setModeState(next);
    // On at once, so the next key is text (or, at the close prompt, Esc is not
    // quit); off after the render (below), so the Enter that ends it never
    // reaches a bound action.
    if (next.kind !== 'list') ctx.setTextEntry(true);
  };
  const setFilter = (next: string) => {
    const now = pending.current;
    now.filter = next;
    setFilterState(next);
    const list = filterRows(all, next);
    const byKey = list.findIndex((r) => r.key === now.key);
    const row = list[byKey === -1 ? 0 : byKey];
    // The highlight, the key's target and the action's item stay on one tab.
    if (byKey === -1) {
      now.key = row?.key;
      now.index = 0;
      setSelection({ key: row?.key, index: 0 });
    }
    publish(row);
  };
  const typing = mode.kind === 'filter' || mode.kind === 'rename';

  // The close prompt takes every key too, so Esc cancels it rather than quitting.
  const capturing = mode.kind !== 'list';
  useEffect(() => ctx.setTextEntry(capturing), [ctx, capturing]);
  useEffect(
    () =>
      ctx.setKeyHints(typing ? TYPING_HINTS : mode.kind === 'close' ? CONFIRM_HINTS : LIST_HINTS),
    [ctx, typing, mode.kind],
  );
  useEffect(() => {
    ctx.setSelection(selected && itemOf(selected));
  }, [ctx, selected]);
  // `dash ctl select tabs <name>`: that tab, by name or id, with any filter cleared.
  useEffect(
    () =>
      ctx.registerSelect((wanted) => {
        const w = wanted.toLowerCase();
        const to = all.findIndex((r) => r.key === wanted || r.name.toLowerCase() === w);
        const row = all[to];
        if (!row) return false;
        const list: Mode = { kind: 'list' };
        Object.assign(pending.current, { key: row.key, index: to, filter: '', mode: list });
        setFilterState('');
        setModeState(list);
        setSelection({ key: row.key, index: to });
        ctx.setSelection(itemOf(row));
        return true;
      }),
    [ctx, all],
  );
  useEffect(
    () => () => {
      ctx.setSelection(undefined);
      ctx.setTextEntry(false);
    },
    [ctx],
  );

  /** Runs a terminal operation, then says how it went and reloads the list. */
  const act = (work: Promise<unknown>, done: string) => {
    void work.then(
      () => {
        setNotice({ text: done, error: false });
        reload();
      },
      (error: unknown) => setNotice({ text: messageOf(error), error: true }),
    );
  };

  /** The list keys and clicks act on, and the selected tab in it, ahead of the next redraw. */
  const selectionNow = () => {
    const now = pending.current;
    const list = filterRows(all, now.filter);
    const find = (k: string | undefined) => list.findIndex((r) => r.key === k);
    // Its tab gone (a refresh, never a key): what the screen selected in its place.
    const byKey = find(now.key) === -1 ? find(selection.key) : find(now.key);
    const at = byKey === -1 ? Math.max(0, Math.min(now.index, list.length - 1)) : byKey;
    return { list, at };
  };
  const moveTo = (list: readonly TabRow[], to: number) => {
    const row = list[to];
    const now = pending.current;
    now.key = row?.key;
    now.index = to;
    setSelection({ key: row?.key, index: to });
    publish(row);
  };

  useWidgetInput((input, key) => {
    const now = pending.current;
    const current = now.mode;
    if (current.kind === 'filter') {
      if (key.escape) {
        setFilter('');
        return setMode({ kind: 'list' });
      }
      if (key.return) return setMode({ kind: 'list' });
      if (key.backspace || key.delete)
        return setFilter(Array.from(now.filter).slice(0, -1).join(''));
      if (key.ctrl && input === 'u') return setFilter('');
      if (key.ctrl || key.meta || key.tab) return;
      return setFilter(now.filter + input.replaceAll(/[\r\n]+/g, ''));
    }
    if (current.kind === 'rename') {
      if (key.escape) return setMode({ kind: 'list' });
      if (key.return) {
        const name = current.draft.trim();
        setMode({ kind: 'list' });
        if (name && name !== current.row.name) {
          act(ctx.tabs.rename(current.row.ref, name), `Renamed to ${name}`);
        }
        return;
      }
      const draft = (() => {
        if (key.backspace || key.delete) return Array.from(current.draft).slice(0, -1).join('');
        if (key.ctrl && input === 'u') return '';
        if (key.ctrl || key.meta || key.tab) return current.draft;
        return current.draft + input.replaceAll(/[\r\n]+/g, ' ');
      })();
      return setMode({ ...current, draft });
    }
    if (current.kind === 'close') {
      const lower = input.toLowerCase();
      if (lower === 'y') {
        setMode({ kind: 'list' });
        return act(ctx.tabs.close(current.row.ref), `Closed ${current.row.name}`);
      }
      if (lower === 'n' || key.escape || key.return) {
        setMode({ kind: 'list' });
        setNotice(undefined);
      }
      return;
    }

    setNotice(undefined);
    const { list, at } = selectionNow();
    const move = (to: number) => moveTo(list, to);
    if (input === 'j' || key.downArrow) return move(Math.min(list.length - 1, at + 1));
    if (input === 'k' || key.upArrow) return move(Math.max(0, at - 1));
    if (input === '/') return setMode({ kind: 'filter' });
    const row = list[at];
    if (!row) return;
    if (key.return) {
      void ctx.tabs.focus(row.ref).then(
        (shown) =>
          setNotice(
            shown
              ? { text: `Showing ${row.name}`, error: false }
              : {
                  text: `${row.name} is focused in ${row.group}, which is not on screen`,
                  error: false,
                },
          ),
        (error: unknown) => setNotice({ text: messageOf(error), error: true }),
      );
      return;
    }
    if (input === 'n') return setMode({ kind: 'rename', row, draft: row.name });
    if (input === 'x') return setMode({ kind: 'close', row });
  });

  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  const lines = toLines(rows, options.group);
  const below = (typing || filter || mode.kind === 'close' ? 1 : 0) + (notice ? 1 : 0);
  const shown = Math.max(0, size.h - below);
  // Scroll so the selected tab stays in view, with its group header when there is room.
  const at = Math.max(
    0,
    lines.findIndex((l) => l.kind === 'tab' && l.row.key === selected?.key),
  );
  const headerAbove = at > 0 && lines[at - 1]?.kind === 'group' ? 1 : 0;
  const first = Math.min(
    Math.max(0, at - shown + 1, Math.min(at - headerAbove, Math.max(0, at - shown + 1))),
    Math.max(0, lines.length - shown),
  );

  useListMouse({
    // Group headers are not tabs: a click there selects nothing.
    rowAt: (y) => {
      const line = y >= 0 && y < shown ? lines[first + y] : undefined;
      if (line?.kind !== 'tab') return undefined;
      const to = rows.findIndex((r) => r.key === line.row.key);
      return to === -1 ? undefined : to;
    },
    selected: () => selectionNow().at,
    select: (to) => {
      setNotice(undefined);
      moveTo(selectionNow().list, to);
    },
    step: (by) => {
      const { list, at: from } = selectionNow();
      moveTo(list, Math.max(0, Math.min(list.length - 1, from + by)));
    },
    ignore: () => pending.current.mode.kind !== 'list',
    idOf: (row) => selectionNow().list[row]?.key,
  });

  return (
    <Box flexDirection="column">
      {rows.length === 0 ? (
        <Text {...muted} wrap="truncate">
          No tab matches {filter}
        </Text>
      ) : null}
      {lines.slice(first, first + shown).map((line) => {
        if (line.kind === 'group') {
          return (
            <Text key={`group:${line.name}`} {...muted} bold wrap="truncate">
              {line.name} ({line.count})
            </Text>
          );
        }
        const { row } = line;
        const active = focused && row.key === selected?.key && !typing;
        const indent = options.group === 'session' ? '  ' : '';
        return (
          <Box key={row.key} width={size.w}>
            <Box flexShrink={0}>
              <Text color={row.status ? statusColor(ui, row.status) : undefined}>
                {indent}
                {row.status ? MARKS[row.status] : ' '}{' '}
              </Text>
            </Box>
            {/* Room for some of the name, however narrow: what runs gives way first. */}
            <Box flexGrow={1} flexShrink={1} minWidth={Math.min(row.name.length, 8)}>
              <Text
                wrap="truncate-end"
                color={active ? ui.color.selectionFg : ui.color.text}
                backgroundColor={active ? ui.color.selectionBg : undefined}
                inverse={active && ui.monochrome}
              >
                {row.name}
              </Text>
            </Box>
            <Box flexShrink={1} marginLeft={1}>
              <Text {...muted} wrap="truncate">
                {[row.program, row.statusText].filter(Boolean).join(' · ')}
              </Text>
            </Box>
          </Box>
        );
      })}
      {mode.kind === 'filter' || (mode.kind === 'list' && filter) ? (
        <Text
          color={mode.kind === 'filter' ? ui.color.accent : ui.color.muted}
          wrap="truncate-start"
        >
          /{filter}
          {mode.kind === 'filter' ? '▏' : ''}
        </Text>
      ) : null}
      {mode.kind === 'rename' ? (
        <Text color={ui.color.accent} wrap="truncate-start">
          name: {mode.draft}▏
        </Text>
      ) : null}
      {mode.kind === 'close' ? (
        <Text color={ui.color.warning} wrap="truncate">
          Close {mode.row.name}? <Text {...muted}>[y/N]</Text>
        </Text>
      ) : null}
      {notice ? (
        <Text color={notice.error ? ui.color.error : ui.color.success} wrap="truncate">
          {notice.text}
        </Text>
      ) : null}
    </Box>
  );
}

/** Every tab in the terminal, by session or space, with what runs in it and its agent's status. */
export function TerminalTabs({
  data,
  ...props
}: WidgetProps<TerminalTabsOptions, TerminalTabsData>) {
  return (
    <ResourceView resource={data} empty="No other tabs open">
      {(loaded) => <List {...props} rows={loaded.rows} />}
    </ResourceView>
  );
}
