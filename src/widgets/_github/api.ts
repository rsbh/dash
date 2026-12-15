import { z } from 'zod';
import type { DataContext, DataSource } from '../types.js';
import type { GithubOptions } from './options.js';
import { graphqlUrl, PR_QUERY, repoMatches, searchString, type Variant } from './query.js';

export const TOKEN_ENV = 'GITHUB_TOKEN';
export const TOKEN_HINT =
  'create a token at https://github.com/settings/tokens (classic, repo scope for private repos) or run gh auth token, then export GITHUB_TOKEN=… and restart dash';
/** GitHub Enterprise: the token, and the host it may go to; both from the environment. */
export const ENTERPRISE_TOKEN_ENV = 'GH_ENTERPRISE_TOKEN';
export const ENTERPRISE_HOST_ENV = 'GH_HOST';
const TIMEOUT_MS = 15_000;

/** What a widget for `host` needs from the environment. */
export function requirementsFor(host: string): { env: string[] } {
  return host.toLowerCase() === 'github.com'
    ? { env: [TOKEN_ENV] }
    : { env: [ENTERPRISE_HOST_ENV, ENTERPRISE_TOKEN_ENV] };
}

/** Fix hints for every variable a GitHub widget may need. */
export const TOKEN_FIXES: Readonly<Record<string, string>> = {
  [TOKEN_ENV]: TOKEN_HINT,
  [ENTERPRISE_HOST_ENV]:
    "set it to your GitHub Enterprise host, the same as the widget's host option (export GH_HOST=github.acme.com), then restart dash",
  [ENTERPRISE_TOKEN_ENV]:
    'make a token on your GitHub Enterprise host, export GH_ENTERPRISE_TOKEN=…, then restart dash',
};

/**
 * The token for `host`, and the variable it came from. GITHUB_TOKEN goes to
 * github.com only. Another host gets GH_ENTERPRISE_TOKEN, and only when GH_HOST
 * names it too: the config alone can never send a token to a new host.
 */
export function tokenFor(
  host: string,
  env: Readonly<Record<string, string | undefined>>,
): { token: string; name: string } {
  if (host.toLowerCase() === 'github.com') {
    const token = env[TOKEN_ENV];
    if (!token) throw new Error(`Set ${TOKEN_ENV}: ${TOKEN_HINT}`);
    return { token, name: TOKEN_ENV };
  }
  if ((env[ENTERPRISE_HOST_ENV] ?? '').toLowerCase() !== host.toLowerCase()) {
    throw new Error(
      `dash sends a token to ${host} only when ${ENTERPRISE_HOST_ENV}=${host} is set in the environment, with that host's token in ${ENTERPRISE_TOKEN_ENV}`,
    );
  }
  const token = env[ENTERPRISE_TOKEN_ENV];
  if (!token) throw new Error(`Set ${ENTERPRISE_TOKEN_ENV} to a token from ${host}`);
  return { token, name: ENTERPRISE_TOKEN_ENV };
}

export type CheckState = 'passing' | 'failing' | 'pending';
export type ReviewState = 'approved' | 'changes' | 'pending';

/** A row: what the list shows and what actions get as placeholders. */
export type Pr = {
  number: number;
  title: string;
  /** The description, as plain text. */
  body?: string;
  url: string;
  repo: string;
  owner: string;
  name: string;
  branch: string;
  /** The head branch is in a fork, not in `repo`: check it out as pull/<n>/head. */
  fork?: boolean;
  author: string;
  draft: boolean;
  updatedAt: string;
  checks?: CheckState;
  review?: ReviewState;
};

/** What a widget loads: its PRs, and whether to draw markers as plain ASCII. */
export type PrData = { prs: Pr[]; ascii: boolean };

const nodeSchema = z.object({
  number: z.number(),
  title: z.string(),
  bodyText: z.string().optional(),
  url: z.string(),
  isDraft: z.boolean(),
  headRefName: z.string(),
  isCrossRepository: z.boolean(),
  updatedAt: z.string(),
  reviewDecision: z.string().nullable(),
  author: z.object({ login: z.string() }).nullable(),
  repository: z.object({ nameWithOwner: z.string() }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }),
      }),
    ),
  }),
});
const answerSchema = z.object({
  data: z
    .object({
      // Non-PR results (never asked for) come back as empty objects.
      search: z.object({ nodes: z.array(z.union([nodeSchema, z.object({})])) }),
    })
    .nullable()
    .optional(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});

function checkState(state: string | undefined): CheckState | undefined {
  if (state === 'SUCCESS') return 'passing';
  if (state === 'FAILURE' || state === 'ERROR') return 'failing';
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
  return undefined;
}

function reviewState(decision: string | null): ReviewState | undefined {
  if (decision === 'APPROVED') return 'approved';
  if (decision === 'CHANGES_REQUESTED') return 'changes';
  if (decision === 'REVIEW_REQUIRED') return 'pending';
  return undefined;
}

/** Maps GitHub's answer to rows. Fails with GitHub's own message when it sent errors. */
export function parsePrs(json: unknown): Pr[] {
  const parsed = answerSchema.safeParse(json);
  if (!parsed.success) throw new Error('GitHub answered in an unexpected shape');
  const { data, errors } = parsed.data;
  if (errors?.length) throw new Error(`GitHub: ${errors[0]!.message}`);
  if (!data) throw new Error('GitHub answered without data');
  return data.search.nodes.flatMap((node) => {
    if (!('number' in node)) return [];
    const repo = node.repository.nameWithOwner;
    const [owner = '', name = ''] = repo.split('/');
    return [
      {
        number: node.number,
        title: node.title,
        ...(node.bodyText ? { body: node.bodyText } : {}),
        url: node.url,
        repo,
        owner,
        name,
        branch: node.headRefName,
        fork: node.isCrossRepository,
        author: node.author?.login ?? 'ghost',
        draft: node.isDraft,
        updatedAt: node.updatedAt,
        checks: checkState(node.commits.nodes[0]?.commit.statusCheckRollup?.state),
        review: reviewState(node.reviewDecision),
      },
    ];
  });
}

/** A failed answer as a message that says what to do. */
async function httpProblem(response: Response, host: string, tokenName: string): Promise<Error> {
  if (response.status === 401) {
    const hint = tokenName === TOKEN_ENV ? TOKEN_HINT : `make a new token on ${host}`;
    return new Error(`${host} rejected ${tokenName} (invalid or expired): ${hint}`);
  }
  const remaining = response.headers.get('x-ratelimit-remaining');
  if (response.status === 429 || (response.status === 403 && remaining === '0')) {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const at = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : undefined;
    const when = at
      ? ` until ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : '';
    return new Error(`${host} rate limit reached${when}: dash tries again on the next refresh`);
  }
  let detail = response.statusText;
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === 'string') detail = body.message;
  } catch {
    // Not JSON: the status says enough.
  }
  return new Error(`${host} answered ${response.status}${detail ? `: ${detail}` : ''}`);
}

/** Open PRs for a widget, through the GraphQL API with the token from the environment. */
export async function fetchPrs(
  variant: Variant,
  options: GithubOptions,
  ctx: Pick<DataContext, 'fetch' | 'env'>,
  signal?: AbortSignal,
): Promise<Pr[]> {
  const { host, limit, repos, exclude } = options;
  // Includes that an exclude covers entirely are gone. If none is left, nothing
  // can match: GitHub would read `repo:a/b -repo:a/b` as no repo filter at all.
  const included = repos.filter((repo) => !exclude.some((pattern) => repoMatches(pattern, repo)));
  if (repos.length > 0 && included.length === 0) return [];
  const { token, name: tokenName } = tokenFor(host, ctx.env);
  let response: Response;
  try {
    response = await ctx.fetch(graphqlUrl(host), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'dash',
      },
      body: JSON.stringify({
        query: PR_QUERY,
        variables: { q: searchString(variant, included, exclude), n: limit },
      }),
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const why =
      (error as Error).name === 'TimeoutError'
        ? `no answer in ${TIMEOUT_MS / 1000} s`
        : (error as Error).message;
    throw new Error(`Could not reach ${host}: ${why}`, { cause: error });
  }
  if (!response.ok) throw await httpProblem(response, host, tokenName);
  const prs = parsePrs(await response.json());
  // The search already does both; this keeps the promise if GitHub ever does not.
  return prs
    .filter(
      (pr) =>
        (included.length === 0 || included.some((pattern) => repoMatches(pattern, pr.repo))) &&
        !exclude.some((pattern) => repoMatches(pattern, pr.repo)),
    )
    .slice(0, limit);
}

/** Whether the terminal can show the markers: a UTF-8 locale. */
export function utf8Locale(env: Readonly<Record<string, string | undefined>>): boolean {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  return /utf-?8/i.test(locale);
}

/** The data source both widgets use. */
export function prSource(variant: Variant) {
  return (options: GithubOptions, ctx: DataContext): DataSource<PrData> => ({
    async load(signal) {
      return {
        prs: await fetchPrs(variant, options, ctx, signal),
        ascii: !utf8Locale(ctx.env),
      };
    },
  });
}
