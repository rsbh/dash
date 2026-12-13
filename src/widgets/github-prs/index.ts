import { prSource, TOKEN_ENV, TOKEN_HINT } from '../_github/api.js';
import { PR_HINTS } from '../_github/pr-list.js';
import { defineWidget } from '../types.js';
import { optionsSchema } from './options.js';
import { GithubPrs } from './widget.js';

export default defineWidget({
  type: 'github-prs',
  title: 'My PRs',
  description: 'Your open pull requests, with their checks and review state',
  author: 'rsbh',
  platforms: ['darwin', 'linux'],
  requires: { env: [TOKEN_ENV] },
  fixHints: { [TOKEN_ENV]: TOKEN_HINT },
  options: optionsSchema,
  example: { position: { col: 0, row: 0, colSpan: 2 }, options: { limit: 10 } },
  // GitHub's search API allows 30 requests a minute.
  refresh: { default: '2m', min: '30s' },
  data: prSource('mine'),
  isEmpty: (data) => data.prs.length === 0,
  Component: GithubPrs,
  keyHints: PR_HINTS,
  capturesArrows: true,
  minSize: { w: 20, h: 1 },
});
