import { Box, Text } from 'ink';

import { useTheme } from '../theme/context.js';
import type { KeyHint } from '../widgets/types.js';

export type { KeyHint };

const HINT_GAP = 2;

/** A hint where the footer draws it: from column `x`, `width` cells (cut at the room left). */
export type PlacedHint = { hint: KeyHint; x: number; width: number };

/** What a hint shows: `r refresh`, or a disabled one with its reason. */
function hintText(hint: KeyHint): string {
  const text = `${hint.key} ${hint.label}`;
  return hint.disabled === undefined ? text : `${text} (${hint.disabled})`;
}

/**
 * Where each hint goes on a footer `width` wide, and the aside at the right
 * end. Hints that start past the room left are dropped; the last shown may be
 * cut. Drawing and clicks both use this, so they agree.
 */
export function footerLayout(
  hints: readonly KeyHint[],
  width: number,
  aside?: string,
): { placed: PlacedHint[]; room: number; aside?: string } {
  const shownAside = aside ? aside.slice(0, Math.max(0, width - HINT_GAP)) : undefined;
  const room = shownAside ? Math.max(0, width - shownAside.length - HINT_GAP) : width;
  const placed: PlacedHint[] = [];
  let x = 0;
  for (const hint of hints) {
    if (x >= room) break;
    const full = Array.from(hintText(hint)).length;
    placed.push({ hint, x, width: Math.min(full, room - x) });
    x += full + HINT_GAP;
  }
  return { placed, room, aside: shownAside };
}

/**
 * The key hints, on the last line. `aside` (a newer release, say) sits at the
 * right end; hints that do not fit are cut off before it.
 */
export function Footer({
  hints,
  width,
  aside,
}: {
  hints: readonly KeyHint[];
  width: number;
  aside?: string;
}) {
  const ui = useTheme();
  const layout = footerLayout(hints, width, aside);
  return (
    // One line: hints that do not fit are cut off rather than wrapped, which
    // would push the grid out of place.
    <Box width={width} height={1} overflow="hidden">
      <Box position="relative" width={layout.room} height={1} flexShrink={0} overflow="hidden">
        {layout.placed.map(({ hint, x, width: shown }) => (
          <Box key={hint.key} position="absolute" left={x} width={shown} overflow="hidden">
            {hint.disabled === undefined ? (
              <Text wrap="truncate-end">
                <Text bold color={ui.color.accent}>
                  {hint.key}
                </Text>
                <Text color={ui.color.muted} dimColor={ui.monochrome}>
                  {' '}
                  {hint.label}
                </Text>
              </Text>
            ) : (
              // A key that does nothing here: dimmed and struck through, with the reason.
              <Text color={ui.color.muted} dimColor wrap="truncate-end">
                <Text strikethrough>
                  {hint.key} {hint.label}
                </Text>{' '}
                ({hint.disabled})
              </Text>
            )}
          </Box>
        ))}
      </Box>
      {layout.aside ? (
        <Box flexShrink={0} marginLeft={2}>
          <Text color={ui.color.info} wrap="truncate">
            {layout.aside}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
