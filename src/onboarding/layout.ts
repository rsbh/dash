/**
 * The starter layout `dash init` proposes: only widgets this machine can
 * load, in priority order, on a two-column grid. A board takes the wide
 * column; otherwise the PR lists do.
 */
import type { WidgetReadiness } from '../env/detect.js';

export type StarterWidget = {
  id: string;
  type: string;
  title?: string;
  position: { col: number; row: number; colSpan?: number; rowSpan?: number };
  options?: Record<string, unknown>;
  /** A comment written above the widget in the config. */
  comment?: string;
};

export type StarterLayout = {
  grid: { columns: number[]; rows: number };
  widgets: StarterWidget[];
  /** Widgets left out, and what they need: shown so the person can add them later. */
  leftOut: { type: string; needs: string[] }[];
};

type Candidate = Omit<StarterWidget, 'position'>;

const NEXT_STEPS = [
  'Welcome to dash. To see your work here:',
  '',
  '- export GITHUB_TOKEN=$(gh auth token) for your PRs and reviews',
  '- export LINEAR_API_KEY=… for your Linear board',
  '- dash projects add, in a repository, for your projects',
  '',
  'Then run dash init again, or edit this file.',
].join('\n');

/** Places the widgets of one column down its rows; the last one takes what is left. */
function stack(widgets: readonly Candidate[], col: number, rows: number): StarterWidget[] {
  return widgets.map(({ id, type, title, options, comment }, row) => {
    const rowSpan = row === widgets.length - 1 ? rows - row : 1;
    // In the order the docs write them: position before options.
    return {
      id,
      type,
      ...(title ? { title } : {}),
      position: { col, row, ...(rowSpan > 1 ? { rowSpan } : {}) },
      ...(options ? { options } : {}),
      ...(comment ? { comment } : {}),
    };
  });
}

/**
 * The layout for what is ready. `hasProjects`: some projects are being
 * written, so the projects widget has something to show.
 */
export function starterLayout(
  widgets: readonly WidgetReadiness[],
  options: { hasProjects: boolean },
): StarterLayout {
  const byType = new Map(widgets.map((w) => [w.type, w]));
  const ready = (type: string) => byType.get(type)?.ready === true;
  const leftOut: StarterLayout['leftOut'] = [];
  const want = (type: string) => {
    if (ready(type)) return true;
    const widget = byType.get(type);
    if (widget) leftOut.push({ type, needs: widget.missing.map((m) => m.name) });
    return false;
  };

  const clock: Candidate = {
    id: 'clock',
    type: 'clock',
    options: { zones: ['UTC'] },
    comment: 'The time here and in UTC.',
  };
  const reviews: Candidate = {
    id: 'reviews',
    type: 'github-reviews',
    comment: 'Pull requests waiting for your review.',
  };
  const prs: Candidate = { id: 'prs', type: 'github-prs', comment: 'Your open pull requests.' };
  const board: Candidate = {
    id: 'board',
    type: 'linear-board',
    // No columns: the board makes one per unstarted and started state of your
    // workspace, whatever they are called.
    options: { cycle: 'current' },
    comment: 'Your Linear issues in the current cycle, a column per state.',
  };
  const projects: Candidate = {
    id: 'projects',
    type: 'projects',
    comment: 'Your projects: Enter shows or opens its tab.',
  };

  // Both checked, so each missing one is listed.
  const hasReviews = want('github-reviews');
  const hasPrs = want('github-prs');
  const github = [...(hasReviews ? [reviews] : []), ...(hasPrs ? [prs] : [])];
  const hasBoard = want('linear-board');
  const withProjects = options.hasProjects && want('projects') ? [projects] : [];

  let left: Candidate[];
  let right: Candidate[];
  if (hasBoard) {
    left = [clock, ...github, ...withProjects];
    right = [board];
  } else {
    left = [clock, ...withProjects];
    right = github;
  }
  if (right.length === 0) {
    right = [
      {
        id: 'welcome',
        type: 'text',
        title: 'Next steps',
        options: { align: 'left', text: NEXT_STEPS },
        comment: 'What to set up next. Replace it with any widget.',
      },
    ];
  }
  const rows = Math.max(left.length, right.length);
  return {
    grid: { columns: [1, 2], rows },
    widgets: [...stack(left, 0, rows), ...stack(right, 1, rows)],
    leftOut,
  };
}
