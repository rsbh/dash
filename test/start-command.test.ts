import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliError, EXIT_USAGE } from '../src/cli/errors.js';
import { runStart, startWorkSettings, type StartDeps } from '../src/commands/start.js';
import type { Project } from '../src/projects/load.js';
import { defaultStartWork } from '../src/start-work/config.js';
import { parseRef } from '../src/start-work/ref.js';
import type { Runner } from '../src/start-work/run.js';
import { recordingAdapter } from './fixtures/widgets.js';

describe('story references', () => {
  const cases: [string, ReturnType<typeof parseRef>][] = [
    ['ENG-123', { kind: 'linear', identifier: 'ENG-123' }],
    ['eng-123', { kind: 'linear', identifier: 'ENG-123' }],
    ['acme/api#42', { kind: 'github', host: 'github.com', owner: 'acme', name: 'api', number: 42 }],
    [
      'https://linear.app/acme/issue/ENG-123/fix-login-redirect',
      { kind: 'linear', identifier: 'ENG-123' },
    ],
    [
      'https://github.com/acme/api/pull/42/files',
      { kind: 'github', host: 'github.com', owner: 'acme', name: 'api', number: 42 },
    ],
    ['nope', undefined],
    ['acme/api#x', undefined],
    ['https://example.com/acme/issue/ENG-1', undefined],
    ['https://github.com/acme/api/issues/42', undefined],
  ];
  for (const [text, expected] of cases) {
    test(`${text}`, () => expect(parseRef(text)).toEqual(expected));
  }
});

const projects: Project[] = [
  {
    id: 'api',
    name: 'API',
    repo: 'acme/api',
    path: '/code/api',
    tags: [],
    defaultBranch: 'main',
    workspace: 'default',
  },
  {
    id: 'web',
    name: 'Web',
    repo: 'acme/web',
    path: '/code/web',
    tags: [],
    defaultBranch: 'main',
    workspace: 'default',
  },
];

/** A Linear answering with ENG-123, or with "not found". */
function linear(found = true) {
  const asked: unknown[] = [];
  const fetch = (_url: string, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)));
    return Promise.resolve(
      Response.json(
        found
          ? {
              data: {
                issue: {
                  identifier: 'ENG-123',
                  title: 'Fix login redirect',
                  description: 'After SSO…',
                  url: 'https://linear.app/acme/issue/ENG-123',
                  branchName: 'sam/eng-123-fix-login-redirect',
                  team: { key: 'ENG' },
                  labels: { nodes: [{ name: 'backend' }] },
                },
              },
            }
          : { errors: [{ message: 'Entity not found: Issue' }], data: null },
      ),
    );
  };
  return { fetch, asked };
}

function deps(extra: Partial<StartDeps> = {}) {
  const { adapter, calls } = recordingAdapter();
  const ran: string[][] = [];
  const run: Runner = (argv) => {
    ran.push([...argv]);
    if (argv[0] !== 'git') return Promise.resolve('{"project":"api","reason":"ENG team"}');
    return Promise.resolve(argv[3] === 'branch' ? 'main\n' : '');
  };
  const logs: string[] = [];
  const base: StartDeps = {
    adapter,
    projects,
    settings: defaultStartWork(),
    fetch: linear().fetch,
    run,
    env: { LINEAR_API_KEY: 'lin_api_x', GITHUB_TOKEN: 'ghp_x' },
    interactive: false,
    ask: () => Promise.reject(new Error('no dialog in this test')),
    log: (message) => logs.push(message),
    ...extra,
  };
  return { deps: base, calls, ran, logs };
}

describe('dash start', () => {
  test('--yes: the issue from Linear, the AI pick, git, and a tab; the result as data', async () => {
    const d = deps();
    const outcome = await runStart('ENG-123', { yes: true }, d.deps);
    expect(outcome).toEqual({
      outcome: 'opened',
      tab: 'ENG-123',
      project: 'api',
      path: '/code/api',
      branch: 'sam/eng-123-fix-login-redirect',
      agent: 'claude',
      text: 'ENG-123: claude is working in api on sam/eng-123-fix-login-redirect',
    });
    const open = d.calls.find((c) => c.op === 'openTab')!.args[0] as { argv: string[] };
    expect(open.argv[1]).toContain('After SSO');
    expect(d.logs.some((line) => line.includes('asking claude'))).toBe(true);
  });

  test('--project, --branch and --agent: no AI pick', async () => {
    const d = deps();
    const outcome = await runStart(
      'ENG-123',
      { yes: true, project: 'web', branch: 'mine', agent: 'codex' },
      d.deps,
    );
    expect(d.ran.every((argv) => argv[0] === 'git')).toBe(true);
    expect(outcome).toMatchObject({ project: 'web', branch: 'mine', agent: 'codex' });
  });

  test('no terminal and no --yes: exit 2, before anything is fetched', async () => {
    const { fetch, asked } = linear();
    const d = deps({ fetch });
    const error = await runStart('ENG-123', { yes: false }, d.deps).catch((e: CliError) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(EXIT_USAGE);
    expect((error as CliError).code).toBe('confirmation_required');
    expect(asked).toEqual([]);
  });

  test('confirm off in the config: no --yes needed', async () => {
    const d = deps({ settings: { ...defaultStartWork(), confirm: false } });
    expect((await runStart('ENG-123', { yes: false }, d.deps)).outcome).toBe('opened');
  });

  test('a terminal: the dialog is asked, and its answer used', async () => {
    const asked: string[] = [];
    const d = deps({
      interactive: true,
      ask: <T>(make: (resolve: (value: T) => void) => unknown) =>
        new Promise<T>((resolve) => {
          const request = make(resolve) as {
            kind: string;
            projects: Project[];
            proposal: { branch: string };
          };
          asked.push(request.kind);
          (resolve as (value: unknown) => void)({
            project: request.projects[1],
            branch: request.proposal.branch,
          });
        }),
    });
    expect(await runStart('ENG-123', { yes: false }, d.deps)).toMatchObject({ project: 'web' });
    expect(asked).toEqual(['confirm']);
  });

  test('an unknown reference: exit 2 naming the formats', async () => {
    const error = await runStart('nope', { yes: true }, deps().deps).catch((e: CliError) => e);
    expect((error as CliError).exitCode).toBe(EXIT_USAGE);
    expect((error as CliError).message).toContain('a Linear id (ENG-123), a PR (owner/repo#42)');
  });

  test('an issue Linear does not have: an error, and nothing done', async () => {
    const d = deps({ fetch: linear(false).fetch });
    const error = await runStart('ENG-999', { yes: true }, d.deps).catch((e: CliError) => e);
    expect((error as CliError).message).toBe('No Linear issue ENG-999');
    expect(d.ran).toEqual([]);
  });

  test("a fork's PR: fetched from GitHub, branch pr-<n> from refs/pull/<n>/head", async () => {
    const fetch = () =>
      Promise.resolve(
        Response.json({
          data: {
            repository: {
              pullRequest: {
                number: 42,
                title: 'Add rate limits',
                bodyText: '',
                url: 'https://github.com/acme/api/pull/42',
                headRefName: 'patch-1',
                isCrossRepository: true,
                repository: { nameWithOwner: 'acme/api' },
              },
            },
          },
        }),
      );
    const d = deps({ fetch });
    const outcome = await runStart('acme/api#42', { yes: true }, d.deps);
    expect(outcome).toMatchObject({ tab: 'acme/api#42', project: 'api', branch: 'pr-42' });
    expect(
      d.ran.some((argv) => argv.includes('+refs/pull/42/head:refs/remotes/origin/pr-42')),
    ).toBe(true);
  });

  test('the picker fails and there is no terminal: a message asking for --project', async () => {
    const d = deps({ run: (argv) => Promise.resolve(argv[0] === 'git' ? '' : 'no idea') });
    const error = await runStart('ENG-123', { yes: true }, d.deps).catch((e: CliError) => e);
    expect((error as CliError).message).toContain('pass --project <id>');
  });

  test("settings come from the config's agents and startWork only", () => {
    const dir = mkdtempSync(join(tmpdir(), 'dash-start-'));
    const file = join(dir, 'config.yaml');
    // The grid is wrong, but dash start does not need it.
    writeFileSync(file, 'grid: nope\nagents: { default: codex }\nstartWork: { confirm: false }\n');
    const shared = { config: file, json: false, verbose: false, color: false, yes: false };
    expect(startWorkSettings(shared, {})).toMatchObject({ defaultAgent: 'codex', confirm: false });
    writeFileSync(file, 'agents: { default: gpt }\n');
    expect(() => startWorkSettings(shared, {})).toThrow('unknown agent gpt');
  });
});
