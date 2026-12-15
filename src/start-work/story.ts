import type { Pr } from '../widgets/_github/api.js';
import type { Card } from '../widgets/linear-board/board.js';

/** Something to work on, from any tracker: what start work needs to know about it. */
export type Story = {
  source: 'linear' | 'github' | 'jira';
  /** `ENG-123`, or `acme/api#42` for a PR: also the name of its tab. */
  identifier: string;
  title: string;
  description?: string;
  url: string;
  labels?: string[];
  team?: string;
  /** `owner/name`, when the story belongs to one repository (a PR). */
  repo?: string;
  /** The branch the story already has: Linear's suggestion, or the PR's head. */
  branchName?: string;
  /**
   * Where the branch is on the remote, when not at refs/heads/<branchName>: a
   * fork PR's head is at refs/pull/<n>/head.
   */
  remoteRef?: string;
};

/** The longest description sent to the picker or put in a prompt. */
export const DESCRIPTION_LIMIT = 4096;

/** `description` cut to `limit` characters, marked when cut. */
export function clip(description: string | undefined, limit = DESCRIPTION_LIMIT): string {
  const text = (description ?? '').trim();
  return text.length <= limit ? text : `${text.slice(0, limit)}\n…(cut)`;
}

/** A Linear card. */
export function storyFromCard(card: Card): Story {
  return {
    source: 'linear',
    identifier: card.identifier,
    title: card.title,
    description: card.description,
    url: card.url,
    team: card.team,
    branchName: card.branch || undefined,
  };
}

/** A pull request; a fork's head lives elsewhere, so its branch is pr-<n> (as checkout names it). */
export function storyFromPr(pr: Pr): Story {
  return {
    source: 'github',
    identifier: `${pr.repo}#${pr.number}`,
    title: pr.title,
    description: pr.body,
    url: pr.url,
    repo: pr.repo,
    branchName: pr.fork ? `pr-${pr.number}` : pr.branch,
    ...(pr.fork ? { remoteRef: `refs/pull/${pr.number}/head` } : {}),
  };
}
