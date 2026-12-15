import { z } from 'zod';
import type { DataContext } from '../types.js';
import type { LinearOptions } from './options.js';

export const LINEAR_URL = 'https://api.linear.app/graphql';
export const KEY_HINT =
  'create a personal API key in Linear (Settings → Account → Security & access → Personal API keys), then export LINEAR_API_KEY=… and restart dash';
const TIMEOUT_MS = 15_000;
/** Issues per refresh at most: the board is for one person or one team. */
export const ISSUE_LIMIT = 250;

/** Linear's IssueFilter for the options: who, which teams, project, cycle, labels and states. */
export function issueFilter(options: LinearOptions): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (options.assignee === 'me') filter.assignee = { isMe: { eq: true } };
  else if (options.assignee !== 'any') filter.assignee = { email: { eq: options.assignee } };
  if (options.teams.length > 0) filter.team = { key: { in: options.teams } };
  if (options.project) filter.project = { name: { eq: options.project } };
  if (options.cycle === 'current') filter.cycle = { isActive: { eq: true } };
  filter.state = options.columns
    ? { or: options.columns.map((name) => ({ name: { eqIgnoreCase: name } })) }
    : { type: { in: ['unstarted', 'started'] } };
  // Every label must be on the issue: one condition per label.
  if (options.labels.length > 0) {
    filter.and = options.labels.map((name) => ({
      labels: { some: { name: { eqIgnoreCase: name } } },
    }));
  }
  return filter;
}

/** The teams' workflow states, for the columns: every team, or the configured ones. */
export function stateFilter(options: LinearOptions): Record<string, unknown> {
  return options.teams.length > 0 ? { team: { key: { in: options.teams } } } : {};
}

/** One request per refresh: the issues and the workflow states the columns come from. */
export const BOARD_QUERY = `query DashBoard($issues: IssueFilter!, $states: WorkflowStateFilter!, $first: Int!) {
  issues(filter: $issues, first: $first, orderBy: updatedAt) {
    nodes {
      identifier
      title
      description
      url
      priority
      branchName
      updatedAt
      state { name type position }
      team { key }
    }
  }
  workflowStates(filter: $states, first: 250) {
    nodes { name type position }
    pageInfo { hasNextPage }
  }
}`;

const stateSchema = z.object({ name: z.string(), type: z.string(), position: z.number() });
const issueSchema = z.object({
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  url: z.string(),
  priority: z.number(),
  branchName: z.string(),
  updatedAt: z.string(),
  state: stateSchema,
  team: z.object({ key: z.string() }),
});
const errorsSchema = z
  .array(
    z.object({
      message: z.string(),
      extensions: z.object({ code: z.string().optional(), type: z.string().optional() }).optional(),
    }),
  )
  .optional();

/** An answer: `data` in the shape `data`, or GraphQL errors. */
const answerOf = <T extends z.ZodType>(data: T) =>
  z.object({ data: data.nullable().optional(), errors: errorsSchema });

const boardSchema = z.object({
  issues: z.object({ nodes: z.array(issueSchema) }),
  workflowStates: z.object({
    nodes: z.array(stateSchema),
    pageInfo: z.object({ hasNextPage: z.boolean() }).optional(),
  }),
});

export type Issue = z.infer<typeof issueSchema>;
export type WorkflowState = z.infer<typeof stateSchema>;
export type BoardAnswer = {
  issues: Issue[];
  states: WorkflowState[];
  /** More states than one page: a name missing from `states` may still exist. */
  statesTruncated?: boolean;
};

/** An error from Linear; a rate limit says when to ask again. */
export class LinearError extends Error {
  constructor(
    message: string,
    readonly kind: 'auth' | 'rate-limit',
    readonly retryAt?: number,
  ) {
    super(message);
    this.name = 'LinearError';
  }
}

function rateLimited(retryAt: number | undefined): LinearError {
  const when =
    retryAt === undefined
      ? ''
      : ` until ${new Date(retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return new LinearError(
    `Linear rate limit reached${when}: dash waits before asking again`,
    'rate-limit',
    retryAt,
  );
}

/** A positive number from a header, if it holds one. */
function time(value: string | null): number | undefined {
  const n = Number(value);
  return value !== null && Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * When to ask again (ms since the epoch), if Linear says. Linear limits requests
 * and complexity separately, each with its own reset; the one that ran out
 * counts (both, when neither says), and never sooner than Retry-After.
 */
export function resetTime(response: Response, now = Date.now()): number | undefined {
  const header = (name: string) => response.headers.get(name);
  const limits = ['requests', 'complexity'].map((kind) => ({
    reset: time(header(`x-ratelimit-${kind}-reset`)),
    out: header(`x-ratelimit-${kind}-remaining`) === '0',
  }));
  const spent = limits.some((l) => l.out) ? limits.filter((l) => l.out) : limits;
  const times = spent.map((l) => l.reset).filter((t) => t !== undefined);
  const after = time(header('retry-after'));
  if (after !== undefined) times.push(now + after * 1000);
  return times.length > 0 ? Math.max(...times) : undefined;
}

const hintFor = (name: string) => KEY_HINT.replace('LINEAR_API_KEY', name);
const keyRejected = (name: string) =>
  new LinearError(
    `Linear rejected the API key in ${name} (invalid or revoked): ${hintFor(name)}`,
    'auth',
  );

/**
 * One GraphQL request to Linear with the key from the environment variable
 * `keyEnv`. The key goes in the Authorization header only (no Bearer for
 * personal keys) and never into a message.
 */
export async function linearRequest<T extends z.ZodType>(
  request: { query: string; variables: Record<string, unknown> },
  data: T,
  keyEnv: string,
  ctx: Pick<DataContext, 'fetch' | 'env'>,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  const key = ctx.env[keyEnv];
  if (!key) throw new LinearError(`Set ${keyEnv}: ${hintFor(keyEnv)}`, 'auth');
  // Whatever goes wrong, the key never reaches the screen.
  const scrub = (text: string) => text.replaceAll(key, '…');

  let response: Response;
  try {
    response = await ctx.fetch(LINEAR_URL, {
      method: 'POST',
      headers: { authorization: key, 'content-type': 'application/json', 'user-agent': 'dash' },
      body: JSON.stringify(request),
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const why =
      (error as Error).name === 'TimeoutError'
        ? `no answer in ${TIMEOUT_MS / 1000} s`
        : scrub((error as Error).message);
    throw new Error(`Could not reach Linear: ${why}`, { cause: error });
  }

  if (response.status === 401) throw keyRejected(keyEnv);
  if (response.status === 429) throw rateLimited(resetTime(response));
  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    throw new Error(`Linear answered ${response.status} without JSON`, { cause: error });
  }
  const parsed = answerOf(data).safeParse(json);
  if (!parsed.success) throw new Error('Linear answered in an unexpected shape');
  const { data: answer, errors } = parsed.data;
  if (errors?.length) {
    const kinds = errors.map((e) =>
      `${e.extensions?.code ?? ''} ${e.extensions?.type ?? ''}`.toLowerCase(),
    );
    if (kinds.some((k) => k.includes('authentication'))) throw keyRejected(keyEnv);
    if (kinds.some((k) => k.includes('ratelimited'))) throw rateLimited(resetTime(response));
    throw new Error(`Linear: ${scrub(errors[0]!.message)}`);
  }
  if (!response.ok || !answer) throw new Error(`Linear answered ${response.status}`);
  return answer as z.infer<T>;
}

/** The board's issues and the workflow states the columns come from, in one request. */
export async function fetchBoard(
  options: LinearOptions,
  ctx: Pick<DataContext, 'fetch' | 'env'>,
  signal?: AbortSignal,
): Promise<BoardAnswer> {
  const data = await linearRequest(
    {
      query: BOARD_QUERY,
      variables: {
        issues: issueFilter(options),
        states: stateFilter(options),
        first: ISSUE_LIMIT,
      },
    },
    boardSchema,
    options.apiKeyEnv,
    ctx,
    signal,
  );
  return {
    issues: data.issues.nodes,
    states: data.workflowStates.nodes,
    statesTruncated: data.workflowStates.pageInfo?.hasNextPage ?? false,
  };
}

const ISSUE_QUERY = `query DashIssue($id: String!) {
  issue(id: $id) {
    identifier
    title
    description
    url
    branchName
    team { key }
    labels { nodes { name } }
  }
}`;

const oneIssueSchema = z.object({
  issue: z
    .object({
      identifier: z.string(),
      title: z.string(),
      description: z.string().nullish(),
      url: z.string(),
      branchName: z.string(),
      team: z.object({ key: z.string() }),
      labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
    })
    .nullable(),
});

export type OneIssue = NonNullable<z.infer<typeof oneIssueSchema>['issue']>;

/** One issue by its identifier (`ENG-123`), or undefined when there is none. */
export async function fetchIssue(
  identifier: string,
  ctx: Pick<DataContext, 'fetch' | 'env'>,
  keyEnv = 'LINEAR_API_KEY',
): Promise<OneIssue | undefined> {
  try {
    const data = await linearRequest(
      { query: ISSUE_QUERY, variables: { id: identifier } },
      oneIssueSchema,
      keyEnv,
      ctx,
    );
    return data.issue ?? undefined;
  } catch (error) {
    // Linear answers an unknown identifier with an error, not null.
    if (/not found|entity not found/i.test((error as Error).message)) return undefined;
    throw error;
  }
}
