import { z } from 'zod';
import { placeholders } from '../../actions/template.js';

/** `owner/name`, or `owner/*` for every repository of a user or organization. */
const REPO_PATTERN = /^[A-Za-z0-9-]+\/(\*|[A-Za-z0-9._-]+)$/;
const repoList = (what: string) =>
  z.array(z.string().regex(REPO_PATTERN, 'use owner/name or owner/*')).default([]).describe(what);

/** What the Claude prompt may use. */
export const PROMPT_PLACEHOLDERS = ['number', 'title', 'url', 'branch', 'repo'] as const;

export const DEFAULT_PROMPT =
  'Review GitHub PR #{{number}} "{{title}}" in {{repo}} ({{url}}). ' +
  'Its branch {{branch}} is checked out here. Read the changes against the base branch ' +
  'and report bugs, risks and missing tests.';

const claudeSchema = z
  .strictObject({
    command: z
      .string()
      .trim()
      .min(1, 'give a command, such as claude')
      .default('claude')
      .describe('The command "Open in new tab with Claude" runs, split on spaces'),
    prompt: z
      .string()
      .trim()
      .min(1, 'give a prompt')
      .default(DEFAULT_PROMPT)
      .describe(
        'What Claude is asked; may use {{number}}, {{title}}, {{url}}, {{branch}} and {{repo}}',
      )
      .superRefine((prompt, issue) => {
        const known = new Set<string>(PROMPT_PLACEHOLDERS);
        for (const name of placeholders(prompt)) {
          if (!known.has(name)) {
            issue.addIssue({
              code: 'custom',
              message: `unknown placeholder {{${name}}}: use ${PROMPT_PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}`,
            });
          }
        }
      }),
  })
  .prefault({})
  .describe('The Claude review choice of the Enter menu');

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
  claude: claudeSchema,
});

export type GithubOptions = z.infer<typeof githubOptionsSchema>;
