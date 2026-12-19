import { Box, Text } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useListMouse, useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { TodoOptions } from './options.js';
import { PendingList, type Change } from './pending.js';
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
  // `seq` counts the moves keys made, so a redraw can tell whether it shows the latest.
  const [selection, setSelection] = useState<{ id?: string; index: number; seq: number }>({
    id: items[0]?.id,
    index: 0,
    seq: 0,
  });
  const [mode, setModeState] = useState<Mode>({ kind: 'list' });
  const [draft, setDraftState] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();

  // The selection follows its item; if that went away, whatever is now in its place.
  const found = items.findIndex((i) => i.id === selection.id);
  const index = found === -1 ? Math.max(0, Math.min(selection.index, items.length - 1)) : found;
  const selected = items[index];
  // Everything a key builds on, as the keys left it, ahead of the next redraw
  // (keys can come faster): the selection (by id, so a reload that reorders the
  // list does not move it), a pending delete, the editor, and whether an add or
  // edit is being saved. Caught up with what is on screen after each redraw.
  const pending = useRef<{
    id?: string;
    index: number;
    /** The last move keys made; the selection on screen may not show it yet. */
    seq: number;
    confirm?: string;
    mode: Mode;
    draft: string;
    submitting: boolean;
  }>({ id: selected?.id, index, seq: 0, mode, draft, submitting: false });
  // mode and draft are not copied back here: setMode and setDraft keep them, and a
  // redraw that ran before a key (a reload, say) would undo it, as with the selection.
  useEffect(() => {
    // A redraw from before the latest move (a reload, say) must not undo it:
    // the next key would then move from the old row.
    if (selection.seq === pending.current.seq) {
      Object.assign(pending.current, { id: selected?.id, index });
    }
  });
  // The list keys act on, with writes still in flight applied (see PendingList).
  const [pendingList] = useState(() => new PendingList(all));
  useEffect(() => pendingList.loaded(all), [pendingList, all]);
  const setMode = (next: Mode) => {
    pending.current.mode = next;
    setModeState(next);
  };
  const setDraft = (next: string | ((text: string) => string)) => {
    pending.current.draft = typeof next === 'string' ? next : next(pending.current.draft);
    setDraftState(pending.current.draft);
  };
  const setSelected = (list: readonly TodoItem[], i: number, id = list[i]?.id) => {
    const seq = pending.current.seq + 1;
    Object.assign(pending.current, { id, index: i, seq });
    setSelection({ id, index: i, seq });
  };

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
  const save = (change: Change, selectNew = false) => {
    setProblem(undefined);
    let saved: Promise<TodoItem[]>;
    if (data.file) {
      pendingList.sent(change);
      saved = updateTodos(data.file, change).then(
        (next) => {
          pendingList.settled(change, next);
          return next;
        },
        (error: unknown) => {
          pendingList.settled(change);
          throw error;
        },
      );
    } else {
      // In memory: each change builds on the one before, even before a redraw.
      saved = Promise.resolve(pendingList.apply(change));
    }
    return saved.then(
      (next) => {
        setLocal({ base: data.items, items: next });
        const added = next.at(-1);
        if (selectNew && added) setSelected(items, index, added.id);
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
  const submit = (change: Change, selectNew = false) => {
    // Once: a second Enter before the redraw must not add the item twice.
    if (pending.current.submitting) return;
    pending.current.submitting = true;
    void save(change, selectNew).then((ok) => {
      pending.current.submitting = false;
      if (ok) setMode({ kind: 'list' });
    });
  };

  /** The list keys and clicks act on, and the selected item in it, ahead of the next redraw. */
  const current = () => {
    const now = pending.current;
    const list = visibleItems(pendingList.current(), options.showDone);
    const byId = list.findIndex((i) => i.id === now.id);
    const at = byId === -1 ? Math.max(0, Math.min(now.index, list.length - 1)) : byId;
    return { list, at };
  };
  /** Moves the selection, which also drops a pending delete. */
  const moveTo = (list: readonly TodoItem[], to: number) => {
    pending.current.confirm = undefined;
    setConfirmDelete(undefined);
    setSelected(list, to);
  };

  useWidgetInput((input, key) => {
    // From `pending`, not this render: keys can come faster than redraws.
    const now = pending.current;
    if (now.mode.kind !== 'list') {
      if (now.submitting) return;
      if (key.escape) {
        setProblem(undefined);
        return setMode({ kind: 'list' });
      }
      if (key.return) {
        const text = now.draft.trim();
        if (text && now.mode.kind === 'add') return submit(changes.add(text), true);
        if (text && now.mode.kind === 'edit') return submit(changes.setText(now.mode.id, text));
        return setMode({ kind: 'list' });
      }
      if (key.backspace || key.delete) return setDraft(dropLastCharacter);
      if (key.ctrl && input === 'u') return setDraft('');
      if (key.ctrl || key.meta || key.tab) return;
      // A paste can bring several characters, and line breaks.
      return setDraft((d) => d + input.replaceAll(/[\r\n]+/g, ' '));
    }
    const { list, at } = current();
    const item = list[at];
    const deleting = now.confirm;
    now.confirm = undefined;
    setConfirmDelete(undefined);
    if (input === 'j' || key.downArrow) return setSelected(list, Math.min(list.length - 1, at + 1));
    if (input === 'k' || key.upArrow) return setSelected(list, Math.max(0, at - 1));
    if (input === 'a') {
      setDraft('');
      return setMode({ kind: 'add' });
    }
    if (!item) return;
    if (input === ' ') return save(changes.advance(item.id));
    if (input === 'e') {
      setDraft(item.text);
      return setMode({ kind: 'edit', id: item.id });
    }
    if (input === 'd') {
      if (deleting === item.id) {
        // Whatever takes its place is selected next.
        setSelected(list, at, undefined);
        return save(changes.remove(item.id));
      }
      now.confirm = item.id;
      return setConfirmDelete(item.id);
    }
  });

  const footer = (typing ? 1 : 0) + (confirmDelete || problem ? 1 : 0);
  const rows = Math.max(0, size.h - footer);
  // Scroll so the selection stays in view.
  const first = Math.min(Math.max(0, index - rows + 1), Math.max(0, items.length - rows));
  const shown = items.slice(first, first + rows);

  // By id: while a save is in flight, the list keys use can differ from the one drawn.
  useListMouse<string>({
    rowAt: (y) => (y >= 0 && y < rows ? shown[y]?.id : undefined),
    selected: () => {
      const { list, at } = current();
      return list[at]?.id;
    },
    select: (id) => {
      const { list } = current();
      const to = list.findIndex((i) => i.id === id);
      if (to !== -1) moveTo(list, to);
    },
    step: (by) => {
      const { list, at } = current();
      moveTo(list, Math.max(0, Math.min(list.length - 1, at + by)));
    },
    ignore: () => pending.current.mode.kind !== 'list',
  });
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
