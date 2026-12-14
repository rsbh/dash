import { PrList } from '../_github/pr-list.js';
import type { PrData } from '../_github/api.js';
import type { WidgetProps } from '../types.js';
import type { GithubOptions } from './options.js';

/** Open pull requests waiting for your review. */
export function GithubReviews(props: WidgetProps<GithubOptions, PrData>) {
  return <PrList variant="reviews" {...props} />;
}
