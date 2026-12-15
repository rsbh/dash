import type { BoardAnswer, Issue, WorkflowState } from './api.js';
import type { LinearOptions } from './options.js';

/** A card: what the board shows, and what actions get as placeholders. */
export type Card = {
  identifier: string;
  title: string;
  /** The issue's description (Markdown), for starting work on it. */
  description?: string;
  url: string;
  /** Linear's suggested git branch name. */
  branch: string;
  state: string;
  team: string;
  priority: number;
  updatedAt: string;
};

export type Column = { name: string; total: number; cards: Card[] };

/** What the widget loads: its columns, and what to warn about (unknown column names). */
export type Board = {
  columns: Column[];
  warnings: string[];
  /** Draw markers as plain ASCII (no UTF-8 locale). */
  ascii?: boolean;
};

/** Workflow state types in board order; the default columns use the first two. */
const TYPE_ORDER = ['backlog', 'unstarted', 'started', 'completed', 'canceled'];
const DEFAULT_TYPES = new Set(['unstarted', 'started']);

/** 1 urgent … 4 low first, then 0 (no priority). */
const rank = (priority: number) => (priority === 0 ? 5 : priority);

/** Most urgent first; the same priority, most recently updated first. */
export function compareCards(a: Card, b: Card): number {
  return rank(a.priority) - rank(b.priority) || b.updatedAt.localeCompare(a.updatedAt);
}

const toCard = (issue: Issue): Card => ({
  identifier: issue.identifier,
  title: issue.title,
  description: issue.description ?? undefined,
  url: issue.url,
  branch: issue.branchName,
  state: issue.state.name,
  team: issue.team.key,
  priority: issue.priority,
  updatedAt: issue.updatedAt,
});

/**
 * The default columns: every unstarted and started state of the teams, merged
 * by name across teams (ignoring case), in Linear's order.
 */
function defaultColumns(states: readonly WorkflowState[]): string[] {
  const byName = new Map<string, WorkflowState>();
  for (const state of states) {
    if (!DEFAULT_TYPES.has(state.type)) continue;
    const key = state.name.toLowerCase();
    const seen = byName.get(key);
    if (!seen || state.position < seen.position) byName.set(key, state);
  }
  return [...byName.values()]
    .toSorted(
      (a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.position - b.position,
    )
    .map((state) => state.name);
}

/** Groups the issues into the board's columns, sorted, with at most `limitPerColumn` cards each. */
export function buildBoard(answer: BoardAnswer, options: LinearOptions): Board {
  // The states the issues are in count too: the states list can stop at a page.
  const states = [...answer.states, ...answer.issues.map((issue) => issue.state)];
  // The first spelling of a name heads its column.
  const known = new Map(states.toReversed().map((s) => [s.name.toLowerCase(), s.name]));
  const warnings: string[] = [];
  let names: string[];
  if (options.columns) {
    const unknown = options.columns.filter((name) => !known.has(name.toLowerCase()));
    // With only part of the states, a missing name may still be a state.
    if (unknown.length > 0 && !answer.statesTruncated) {
      warnings.push(
        `No state named ${unknown.join(', ')} in ${options.teams.length > 0 ? options.teams.join(', ') : 'your teams'}`,
      );
    }
    names = options.columns
      .filter((name) => known.has(name.toLowerCase()))
      .map((name) => known.get(name.toLowerCase())!);
  } else {
    names = defaultColumns(states);
  }
  const columns = names.map((name) => {
    const cards = answer.issues
      .filter((issue) => issue.state.name.toLowerCase() === name.toLowerCase())
      .map(toCard)
      .toSorted(compareCards);
    return { name, total: cards.length, cards: cards.slice(0, options.limitPerColumn) };
  });
  return { columns, warnings };
}

/** The placeholders bound actions get for a card. */
export function placeholders(card: Card | undefined) {
  return card
    ? {
        identifier: card.identifier,
        title: card.title,
        url: card.url,
        branch: card.branch,
        state: card.state,
        team: card.team,
      }
    : undefined;
}
