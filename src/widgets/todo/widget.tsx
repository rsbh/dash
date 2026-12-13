import { Box, Text } from 'ink';
import { useEffect, useMemo, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { TodoOptions } from './options.js';
import {
  addItem,
  advance,
  removeItem,
  setText,
  type TodoData,
  type TodoItem,
  type TodoStatus,
} from './store.js';

const MARK: Record<TodoStatus, string> = { todo: '[ ]', doing: '[~]', done: '[x]' };

export const LIST_HINTS: readonly KeyHint[] = [
  { key: 'space', label: 'status' },
  { key: 'a', label: 'add' },
  { key: 'e', label: 'edit' },
  { key: 'd', label: 'delete' },
];
const TYPING_HINTS: readonly KeyHint[] = [
  { key: 'enter', label: 'save' },
  { key: 'esc', label: 'cancel' },
];

/** Finished items go last; otherwise the file's order. */
export function visibleItems(items: readonly TodoItem[], showDone: boolean): TodoItem[] {
  const open = items.filter((i) => i.status !== 'done');
  return showDone ? [...open, ...items.filter((i) => i.status === 'done')] : open;
}

type Mode = { kind: 'list' } | { kind: 'add' } | { kind: 'edit'; id: string };

function statusColor(ui: UiTheme, status: TodoStatus) {
  if (status === 'doing') return ui.status.working;
  if (status === 'done') return ui.status.done;
  return ui.color.text;
}

function TodoList({
  data,
  options,
  focused,
  size,
  ctx,
  reload,
}: Omit<WidgetProps<TodoOptions, TodoData>, 'data'> & { data: TodoData }) {
  const ui = useTheme();
  const items = useMemo(
    () => visibleItems(data.items, options.showDone),
    [data.items, options.showDone],
  );
  const [selectedId, setSelectedId] = useState<string | undefined>(items[0]?.id);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const [draft, setDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();

  // The selection follows its item; if that went away, the nearest one.
  const found = items.findIndex((i) => i.id === selectedId);
  const index = found === -1 ? Math.min(items.length - 1, 0) : found;
  const selected = items[index];

  const typing = mode.kind !== 'list';
  useEffect(() => ctx.setTextEntry(typing), [ctx, typing]);
  useEffect(() => () => ctx.setTextEntry(false), [ctx]);
  useEffect(() => ctx.setKeyHints(typing ? TYPING_HINTS : LIST_HINTS), [ctx, typing]);
  useEffect(() => {
    ctx.setSelection(
      selected ? { id: selected.id, text: selected.text, status: selected.status } : undefined,
    );
  }, [ctx, selected]);

  const save = (
    change: Promise<TodoItem[]>,
    select?: (items: TodoItem[]) => string | undefined,
  ) => {
    setProblem(undefined);
    change.then(
      (next) => {
        const id = select?.(next);
        if (id) setSelectedId(id);
        reload();
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };

  useWidgetInput((input, key) => {
    if (typing) {
      if (key.escape) return setMode({ kind: 'list' });
      if (key.return) {
        const text = draft.trim();
        if (text && mode.kind === 'add') save(addItem(data.file, text), (next) => next.at(-1)?.id);
        if (text && mode.kind === 'edit') save(setText(data.file, mode.id, text));
        return setMode({ kind: 'list' });
      }
      if (key.backspace || key.delete) return setDraft((d) => d.slice(0, -1));
      if (key.ctrl && input === 'u') return setDraft('');
      if (key.ctrl || key.meta || key.tab) return;
      // A paste can bring several characters, and line breaks.
      return setDraft((d) => d + input.replaceAll(/[\r\n]+/g, ' '));
    }
    const deleting = confirmDelete;
    setConfirmDelete(undefined);
    if (input === 'j' || key.downArrow)
      return setSelectedId(items[Math.min(items.length - 1, index + 1)]?.id);
    if (input === 'k' || key.upArrow) return setSelectedId(items[Math.max(0, index - 1)]?.id);
    if (input === 'a') {
      setDraft('');
      return setMode({ kind: 'add' });
    }
    if (!selected) return;
    if (input === ' ') return save(advance(data.file, selected.id));
    if (input === 'e') {
      setDraft(selected.text);
      return setMode({ kind: 'edit', id: selected.id });
    }
    if (input === 'd') {
      if (deleting === selected.id) return save(removeItem(data.file, selected.id));
      return setConfirmDelete(selected.id);
    }
  });

  const footer = typing ? 1 : confirmDelete || problem ? 1 : 0;
  const rows = Math.max(0, size.h - footer);
  // Scroll so the selection stays in view.
  const first = Math.min(Math.max(0, index - rows + 1), Math.max(0, items.length - rows));
  const shown = items.slice(first, first + rows);
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };

  return (
    <Box flexDirection="column">
      {items.length === 0 && !typing ? (
        <Text {...muted} wrap="truncate">
          Nothing to do. Press a to add an item.
        </Text>
      ) : null}
      {shown.map((item) => {
        const active = focused && item.id === selected?.id && !typing;
        return (
          <Text
            key={item.id}
            wrap="truncate"
            color={active ? ui.color.selectionFg : statusColor(ui, item.status)}
            backgroundColor={active ? ui.color.selectionBg : undefined}
            inverse={active && ui.monochrome}
            dimColor={item.status === 'done' && !active}
            strikethrough={item.status === 'done'}
          >
            {MARK[item.status]} {item.text}
          </Text>
        );
      })}
      {typing ? (
        <Text color={ui.color.accent} wrap="truncate-start">
          {mode.kind === 'add' ? 'new: ' : 'edit: '}
          {draft}▏
        </Text>
      ) : confirmDelete ? (
        <Text color={ui.color.warning} wrap="truncate">
          Press d again to delete
        </Text>
      ) : problem ? (
        <Text color={ui.color.error} wrap="truncate">
          {problem}
        </Text>
      ) : null}
    </Box>
  );
}

export function Todo(props: WidgetProps<TodoOptions, TodoData>) {
  return (
    <ResourceView resource={props.data} empty="Nothing to do.">
      {(data) => <TodoList {...props} data={data} />}
    </ResourceView>
  );
}
