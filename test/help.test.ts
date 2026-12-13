import { describe, expect, test } from 'bun:test';
import { defineCommand } from '../src/cli/command.js';
import { runCli, type RouterIO } from '../src/cli/router.js';
import { suggest } from '../src/cli/suggest.js';
import help from '../src/commands/help.js';

const start = defineCommand({
  name: 'start',
  summary: 'Start work on a story',
  usage: 'dash start <ref> [--agent <name>]',
  examples: ['dash start ENG-123', 'dash start ENG-123 --agent codex --yes'],
  args: [{ name: 'ref', required: true, description: 'Story id, such as ENG-123' }],
  flags: { agent: { type: 'string', valueName: '<name>', description: 'Agent to launch' } },
  confirms: true,
  run: () => ({}),
});
const projects = defineCommand({
  name: 'projects',
  summary: 'List and manage projects',
  usage: 'dash projects',
  examples: ['dash projects'],
  run: () => ({}),
});
const commands = [start, projects, help];

async function run(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io: RouterIO = {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: {},
    version: '0.0.0',
    commands,
  };
  const outcome = await runCli(argv, io);
  return { code: outcome.kind === 'exit' ? outcome.code : undefined, stdout, stderr };
}

describe('help output', () => {
  test('dash --help lists every command with its summary', async () => {
    const r = await run(['--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatchSnapshot();
  });

  test('dash help is the same as dash --help', async () => {
    expect((await run(['help'])).stdout).toBe((await run(['--help'])).stdout);
  });

  test('dash help start shows usage, flags and examples', async () => {
    const r = await run(['help', 'start']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatchSnapshot();
  });

  test('dash start --help is the same as dash help start', async () => {
    expect((await run(['start', '--help'])).stdout).toBe((await run(['help', 'start'])).stdout);
  });

  test('dash help --json lists the commands', async () => {
    const r = await run(['help', '--json']);
    expect(JSON.parse(r.stdout).map((c: { name: string }) => c.name)).toEqual([
      'help',
      'projects',
      'start',
    ]);
  });

  test('dash help <unknown> exits 2 with suggestions', async () => {
    const r = await run(['help', 'strat']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Did you mean: start?');
  });
});

describe('suggest', () => {
  const names = [
    'projects',
    'themes',
    'widgets',
    'setup',
    'doctor',
    'init',
    'start',
    'open',
    'help',
  ];

  test('projcts suggests projects', () => {
    expect(suggest('projcts', names)).toEqual(['projects']);
  });

  test('swapped letters count as one edit', () => {
    expect(suggest('strat', names)).toEqual(['start']);
  });

  test('nothing within distance 2 gives no suggestions', () => {
    expect(suggest('zzzzzz', names)).toEqual([]);
  });

  test('at most three suggestions, closest first', () => {
    expect(suggest('a', ['ab', 'abc', 'b', 'c', 'd'])).toEqual(['ab', 'b', 'c']);
  });
});
