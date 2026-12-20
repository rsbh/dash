import { Box, Text } from 'ink';
import { useEffect, useRef, useState } from 'react';
import type { Key } from 'ink';
import { useTheme, type UiTheme } from '../../theme/context.js';
import { useListMouse, useWidgetInput } from '../input.js';
import type { KeyHint, Size, WidgetCtx, WidgetProps } from '../types.js';
import { ResourceView } from '../use-resource.js';
import type { CheckState, Pr, PrData, ReviewState } from './api.js';
import { prTabArgv, prTabName, type OpenMode } from './checkout.js';
import type { GithubOptions } from './options.js';
import { storyFromPr } from '../../start-work/story.js';
import type { Variant } from './query.js';

export const PR_HINTS: readonly KeyHint[] = [
  { key: 'enter', label: 'open…' },
  { key: 's', label: 'start work' },
  { key: 'o', label: 'browser' },
  { key: 'y', label: 'copy link' },
];
const MENU_HINTS: readonly KeyHint[] = [
  { key: '1-3', label: 'pick' },
  { key: 'enter', label: 'pick' },
  { key: 'esc', label: 'close' },
];

type Choice = { label: string; mode?: OpenMode; disabled?: string };

/** The Enter menu's choices for `pr`; the tab ones disabled, with why, when they cannot work. */
export function menuChoices(
  pr: Pr,
  ctx: Pick<WidgetCtx, 'tabsUnavailable' | 'findProject'>,
): Choice[] {
  const disabled =
    ctx.tabsUnavailable() ??
    (ctx.findProject({ repo: pr.repo })
      ? undefined
      : `No project for ${pr.repo}: add it with \`dash projects add\``);
  return [
    { label: 'Open in browser' },
    { label: 'Open in new tab', mode: 'tab', disabled },
    { label: 'Open in new tab with Claude', mode: 'claude', disabled },
  ];
}

/** The next enabled choice from `at` in `step` direction, or `at` when there is none. */
function nextChoice(choices: readonly Choice[], at: number, step: 1 | -1): number {
  for (let i = at + step; i >= 0 && i < choices.length; i += step) {
    if (!choices[i]!.disabled) return i;
  }
  return at;
}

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

type Menu = { pr: Pr; choice: number };

function List({
  variant,
  data,
  focused,
  size,
  ctx,
  options,
}: Omit<WidgetProps<GithubOptions, PrData>, 'data' | 'reload'> & {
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
  const [menu, setMenuState] = useState<Menu>();

  // The selection follows its PR across refreshes; if it went away, what took its place.
  const found = prs.findIndex((pr) => keyOf(pr) === selection.key);
  const index = found === -1 ? Math.max(0, Math.min(selection.index, prs.length - 1)) : found;
  const selected = prs[index];
  // The selection and menu as the keys left them, ahead of the next redraw
  // (keys can come faster). Only keys write it: copying render state back
  // would let a late redraw undo a key handled after it. Keys find the
  // selected PR by its key in the current list.
  const pending = useRef<{ key?: string; index: number; menu?: Menu }>({
    key: selected && keyOf(selected),
    index,
    menu,
  });
  // Its PR went away and another took its place: that one is the selection now,
  // so the next refresh follows it (adjusted while rendering, as React advises).
  if (found === -1 && selected && selection.key !== keyOf(selected)) {
    setSelection({ key: keyOf(selected), index });
  }
  const select = (i: number) => setSelection({ key: prs[i] && keyOf(prs[i]), index: i });
  const setMenu = (next: Menu | undefined) => {
    pending.current.menu = next;
    setMenuState(next);
    // The menu takes every key (Esc closes it rather than quitting dash): on
    // at once, so the next key is the menu's; off after the redraw (below).
    if (next) ctx.setTextEntry(true);
  };
  const menuOpen = menu !== undefined;
  useEffect(() => {
    if (!menuOpen) ctx.setTextEntry(false);
  }, [ctx, menuOpen]);
  useEffect(() => ctx.setKeyHints(menuOpen ? MENU_HINTS : PR_HINTS), [ctx, menuOpen]);

  useEffect(() => {
    ctx.setSelection(placeholders(selected));
  }, [ctx, selected]);
  // `dash ctl select prs acme/api#42`: that PR, with any menu closed.
  useEffect(
    () =>
      ctx.registerSelect((wanted) => {
        const to = prs.findIndex((pr) => keyOf(pr).toLowerCase() === wanted.toLowerCase());
        const pr = prs[to];
        if (!pr) return false;
        Object.assign(pending.current, { key: keyOf(pr), index: to, menu: undefined });
        setMenuState(undefined);
        ctx.setSelection(placeholders(pr));
        setSelection({ key: keyOf(pr), index: to });
        return true;
      }),
    [ctx, prs],
  );
  // Gone (an error or empty view took its place): actions have no PR to act on.
  // Gone with the menu open (a refresh came back empty or failed): give the
  // keys back, or the dashboard ignores Tab, r, q and Esc until it returns.
  useEffect(
    () => () => {
      ctx.setSelection(undefined);
      ctx.setTextEntry(false);
    },
    [ctx],
  );

  const report = (work: Promise<unknown>, done?: string) =>
    work.then(
      (result) =>
        setNotice({ text: done ?? (typeof result === 'string' ? result : ''), error: false }),
      (error: unknown) =>
        setNotice({ text: error instanceof Error ? error.message : String(error), error: true }),
    );

  const pick = (pr: Pr, choice: Choice) => {
    if (choice.disabled) return;
    setMenu(undefined);
    if (!choice.mode) return void report(ctx.openUrl(pr.url), `Opened ${keyOf(pr)}`);
    const project = ctx.findProject({ repo: pr.repo });
    if (!project) return;
    void report(
      ctx.openTab({
        name: prTabName(pr),
        cwd: project.path,
        argv: prTabArgv(pr, choice.mode, options.claude),
      }),
    );
  };

  /** Keys while the menu is open: move, pick by number or Enter, Esc closes. */
  const menuKey = (open: Menu, input: string, key: Key) => {
    const choices = menuChoices(open.pr, ctx);
    if (key.escape || input === 'q') return setMenu(undefined);
    if (input === 'j' || key.downArrow) {
      return setMenu({ ...open, choice: nextChoice(choices, open.choice, 1) });
    }
    if (input === 'k' || key.upArrow) {
      return setMenu({ ...open, choice: nextChoice(choices, open.choice, -1) });
    }
    if (key.return) return pick(open.pr, choices[open.choice]!);
    const number = Number(input);
    if (Number.isInteger(number) && number >= 1 && number <= choices.length) {
      return pick(open.pr, choices[number - 1]!);
    }
  };

  /** The selected PR keys and clicks build on, ahead of the next redraw. */
  const indexNow = () => {
    const now = pending.current;
    // Its PR gone (a refresh, never a key): what the screen selected in its place.
    const find = (k: string | undefined) => prs.findIndex((pr) => keyOf(pr) === k);
    const byKey = find(now.key) === -1 ? find(selection.key) : find(now.key);
    return byKey === -1 ? Math.max(0, Math.min(now.index, prs.length - 1)) : byKey;
  };
  const move = (to: number) => {
    const now = pending.current;
    now.index = to;
    now.key = prs[to] && keyOf(prs[to]);
    // Now, not after the redraw: an action key right behind this one acts on it.
    ctx.setSelection(placeholders(prs[to]));
    select(to);
  };

  useWidgetInput((input, key) => {
    setNotice(undefined);
    const open = pending.current.menu;
    if (open) return menuKey(open, input, key);
    const at = indexNow();
    if (input === 'j' || key.downArrow) return move(Math.min(prs.length - 1, at + 1));
    if (input === 'k' || key.upArrow) return move(Math.max(0, at - 1));
    const current = prs[at];
    if (!current) return;
    if (key.return) return setMenu({ pr: current, choice: 0 });
    if (input === 'o') return void report(ctx.openUrl(current.url), `Opened ${keyOf(current)}`);
    if (input === 'y') return void report(ctx.copy(current.url), 'Copied the link');
    if (input === 's') return ctx.startWork(storyFromPr(current));
  });

  const rows = Math.max(0, size.h - (notice ? 1 : 0));
  // Scroll so the selection stays in view.
  const first = Math.min(Math.max(0, index - rows + 1), Math.max(0, prs.length - rows));

  // The menu keeps its number keys; clicks wait until it closes.
  useListMouse({
    rowAt: (y) => (y >= 0 && y < rows && first + y < prs.length ? first + y : undefined),
    selected: indexNow,
    select: (to) => {
      setNotice(undefined);
      move(to);
    },
    step: (by) => move(Math.max(0, Math.min(prs.length - 1, indexNow() + by))),
    ignore: () => pending.current.menu !== undefined,
    idOf: (row) => (prs[row] ? keyOf(prs[row]) : undefined),
  });

  if (menu) return <PrMenu menu={menu} choices={menuChoices(menu.pr, ctx)} size={size} />;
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

/**
 * The menu in place of the list: the PR, then its numbered choices. Short on
 * room, it drops the PR line, then shows only the selected choice.
 */
function PrMenu({ menu, choices, size }: { menu: Menu; choices: Choice[]; size: Size }) {
  const ui = useTheme();
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  const header = size.h > choices.length;
  const shown =
    size.h >= choices.length
      ? choices.map((c, i) => [c, i] as const)
      : [[choices[menu.choice]!, menu.choice] as const];
  return (
    <Box flexDirection="column" width={size.w}>
      {header ? (
        <Text wrap="truncate-end">
          <Text color={ui.color.accent}>{keyOf(menu.pr)}</Text> {menu.pr.title}
        </Text>
      ) : null}
      {shown.map(([choice, i]) => {
        const active = i === menu.choice;
        return (
          <Text
            key={choice.label}
            wrap="truncate-end"
            color={active ? ui.color.selectionFg : choice.disabled ? ui.color.muted : ui.color.text}
            backgroundColor={active ? ui.color.selectionBg : undefined}
            inverse={active && ui.monochrome}
            dimColor={!active && Boolean(choice.disabled) && ui.monochrome}
          >
            {i + 1} {choice.label}
            {choice.disabled ? <Text {...(active ? {} : muted)}> · {choice.disabled}</Text> : null}
          </Text>
        );
      })}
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
