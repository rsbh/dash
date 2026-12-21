import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../src/app.js';
import type { Project } from '../src/projects/load.js';
import { staticProjectsStore } from '../src/projects/store.js';
import { StartWorkDialog, filterProjects, type DialogRequest } from '../src/start-work/dialog.js';
import type { Decision } from '../src/start-work/flow.js';
import type { Runner } from '../src/start-work/run.js';
import type { Story } from '../src/start-work/story.js';
import { ThemeProvider } from '../src/theme/context.js';
import { builtinThemes } from '../src/theme/builtins.js';
import type { PrData } from '../src/widgets/_github/api.js';
import githubPrs from '../src/widgets/github-prs/index.js';
import type { Board } from '../src/widgets/linear-board/board.js';
import linearBoard from '../src/widgets/linear-board/index.js';
import { widgetTypes } from '../src/widgets/registry.js';
import { defineWidget } from '../src/widgets/types.js';
import { memorySource, recordingAdapter } from './fixtures/widgets.js';

afterEach(() => cleanup());
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: `${id.toUpperCase()} service`,
  repo: `acme/${id}`,
  path: `/code/${id}`,
  tags: [],
  defaultBranch: 'main',
  workspace: 'default',
  ...extra,
});
const projects = [project('api'), project('web'), project('worker', { agent: 'codex' })];
const story: Story = {
  source: 'linear',
  identifier: 'ENG-123',
  title: 'Fix login redirect',
  url: 'https://linear.app/acme/issue/eng-123',
};

/** The dialog on its own, with what it answered. */
function dialog(kind: 'confirm' | 'pick') {
  const answers: unknown[] = [];
  const request: DialogRequest =
    kind === 'confirm'
      ? {
          kind,
          proposal: {
            story,
            project: projects[0]!,
            branch: 'eng-123-fix',
            agent: 'claude',
            reason: 'ENG team',
          },
          projects,
          agentFor: (p) => p.agent ?? 'claude',
          resolve: (d: Decision | undefined) => answers.push(d),
        }
      : { kind, why: 'Pick the project', projects, resolve: (p) => answers.push(p) };
  const ui = render(
    <ThemeProvider name="default" theme={builtinThemes.get('default')!} monochrome>
      <StartWorkDialog request={request} width={80} />
    </ThemeProvider>,
  );
  const keys = async (...pressed: string[]) => {
    for (const key of pressed) {
      ui.stdin.write(key);
      await tick(15);
    }
  };
  return { ui, answers, keys };
}

const ENTER = '\r';
const ESC = '\u001B';
const BACKSPACE = '\u007F';
const DOWN = '\u001B[B';

describe('the confirm dialog', () => {
  test('shows the story, project, path, branch, agent and reason; Enter accepts', async () => {
    const d = dialog('confirm');
    await tick();
    const frame = d.ui.lastFrame() ?? '';
    for (const part of [
      'Start work on ENG-123',
      'Fix login redirect',
      'api (/code/api)',
      'eng-123-fix',
      'claude',
      'ENG team',
    ]) {
      expect(frame).toContain(part);
    }
    await d.keys(ENTER);
    expect(d.answers).toEqual([{ project: projects[0], branch: 'eng-123-fix' }]);
  });

  test('Esc cancels', async () => {
    const d = dialog('confirm');
    await tick();
    await d.keys(ESC);
    expect(d.answers).toEqual([undefined]);
  });

  test('p picks another project: its agent shows, and the branch stays', async () => {
    const d = dialog('confirm');
    await tick();
    await d.keys('p', 'w', 'o', 'r', 'k');
    expect(d.ui.lastFrame()).toContain('› worker');
    await d.keys(ENTER);
    expect(d.ui.lastFrame()).toContain('worker (/code/worker)');
    expect(d.ui.lastFrame()).toContain('codex');
    await d.keys(ENTER);
    expect(d.answers).toEqual([{ project: projects[2], branch: 'eng-123-fix' }]);
  });

  test('b edits the branch; Esc while editing keeps the old one', async () => {
    const d = dialog('confirm');
    await tick();
    await d.keys('b', BACKSPACE, BACKSPACE, BACKSPACE, 'l', 'o', 'g', 'i', 'n', ENTER);
    expect(d.ui.lastFrame()).toContain('eng-123-login');
    await d.keys('b', 'x', ESC);
    // An Esc right before another key reads as Alt+that key.
    await tick(100);
    await d.keys(ENTER);
    expect(d.answers).toEqual([{ project: projects[0], branch: 'eng-123-login' }]);
  });
});

describe('the project picker', () => {
  test('shows why; typing filters; arrows move; Enter picks', async () => {
    const d = dialog('pick');
    await tick();
    expect(d.ui.lastFrame()).toContain('Pick the project');
    await d.keys('w');
    // web and worker match; web first (it starts with w and is shorter).
    await d.keys(DOWN, ENTER);
    expect(d.answers).toEqual([projects[2]]);
  });

  test('Esc cancels', async () => {
    const d = dialog('pick');
    await tick();
    await d.keys(ESC);
    expect(d.answers).toEqual([undefined]);
  });

  test('the filter matches letters in order, in the id or the name, prefix first', () => {
    expect(filterProjects(projects, 'wk').map((p) => p.id)).toEqual(['worker']);
    // w…r is in the name "web service" too.
    expect(filterProjects(projects, 'wr').map((p) => p.id)).toEqual(['worker', 'web']);
    expect(filterProjects(projects, 'serv').map((p) => p.id)).toEqual(['api', 'web', 'worker']);
    expect(filterProjects(projects, 'a').map((p) => p.id)).toEqual(['api']);
    expect(filterProjects(projects, '').length).toBe(3);
  });
});

const board = JSON.parse(
  readFileSync(
    new URL('../src/widgets/linear-board/fixtures/default.json', import.meta.url),
    'utf8',
  ),
).data as Board;
const prData = JSON.parse(
  readFileSync(new URL('../src/widgets/github-prs/fixtures/default.json', import.meta.url), 'utf8'),
).data as PrData;

/** dash with one widget showing `data`, a fake terminal and fake git and picker. */
function dash(
  type: 'linear-board' | 'github-prs',
  options: { tabs?: string[]; config?: string } = {},
) {
  const def =
    type === 'linear-board'
      ? defineWidget({ ...linearBoard, data: () => ({ load: () => Promise.resolve(board) }) })
      : defineWidget({ ...githubPrs, data: () => ({ load: () => Promise.resolve(prData) }) });
  const types = [...widgetTypes.filter((w) => w.type !== type), def];
  const { adapter, calls } = recordingAdapter({
    tabs: (options.tabs ?? []).map((name) => ({
      ref: { kind: 'tab' as const, adapter: 'rex' as const, id: name },
      name,
      group: 'main',
      active: false,
      panes: [],
    })),
  });
  const ran: string[][] = [];
  const run: Runner = (argv) => {
    ran.push([...argv]);
    if (argv[0] !== 'git') return Promise.resolve('{"project":"web","reason":"frontend work"}');
    return Promise.resolve(argv[3] === 'branch' ? 'main\n' : '');
  };
  const yaml = `${options.config ?? ''}
grid: { columns: 1, rows: 1 }
widgets:
  - id: w
    type: ${type}
    position: { col: 0, row: 0 }
`;
  const ui = render(
    <App
      version="0.1.0"
      source={memorySource(yaml, types).source}
      widgetTypes={types}
      monochrome
      terminal={() => adapter}
      env={{ LINEAR_API_KEY: 'x', GITHUB_TOKEN: 'x' }}
      projects={staticProjectsStore(projects)}
      run={run}
    />,
  );
  return { ui, calls, ran };
}

describe('s on a widget', () => {
  test('a Linear card: the dialog, then Enter opens a tab named after it running claude', async () => {
    const { ui, calls, ran } = dash('linear-board');
    await tick(150);
    expect(ui.lastFrame()).toContain('s start work');
    ui.stdin.write('s');
    await tick(150);
    const frame = ui.lastFrame() ?? '';
    expect(frame).toContain('Start work on ENG-123');
    expect(frame).toContain('web (/code/web)');
    // Linear's suggested branch, not one the AI made up.
    expect(frame).toContain('me/eng-123-fix-login-redirect');
    expect(frame).toContain('frontend work');
    // The dialog has the keys: j does not move the board.
    ui.stdin.write('j');
    ui.stdin.write('\r');
    await tick(150);
    const open = calls.find((c) => c.op === 'openTab')?.args[0] as {
      name: string;
      cwd: string;
      argv: string[];
    };
    expect(open).toMatchObject({ name: 'ENG-123', cwd: '/code/web' });
    expect(open.argv[0]).toBe('claude');
    expect(open.argv[1]).toContain('Work on ENG-123: Fix login redirect after SSO');
    expect(ran.some((argv) => argv.includes('switch'))).toBe(true);
    expect(ui.lastFrame()).toContain(
      'ENG-123: claude is working in web on me/eng-123-fix-login-redirect',
    );
  });

  test('the dialog covers the board: nothing behind it shows through, even at its edges', async () => {
    const { ui } = dash('linear-board');
    await tick(150);
    ui.stdin.write('s');
    await tick(150);
    const frame = ui.lastFrame() ?? '';
    // Right after the dialog's left border comes its own blank, not the board's text.
    expect(frame).toMatch(/│ Start work on ENG-123/);
    expect(frame).toMatch(/│ Fix login redirect after SSO/);
    expect(frame).toMatch(/│ Project {2}web/);
  });

  test('Esc in the dialog: nothing happens, and the keys go back to the board', async () => {
    const { ui, calls, ran } = dash('linear-board');
    await tick(150);
    ui.stdin.write('s');
    await tick(150);
    ui.stdin.write('\u001B');
    await tick(100);
    expect(ui.lastFrame()).not.toContain('Start work on');
    expect(ui.lastFrame()).toContain('ENG-123: cancelled');
    expect(calls.some((c) => c.op === 'openTab')).toBe(false);
    expect(ran.some((argv) => argv[0] === 'git')).toBe(false);
  });

  test('its tab is open already: shown, with no dialog', async () => {
    const { ui, calls, ran } = dash('linear-board', { tabs: ['ENG-123'] });
    await tick(150);
    ui.stdin.write('s');
    await tick(150);
    expect(calls.map((c) => c.op)).toContain('focus');
    expect(ran).toEqual([]);
    expect(ui.lastFrame()).toContain('ENG-123: showed its open tab');
  });

  test('a PR in a project’s repo: no AI, its head branch, and the PR’s name for the tab', async () => {
    const { ui, calls, ran } = dash('github-prs', { config: 'startWork: { confirm: false }' });
    await tick(150);
    expect(ui.lastFrame()).toContain('s start work');
    ui.stdin.write('s');
    await tick(200);
    const first = prData.prs[0]!;
    const open = calls.find((c) => c.op === 'openTab')?.args[0] as { name: string };
    expect(open?.name).toBe(`${first.repo}#${first.number}`);
    expect(ran.every((argv) => argv[0] === 'git')).toBe(true);
    expect(ran.some((argv) => argv.includes(first.branch))).toBe(true);
  });
});
