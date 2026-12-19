import { Box, Text } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useListMouse, useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import { placeholders, type Board, type Card } from './board.js';
import type { LinearOptions } from './options.js';
import { storyFromCard } from '../../start-work/story.js';

export const BOARD_HINTS: readonly KeyHint[] = [
  { key: 'h/l', label: 'column' },
  { key: 's', label: 'start work' },
  { key: 'o', label: 'open' },
  { key: 'y', label: 'copy id' },
];

/** Below this width a column shows identifiers only. */
export const NARROW = 16;
/** The narrowest a column gets; with more columns than fit, the board scrolls sideways. */
export const MIN_COLUMN = 10;

/** How many columns fit in `width`, and the first one to show so `selected` is in view. */
export function columnWindow(
  count: number,
  width: number,
  selected: number,
): { first: number; shown: number } {
  const shown = Math.max(1, Math.min(count, Math.floor((width + 1) / (MIN_COLUMN + 1))));
  const first = Math.min(Math.max(0, selected - shown + 1), Math.max(0, count - shown));
  return { first, shown };
}

type Marker = { text: string; color: string | undefined };

/** The priority marker: one cell, plain ASCII when the terminal has no UTF-8. */
export function priorityMarker(priority: number, ui: UiTheme, ascii: boolean): Marker {
  const pick = (glyph: string, plain: string) => (ascii ? plain : glyph);
  switch (priority) {
    case 1:
      return { text: '!', color: ui.color.error };
    case 2:
      return { text: pick('↑', '^'), color: ui.color.warning };
    case 3:
      return { text: pick('·', '-'), color: ui.color.muted };
    case 4:
      return { text: pick('↓', 'v'), color: ui.color.muted };
    default:
      return { text: ' ', color: undefined };
  }
}

type Spot = { col: number; row: number };

/** Where `id` is on the board, if it is. */
function spotOf(board: Board, id: string | undefined): Spot | undefined {
  if (id === undefined) return undefined;
  for (const [col, column] of board.columns.entries()) {
    const row = column.cards.findIndex((card) => card.identifier === id);
    if (row !== -1) return { col, row };
  }
  return undefined;
}

/** The nearest spot with a card: the same column if it has one, else the next column that does. */
function clampSpot(board: Board, spot: Spot): Spot | undefined {
  const { columns } = board;
  const order = [spot.col, ...columns.keys()].filter((c) => c >= 0 && c < columns.length);
  for (const col of order) {
    const count = columns[col]!.cards.length;
    if (count > 0) return { col, row: Math.min(spot.row, count - 1) };
  }
  return undefined;
}

const cardAt = (board: Board, spot: Spot | undefined): Card | undefined =>
  spot ? board.columns[spot.col]?.cards[spot.row] : undefined;

type Selection = { id?: string } & Spot;

type Held = {
  selection: Selection;
  setSelection: (selection: Selection) => void;
  /**
   * What keys build on, ahead of the next redraw. Keys write it; so does a
   * refresh that took its issue away, and only then.
   */
  pendingRef: { current: Selection };
};

function BoardView({
  board,
  ctx,
  focused,
  size,
  held: { selection, setSelection, pendingRef },
}: Omit<WidgetProps<LinearOptions, Board>, 'data' | 'reload' | 'options'> & {
  board: Board;
  held: Held;
}) {
  const ui = useTheme();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();

  // The selection follows its issue across refreshes; if it went away, the nearest card.
  const spot = spotOf(board, selection.id) ?? clampSpot(board, selection);
  const selected = cardAt(board, spot);
  // After a redraw: if a refresh took the selected issue away, what took its place
  // is the selection now, so the old issue coming back later does not take it
  // back. Keys go on from it too; an issue keys chose that is still here stays
  // theirs (the redraw may simply be behind them).
  const replaced =
    !!selected && selection.id !== selected.identifier && !spotOf(board, selection.id);
  useEffect(() => {
    if (!selected || !spot) return;
    if (replaced) setSelection({ id: selected.identifier, ...spot });
    if (!spotOf(board, pendingRef.current.id)) {
      pendingRef.current = { id: selected.identifier, ...spot };
    }
    // After every redraw: cheap, and nothing to keep in step.
  });

  useEffect(() => ctx.setSelection(placeholders(selected)), [ctx, selected]);
  useEffect(() => () => ctx.setSelection(undefined), [ctx]);
  // `dash ctl select board ENG-123`: that card, in whichever column it is.
  useEffect(
    () =>
      ctx.registerSelect((wanted) => {
        const id = wanted.toUpperCase();
        const to = spotOf(board, id);
        if (!to) return false;
        pendingRef.current = { id, ...to };
        ctx.setSelection(placeholders(cardAt(board, to)));
        setSelection({ id, ...to });
        return true;
      }),
    [ctx, board, pendingRef, setSelection],
  );

  const report = (work: Promise<void>, done: string) =>
    work.then(
      () => setNotice({ text: done, error: false }),
      (error: unknown) =>
        setNotice({ text: error instanceof Error ? error.message : String(error), error: true }),
    );

  /** The card keys and clicks build on, ahead of the next redraw. */
  const spotNow = () => {
    const now = pendingRef.current;
    return spotOf(board, now.id) ?? spotOf(board, selection.id) ?? clampSpot(board, now);
  };
  const go = (to: Spot) => {
    const card = cardAt(board, to);
    Object.assign(pendingRef.current, { id: card?.identifier, ...to });
    // Now, not after the redraw: an action key right behind this one acts on it.
    ctx.setSelection(placeholders(card));
    setSelection({ id: card?.identifier, ...to });
  };

  useWidgetInput((input, key) => {
    setNotice(undefined);
    const at = spotNow();
    if (!at) return;
    const column = board.columns[at.col]!;
    if (input === 'j' || key.downArrow) {
      return go({ col: at.col, row: Math.min(column.cards.length - 1, at.row + 1) });
    }
    if (input === 'k' || key.upArrow) return go({ col: at.col, row: Math.max(0, at.row - 1) });
    if (input === 'l' || key.rightArrow || input === 'h' || key.leftArrow) {
      const step = input === 'l' || key.rightArrow ? 1 : -1;
      // The next column that has a card, at its first card.
      for (let col = at.col + step; col >= 0 && col < board.columns.length; col += step) {
        if (board.columns[col]!.cards.length > 0) return go({ col, row: 0 });
      }
      return;
    }
    const card = cardAt(board, at);
    if (!card) return;
    if (input === 'o') return void report(ctx.openUrl(card.url), `Opened ${card.identifier}`);
    if (input === 'y') return void report(ctx.copy(card.identifier), `Copied ${card.identifier}`);
    if (input === 's') return ctx.startWork(storyFromCard(card));
  });

  const view = columnWindow(board.columns.length, size.w, spot?.col ?? 0);
  const count = view.shown;
  const width = Math.max(1, Math.floor((size.w - (count - 1)) / count));
  const before = view.first;
  const after = board.columns.length - view.first - view.shown;
  const narrow = width < NARROW;
  const lines = Math.max(0, size.h - board.warnings.length - (notice ? 1 : 0) - 1);
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  const ascii = board.ascii ?? false;
  // The columns on screen: how many cards each shows, from which.
  const shownColumns = board.columns
    .slice(view.first, view.first + view.shown)
    .map((column, at) => {
      const col = view.first + at;
      const hidden = column.total - column.cards.length;
      const rows = Math.max(0, lines - (hidden > 0 ? 1 : 0));
      const active = spot?.col === col ? spot.row : -1;
      // Scroll so the selection stays in view.
      const top = Math.min(Math.max(0, active - rows + 1), Math.max(0, column.cards.length - rows));
      return { column, col, at, hidden, rows, top };
    });

  // Cards below each column's name; the column is found by x, a gap of one between columns.
  useListMouse<string>({
    rowAt: (y, x) => {
      const shown = shownColumns[Math.floor(x / (width + 1))];
      const line = y - board.warnings.length - 1;
      if (!shown || x % (width + 1) === width || line < 0 || line >= shown.rows) return undefined;
      return shown.column.cards[shown.top + line]?.identifier;
    },
    selected: () => cardAt(board, spotNow())?.identifier,
    select: (id) => {
      const to = spotOf(board, id);
      if (!to) return;
      setNotice(undefined);
      go(to);
    },
    step: (by) => {
      const at = spotNow();
      if (!at) return;
      const cards = board.columns[at.col]!.cards.length;
      go({ col: at.col, row: Math.max(0, Math.min(cards - 1, at.row + by)) });
    },
  });

  return (
    <Box flexDirection="column" width={size.w}>
      {board.warnings.map((warning) => (
        <Text key={warning} color={ui.color.warning} wrap="truncate">
          {warning}
        </Text>
      ))}
      <Box flexDirection="row" gap={1}>
        {shownColumns.map(({ column, at, hidden, rows, top }) => {
          const edge = `${at === 0 && before > 0 ? '‹ ' : ''}`;
          const more = at === view.shown - 1 && after > 0 ? ' ›' : '';
          return (
            <Box key={column.name} flexDirection="column" width={width} flexShrink={0}>
              <Text bold color={ui.color.accent} wrap="truncate-end">
                {edge}
                {column.name} <Text {...muted}>{column.total}</Text>
                {more}
              </Text>
              {column.cards.slice(top, top + rows).map((card) => {
                const on = focused && card.identifier === selected?.identifier;
                const marker = priorityMarker(card.priority, ui, ascii);
                return (
                  <Text
                    key={card.identifier}
                    wrap="truncate-end"
                    color={on ? ui.color.selectionFg : ui.color.text}
                    backgroundColor={on ? ui.color.selectionBg : undefined}
                    inverse={on && ui.monochrome}
                  >
                    <Text color={on ? undefined : marker.color}>{marker.text}</Text>{' '}
                    <Text {...(on ? {} : muted)}>{card.identifier}</Text>
                    {narrow ? '' : ` ${card.title}`}
                  </Text>
                );
              })}
              {hidden > 0 && rows >= 0 && lines > 1 ? (
                <Text {...muted} wrap="truncate">
                  +{hidden} more
                </Text>
              ) : null}
            </Box>
          );
        })}
      </Box>
      {notice ? (
        <Text color={notice.error ? ui.color.error : ui.color.muted} wrap="truncate">
          {notice.text}
        </Text>
      ) : null}
    </Box>
  );
}

/** Linear issues as a board: one column per workflow state, cards most urgent first. */
export function LinearBoard({ data, ...props }: WidgetProps<LinearOptions, Board>) {
  // Held here, not in the board: a failed refresh replaces the board with its
  // error, and the selection must still be there when the board comes back.
  const [selection, setSelection] = useState<Selection>({ col: 0, row: 0 });
  const pendingRef = useRef<Selection>({ col: 0, row: 0 });
  const held = { selection, setSelection, pendingRef };
  return (
    <ResourceView resource={data} empty="No issues match">
      {(board) => <BoardView {...props} board={board} held={held} />}
    </ResourceView>
  );
}
