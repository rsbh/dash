import { describe, expect, test } from 'bun:test';
import { defineCommand, type AnyCommand } from '../src/cli/command.js';
import { CliError } from '../src/cli/errors.js';
import { runCli, type RouterIO } from '../src/cli/router.js';
import help from '../src/commands/help.js';

const seen: { args?: string[]; flags?: unknown; shared?: unknown } = {};

const projects = defineCommand({
  name: 'projects',
  summary: 'List projects',
  usage: 'dash projects [--tag <tag>]',
  examples: ['dash projects --json'],
  flags: { tag: { type: 'string', valueName: '<tag>', description: 'Only this tag' } },
  run: (ctx) => {
    Object.assign(seen, { args: ctx.args, flags: ctx.flags, shared: ctx.shared });
    if (ctx.flags.tag === 'broken')
      throw new CliError('invalid_projects', 'projects.yaml is invalid');
    if (ctx.flags.tag === 'crash') throw new Error('boom');
    ctx.log('loaded 2 projects');
    return { data: [{ name: 'api' }, { name: 'web' }], text: 'api\nweb' };
  },
});

const open = defineCommand({
  name: 'open',
  summary: 'Open a project',
  usage: 'dash open <project>',
  examples: ['dash open api'],
  args: [{ name: 'project', required: true, description: 'Project name' }],
  confirms: true,
  run: async (ctx) => {
    const ok = await ctx.confirm(`Open ${ctx.args[0]}?`);
    return { data: { opened: ok }, text: ok ? 'opened' : 'cancelled' };
  },
});

const commands: AnyCommand[] = [projects, open, help];

function io(overrides: Partial<RouterIO> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const value: RouterIO = {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: {},
    version: '1.2.3',
    commands,
    ...overrides,
  };
  return { io: value, stdout: () => out.join(''), stderr: () => err.join('') };
}

async function run(argv: string[], overrides: Partial<RouterIO> = {}) {
  const t = io(overrides);
  const outcome = await runCli(argv, t.io);
  return {
    outcome,
    code: outcome.kind === 'exit' ? outcome.code : undefined,
    stdout: t.stdout(),
    stderr: t.stderr(),
  };
}

describe('router: top level', () => {
  test('no arguments opens the dashboard', async () => {
    expect((await run([])).outcome.kind).toBe('tui');
  });

  test('shared flags without a command still open the dashboard', async () => {
    const { outcome } = await run(['--config', './c.yaml', '--no-color']);
    expect(outcome).toEqual({
      kind: 'tui',
      shared: {
        config: './c.yaml',
        projects: undefined,
        json: false,
        verbose: false,
        color: false,
        yes: false,
      },
      mouse: true,
    });
  });

  test('--no-mouse opens the dashboard with the mouse left to the terminal', async () => {
    expect((await run(['--no-mouse'])).outcome).toMatchObject({ kind: 'tui', mouse: false });
  });

  test('--no-mouse is only for the dashboard', async () => {
    expect((await run(['widgets', '--no-mouse'])).code).toBe(2);
  });

  test('--version prints the version', async () => {
    const r = await run(['--version']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('1.2.3\n');
  });

  test('--help wins over --version', async () => {
    const r = await run(['--version', '--help']);
    expect(r.stdout).toContain('Commands');
  });

  test('unknown option exits 2 and names it', async () => {
    const r = await run(['--nope']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Unknown option: --nope');
    expect(r.stdout).toBe('');
  });

  test('a command after a flag explains to put the command first', async () => {
    const r = await run(['--verbose', 'projects']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Put the command first: dash projects --verbose');
  });
});

describe('router: --terminal', () => {
  test('a known terminal reaches the dashboard', async () => {
    const { outcome } = await run(['--terminal', 'herdr']);
    expect(outcome).toMatchObject({ kind: 'tui', shared: { terminal: 'herdr' } });
    expect(await run([])).toMatchObject({ outcome: { shared: { terminal: undefined } } });
  });

  test('commands get it too', async () => {
    await run(['projects', '--terminal=none']);
    expect(seen.shared).toMatchObject({ terminal: 'none' });
  });

  test('an unknown terminal lists the valid ones and suggests the closest', async () => {
    const { code, stderr } = await run(['--terminal', 'herd']);
    expect(code).toBe(2);
    expect(stderr).toContain('Unknown terminal: herd. Use one of: auto, rex, herdr, none');
    expect(stderr).toContain('Did you mean --terminal herdr?');
  });

  test('--json reports it as a usage error', async () => {
    const { code, stderr } = await run(['projects', '--terminal', 'tmux', '--json']);
    expect(code).toBe(2);
    expect(JSON.parse(stderr)).toMatchObject({
      error: { code: 'usage', message: expect.stringContaining('Unknown terminal: tmux') },
    });
  });
});

describe('router: commands', () => {
  test('runs the command and prints text to stdout, messages to stderr', async () => {
    const r = await run(['projects']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('api\nweb\n');
    expect(r.stderr).toBe('loaded 2 projects\n');
  });

  test('passes shared and command flags to the handler', async () => {
    await run(['projects', '--config', './c.yaml', '--projects', './p.yaml', '--tag', 'go']);
    expect(seen.flags).toEqual({ tag: 'go' });
    expect(seen.shared).toMatchObject({ config: './c.yaml', projects: './p.yaml' });
  });

  test('--json prints exactly one JSON document to stdout', async () => {
    const r = await run(['projects', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([{ name: 'api' }, { name: 'web' }]);
    expect(r.stderr).toBe('loaded 2 projects\n');
  });

  test('color only when stdout is a TTY and neither --no-color nor NO_COLOR is set', async () => {
    await run(['projects'], { stdoutIsTTY: true });
    expect(seen.shared).toMatchObject({ color: true });
    await run(['projects', '--no-color'], { stdoutIsTTY: true });
    expect(seen.shared).toMatchObject({ color: false });
    await run(['projects'], { stdoutIsTTY: true, env: { NO_COLOR: '1' } });
    expect(seen.shared).toMatchObject({ color: false });
  });

  test('a runtime error exits 1 with the message on stderr', async () => {
    const r = await run(['projects', '--tag', 'broken']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('dash: projects.yaml is invalid\n');
  });

  test('a runtime error in JSON mode is a JSON object on stderr', async () => {
    const r = await run(['projects', '--json', '--tag', 'broken']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr)).toEqual({
      error: { code: 'invalid_projects', message: 'projects.yaml is invalid' },
    });
  });

  test('an unexpected exception exits 1 with code internal', async () => {
    const r = await run(['projects', '--json', '--tag', 'crash']);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error).toEqual({ code: 'internal', message: 'boom' });
  });

  test('unknown option for a command exits 2 with its usage', async () => {
    const r = await run(['projects', '--nope']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Unknown option: --nope');
    expect(r.stderr).toContain('Usage: dash projects [--tag <tag>]');
  });

  test('a missing argument exits 2 and prints usage to stderr', async () => {
    const r = await run(['open']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Missing argument: <project>');
    expect(r.stderr).toContain('Usage: dash open <project>');
  });

  test('an extra argument exits 2', async () => {
    const r = await run(['projects', 'extra']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Unexpected argument: extra');
  });

  test('a usage error in JSON mode is JSON on stderr', async () => {
    const r = await run(['open', '--json']);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe('usage');
  });

  test('<command> --help prints that command help and exits 0', async () => {
    const r = await run(['projects', '--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Usage\n  $ dash projects [--tag <tag>]');
  });

  test('--yes is accepted only by commands that confirm', async () => {
    expect((await run(['open', 'api', '--yes'])).stdout).toBe('opened\n');
    expect((await run(['projects', '--yes'])).code).toBe(2);
  });
});

describe('router: output mode', () => {
  test('<command> --help --json prints the help as JSON', async () => {
    const r = await run(['projects', '--help', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      name: 'projects',
      usage: 'dash projects [--tag <tag>]',
    });
  });

  test('help --help --json prints the help command as JSON', async () => {
    const r = await run(['help', '--help', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ name: 'help' });
  });

  test('top-level --help --json and --version --json print JSON', async () => {
    const topHelp = await run(['--help', '--json']);
    expect(JSON.parse(topHelp.stdout).map((c: { name: string }) => c.name)).toContain('projects');
    expect(JSON.parse((await run(['--version', '--json'])).stdout)).toEqual({ version: '1.2.3' });
  });

  test('--json after -- is an argument, not the output mode', async () => {
    const r = await run(['help', '--', '--json']);
    expect(r.code).toBe(2);
    expect(r.stderr).toStartWith('dash: --json is not a dash command.');
  });

  test('a parse error after -- --json is still reported as text', async () => {
    const r = await run(['projects', '--nope', '--', '--json']);
    expect(r.code).toBe(2);
    expect(r.stderr).toStartWith('dash: Unknown option: --nope');
  });
});

describe('router: unknown commands', () => {
  test('a typo suggests the closest command', async () => {
    const r = await run(['projcts']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('projcts is not a dash command.');
    expect(r.stderr).toContain('Did you mean: projects?');
  });

  test('no suggestion when nothing is close', async () => {
    const r = await run(['zzzzzz']);
    expect(r.code).toBe(2);
    expect(r.stderr).not.toContain('Did you mean');
  });

  test('JSON mode reports unknown_command', async () => {
    const r = await run(['projcts', '--json']);
    expect(JSON.parse(r.stderr).error).toMatchObject({
      code: 'unknown_command',
      hint: 'Did you mean: projects?',
    });
  });
});

describe('router: confirmation', () => {
  test('without a terminal and without --yes it exits 2 and asks for --yes', async () => {
    const r = await run(['open', 'api']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Pass --yes');
  });

  test('in a terminal it asks and uses the answer', async () => {
    const questions: string[] = [];
    const ask = async (q: string) => {
      questions.push(q);
      return false;
    };
    const r = await run(['open', 'api'], { stdinIsTTY: true, stderrIsTTY: true, ask });
    expect(questions).toEqual(['Open api?']);
    expect(r.stdout).toBe('cancelled\n');
  });
});
