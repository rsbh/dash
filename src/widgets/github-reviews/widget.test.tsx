import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from 'ink-testing-library';
import { readFixtures } from '../../devkit/fixtures.js';
import { renderWidget, WidgetPreview } from '../../devkit/harness.js';
import { builtinThemes } from '../../theme/builtins.js';
import { ThemeProvider } from '../../theme/context.js';
import { fetchPrs } from '../_github/api.js';
import { githubOptionsSchema } from '../_github/options.js';
import githubReviews from './index.js';

afterEach(() => cleanup());
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name)!;

describe('github-reviews', () => {
  test('asks for PRs that request your review', async () => {
    let body = '';
    const ctx = {
      env: { GITHUB_TOKEN: 'ghp_test' },
      fetch: (_url: string, init: RequestInit = {}) => {
        body = init.body as string;
        return Promise.resolve(Response.json({ data: { search: { nodes: [] } } }) as Response);
      },
    };
    await fetchPrs('reviews', githubOptionsSchema.parse({}), ctx);
    expect((JSON.parse(body) as { variables: { q: string } }).variables.q).toContain(
      'review-requested:@me',
    );
  });

  test('each row also shows who opened the PR', () => {
    const frame = renderWidget(githubReviews, {
      fixture: fixture('default'),
      size: { w: 100, h: 6 },
    }).lastFrame()!;
    const row = frame.split('\n').find((l) => l.includes('acme/api#51')) ?? '';
    expect(row).toContain('@alice');
    expect(row).toContain('Move billing jobs to the new queue');
    expect(row).toMatch(/● ○/);
  });

  test('no requests says "No reviews requested"', () => {
    const frame = render(
      <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
        <WidgetPreview
          def={githubReviews}
          options={githubOptionsSchema.parse({})}
          data={{ status: 'empty', refreshing: false }}
          size={{ w: 40, h: 6 }}
        />
      </ThemeProvider>,
    ).lastFrame();
    expect(frame).toContain('No reviews requested');
  });
});
