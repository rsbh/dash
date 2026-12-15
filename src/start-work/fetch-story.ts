import { z } from 'zod';
import { graphqlUrl } from '../widgets/_github/query.js';
import { tokenFor } from '../widgets/_github/api.js';
import { fetchIssue } from '../widgets/linear-board/api.js';
import type { DataContext } from '../widgets/types.js';
import type { StoryRef } from './ref.js';
import type { Story } from './story.js';

const TIMEOUT_MS = 15_000;

const PR_QUERY = `query DashPr($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      title
      bodyText
      url
      headRefName
      isCrossRepository
      repository { nameWithOwner }
    }
  }
}`;

const prAnswer = z.object({
  data: z
    .object({
      repository: z
        .object({
          pullRequest: z
            .object({
              number: z.number(),
              title: z.string(),
              bodyText: z.string(),
              url: z.string(),
              headRefName: z.string(),
              isCrossRepository: z.boolean(),
              repository: z.object({ nameWithOwner: z.string() }),
            })
            .nullable(),
        })
        .nullable(),
    })
    .nullable()
    .optional(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});

/** Why the story could not be fetched; the message says what to do. */
export class StoryNotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoryNotFound';
  }
}

async function fetchPr(
  ref: Extract<StoryRef, { kind: 'github' }>,
  ctx: Pick<DataContext, 'fetch' | 'env'>,
): Promise<Story> {
  const { token } = tokenFor(ref.host, ctx.env);
  const label = `${ref.owner}/${ref.name}#${ref.number}`;
  let response: Response;
  try {
    response = await ctx.fetch(graphqlUrl(ref.host), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'dash',
      },
      body: JSON.stringify({
        query: PR_QUERY,
        variables: { owner: ref.owner, name: ref.name, number: ref.number },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`Could not reach ${ref.host}: ${(error as Error).message}`, { cause: error });
  }
  if (response.status === 401)
    throw new Error(`${ref.host} rejected the token (invalid or expired)`);
  if (!response.ok) throw new Error(`${ref.host} answered ${response.status}`);
  const parsed = prAnswer.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error(`${ref.host} answered in an unexpected shape`);
  const pr = parsed.data.data?.repository?.pullRequest;
  if (!pr) {
    const why = parsed.data.errors?.[0]?.message;
    throw new StoryNotFound(`No PR ${label}${why ? `: ${why}` : ''}`);
  }
  const repo = pr.repository.nameWithOwner;
  return {
    source: 'github',
    identifier: `${repo}#${pr.number}`,
    title: pr.title,
    ...(pr.bodyText ? { description: pr.bodyText } : {}),
    url: pr.url,
    repo,
    branchName: pr.isCrossRepository ? `pr-${pr.number}` : pr.headRefName,
    ...(pr.isCrossRepository ? { remoteRef: `refs/pull/${pr.number}/head` } : {}),
  };
}

/** The story a reference names, from Linear or GitHub, with the keys in the environment. */
export async function fetchStory(
  ref: StoryRef,
  ctx: Pick<DataContext, 'fetch' | 'env'>,
): Promise<Story> {
  if (ref.kind === 'github') return fetchPr(ref, ctx);
  const issue = await fetchIssue(ref.identifier, ctx);
  if (!issue) throw new StoryNotFound(`No Linear issue ${ref.identifier}`);
  return {
    source: 'linear',
    identifier: issue.identifier,
    title: issue.title,
    ...(issue.description ? { description: issue.description } : {}),
    url: issue.url,
    team: issue.team.key,
    ...(issue.labels.nodes.length > 0 ? { labels: issue.labels.nodes.map((l) => l.name) } : {}),
    ...(issue.branchName ? { branchName: issue.branchName } : {}),
  };
}
