import { prSource, requirementsFor, TOKEN_ENV, TOKEN_FIXES } from '../_github/api.js';
import { PR_HINTS } from '../_github/pr-list.js';
import { defineWidget } from '../types.js';
import { optionsSchema } from './options.js';
import { GithubReviews } from './widget.js';

export default defineWidget({
  type: 'github-reviews',
  title: 'Reviews',
  description: 'Open pull requests waiting for your review',
  platforms: ['darwin', 'linux'],
  requires: { env: [TOKEN_ENV] },
  // GitHub Enterprise needs GH_HOST and GH_ENTERPRISE_TOKEN instead.
  requiresFor: (options) => requirementsFor(options.host),
  fixHints: TOKEN_FIXES,
  options: optionsSchema,
  example: { position: { col: 0, row: 0, colSpan: 2 }, options: { limit: 10 } },
  // GitHub's search API allows 30 requests a minute.
  refresh: { default: '2m', min: '30s' },
  data: prSource('reviews'),
  isEmpty: (data) => data.prs.length === 0,
  Component: GithubReviews,
  keyHints: PR_HINTS,
  capturesArrows: true,
  minSize: { w: 20, h: 1 },
});
