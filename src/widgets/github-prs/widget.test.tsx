import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from 'ink-testing-library';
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
import { DEFAULT_PROMPT, githubOptionsSchema } from '../_github/options.js';
import { markers } from '../_github/pr-list.js';
import { graphqlUrl, repoMatches, searchString } from '../_github/query.js';
import { widgetTypes } from '../registry.js';
import { defineWidget, type WidgetCtx } from '../types.js';
import type { ResourceState } from '../use-resource.js';
import { WidgetInputContext } from '../input.js';
import { staticProjectsStore } from '../../projects/store.js';
import { createAdapter } from '../../terminal/index.js';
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
    // Only the PR from a fork is checked out as pull/<n>/head.
    expect(prs.map((pr) => pr.fork)).toEqual([false, false, false, true]);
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
    // The bound action ran in place of the menu.
    expect(ui.lastFrame()).not.toContain('Open in browser');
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

  test('the example leaves Enter to the menu on both PR widgets', () => {
    const file = new URL('../../../examples/config.yaml', import.meta.url).pathname;
    const loaded = fileConfigSource({ kind: 'file', path: file, explicit: true }).load();
    if (!loaded.ok) throw new Error('the example config is invalid');
    const prWidgets = loaded.config.widgets.filter((w) => w.type.startsWith('github-'));
    expect(prWidgets.map((w) => w.type).toSorted()).toEqual(['github-prs', 'github-reviews']);
    expect(prWidgets.map((w) => w.actions?.enter)).toEqual([undefined, undefined]);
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
      claude: { command: 'claude', prompt: DEFAULT_PROMPT },
    });
  });

  test('the Claude prompt may only use the PR placeholders', () => {
    const custom = githubOptionsSchema.parse({
      claude: { command: 'claude --model opus', prompt: 'Review {{ repo }}#{{number}}' },
    });
    expect(custom.claude).toEqual({
      command: 'claude --model opus',
      prompt: 'Review {{ repo }}#{{number}}',
    });
    const unknown = githubOptionsSchema.safeParse({ claude: { prompt: 'Read {{author}}' } });
    expect(unknown.success ? [] : unknown.error.issues.map((i) => [i.path, i.message])).toEqual([
      [
        ['claude', 'prompt'],
        'unknown placeholder {{author}}: use {{number}}, {{title}}, {{url}}, {{branch}}, {{repo}}',
      ],
    ]);
    expect(githubOptionsSchema.safeParse({ claude: { command: '  ' } }).success).toBe(false);
  });
});

/** A context recording what the menu opens; `projects` maps repo to folder. */
function menuCtx(projects: Record<string, string>, unavailable?: string) {
  const opened: { name: string; cwd: string; argv?: string[] }[] = [];
  const urls: string[] = [];
  const ctx: Partial<WidgetCtx> = {
    openUrl: (url) => {
      urls.push(url);
      return Promise.resolve();
    },
    openTab: (tab) => {
      opened.push(tab);
      return Promise.resolve(`opened tab ${tab.name}`);
    },
    tabsUnavailable: () => unavailable,
    findProject: ({ repo }) => {
      const path = projects[repo.toLowerCase()];
      return path === undefined
        ? undefined
        : { id: 'p', name: 'P', repo, path, tags: [], defaultBranch: 'main', workspace: 'default' };
    },
  };
  return { ctx, opened, urls };
}

const keys = async (ui: { stdin: { write: (s: string) => void } }, ...pressed: string[]) => {
  for (const key of pressed) ui.stdin.write(key);
  await tick();
};

describe('the Enter menu', () => {
  const projects = { 'acme/api': '/code/api', 'acme/web': '/code/web' };

  test('a click selects a PR; a second click opens the menu for it; clicks wait while it is open', async () => {
    const { ctx } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx, monochrome: true });
    await tick();
    ui.mouse({ kind: 'click', x: 3, y: 1 });
    await tick();
    expect(ui.lastFrame()).not.toContain('Open in browser');
    ui.mouse({ kind: 'click', x: 3, y: 1 });
    await tick();
    expect(ui.lastFrame()).toContain('acme/web#318');
    expect(ui.lastFrame()).toContain('1 Open in browser');
    ui.mouse({ kind: 'double', x: 3, y: 3 });
    expect(ui.enters()).toBe(1);
  });

  test('the wheel moves the selection', async () => {
    const { ctx, urls } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx });
    await tick();
    for (let i = 0; i < 2; i++) ui.mouse({ kind: 'wheel', direction: 'down', x: 0, y: 0 });
    ui.mouse({ kind: 'wheel', direction: 'up', x: 0, y: 0 });
    await keys(ui, 'o');
    expect(urls).toEqual([expect.stringContaining('/acme/web/pull/318')]);
  });

  test('Enter shows the PR and three choices, the first selected; Esc closes it', async () => {
    const { ctx, opened, urls } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx, monochrome: true });
    await keys(ui, '\r');
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('acme/api#42 Retry webhook deliveries');
    expect(frame).toMatch(
      /1 Open in browser[\s\S]*2 Open in new tab[\s\S]*3 Open in new tab with Claude/,
    );
    await keys(ui, '\u001B');
    expect(ui.lastFrame()).not.toContain('Open in browser');
    expect(ui.lastFrame()).toContain('acme/web#318');
    expect([opened, urls]).toEqual([[], []]);
  });

  test('1 (or Enter on the first choice) opens the PR in the browser', async () => {
    const { ctx, urls } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx });
    await keys(ui, '\r', '1');
    expect(urls).toEqual(['https://github.com/acme/api/pull/42']);
    expect(ui.lastFrame()).toContain('Opened acme/api#42');
    await keys(ui, '\r', '\r');
    expect(urls).toHaveLength(2);
  });

  test("new tab: named owner/name#number, in the project's folder, running the checkout", async () => {
    const { ctx, opened } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx });
    await keys(ui, '\r', 'j', '\r');
    expect(opened).toHaveLength(1);
    const [tab] = opened;
    expect(tab).toMatchObject({ name: 'acme/api#42', cwd: '/code/api' });
    expect(tab!.argv!.slice(0, 2)).toEqual(['/bin/sh', '-c']);
    expect(tab!.argv!.slice(3, 9)).toEqual([
      'dash-pr',
      'tab',
      '42',
      'retry-webhooks',
      '0',
      'claude',
    ]);
    expect(ui.lastFrame()).toContain('opened tab acme/api#42');
  });

  test('with Claude: the claude mode, the command and the filled prompt', async () => {
    const { ctx, opened } = menuCtx(projects);
    const ui = renderWidget(githubPrs, {
      fixture: {
        ...fixture('default'),
        options: {
          claude: {
            command: 'claude --model opus',
            prompt: 'Review {{repo}}#{{number}} on {{branch}}',
          },
        },
      },
      ctx,
    });
    await keys(ui, '\r', '3');
    expect(opened[0]!.argv!.slice(4)).toEqual([
      'claude',
      '42',
      'retry-webhooks',
      '0',
      'claude --model opus',
      'Review acme/api#42 on retry-webhooks',
    ]);
  });

  test('no project for the repository: tab choices disabled with how to add it; browser still works', async () => {
    const { ctx, opened, urls } = menuCtx({});
    const ui = renderWidget(githubPrs, {
      fixture: fixture('default'),
      ctx,
      size: { w: 120, h: 12 },
    });
    await keys(ui, '\r');
    expect(ui.lastFrame()).toContain('No project for acme/api: add it with `dash projects add`');
    await keys(ui, '2', '3', 'j', 'j', '\r');
    expect(opened).toEqual([]);
    // j skipped the disabled choices, so Enter picked the browser.
    expect(urls).toEqual(['https://github.com/acme/api/pull/42']);
  });

  test('outside Rex and Herdr the tab choices say what they need', async () => {
    const { ctx } = menuCtx(projects, 'Needs Rex or Herdr');
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx });
    await keys(ui, '\r');
    expect(ui.lastFrame()).toContain('2 Open in new tab · Needs Rex or Herdr');
  });

  test('keys faster than redraws: Enter and a number, or j, Enter and a number', async () => {
    const { ctx, opened } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx });
    await tick();
    ui.stdin.write('\r');
    ui.stdin.write('3');
    await tick();
    expect(opened.map((t) => [t.name, t.argv![4]])).toEqual([['acme/api#42', 'claude']]);
    ui.stdin.write('j');
    ui.stdin.write('\r');
    ui.stdin.write('2');
    await tick();
    expect(opened.map((t) => [t.name, t.argv![4]])).toEqual([
      ['acme/api#42', 'claude'],
      ['acme/web#318', 'tab'],
    ]);
    expect(opened[1]!.cwd).toBe('/code/web');
  });

  test('one row: only the selected choice, and j/k move it', async () => {
    const { ctx } = menuCtx(projects);
    const ui = renderWidget(githubPrs, { fixture: fixture('default'), ctx, size: { w: 60, h: 4 } });
    await keys(ui, '\r');
    expect(ui.lastFrame()).toContain('1 Open in browser');
    expect(ui.lastFrame()).not.toContain('2 Open in new tab');
    await keys(ui, 'j');
    expect(ui.lastFrame()).toContain('2 Open in new tab');
    expect(ui.lastFrame()).not.toContain('1 Open in browser');
  });
});

describe('the Enter menu in dash', () => {
  test('a refresh that empties the list with the menu open gives the keys back to dash', async () => {
    const yaml = `
grid: { columns: 2, rows: 1 }
widgets:
  - { id: prs, type: github-prs, position: { col: 0, row: 0 } }
  - { id: note, type: text, title: Note, position: { col: 1, row: 0 }, options: { text: hi } }
`;
    let answer: PrData = fixture('default').data as PrData;
    let changed: (() => void) | undefined;
    const live = defineWidget({
      ...githubPrs,
      data: () => ({
        load: () => Promise.resolve(answer),
        subscribe: (onChange) => {
          changed = onChange;
          return () => {};
        },
      }),
    });
    const types = [...widgetTypes.filter((w) => w.type !== 'github-prs'), live];
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        env={{ GITHUB_TOKEN: 'x' }}
      />,
    );
    await tick(150);
    await keys(ui, '\r');
    expect(ui.lastFrame()).toContain('Open in browser');
    answer = { ...answer, prs: [] };
    changed?.();
    await tick(150);
    expect(ui.lastFrame()).toContain('No open PRs');
    // Tab reaches dash again: focus moves to the note, whose frame turns bold.
    expect(ui.lastFrame()).toMatch(/━ My PRs /);
    await keys(ui, '\t');
    expect(ui.lastFrame()).toMatch(/━ Note /);
    expect(ui.lastFrame()).not.toMatch(/━ My PRs /);
  });

  test('without Rex or Herdr the tab choices are disabled with why', async () => {
    const yaml = `
grid: { columns: 1, rows: 1 }
widgets:
  - { id: prs, type: github-prs, position: { col: 0, row: 0 } }
`;
    const offline = defineWidget({
      ...githubPrs,
      data: () => ({ load: () => Promise.resolve(fixture('default').data as PrData) }),
    });
    const types = [...widgetTypes.filter((w) => w.type !== 'github-prs'), offline];
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        terminal={() => createAdapter('none')}
        env={{ GITHUB_TOKEN: 'x' }}
        projects={staticProjectsStore([
          {
            id: 'api',
            name: 'API',
            repo: 'acme/api',
            path: '/code/api',
            tags: [],
            defaultBranch: 'main',
            workspace: 'default',
          },
        ])}
      />,
    );
    await tick(150);
    await keys(ui, '\r');
    expect(ui.lastFrame()).toContain('2 Open in new tab · Needs Rex or Herdr');
  });

  test('Esc closes the menu without quitting dash; it opens a real tab through the adapter', async () => {
    const yaml = `
grid: { columns: 1, rows: 1 }
widgets:
  - { id: prs, type: github-prs, position: { col: 0, row: 0 } }
`;
    const { adapter, calls } = recordingAdapter();
    const offline = defineWidget({
      ...githubPrs,
      data: () => ({ load: () => Promise.resolve(fixture('default').data as PrData) }),
    });
    const types = [...widgetTypes.filter((w) => w.type !== 'github-prs'), offline];
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml, types).source}
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
        env={{ GITHUB_TOKEN: 'x' }}
        projects={staticProjectsStore([
          {
            id: 'api',
            name: 'API',
            repo: 'Acme/API',
            path: '/code/api',
            tags: [],
            defaultBranch: 'main',
            workspace: 'default',
          },
        ])}
      />,
    );
    await tick(150);
    await keys(ui, '\r');
    expect(ui.lastFrame()).toContain('Open in browser');
    await keys(ui, '\u001B');
    expect(ui.lastFrame()).not.toContain('Open in browser');
    expect(ui.lastFrame()).toContain('acme/api#42');
    await keys(ui, '\r', '2');
    await tick(80);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'acme/api#42',
      cwd: '/code/api',
    });
  });
});
