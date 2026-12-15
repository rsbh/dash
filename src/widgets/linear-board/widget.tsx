import { Box, Text } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import { placeholders, type Board, type Card } from './board.js';
import type { LinearOptions } from './options.js';

export const BOARD_HINTS: readonly KeyHint[] = [
  { key: 'h/l', label: 'column' },
  { key: 'o', label: 'open' },
  { key: 'y', label: 'copy id' },
];

/** Below this width a column shows identifiers only. */
export const NARROW = 16;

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

function BoardView({
  board,
  ctx,
  focused,
  size,
}: Omit<WidgetProps<LinearOptions, Board>, 'data' | 'reload' | 'options'> & { board: Board }) {
  const ui = useTheme();
  const first = clampSpot(board, { col: 0, row: 0 });
  const [selection, setSelection] = useState<Selection>(() => ({
    id: cardAt(board, first)?.identifier,
    col: first?.col ?? 0,
    row: 0,
  }));
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();

  // The selection follows its issue across refreshes; if it went away, the nearest card.
  const spot = spotOf(board, selection.id) ?? clampSpot(board, selection);
  const selected = cardAt(board, spot);
  // Its issue went away: what took its place is the selection now.
  if (selected && selection.id !== selected.identifier && !spotOf(board, selection.id)) {
    setSelection({ id: selected.identifier, ...spot! });
  }
  // What keys build on, ahead of the next redraw. Only keys write it; when its
  // issue is gone (a refresh), keys use what the screen selected instead.
  const pending = useRef<Selection>({ ...selection });

  useEffect(() => ctx.setSelection(placeholders(selected)), [ctx, selected]);
  useEffect(() => () => ctx.setSelection(undefined), [ctx]);

  const report = (work: Promise<void>, done: string) =>
    work.then(
      () => setNotice({ text: done, error: false }),
      (error: unknown) =>
        setNotice({ text: error instanceof Error ? error.message : String(error), error: true }),
    );

  useWidgetInput((input, key) => {
    setNotice(undefined);
    const now = pending.current;
    const at = spotOf(board, now.id) ?? spotOf(board, selection.id) ?? clampSpot(board, now);
    if (!at) return;
    const go = (to: Spot) => {
      const card = cardAt(board, to);
      Object.assign(now, { id: card?.identifier, ...to });
      // Now, not after the redraw: an action key right behind this one acts on it.
      ctx.setSelection(placeholders(card));
      setSelection({ id: card?.identifier, ...to });
    };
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
  });

  const count = Math.max(1, board.columns.length);
  const width = Math.max(1, Math.floor((size.w - (count - 1)) / count));
  const narrow = width < NARROW;
  const lines = Math.max(0, size.h - board.warnings.length - (notice ? 1 : 0) - 1);
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  const ascii = board.ascii ?? false;

  return (
    <Box flexDirection="column" width={size.w}>
      {board.warnings.map((warning) => (
        <Text key={warning} color={ui.color.warning} wrap="truncate">
          {warning}
        </Text>
      ))}
      <Box flexDirection="row" gap={1}>
        {board.columns.map((column, col) => {
          const hidden = column.total - column.cards.length;
          const rows = Math.max(0, lines - (hidden > 0 ? 1 : 0));
          const active = spot?.col === col ? spot.row : -1;
          // Scroll so the selection stays in view.
          const top = Math.min(
            Math.max(0, active - rows + 1),
            Math.max(0, column.cards.length - rows),
          );
          return (
            <Box key={column.name} flexDirection="column" width={width} flexShrink={0}>
              <Text bold color={ui.color.accent} wrap="truncate-end">
                {column.name} <Text {...muted}>{column.total}</Text>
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
  return (
    <ResourceView resource={data} empty="No issues match">
      {(board) => <BoardView {...props} board={board} />}
    </ResourceView>
  );
}
