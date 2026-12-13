import { Box, Text } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { TodoOptions } from './options.js';
import { changes, updateTodos, type TodoData, type TodoItem, type TodoStatus } from './store.js';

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

const graphemes = new Intl.Segmenter();

/** The text without its last character as a reader sees it (an emoji, an accented letter). */
export function dropLastCharacter(text: string): string {
  let last = 0;
  for (const { index } of graphemes.segment(text)) last = index;
  return text.slice(0, last);
}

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
  // The list after our own last change, until the next load replaces it. Without
  // a file (a fixture in the playground) this is the only copy: nothing is written.
  const [local, setLocal] = useState<{ base: TodoItem[]; items: TodoItem[] }>();
  const all = local?.base === data.items ? local.items : data.items;
  const items = useMemo(() => visibleItems(all, options.showDone), [all, options.showDone]);
  // The selected item, and where it was, so a deleted item's neighbour takes over.
  const [selection, setSelection] = useState<{ id?: string; index: number }>({
    id: items[0]?.id,
    index: 0,
  });
  const select = (i: number) => setSelection({ id: items[i]?.id, index: i });
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const [draft, setDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();

  // The selection follows its item; if that went away, whatever is now in its place.
  const found = items.findIndex((i) => i.id === selection.id);
  const index = found === -1 ? Math.max(0, Math.min(selection.index, items.length - 1)) : found;
  const selected = items[index];
  // The selection and a pending delete as the keys left them, ahead of the next
  // redraw; caught up with what is on screen after each one.
  const pending = useRef<{ index: number; confirm?: string }>({ index });
  useEffect(() => {
    pending.current.index = index;
  });

  const typing = mode.kind !== 'list';
  useEffect(() => ctx.setTextEntry(typing), [ctx, typing]);
  useEffect(() => () => ctx.setTextEntry(false), [ctx]);
  useEffect(() => ctx.setKeyHints(typing ? TYPING_HINTS : LIST_HINTS), [ctx, typing]);
  // Gone (an error view took its place): actions have no item to act on.
  useEffect(() => () => ctx.setSelection(undefined), [ctx]);
  useEffect(() => {
    ctx.setSelection(
      selected ? { id: selected.id, text: selected.text, status: selected.status } : undefined,
    );
  }, [ctx, selected]);

  /** Applies `change`; resolves with whether it was saved (else `problem` says why). */
  const save = (change: (list: TodoItem[]) => TodoItem[], selectNew = false) => {
    setProblem(undefined);
    const saved = data.file ? updateTodos(data.file, change) : Promise.resolve(change(all));
    return saved.then(
      (next) => {
        setLocal({ base: data.items, items: next });
        const added = next.at(-1);
        if (selectNew && added) setSelection({ id: added.id, index });
        if (data.file) reload();
        return true;
      },
      (error: unknown) => {
        setProblem(error instanceof Error ? error.message : String(error));
        return false;
      },
    );
  };
  // An add or edit being saved: the editor stays open, with its text, until it is.
  const [submitting, setSubmitting] = useState(false);
  const submit = (change: (list: TodoItem[]) => TodoItem[], selectNew = false) => {
    setSubmitting(true);
    void save(change, selectNew).then((ok) => {
      setSubmitting(false);
      if (ok) setMode({ kind: 'list' });
    });
  };

  useWidgetInput((input, key) => {
    if (typing) {
      if (submitting) return;
      if (key.escape) {
        setProblem(undefined);
        return setMode({ kind: 'list' });
      }
      if (key.return) {
        const text = draft.trim();
        if (text && mode.kind === 'add') return submit(changes.add(text), true);
        if (text && mode.kind === 'edit') return submit(changes.setText(mode.id, text));
        return setMode({ kind: 'list' });
      }
      if (key.backspace || key.delete) return setDraft(dropLastCharacter);
      if (key.ctrl && input === 'u') return setDraft('');
      if (key.ctrl || key.meta || key.tab) return;
      // A paste can bring several characters, and line breaks.
      return setDraft((d) => d + input.replaceAll(/[\r\n]+/g, ' '));
    }
    // From `pending`, not this render: keys can come faster than redraws.
    const at = Math.max(0, Math.min(pending.current.index, items.length - 1));
    const current = items[at];
    const deleting = pending.current.confirm;
    pending.current.confirm = undefined;
    setConfirmDelete(undefined);
    const move = (to: number) => {
      pending.current.index = to;
      select(to);
    };
    if (input === 'j' || key.downArrow) return move(Math.min(items.length - 1, at + 1));
    if (input === 'k' || key.upArrow) return move(Math.max(0, at - 1));
    if (input === 'a') {
      setDraft('');
      return setMode({ kind: 'add' });
    }
    if (!current) return;
    if (input === ' ') return save(changes.advance(current.id));
    if (input === 'e') {
      setDraft(current.text);
      return setMode({ kind: 'edit', id: current.id });
    }
    if (input === 'd') {
      if (deleting === current.id) {
        setSelection({ id: undefined, index: at });
        return save(changes.remove(current.id));
      }
      pending.current.confirm = current.id;
      return setConfirmDelete(current.id);
    }
  });

  const footer = (typing ? 1 : 0) + (confirmDelete || problem ? 1 : 0);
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
      ) : null}
      {confirmDelete ? (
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
