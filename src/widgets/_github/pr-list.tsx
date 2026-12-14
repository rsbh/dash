import { Box, Text } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useWidgetInput } from '../input.js';
import type { KeyHint, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { CheckState, Pr, PrData, ReviewState } from './api.js';
import type { GithubOptions } from './options.js';
import type { Variant } from './query.js';

export const PR_HINTS: readonly KeyHint[] = [
  { key: 'o', label: 'open' },
  { key: 'y', label: 'copy link' },
];

const EMPTY: Record<Variant, string> = {
  mine: 'No open PRs',
  reviews: 'No reviews requested',
};

type Marker = { text: string; color: string | undefined };

/** Single-width glyphs, or plain ASCII when the terminal has no colors or no UTF-8. */
export function markers(pr: Pr, ui: UiTheme, ascii: boolean): Marker[] {
  const pick = (glyph: string, plain: string) => (ascii ? plain : glyph);
  // The check glyphs differ only by color: without colors, use the words.
  const pickCheck = (glyph: string, plain: string) => (ascii || ui.monochrome ? plain : glyph);
  const out: Marker[] = [];
  if (pr.draft) out.push({ text: pick('◌', 'D'), color: ui.color.muted });
  const checks: Record<CheckState, Marker> = {
    passing: { text: pickCheck('●', 'ok'), color: ui.color.success },
    failing: { text: pickCheck('●', 'x'), color: ui.color.error },
    pending: { text: pickCheck('●', '..'), color: ui.color.warning },
  };
  if (pr.checks) out.push(checks[pr.checks]);
  const reviews: Record<ReviewState, Marker> = {
    approved: { text: pick('✓', 'A'), color: ui.color.success },
    changes: { text: pick('✗', 'C'), color: ui.color.error },
    pending: { text: pick('○', 'R'), color: ui.color.muted },
  };
  if (pr.review) out.push(reviews[pr.review]);
  return out;
}

const keyOf = (pr: Pr) => `${pr.repo}#${pr.number}`;

/** What actions bound to the widget get for `pr`. */
function placeholders(pr: Pr | undefined) {
  return pr
    ? {
        number: pr.number,
        repo: pr.repo,
        owner: pr.owner,
        name: pr.name,
        branch: pr.branch,
        url: pr.url,
        title: pr.title,
        author: pr.author,
      }
    : undefined;
}

function List({
  variant,
  data,
  focused,
  size,
  ctx,
}: Omit<WidgetProps<GithubOptions, PrData>, 'data' | 'reload' | 'options'> & {
  variant: Variant;
  data: PrData;
}) {
  const ui = useTheme();
  const { prs, ascii } = data;
  // Anchored to the first PR from the start, so a refresh that adds one above keeps it.
  const [selection, setSelection] = useState<{ key?: string; index: number }>(() => ({
    key: prs[0] && keyOf(prs[0]),
    index: 0,
  }));
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();

  // The selection follows its PR across refreshes; if it went away, what took its place.
  const found = prs.findIndex((pr) => keyOf(pr) === selection.key);
  const index = found === -1 ? Math.max(0, Math.min(selection.index, prs.length - 1)) : found;
  const selected = prs[index];
  // Its PR went away and another took its place: that one is the selection now,
  // so the next refresh follows it (adjusted while rendering, as React advises).
  if (found === -1 && selected && selection.key !== keyOf(selected)) {
    setSelection({ key: keyOf(selected), index });
  }
  const select = (i: number) => setSelection({ key: prs[i] && keyOf(prs[i]), index: i });
  // The selection as the keys left it, ahead of the next redraw (keys can come
  // faster); caught up with what is on screen after each one.
  const pending = useRef(index);
  useEffect(() => {
    pending.current = index;
  });

  useEffect(() => {
    ctx.setSelection(placeholders(selected));
  }, [ctx, selected]);
  // Gone (an error or empty view took its place): actions have no PR to act on.
  useEffect(() => () => ctx.setSelection(undefined), [ctx]);

  const report = (work: Promise<void>, done: string) =>
    work.then(
      () => setNotice({ text: done, error: false }),
      (error: unknown) =>
        setNotice({ text: error instanceof Error ? error.message : String(error), error: true }),
    );

  useWidgetInput((input, key) => {
    setNotice(undefined);
    const at = Math.max(0, Math.min(pending.current, prs.length - 1));
    const move = (to: number) => {
      pending.current = to;
      // Now, not after the redraw: an action key right behind this one acts on it.
      ctx.setSelection(placeholders(prs[to]));
      select(to);
    };
    if (input === 'j' || key.downArrow) return move(Math.min(prs.length - 1, at + 1));
    if (input === 'k' || key.upArrow) return move(Math.max(0, at - 1));
    const current = prs[at];
    if (!current) return;
    if (input === 'o') return void report(ctx.openUrl(current.url), `Opened ${keyOf(current)}`);
    if (input === 'y') return void report(ctx.copy(current.url), 'Copied the link');
  });

  const rows = Math.max(0, size.h - (notice ? 1 : 0));
  // Scroll so the selection stays in view.
  const first = Math.min(Math.max(0, index - rows + 1), Math.max(0, prs.length - rows));
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  return (
    <Box flexDirection="column" width={size.w}>
      {prs.slice(first, first + rows).map((pr) => {
        const active = focused && pr === selected;
        const marks = markers(pr, ui, ascii);
        return (
          <Box key={keyOf(pr)} width={size.w}>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text
                wrap="truncate-end"
                color={active ? ui.color.selectionFg : ui.color.text}
                backgroundColor={active ? ui.color.selectionBg : undefined}
                inverse={active && ui.monochrome}
              >
                <Text color={active ? undefined : ui.color.accent}>
                  {pr.repo}#{pr.number}
                </Text>
                {variant === 'reviews' ? (
                  <Text {...(active ? {} : muted)}> @{pr.author}</Text>
                ) : null}{' '}
                {pr.title}
              </Text>
            </Box>
            {marks.length > 0 ? (
              <Box flexShrink={0} marginLeft={1}>
                {marks.map((mark, i) => (
                  <Text key={i} color={mark.color}>
                    {i > 0 ? ' ' : ''}
                    {mark.text}
                  </Text>
                ))}
              </Box>
            ) : null}
          </Box>
        );
      })}
      {notice ? (
        <Text color={notice.error ? ui.color.error : ui.color.muted} wrap="truncate">
          {notice.text}
        </Text>
      ) : null}
    </Box>
  );
}

/** The list both GitHub widgets draw: one PR per row, with its markers on the right. */
export function PrList({
  variant,
  data,
  ...props
}: WidgetProps<GithubOptions, PrData> & { variant: Variant }) {
  return (
    <ResourceView resource={data} empty={EMPTY[variant]}>
      {(loaded) => <List variant={variant} data={loaded} {...props} />}
    </ResourceView>
  );
}
