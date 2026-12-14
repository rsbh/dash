import { fill } from '../../actions/template.js';
import type { Pr } from './api.js';

/**
 * Runs in the new tab, in the project's folder, under /bin/sh whatever the
 * user's shell is. Fixed text: the PR's data (from other people) arrives only
 * as $1…$6 and is never part of the code. It never discards work: switching
 * and fast-forwarding stop with git's message when local changes or commits
 * are in the way (it may have switched branch by then). The tab ends in the
 * user's shell whatever happened.
 *
 * $1 mode (tab | claude)  $2 number  $3 head branch  $4 fork (1 | 0)
 * $5 agent command (split on spaces)  $6 prompt
 */
export const CHECKOUT_SCRIPT = String.raw`
mode=$1 number=$2 branch=$3 fork=$4 agent=$5 prompt=$6

say() { printf 'dash: %s\n' "$*"; }

# Switches to $1 (creating it at $2 when there is none) and fast-forwards it to $2.
land() {
  if git show-ref --verify --quiet "refs/heads/$1"; then
    if [ "$(git branch --show-current)" != "$1" ]; then
      git switch "$1" || return 1
    fi
    git merge --ff-only "$2" || return 1
  else
    git switch -c "$1" "$2" || return 1
  fi
}

checkout() {
  case $number in '' | *[!0-9]*) say "not a PR number: $number"; return 1 ;; esac
  if [ "$fork" = 1 ]; then
    say "fetching PR #$number from a fork into pr-$number"
    # Its own ref, not FETCH_HEAD: another PR's fetch in this folder replaces that.
    git fetch origin "+refs/pull/$number/head:refs/remotes/origin/pr/$number" || return 1
    land "pr-$number" "refs/remotes/origin/pr/$number"
  else
    if ! git check-ref-format --branch "$branch" >/dev/null 2>&1; then
      say "not a branch name git accepts: $branch"
      return 1
    fi
    say "fetching $branch for PR #$number"
    git fetch origin "+refs/heads/$branch:refs/remotes/origin/$branch" || return 1
    land "$branch" "refs/remotes/origin/$branch"
  fi
}

if checkout; then
  if [ "$mode" = claude ]; then
    set -f
    # shellcheck disable=SC2086 # the command is split on spaces on purpose
    $agent "$prompt"
    set +f
  fi
else
  say "checkout stopped (see git above): nothing was discarded, but the branch may have changed"
  [ "$mode" = claude ] && say "not starting $agent"
fi
exec "${'$'}{SHELL:-/bin/sh}" -i
`;

export type OpenMode = 'tab' | 'claude';

/** The tab's name: `owner/name#number`, unique across repositories. */
export const prTabName = (pr: Pr) => `${pr.repo}#${pr.number}`;

/** The prompt for Claude, from the template and the PR. */
export function reviewPrompt(template: string, pr: Pr): string {
  return fill(template, {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    branch: pr.branch,
    repo: pr.repo,
  });
}

/** The new tab's argv: the fixed script, with the PR's data as its arguments. */
export function prTabArgv(
  pr: Pr,
  mode: OpenMode,
  claude: { command: string; prompt: string },
): string[] {
  return [
    '/bin/sh',
    '-c',
    CHECKOUT_SCRIPT,
    'dash-pr',
    mode,
    String(pr.number),
    pr.branch,
    pr.fork ? '1' : '0',
    claude.command,
    reviewPrompt(claude.prompt, pr),
  ];
}
