import { PrList } from '../_github/pr-list.js';
import type { PrData } from '../_github/api.js';
import type { WidgetProps } from '../types.js';
import type { GithubOptions } from './options.js';

/** Your open pull requests, with their checks and review state. */
export function GithubPrs(props: WidgetProps<GithubOptions, PrData>) {
  return <PrList variant="mine" {...props} />;
}
