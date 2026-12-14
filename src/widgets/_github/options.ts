import { z } from 'zod';

/** `owner/name`, or `owner/*` for every repository of a user or organization. */
const REPO_PATTERN = /^[A-Za-z0-9-]+\/(\*|[A-Za-z0-9._-]+)$/;
const repoList = (what: string) =>
  z.array(z.string().regex(REPO_PATTERN, 'use owner/name or owner/*')).default([]).describe(what);

/** The options both GitHub widgets take. */
export const githubOptionsSchema = z.strictObject({
  repos: repoList(
    'Only PRs in these repositories: owner/name, or owner/* for all of an owner. Empty: everywhere.',
  ),
  exclude: repoList('Leave out PRs in these repositories (owner/name or owner/*)'),
  limit: z.int().min(1).max(100).default(20).describe('How many PRs to show at most'),
  host: z
    .string()
    .regex(/^[a-z0-9.-]+(:\d+)?$/i, 'use a host name such as github.com or github.acme.com')
    // Host names ignore case: one spelling for the token and the API address.
    .toLowerCase()
    .default('github.com')
    .describe('GitHub host; for GitHub Enterprise, also set GH_HOST and GH_ENTERPRISE_TOKEN'),
});

export type GithubOptions = z.infer<typeof githubOptionsSchema>;
