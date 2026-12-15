/** Which PRs a widget lists: the user's own, or those waiting for their review. */
export type Variant = 'mine' | 'reviews';

/** `owner/name` → `repo:owner/name`; `owner/*` → `user:owner`. */
const qualifier = (repo: string) =>
  repo.endsWith('/*') ? `user:${repo.slice(0, -2)}` : `repo:${repo}`;

/**
 * The GitHub search for a widget: open PRs, newest change first. Included
 * repositories become `repo:` qualifiers, `owner/*` becomes `user:owner`
 * (which matches organizations too); GitHub ORs them together. Excluded ones
 * become the same qualifiers negated, so GitHub leaves them out before counting
 * `first`: excluded PRs can never crowd out the ones to show.
 */
export function searchString(
  variant: Variant,
  repos: readonly string[] = [],
  exclude: readonly string[] = [],
): string {
  const who = variant === 'mine' ? 'author:@me' : 'review-requested:@me';
  return [
    'is:open',
    'is:pr',
    'archived:false',
    who,
    ...repos.map(qualifier),
    ...exclude.map((repo) => `-${qualifier(repo)}`),
    'sort:updated-desc',
  ].join(' ');
}

/** Whether `repo` (owner/name) matches a pattern (owner/name or owner/*); case does not matter. */
export function repoMatches(pattern: string, repo: string): boolean {
  const [owner, name] = pattern.toLowerCase().split('/');
  const [repoOwner, repoName] = repo.toLowerCase().split('/');
  return owner === repoOwner && (name === '*' || name === repoName);
}

/** One request for everything a row shows. */
export const PR_QUERY = `query DashPrs($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    nodes {
      ... on PullRequest {
        number
        title
        bodyText
        url
        isDraft
        headRefName
        isCrossRepository
        updatedAt
        reviewDecision
        author { login }
        repository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

/** The API address for a host: api.github.com, or /api/graphql on GitHub Enterprise. */
export function graphqlUrl(host: string): string {
  const name = host.toLowerCase();
  return name === 'github.com' ? 'https://api.github.com/graphql' : `https://${name}/api/graphql`;
}
