import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from 'ink-testing-library';
import { prepareAction } from '../../actions/run.js';
import { App } from '../../app.js';
import { parseConfig } from '../../config/load.js';
import { fileConfigSource } from '../../config/source.js';
import { readFixtures } from '../../devkit/fixtures.js';
import { previewCtx, renderWidget, WidgetPreview } from '../../devkit/harness.js';
import { builtinCatalog, themeNames } from '../../theme/load.js';
import { builtinThemes } from '../../theme/builtins.js';
import { ThemeProvider, toUiTheme, type UiTheme } from '../../theme/context.js';
import type { WidgetSystem } from '../../system/system.js';
import { memorySource, recordingAdapter } from '../../../test/fixtures/widgets.js';
import { fetchPrs, parsePrs, tokenFor, utf8Locale, type Pr, type PrData } from '../_github/api.js';
import { githubOptionsSchema } from '../_github/options.js';
import { markers } from '../_github/pr-list.js';
import { graphqlUrl, repoMatches, searchString } from '../_github/query.js';
import { widgetTypes } from '../registry.js';
import { defineWidget, type WidgetCtx } from '../types.js';
import type { ResourceState } from '../use-resource.js';
import { WidgetInputContext } from '../input.js';
import githubPrs from './index.js';

afterEach(() => cleanup());
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name)!;
const recorded = JSON.parse(
  readFileSync(join(import.meta.dir, '..', '_github', 'testdata', 'search.json'), 'utf8'),
) as unknown;
const options = (extra: Record<string, unknown> = {}) => githubOptionsSchema.parse(extra);

/** A fetch that records each request and answers with `answer`. */
function api(answer: Response | Error | (() => Response)) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch = (url: string, init: RequestInit = {}) => {
    requests.push({ url, init });
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve((typeof answer === 'function' ? answer() : answer.clone()) as Response);
  };
  return { requests, ctx: { fetch, env: { GITHUB_TOKEN: 'ghp_test' } } };
}

describe('the GitHub search', () => {
  test('lists open PRs, newest change first, by author or review request', () => {
    expect(searchString('mine')).toBe('is:open is:pr archived:false author:@me sort:updated-desc');
    expect(searchString('reviews')).toBe(
      'is:open is:pr archived:false review-requested:@me sort:updated-desc',
    );
  });

  test('repos become repo: qualifiers, and owner/* a user: qualifier (organizations too)', () => {
    expect(searchString('mine', ['acme/api', 'acme/*', 'me/dotfiles'])).toBe(
      'is:open is:pr archived:false author:@me repo:acme/api user:acme repo:me/dotfiles sort:updated-desc',
    );
  });

  test('excluded repos are left out by the search itself, so they cannot use up the limit', () => {
    expect(searchString('mine', [], ['acme/web', 'old/*'])).toBe(
      'is:open is:pr archived:false author:@me -repo:acme/web -user:old sort:updated-desc',
    );
  });

  test('repo patterns match by owner and name, ignoring case', () => {
    expect(repoMatches('acme/*', 'Acme/api')).toBe(true);
    expect(repoMatches('acme/api', 'acme/api')).toBe(true);
    expect(repoMatches('acme/api', 'acme/web')).toBe(false);
    expect(repoMatches('acme/*', 'other/api')).toBe(false);
  });

  test('the API address: api.github.com, or /api/graphql on Enterprise', () => {
    expect(graphqlUrl('github.com')).toBe('https://api.github.com/graphql');
    expect(graphqlUrl('GitHub.com')).toBe('https://api.github.com/graphql');
    expect(options({ host: 'GitHub.com' }).host).toBe('github.com');
    expect(graphqlUrl('github.acme.com')).toBe('https://github.acme.com/api/graphql');
  });
});

describe('fetching PRs', () => {
  test('maps each PR with its checks, review decision and draft state', () => {
    const prs = parsePrs(recorded);
    expect(prs.map((pr) => [pr.repo, pr.number, pr.draft, pr.checks, pr.review])).toEqual([
      ['acme/api', 42, false, 'failing', 'changes'],
      ['acme/web', 318, false, 'passing', 'approved'],
      ['acme/api', 45, true, 'pending', 'pending'],
      // No CI (a null statusCheckRollup) and no review: no markers. A deleted author is ghost.
      ['other/tool', 7, false, undefined, undefined],
    ]);
    expect(prs[0]).toMatchObject({
      owner: 'acme',
      name: 'api',
      branch: 'retry-webhooks',
      author: 'me',
      url: 'https://github.com/acme/api/pull/42',
    });
    expect(prs[3]!.author).toBe('ghost');
  });

  test('asks GitHub once, with the token, the search and the limit', async () => {
    const { requests, ctx } = api(Response.json(recorded));
    await fetchPrs('mine', options({ repos: ['acme/*'], limit: 5 }), ctx);
    expect(requests).toHaveLength(1);
    const { url, init } = requests[0]!;
    expect(url).toBe('https://api.github.com/graphql');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer ghp_test');
    const body = JSON.parse(init.body as string) as { variables: { q: string; n: number } };
    expect(body.variables).toEqual({
      q: 'is:open is:pr archived:false author:@me user:acme sort:updated-desc',
      n: 5,
    });
  });

  test('exclude drops matching repositories, and limit caps the list', async () => {
    const { ctx } = api(Response.json(recorded));
    const prs = await fetchPrs('mine', options({ exclude: ['acme/web'], limit: 2 }), ctx);
    expect(prs.map((pr) => `${pr.repo}#${pr.number}`)).toEqual(['acme/api#42', 'acme/api#45']);
  });

  test('excluding every included repo shows nothing, without asking GitHub', async () => {
    const { requests, ctx } = api(Response.json(recorded));
    expect(
      await fetchPrs('mine', options({ repos: ['acme/api'], exclude: ['acme/*'] }), ctx),
    ).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  test('rows outside the included repos never reach the list', async () => {
    // GitHub answered with PRs from anywhere (as it does for repo:x -repo:x).
    const { requests, ctx } = api(Response.json(recorded));
    const prs = await fetchPrs(
      'mine',
      options({ repos: ['acme/api', 'acme/web'], exclude: ['acme/web'] }),
      ctx,
    );
    expect(prs.map((pr) => `${pr.repo}#${pr.number}`)).toEqual(['acme/api#42', 'acme/api#45']);
    const body = JSON.parse(requests[0]!.init.body as string) as { variables: { q: string } };
    expect(body.variables.q).toBe(
      'is:open is:pr archived:false author:@me repo:acme/api -repo:acme/web sort:updated-desc',
    );
  });

  test('exclude goes in the search and asks for limit, not a guess at how many it drops', async () => {
    const { requests, ctx } = api(Response.json(recorded));
    await fetchPrs('mine', options({ exclude: ['acme/web'], limit: 5 }), ctx);
    const body = JSON.parse(requests[0]!.init.body as string) as {
      variables: { q: string; n: number };
    };
    expect(body.variables).toEqual({
      q: 'is:open is:pr archived:false author:@me -repo:acme/web sort:updated-desc',
      n: 5,
    });
  });

  test('the markers fall back to ASCII without a UTF-8 locale', () => {
    expect(utf8Locale({ LANG: 'en_US.UTF-8' })).toBe(true);
    expect(utf8Locale({ LC_ALL: 'C.utf8', LANG: 'C' })).toBe(true);
    expect(utf8Locale({ LANG: 'C' })).toBe(false);
    expect(utf8Locale({})).toBe(false);
  });
});

/** The message fetchPrs fails with for `answer`. */
const failure = async (answer: Response | Error, env?: Record<string, string>) => {
  const { ctx } = api(answer);
  const error = await fetchPrs('mine', options(), env ? { ...ctx, env } : ctx).catch(
    (e: unknown) => e as Error,
  );
  return error instanceof Error ? error.message : 'no error';
};

describe('which token goes where', () => {
  test('GITHUB_TOKEN goes to github.com only', () => {
    expect(tokenFor('github.com', { GITHUB_TOKEN: 'ghp_x' })).toEqual({
      token: 'ghp_x',
      name: 'GITHUB_TOKEN',
    });
    expect(() => tokenFor('evil.example', { GITHUB_TOKEN: 'ghp_x' })).toThrow(
      'only when GH_HOST=evil.example is set',
    );
  });

  test('an Enterprise host gets GH_ENTERPRISE_TOKEN, only when GH_HOST names it', () => {
    const env = { GITHUB_TOKEN: 'ghp_x', GH_HOST: 'github.acme.com', GH_ENTERPRISE_TOKEN: 'ghe_y' };
    expect(tokenFor('github.acme.com', env)).toEqual({
      token: 'ghe_y',
      name: 'GH_ENTERPRISE_TOKEN',
    });
    expect(() => tokenFor('other.acme.com', env)).toThrow('only when GH_HOST=other.acme.com');
    expect(() => tokenFor('github.acme.com', { GH_HOST: 'github.acme.com' })).toThrow(
      'Set GH_ENTERPRISE_TOKEN',
    );
  });

  test('changing host in the config sends no request with the github.com token', async () => {
    const { requests, ctx } = api(Response.json(recorded));
    const error = await fetchPrs('mine', options({ host: 'evil.example' }), ctx).catch(
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(requests).toHaveLength(0);
  });
});

describe('when GitHub cannot be used', () => {
  test('no token says to set GITHUB_TOKEN and how to make one', async () => {
    const message = await failure(Response.json(recorded), {});
    expect(message).toContain('Set GITHUB_TOKEN');
    expect(message).toContain('github.com/settings/tokens');
  });

  test('a rejected token says it is invalid or expired', async () => {
    const message = await failure(Response.json({ message: 'Bad credentials' }, { status: 401 }));
    expect(message).toContain('rejected GITHUB_TOKEN (invalid or expired)');
  });

  test('the rate limit says so, and when it resets', async () => {
    const reset = Math.floor(Date.UTC(2026, 11, 13, 10, 30) / 1000);
    const limited = new Response('{}', {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
    });
    expect(await failure(limited)).toMatch(/rate limit reached until .+: dash tries again/);
    expect(await failure(new Response('{}', { status: 429 }))).toContain('rate limit reached');
  });

  test("other answers name the status and GitHub's message", async () => {
    expect(await failure(Response.json({ message: 'Server Error' }, { status: 502 }))).toBe(
      'github.com answered 502: Server Error',
    );
  });

  test('GraphQL errors show their first message', async () => {
    expect(
      await failure(Response.json({ errors: [{ message: 'Something went wrong' }], data: null })),
    ).toBe('GitHub: Something went wrong');
  });

  test('a network failure says the host could not be reached', async () => {
    expect(await failure(new TypeError('fetch failed'))).toBe(
      'Could not reach github.com: fetch failed',
    );
  });
});

/** The widget in a given load state. */
const preview = (data: ResourceState<PrData>) =>
  render(
    <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
      <WidgetPreview def={githubPrs} options={options()} data={data} size={{ w: 40, h: 6 }} />
    </ThemeProvider>,
  ).lastFrame();

describe('github-prs list', () => {
  test('each row: repo#number, title and markers', () => {
    const frame = renderWidget(githubPrs, {
      fixture: fixture('default'),
      size: { w: 100, h: 8 },
    }).lastFrame()!;
    const row = (text: string) => frame.split('\n').find((l) => l.includes(text)) ?? '';
    expect(row('acme/api#42')).toContain('Retry webhook deliveries with backoff');
    expect(row('acme/api#42')).toMatch(/● ✗/);
    expect(row('acme/web#318')).toMatch(/● ✓/);
    expect(row('acme/api#45')).toMatch(/◌ ● ○/);
  });

  test('at 40 columns titles are cut with an ellipsis and markers stay', () => {
    const frame = renderWidget(githubPrs, {
      fixture: fixture('default'),
      size: { w: 40, h: 8 },
    }).lastFrame()!;
    const row = frame.split('\n').find((l) => l.includes('acme/api#42'))!;
    expect(row).toContain('…');
    expect(row).not.toContain('backoff');
    expect(row).toMatch(/● ✗ *│$/);
  });

  test('without UTF-8 the markers are ASCII', () => {
    const frame = renderWidget(githubPrs, {
      fixture: fixture('plain'),
      size: { w: 100, h: 8 },
    }).lastFrame()!;
    const row = (text: string) => frame.split('\n').find((l) => l.includes(text)) ?? '';
    expect(row('acme/api#42')).toMatch(/x C/);
    expect(row('acme/web#318')).toMatch(/ok A/);
    expect(row('acme/api#45')).toMatch(/D \.\. R/);
    expect(frame).not.toMatch(/[●✓✗◌○]/);
  });

  test('no PRs says so; an error shows its message', () => {
    expect(preview({ status: 'empty', refreshing: false })).toContain('No open PRs');
    expect(
      preview({ status: 'error', error: 'Set GITHUB_TOKEN: create a token', refreshing: false }),
    ).toContain('Set GITHUB_TOKEN');
  });
});

function withCtx() {
  const selections: unknown[] = [];
  const opened: string[] = [];
  const copied: string[] = [];
  let fail = false;
  const ctx: WidgetCtx = {
    ...previewCtx(),
    setSelection: (item) => void selections.push(item),
    openUrl: (url) =>
      fail ? Promise.reject(new Error('`open` failed')) : (opened.push(url), Promise.resolve()),
    copy: (text) => (copied.push(text), Promise.resolve()),
  };
  const ui = render(
    <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
      <WidgetInputContext.Provider value={{ focused: true, capturesArrows: true }}>
        <WidgetPreview
          def={githubPrs}
          options={options()}
          data={{ status: 'ready', data: fixture('default').data as PrData, refreshing: false }}
          size={{ w: 80, h: 8 }}
          ctx={ctx}
        />
      </WidgetInputContext.Provider>
    </ThemeProvider>,
  );
  return { ui, selections, opened, copied, failNext: () => (fail = true) };
}

describe('github-prs markers and selection', () => {
  test('without colors, checks are words: the dots differ only by color', () => {
    const plain = toUiTheme('default', builtinThemes.get('default')!, true);
    const colored = toUiTheme('default', builtinThemes.get('default')!, false);
    const prs = (fixture('default').data as PrData).prs;
    const checks = (ui: UiTheme) =>
      prs.map((pr) => markers({ ...pr, draft: false, review: undefined }, ui, false)[0]?.text);
    expect(checks(plain)).toEqual(['x', 'ok', '..', undefined]);
    expect(checks(colored)).toEqual(['●', '●', '●', undefined]);
    // Review markers differ by shape: they stay.
    expect(markers({ ...prs[0]!, review: 'approved' }, plain, false).at(-1)?.text).toBe('✓');
  });

  test('a refresh that adds a PR above keeps the first one selected', () => {
    const selections: unknown[] = [];
    const ctx: WidgetCtx = { ...previewCtx(), setSelection: (item) => void selections.push(item) };
    const all = (fixture('default').data as PrData).prs;
    const view = (prs: PrData['prs']) => (
      <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
        <WidgetPreview
          def={githubPrs}
          options={options()}
          data={{ status: 'ready', data: { prs, ascii: false }, refreshing: false }}
          size={{ w: 80, h: 8 }}
          ctx={ctx}
        />
      </ThemeProvider>
    );
    const ui = render(view(all.slice(1)));
    expect(selections.at(-1)).toMatchObject({ number: 318 });
    ui.rerender(view(all));
    expect(selections.at(-1)).toMatchObject({ number: 318 });
  });

  test('the PR that took the place of a removed one stays selected through the next refresh', () => {
    const selections: unknown[] = [];
    const ctx: WidgetCtx = { ...previewCtx(), setSelection: (item) => void selections.push(item) };
    const [a, b, c] = (fixture('default').data as PrData).prs as [Pr, Pr, Pr];
    const view = (prs: Pr[]) => (
      <ThemeProvider name="default" theme={builtinThemes.get('default')!}>
        <WidgetPreview
          def={githubPrs}
          options={options()}
          data={{ status: 'ready', data: { prs, ascii: false }, refreshing: false }}
          size={{ w: 80, h: 8 }}
          ctx={ctx}
        />
      </ThemeProvider>
    );
    const ui = render(view([a, b, c]));
    ui.rerender(view([b, c])); // a is gone: b takes its place
    expect(selections.at(-1)).toMatchObject({ number: b.number });
    ui.rerender(view([c, b]));
    expect(selections.at(-1)).toMatchObject({ number: b.number });
  });
});

describe('github-prs keys', () => {
  test('j/k and the arrows move the selection, which actions get as placeholders', async () => {
    const { ui, selections } = withCtx();
    await tick();
    expect(selections.at(-1)).toMatchObject({ number: 42, repo: 'acme/api' });
    ui.stdin.write('j');
    await tick();
    expect(selections.at(-1)).toEqual({
      number: 318,
      repo: 'acme/web',
      owner: 'acme',
      name: 'web',
      branch: 'settings-dark-mode',
      url: 'https://github.com/acme/web/pull/318',
      title: 'Dark mode for the settings page',
      author: 'me',
    });
    ui.stdin.write('\u001B[B'); // down
    await tick();
    ui.stdin.write('k');
    await tick();
    expect(selections.at(-1)).toMatchObject({ number: 318 });
  });

  test('o opens the selected PR, y copies its link', async () => {
    const { ui, opened, copied } = withCtx();
    await tick();
    ui.stdin.write('j');
    await tick();
    ui.stdin.write('o');
    await tick();
    expect(opened).toEqual(['https://github.com/acme/web/pull/318']);
    expect(ui.lastFrame()).toContain('Opened acme/web#318');
    ui.stdin.write('y');
    await tick();
    expect(copied).toEqual(['https://github.com/acme/web/pull/318']);
    expect(ui.lastFrame()).toContain('Copied the link');
  });

  test('a failure to open is shown', async () => {
    const { ui, failNext } = withCtx();
    await tick();
    failNext();
    ui.stdin.write('o');
    await tick();
    expect(ui.lastFrame()).toContain('`open` failed');
  });
});

describe('github-prs in dash', () => {
  // The real widget, with its data from the fixture instead of GitHub.
  const offline = defineWidget({
    ...githubPrs,
    data: () => ({ load: () => Promise.resolve(fixture('default').data as PrData) }),
  });
  const types = [...widgetTypes.filter((w) => w.type !== 'github-prs'), offline];

  test('Enter runs the bound action with the selected PR', async () => {
    const yaml = `
actions:
  checkout:
    kind: tab
    name: '{{repo}}#{{number}}'
    command: 'gh pr checkout {{number}} -R {{repo}}'
grid: { columns: 1, rows: 1 }
widgets:
  - { id: prs, type: github-prs, position: { col: 0, row: 0 }, actions: { enter: checkout } }
`;
    const { adapter, calls } = recordingAdapter();
    const system: WidgetSystem = {
      openUrl: () => Promise.resolve(),
      copy: () => Promise.resolve(),
    };
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
        env={{ GITHUB_TOKEN: 'x' }}
        system={system}
      />,
    );
    await tick(80);
    ui.stdin.write('\r');
    await tick(80);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'acme/api#42',
      argv: ['gh', 'pr', 'checkout', '42', '-R', 'acme/api'],
    });
  });

  test('j then Enter before a redraw acts on the PR j moved to', async () => {
    const yaml = `
actions:
  checkout: { kind: tab, name: 'pr', command: 'echo {{repo}}#{{number}}' }
grid: { columns: 1, rows: 1 }
widgets:
  - { id: prs, type: github-prs, position: { col: 0, row: 0 }, actions: { enter: checkout } }
`;
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
        env={{ GITHUB_TOKEN: 'x' }}
        system={{ openUrl: () => Promise.resolve(), copy: () => Promise.resolve() }}
      />,
    );
    await tick(80);
    ui.stdin.write('j');
    ui.stdin.write('\r');
    await tick(80);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      argv: ['echo', 'acme/web#318'],
    });
  });

  test('the example checkout names tabs by repo too: #42 in two repos are two tabs', () => {
    const file = new URL('../../../examples/config.yaml', import.meta.url).pathname;
    const loaded = fileConfigSource({ kind: 'file', path: file, explicit: true }).load();
    if (!loaded.ok) throw new Error('the example config is invalid');
    const checkout = loaded.config.actions!.checkout!;
    const name = (repo: string) =>
      prepareAction(checkout, { repo, number: 42, name: repo.split('/')[1]! }).name;
    expect(name('acme/api')).not.toBe(name('other/repo'));
  });

  test('an Enterprise host needs GH_HOST and GH_ENTERPRISE_TOKEN, not GITHUB_TOKEN', async () => {
    const yaml = `
grid: { columns: 1, rows: 1 }
widgets:
  - id: prs
    type: github-prs
    position: { col: 0, row: 0 }
    options: { host: github.acme.com }
`;
    const show = async (env: Record<string, string>) => {
      const ui = render(
        <App
          version="0.1.0"
          source={memorySource(yaml, types).source}
          widgetTypes={types}
          monochrome
          env={env}
        />,
      );
      await tick(80);
      const frame = ui.lastFrame() ?? '';
      ui.unmount();
      return frame;
    };
    const ready = await show({ GH_HOST: 'github.acme.com', GH_ENTERPRISE_TOKEN: 'ghe_x' });
    expect(ready).not.toContain('GITHUB_TOKEN');
    expect(ready).toContain('acme/api#42');
    expect(await show({})).toContain('GH_ENTERPRISE_TOKEN');
  });

  test('without GITHUB_TOKEN dash says what to set', async () => {
    const yaml = `
grid: { columns: 1, rows: 1 }
widgets:
  - { id: prs, type: github-prs, position: { col: 0, row: 0 } }
`;
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        env={{}}
      />,
    );
    await tick(80);
    expect(ui.lastFrame()).toContain('GITHUB_TOKEN');
  });
});

const parse = (refresh?: string) =>
  parseConfig(
    `grid: { columns: 1, rows: 1 }
widgets:
- { id: prs, type: github-prs, position: { col: 0, row: 0 }${refresh ? `, refresh: ${refresh}` : ''} }
`,
    '/test/config.yaml',
    widgetTypes,
    themeNames(builtinCatalog),
  );

describe('github-prs config', () => {
  test('reloads every 2 minutes unless refresh is set', () => {
    const result = parse();
    expect(result.ok && result.config.widgets[0]!.refreshMs).toBe(120_000);
    const custom = parse('45s');
    expect(custom.ok && custom.config.widgets[0]!.refreshMs).toBe(45_000);
  });

  test('a refresh under 30 s is refused (GitHub allows 30 searches a minute)', () => {
    const result = parse('10s');
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('github-prs refreshes at most every 30s');
  });

  test('options are checked', () => {
    expect(githubOptionsSchema.safeParse({ repos: ['acme'] }).success).toBe(false);
    expect(githubOptionsSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(githubOptionsSchema.parse({})).toEqual({
      repos: [],
      exclude: [],
      limit: 20,
      host: 'github.com',
    });
  });
});
