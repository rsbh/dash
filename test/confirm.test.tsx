import { describe, expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { ConfirmPrompt, confirm } from '../src/cli/confirm.js';
import { UsageError } from '../src/cli/errors.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 50));

const neverAsk = () => Promise.reject(new Error('should not ask'));

describe('confirm', () => {
  test('--yes confirms without asking', async () => {
    expect(
      await confirm('Delete?', { yes: true, stdinIsTTY: false, stderrIsTTY: false, ask: neverAsk }),
    ).toBe(true);
  });

  test('without a terminal it fails with exit code 2 and mentions --yes', async () => {
    const error = await confirm('Delete?', {
      yes: false,
      stdinIsTTY: false,
      stderrIsTTY: true,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.code).toBe('confirmation_required');
    expect(error.message).toContain('--yes');
  });

  test('with stderr redirected it cannot show the question, so it asks for --yes', async () => {
    const error = await confirm('Delete?', {
      yes: false,
      stdinIsTTY: true,
      stderrIsTTY: false,
      ask: neverAsk,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain('--yes');
  });

  test('in a terminal it asks', async () => {
    expect(
      await confirm('Delete?', {
        yes: false,
        stdinIsTTY: true,
        stderrIsTTY: true,
        ask: async () => true,
      }),
    ).toBe(true);
  });
});

async function answer(keys: string) {
  const answers: boolean[] = [];
  const ui = render(<ConfirmPrompt question="Delete?" onAnswer={(yes) => answers.push(yes)} />);
  await tick();
  expect(ui.lastFrame()).toContain('Delete? [y/N]');
  ui.stdin.write(keys);
  await tick();
  return { answers, frame: ui.frames.join('\n') };
}

describe('ConfirmPrompt', () => {
  test('y answers yes', async () => {
    const { answers, frame } = await answer('y');
    expect(answers).toEqual([true]);
    expect(frame).toContain('yes');
  });

  test('n answers no', async () => {
    expect((await answer('n')).answers).toEqual([false]);
  });

  test('Enter defaults to no', async () => {
    expect((await answer('\r')).answers).toEqual([false]);
  });

  test('other keys are ignored', async () => {
    expect((await answer('x')).answers).toEqual([]);
  });
});
