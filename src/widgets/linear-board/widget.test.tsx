import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../../app.js';
import { fixtureContext, readFixtures } from '../../devkit/fixtures.js';
import { renderWidget } from '../../devkit/harness.js';
import { memorySource, recordingAdapter } from '../../../test/fixtures/widgets.js';
import { widgetTypes } from '../registry.js';
import { defineWidget, type DataContext, type WidgetCtx } from '../types.js';
import { BOARD_QUERY, fetchBoard, issueFilter, LINEAR_URL, resetTime, type Issue } from './api.js';
import { buildBoard, type Board } from './board.js';
import { createSource } from './data.js';
import linearBoard from './index.js';

afterEach(() => cleanup());
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const fixtures = readFixtures(import.meta.dir);
const fixture = (name: string) => fixtures.find((f) => f.name === name)!;
const options = (extra: Record<string, unknown> = {}) => linearBoard.options.parse(extra);
const KEY = 'lin_api_SECRET123';

const issue = (
  id: string,
  state: string,
  priority: number,
  updatedAt: string,
  team = 'ENG',
): Issue => ({
  identifier: id,
  title: `Title of ${id}`,
  url: `https://linear.app/acme/issue/${id.toLowerCase()}`,
  priority,
  branchName: `me/${id.toLowerCase()}`,
  updatedAt,
  state: { name: state, type: state === 'Todo' ? 'unstarted' : 'started', position: 0 },
  team: { key: team },
});
const states = [
  { name: 'Backlog', type: 'backlog', position: 0 },
  { name: 'Todo', type: 'unstarted', position: 1 },
  { name: 'In Review', type: 'started', position: 3 },
  { name: 'In Progress', type: 'started', position: 2 },
  { name: 'Done', type: 'completed', position: 4 },
  // Another team's spelling of the same state, and a state of its own.
  { name: 'todo', type: 'unstarted', position: 0 },
  { name: 'Triage', type: 'unstarted', position: 5 },
];

/** A Linear that records requests and answers with `answer`. */
function linear(answer: Response | Error | (() => Response)) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch = (url: string, init: RequestInit = {}) => {
    requests.push({ url, init });
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(typeof answer === 'function' ? answer() : answer);
  };
  const ctx: Pick<DataContext, 'fetch' | 'env'> = { fetch, env: { LINEAR_API_KEY: KEY } };
  return { requests, ctx };
}
const ok = (issues: Issue[]) =>
  Response.json({ data: { issues: { nodes: issues }, workflowStates: { nodes: states } } });

const lines = (frame: string | undefined) => (frame ?? '').split('\n');

const yaml = (actions = '') => `${actions}
grid: { columns: 1, rows: 1 }
widgets:
  - id: linear
    type: linear-board
    position: { col: 0, row: 0 }
${actions ? '    actions: { enter: start }' : ''}
`;

/** linear-board answering from `answers` in turn, refreshed by `changed`. */
function live(answers: (Board | Error)[]) {
  let at = 0;
  let changed: (() => void) | undefined;
  const def = defineWidget({
    ...linearBoard,
    data: () => ({
      load: () => {
        const answer = answers[Math.min(at++, answers.length - 1)]!;
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      subscribe: (onChange) => {
        changed = onChange;
        return () => {};
      },
    }),
  });
  const types = [...widgetTypes.filter((w) => w.type !== 'linear-board'), def];
  return { types, refresh: () => changed?.() };
}

describe('the issue filter', () => {
  test('default: my issues in unstarted and started states, any cycle', () => {
    expect(issueFilter(options())).toEqual({
      assignee: { isMe: { eq: true } },
      state: { type: { in: ['unstarted', 'started'] } },
    });
  });

  test('current sprint, named columns, teams, project, labels and another assignee', () => {
    expect(
      issueFilter(
        options({
          cycle: 'current',
          columns: ['Todo', 'In Progress'],
          teams: ['ENG'],
          project: 'Payments',
          labels: ['backend', 'bug'],
          assignee: 'sam@acme.dev',
        }),
      ),
    ).toEqual({
      assignee: { email: { eq: 'sam@acme.dev' } },
      team: { key: { in: ['ENG'] } },
      project: { name: { eq: 'Payments' } },
      cycle: { isActive: { eq: true } },
      state: {
        or: [{ name: { eqIgnoreCase: 'Todo' } }, { name: { eqIgnoreCase: 'In Progress' } }],
      },
      and: [
        { labels: { some: { name: { eqIgnoreCase: 'backend' } } } },
        { labels: { some: { name: { eqIgnoreCase: 'bug' } } } },
      ],
    });
    expect(issueFilter(options({ assignee: 'any' })).assignee).toBeUndefined();
  });
});

describe('the Linear client', () => {
  test('one request: the key as is in Authorization, the query and the filters', async () => {
    const { requests, ctx } = linear(ok([]));
    await fetchBoard(options({ cycle: 'current', teams: ['ENG'] }), ctx);
    expect(requests).toHaveLength(1);
    const { url, init } = requests[0]!;
    expect(url).toBe(LINEAR_URL);
    expect((init.headers as Record<string, string>).authorization).toBe(KEY);
    const body = JSON.parse(init.body as string) as {
      query: string;
      variables: Record<string, unknown>;
    };
    expect(body.query).toBe(BOARD_QUERY);
    expect(body.variables).toMatchObject({
      issues: { cycle: { isActive: { eq: true } }, team: { key: { in: ['ENG'] } } },
      states: { team: { key: { in: ['ENG'] } } },
      first: 250,
    });
    expect(init.signal).toBeDefined();
  });

  test('no key: says which variable to set and how to make a key, without asking Linear', async () => {
    const { requests, ctx } = linear(ok([]));
    const error = await fetchBoard(options({ apiKeyEnv: 'WORK_LINEAR' }), {
      ...ctx,
      env: {},
    }).catch((e: Error) => e);
    expect((error as Error).message).toContain('Set WORK_LINEAR');
    expect((error as Error).message).toContain('Personal API keys');
    expect(requests).toHaveLength(0);
  });

  const failures: [string, Response | Error, string][] = [
    ['HTTP 401', new Response('nope', { status: 401 }), 'rejected the API key in LINEAR_API_KEY'],
    [
      'an authentication error',
      Response.json(
        { errors: [{ message: `bad key ${KEY}`, extensions: { code: 'AUTHENTICATION_ERROR' } }] },
        { status: 400 },
      ),
      'rejected the API key',
    ],
    ['HTTP 429', new Response('slow down', { status: 429 }), 'rate limit'],
    [
      'a RATELIMITED error',
      Response.json({ errors: [{ message: 'too many', extensions: { code: 'RATELIMITED' } }] }),
      'rate limit',
    ],
    ['a network error', new Error(`connect ECONNREFUSED (key ${KEY})`), 'Could not reach Linear'],
    ['an unexpected shape', Response.json({ data: { issues: 'no' } }), 'unexpected shape'],
    [
      'another GraphQL error',
      Response.json({ errors: [{ message: `Field invalid near ${KEY}` }] }),
      'Linear: Field invalid',
    ],
  ];
  for (const [what, answer, message] of failures) {
    test(`${what}: a clear message that never holds the key`, async () => {
      const { ctx } = linear(answer);
      const error = (await fetchBoard(options(), ctx).catch((e: Error) => e)) as Error;
      expect(error.message).toContain(message);
      expect(error.message).not.toContain(KEY);
    });
  }

  test('after a rate limit, no request before the reset time; then it asks again', async () => {
    let clock = 1_000_000;
    let answer: Response = new Response('', {
      status: 429,
      headers: { 'x-ratelimit-requests-reset': String(clock + 30_000) },
    });
    const requests: string[] = [];
    const ctx = fixtureContext({});
    const source = createSource(
      options(),
      {
        ...ctx,
        env: { LINEAR_API_KEY: KEY },
        fetch: (url: string) => {
          requests.push(url);
          return Promise.resolve(answer);
        },
      },
      () => clock,
    );
    const signal = new AbortController().signal;
    await expect(source.load(signal)).rejects.toThrow('rate limit');
    clock += 10_000;
    await expect(source.load(signal)).rejects.toThrow('rate limit');
    expect(requests).toHaveLength(1);
    clock += 30_000;
    answer = ok([]);
    await expect(source.load(signal)).resolves.toMatchObject({ warnings: [] });
    expect(requests).toHaveLength(2);
  });
});

describe('the rate-limit wait', () => {
  const now = 1_000_000;
  const limited = (headers: Record<string, string>) =>
    resetTime(new Response('', { status: 429, headers }), now);

  test('the limit that ran out sets the wait, not an earlier reset of the other', () => {
    expect(
      limited({
        'x-ratelimit-requests-remaining': '900',
        'x-ratelimit-requests-reset': String(now + 5_000),
        'x-ratelimit-complexity-remaining': '0',
        'x-ratelimit-complexity-reset': String(now + 60_000),
      }),
    ).toBe(now + 60_000);
  });

  test('never sooner than Retry-After', () => {
    expect(
      limited({
        'x-ratelimit-requests-remaining': '0',
        'x-ratelimit-requests-reset': String(now + 5_000),
        'retry-after': '120',
      }),
    ).toBe(now + 120_000);
  });

  test('neither says which: the later reset; nothing at all: no time', () => {
    expect(
      limited({
        'x-ratelimit-requests-reset': String(now + 5_000),
        'x-ratelimit-complexity-reset': String(now + 9_000),
      }),
    ).toBe(now + 9_000);
    expect(limited({})).toBeUndefined();
  });
});

describe('grouping into columns', () => {
  const issues = [
    issue('ENG-1', 'Todo', 0, '2026-12-14T00:00:00Z'),
    issue('ENG-2', 'Todo', 3, '2026-12-13T00:00:00Z'),
    issue('ENG-3', 'Todo', 1, '2026-12-10T00:00:00Z'),
    issue('ENG-4', 'Todo', 3, '2026-12-14T00:00:00Z'),
    issue('OPS-5', 'todo', 2, '2026-12-12T00:00:00Z', 'OPS'),
    issue('ENG-6', 'In Progress', 2, '2026-12-12T00:00:00Z'),
  ];

  test("default columns: each team's unstarted then started states, merged by name, in order", () => {
    const board = buildBoard({ issues, states }, options());
    expect(board.columns.map((c) => [c.name, c.total])).toEqual([
      ['todo', 5],
      ['Triage', 0],
      ['In Progress', 1],
      ['In Review', 0],
    ]);
  });

  test('cards: most urgent first, no priority last; the same priority, newest first', () => {
    const board = buildBoard({ issues, states }, options({ columns: ['Todo'] }));
    expect(board.columns[0]!.cards.map((c) => c.identifier)).toEqual([
      'ENG-3',
      'OPS-5',
      'ENG-4',
      'ENG-2',
      'ENG-1',
    ]);
  });

  test('states past the first page: issues in them still show, and no false warning', () => {
    // The states list stopped before In Progress and Todo; the issues carry them.
    const partial = { issues, states: [states[2]!], statesTruncated: true };
    const named = buildBoard(partial, options({ columns: ['Todo', 'In Progress', 'Doing'] }));
    expect(named.columns.map((c) => [c.name, c.total])).toEqual([
      ['Todo', 5],
      ['In Progress', 1],
    ]);
    expect(named.warnings).toEqual([]);
    const plain = buildBoard(partial, options());
    expect(plain.columns.map((c) => c.total).reduce((a, b) => a + b)).toBe(issues.length);
  });

  test('configured columns in their order; more than the limit shows as hidden; unknown names warn', () => {
    const board = buildBoard(
      { issues, states },
      options({ columns: ['In progress', 'Doing', 'TODO'], limitPerColumn: 2 }),
    );
    expect(board.columns.map((c) => [c.name, c.total, c.cards.length])).toEqual([
      ['In Progress', 1, 1],
      ['Todo', 5, 2],
    ]);
    expect(board.warnings).toEqual(['No state named Doing in your teams']);
  });
});

describe('the board on screen', () => {
  test('140 wide: a column per state with its count, cards with marker, id and title, +N more', () => {
    const frame = renderWidget(linearBoard, {
      fixture: fixture('default'),
      size: { w: 140, h: 12 },
    }).lastFrame();
    expect(frame).toMatch(/Todo 14\s+In Progress 2\s+In Review 1/);
    expect(frame).toContain('! ENG-123 Fix login redirect');
    expect(frame).toContain('ENG-118 Dark mode');
    expect(frame).toContain('+10 more');
  });

  test('60 wide: narrow columns show identifiers only', () => {
    const frame = renderWidget(linearBoard, {
      fixture: fixture('default'),
      size: { w: 60, h: 12 },
    }).lastFrame();
    expect(frame).toContain('ENG-123');
    expect(frame).not.toContain('Fix login');
  });

  test('ASCII markers without a UTF-8 locale', () => {
    const plain = { ...fixture('default'), name: 'plain' };
    const data = plain.data as Board;
    plain.data = { ...data, ascii: true };
    const frame =
      renderWidget(linearBoard, { fixture: plain, size: { w: 140, h: 12 } }).lastFrame() ?? '';
    expect(frame).toContain('^ ENG-131');
    expect(frame).not.toContain('↑');
  });

  test('an unknown column warns above the board', () => {
    const frame = renderWidget(linearBoard, { fixture: fixture('unknown-column') }).lastFrame();
    expect(lines(frame).find((l) => l.includes('No state named Doing'))).toBeDefined();
  });

  test('no matching issues: "No issues match"', () => {
    const frame = renderWidget(linearBoard, {
      fixture: fixture('empty'),
      state: 'empty',
    }).lastFrame();
    expect(frame).toContain('No issues match');
  });
});

/** A context recording what o and y did. */
function recording() {
  const urls: string[] = [];
  const copied: string[] = [];
  const ctx: Partial<WidgetCtx> = {
    openUrl: (url) => {
      urls.push(url);
      return Promise.resolve();
    },
    copy: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
  };
  return { ctx, urls, copied };
}

describe('keys', () => {
  test('j/k move in a column; l/h go to the first card of the next column with cards; o and y', async () => {
    const { ctx, urls, copied } = recording();
    const ui = renderWidget(linearBoard, {
      fixture: fixture('default'),
      ctx,
      size: { w: 140, h: 12 },
    });
    await tick();
    for (const key of ['j', 'j', 'o']) ui.stdin.write(key);
    await tick();
    expect(urls).toEqual(['https://linear.app/acme/issue/eng-140']);
    for (const key of ['l', 'j', 'y']) ui.stdin.write(key);
    await tick();
    expect(copied).toEqual(['OPS-9']);
    expect(ui.lastFrame()).toContain('Copied OPS-9');
    for (const key of ['l', 'l', 'y']) ui.stdin.write(key);
    await tick();
    expect(copied.at(-1)).toBe('ENG-101');
    for (const key of ['h', 'h', 'k', 'y']) ui.stdin.write(key);
    await tick();
    expect(copied.at(-1)).toBe('ENG-123');
  });
});

describe('the mouse on the board', () => {
  test('a click picks the card under it in any column; a second presses Enter', async () => {
    const { ctx, copied } = recording();
    const ui = renderWidget(linearBoard, {
      fixture: fixture('default'),
      ctx,
      size: { w: 140, h: 12 },
    });
    await tick();
    const drawn = (ui.lastFrame() ?? '').split('\n');
    // In content cells: inside the frame's border.
    const cellOf = (text: string) => {
      const y = drawn.findIndex((l) => l.includes(text));
      return { x: Array.from(drawn[y]!.slice(0, drawn[y]!.indexOf(text))).length - 1, y: y - 1 };
    };
    // A column name is not a card.
    ui.mouse({ kind: 'double', ...cellOf('In Progress') });
    expect(ui.enters()).toBe(0);
    ui.mouse({ kind: 'click', ...cellOf('OPS-9') });
    ui.stdin.write('y');
    await tick();
    expect(copied).toEqual(['OPS-9']);
    ui.mouse({ kind: 'click', ...cellOf('OPS-9') });
    expect(ui.enters()).toBe(1);
    ui.mouse({ kind: 'wheel', direction: 'up', x: 0, y: 0 });
    ui.stdin.write('y');
    await tick();
    expect(copied.at(-1)).toBe('ENG-118');
  });
});

/** A one-card column's card. */
const wideCard = (n: number) => ({
  identifier: `A-${n}`,
  title: `Issue ${n}`,
  url: `https://linear.app/acme/issue/a-${n}`,
  branch: `me/a-${n}`,
  state: `S${n}`,
  team: 'A',
  priority: 0,
  updatedAt: '2026-12-14T00:00:00Z',
});

describe('more columns than fit', () => {
  test('the board scrolls sideways so the selected column is always on screen', async () => {
    const columns = Array.from({ length: 13 }, (_, i) => ({
      name: `S${i + 1}`,
      total: 1,
      cards: [wideCard(i + 1)],
    }));
    const wide = { ...fixture('default'), name: 'wide', data: { columns, warnings: [] } };
    const { ctx, copied } = recording();
    const ui = renderWidget(linearBoard, { fixture: wide, ctx, size: { w: 26, h: 6 } });
    await tick();
    expect(ui.lastFrame()).toContain('S1 1');
    for (let i = 0; i < 12; i++) ui.stdin.write('l');
    ui.stdin.write('y');
    await tick();
    expect(copied).toEqual(['A-13']);
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('S13 1');
    expect(frame).toContain('A-13');
    expect(frame).toContain('‹');
  });
});

describe('the board in dash', () => {
  test('Enter runs the bound action with the selected issue; keys faster than redraws act on the right one', async () => {
    const actions = `actions:
  start:
    kind: tab
    name: '{{identifier}}'
    command: 'git switch -c {{branch}}'
`;
    const board = fixture('default').data as Board;
    const { types } = live([board]);
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml(actions), types).source}
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
        env={{ LINEAR_API_KEY: 'x' }}
      />,
    );
    await tick(150);
    ui.stdin.write('l');
    ui.stdin.write('\r');
    await tick(150);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({
      name: 'ENG-118',
      argv: ['git', 'switch', '-c', 'me/eng-118-dark-mode-settings'],
    });
  });

  test('a refresh keeps the selection on the same issue, wherever it moved', async () => {
    const board = fixture('default').data as Board;
    const [todo, progress, review] = board.columns as [
      Board['columns'][0],
      Board['columns'][0],
      Board['columns'][0],
    ];
    // ENG-131 moves from Todo to In Review.
    const moved: Board = {
      ...board,
      columns: [
        { ...todo, cards: todo.cards.filter((c) => c.identifier !== 'ENG-131') },
        progress,
        { ...review, total: 2, cards: [...review.cards, todo.cards[1]!] },
      ],
    };
    const { types, refresh } = live([board, moved]);
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={
          memorySource(yaml(`actions:\n  start: { kind: tab, name: '{{identifier}}' }\n`), types)
            .source
        }
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
        env={{ LINEAR_API_KEY: 'x' }}
      />,
    );
    await tick(150);
    ui.stdin.write('j');
    await tick();
    refresh();
    await tick(150);
    ui.stdin.write('\r');
    await tick(150);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({ name: 'ENG-131' });
  });

  test('keys follow the issue that took the place of one a refresh removed', async () => {
    const board = fixture('default').data as Board;
    const [todo, ...rest] = board.columns as [Board['columns'][0], ...Board['columns']];
    const without: Board = {
      ...board,
      columns: [{ ...todo, cards: todo.cards.filter((c) => c.identifier !== 'ENG-131') }, ...rest],
    };
    // ENG-131 goes away, then comes back.
    const { types, refresh } = live([board, without, board]);
    const copied: string[] = [];
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml(), types).source}
        widgetTypes={types}
        monochrome
        system={{
          openUrl: () => Promise.resolve(),
          copy: (text: string) => {
            copied.push(text);
            return Promise.resolve();
          },
        }}
        env={{ LINEAR_API_KEY: 'x' }}
      />,
    );
    await tick(150);
    ui.stdin.write('j');
    await tick();
    refresh();
    await tick(150);
    refresh();
    await tick(150);
    // The screen moved on to ENG-140 when ENG-131 went; y copies what it shows.
    ui.stdin.write('y');
    await tick();
    expect(copied).toEqual(['ENG-140']);
    expect(ui.lastFrame()).toContain('Copied ENG-140');
  });

  test('a failed refresh in between keeps the selection', async () => {
    const board = fixture('default').data as Board;
    const { types, refresh } = live([board, new Error('Could not reach Linear'), board]);
    const { adapter, calls } = recordingAdapter();
    const ui = render(
      <App
        version="0.1.0"
        source={
          memorySource(yaml(`actions:\n  start: { kind: tab, name: '{{identifier}}' }\n`), types)
            .source
        }
        widgetTypes={types}
        monochrome
        terminal={() => adapter}
        env={{ LINEAR_API_KEY: 'x' }}
      />,
    );
    await tick(150);
    ui.stdin.write('j');
    await tick();
    refresh();
    await tick(150);
    expect(ui.lastFrame()).toContain('Could not reach Linear');
    refresh();
    await tick(150);
    ui.stdin.write('\r');
    await tick(150);
    expect(calls.find((c) => c.op === 'openTab')?.args[0]).toMatchObject({ name: 'ENG-131' });
  });

  test('a board with no issues says "No issues match"', async () => {
    const { types } = live([fixture('empty').data as Board]);
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml(), types).source}
        widgetTypes={types}
        monochrome
        env={{ LINEAR_API_KEY: 'x' }}
      />,
    );
    await tick(150);
    expect(ui.lastFrame()).toContain('No issues match');
  });

  test('without the key the widget says what to set', async () => {
    const ui = render(
      <App
        version="0.1.0"
        source={memorySource(yaml(), widgetTypes).source}
        widgetTypes={widgetTypes}
        monochrome
        env={{}}
      />,
    );
    await tick(150);
    expect(ui.lastFrame()).toContain('LINEAR_API_KEY');
  });
});

describe('options', () => {
  test('the API key cannot go in the config', () => {
    for (const name of ['apiKey', 'token', 'api_key']) {
      const result = linearBoard.options.safeParse({ [name]: 'lin_api_x' });
      expect(result.success ? '' : result.error.issues[0]!.message).toContain(
        'do not put the API key in the config',
      );
    }
  });

  test('refresh: every 2 minutes by default, 30 s at the fastest', () => {
    expect(linearBoard.refresh).toEqual({ default: '2m', min: '30s' });
  });
});
