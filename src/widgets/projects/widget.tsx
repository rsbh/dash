import { Box, Text } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../../theme/context.js';
import { useListMouse, useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { ProjectRow, ProjectsData } from './data.js';
import type { ProjectsOptions } from './options.js';

export const LIST_HINTS: readonly KeyHint[] = [
  { key: 'enter', label: 'open' },
  { key: '/', label: 'filter' },
];
const FILTER_HINTS: readonly KeyHint[] = [
  { key: 'enter', label: 'done' },
  { key: 'esc', label: 'clear' },
];

/** Projects whose name, id or a tag contains `query`, ignoring case. */
export function filterRows(rows: readonly ProjectRow[], query: string): ProjectRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(q) ||
      row.id.includes(q) ||
      row.tags.some((tag) => tag.toLowerCase().includes(q)),
  );
}

type Notice = { text: string; error: boolean };

/** What bound actions see: `{{id}}`, `{{name}}`, `{{repo}}`, `{{path}}`, `{{branch}}`. */
const itemOf = (row: ProjectRow) => ({
  id: row.id,
  name: row.name,
  repo: row.repo,
  path: row.path,
  branch: row.branch ?? '',
});

function List({
  rows: all,
  ctx,
  focused,
  size,
}: Omit<WidgetProps<ProjectsOptions, ProjectsData>, 'data' | 'reload'> & { rows: ProjectRow[] }) {
  const ui = useTheme();
  const [filter, setFilterState] = useState('');
  const [typing, setTypingState] = useState(false);
  const rows = filterRows(all, filter);
  const [selection, setSelection] = useState<{ id?: string; index: number }>(() => ({
    id: rows[0]?.id,
    index: 0,
  }));
  const [notice, setNotice] = useState<Notice>();

  // The selection follows its project across reloads; if it went away, what took its place.
  const found = rows.findIndex((r) => r.id === selection.id);
  const index = found === -1 ? Math.max(0, Math.min(selection.index, rows.length - 1)) : found;
  const selected = rows[index];
  // What keys build on, ahead of the next redraw (keys can come faster). Only
  // keys write it: copying render state back would let a late redraw undo a
  // key handled after it. Keys find the selection by id in the current list.
  const pending = useRef({ id: selected?.id, index, filter, typing });
  // Its project went away: keep the one that took its place, so the next
  // reload follows that project rather than whatever lands at this index.
  if (found === -1 && selected && selection.id !== selected.id) {
    setSelection({ id: selected.id, index });
  }

  // Published as the key arrives, not after the next render: the dashboard
  // may handle the very next key (a bound action) before that.
  const publish = (row: ProjectRow | undefined) => ctx.setSelection(row && itemOf(row));
  const setFilter = (next: string) => {
    const now = pending.current;
    now.filter = next;
    setFilterState(next);
    const list = filterRows(all, next);
    const byId = list.findIndex((r) => r.id === now.id);
    publish(list[byId === -1 ? 0 : byId]);
  };
  const setTyping = (next: boolean) => {
    pending.current.typing = next;
    setTypingState(next);
    // On at once, so the next key is text; off after the render (the effect
    // below), so the Enter that ends the filter never reaches a bound action.
    if (next) ctx.setTextEntry(true);
  };

  useEffect(() => ctx.setTextEntry(typing), [ctx, typing]);
  // `dash ctl select projects api`: that project, with any filter cleared.
  useEffect(
    () =>
      ctx.registerSelect((wanted) => {
        const to = all.findIndex((r) => r.id.toLowerCase() === wanted.toLowerCase());
        const row = all[to];
        if (!row) return false;
        Object.assign(pending.current, { id: row.id, index: to, filter: '', typing: false });
        setFilterState('');
        setTypingState(false);
        ctx.setSelection(itemOf(row));
        setSelection({ id: row.id, index: to });
        return true;
      }),
    [ctx, all],
  );
  useEffect(() => ctx.setKeyHints(typing ? FILTER_HINTS : LIST_HINTS), [ctx, typing]);
  useEffect(() => {
    ctx.setSelection(selected && itemOf(selected));
  }, [ctx, selected]);
  // Gone (an error or empty view took its place): nothing to act on, no text entry.
  useEffect(
    () => () => {
      ctx.setSelection(undefined);
      ctx.setTextEntry(false);
    },
    [ctx],
  );

  /** The list keys and clicks act on, and the selected row in it, ahead of the next redraw. */
  const current = () => {
    const now = pending.current;
    const list = filterRows(all, now.filter);
    // Its project gone (a reload, never a key): what the screen selected in its place.
    const find = (id: string | undefined) => list.findIndex((r) => r.id === id);
    const byId = find(now.id) === -1 ? find(selection.id) : find(now.id);
    const at = byId === -1 ? Math.max(0, Math.min(now.index, list.length - 1)) : byId;
    return { list, at };
  };
  const moveTo = (list: readonly ProjectRow[], to: number) => {
    const row = list[to];
    const now = pending.current;
    now.id = row?.id;
    now.index = to;
    setSelection({ id: row?.id, index: to });
    publish(row);
  };

  useWidgetInput((input, key) => {
    const now = pending.current;
    if (now.typing) {
      if (key.escape) {
        setFilter('');
        return setTyping(false);
      }
      if (key.return) return setTyping(false);
      if (key.backspace || key.delete)
        return setFilter(Array.from(now.filter).slice(0, -1).join(''));
      if (key.ctrl && input === 'u') return setFilter('');
      if (key.ctrl || key.meta || key.tab) return;
      return setFilter(now.filter + input.replaceAll(/[\r\n]+/g, ''));
    }
    setNotice(undefined);
    const { list, at } = current();
    const move = (to: number) => moveTo(list, to);
    if (input === 'j' || key.downArrow) return move(Math.min(list.length - 1, at + 1));
    if (input === 'k' || key.upArrow) return move(Math.max(0, at - 1));
    if (input === '/') return setTyping(true);
    const row = list[at];
    if (key.return && row) {
      void ctx.openTab({ name: row.id, cwd: row.path, group: row.workspace }).then(
        (text) => setNotice({ text, error: false }),
        (error: unknown) =>
          setNotice({ text: error instanceof Error ? error.message : String(error), error: true }),
      );
    }
  });

  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  const footer = typing || filter ? 1 : 0;
  const rowsShown = Math.max(0, size.h - footer - (notice ? 1 : 0));
  // Scroll so the selection stays in view.
  const first = Math.min(Math.max(0, index - rowsShown + 1), Math.max(0, rows.length - rowsShown));

  useListMouse({
    rowAt: (y) => (y >= 0 && y < rowsShown && first + y < rows.length ? first + y : undefined),
    selected: () => current().at,
    select: (to) => moveTo(current().list, to),
    step: (by) => {
      const { list, at } = current();
      moveTo(list, Math.max(0, Math.min(list.length - 1, at + by)));
    },
    ignore: () => pending.current.typing,
    idOf: (row) => current().list[row]?.id,
  });

  return (
    <Box flexDirection="column">
      {rows.length === 0 ? (
        <Text {...muted} wrap="truncate">
          No project matches {filter}
        </Text>
      ) : null}
      {rows.slice(first, first + rowsShown).map((row) => {
        const active = focused && row.id === selected?.id && !typing;
        const warning = row.warnings[0];
        return (
          <Box key={row.id} width={size.w}>
            <Box flexGrow={1} flexShrink={1}>
              <Text
                wrap="truncate-end"
                color={active ? ui.color.selectionFg : ui.color.text}
                backgroundColor={active ? ui.color.selectionBg : undefined}
                inverse={active && ui.monochrome}
              >
                {row.name}
                {row.tags.length > 0 ? (
                  <Text {...(active ? {} : muted)}> {row.tags.map((t) => `#${t}`).join(' ')}</Text>
                ) : null}
              </Text>
            </Box>
            <Box flexShrink={0} marginLeft={1}>
              {warning ? (
                <Text color={ui.color.warning}>! {warning}</Text>
              ) : row.branch ? (
                <Text color={ui.color.accent}>{row.branch}</Text>
              ) : null}
            </Box>
          </Box>
        );
      })}
      {typing || filter ? (
        <Text color={typing ? ui.color.accent : ui.color.muted} wrap="truncate-start">
          /{filter}
          {typing ? '▏' : ''}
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

/** The projects from projects.yaml; Enter shows the project's tab or opens one in its folder. */
export function Projects({ data, ...props }: WidgetProps<ProjectsOptions, ProjectsData>) {
  return (
    <ResourceView resource={data} empty="No projects yet: run `dash projects add` in a repository">
      {(loaded) => <List {...props} rows={loaded.rows} />}
    </ResourceView>
  );
}
