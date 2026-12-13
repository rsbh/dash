import { Text, render, useApp, useInput } from 'ink';
import { useEffect, useState } from 'react';
import { UsageError } from './errors.js';

type ConfirmPromptProps = { question: string; onAnswer: (yes: boolean) => void };

/** `question [y/N]`: y answers yes; n, Enter or Esc answer no. */
export function ConfirmPrompt({ question, onAnswer }: ConfirmPromptProps) {
  const { exit } = useApp();
  const [answer, setAnswer] = useState<boolean | undefined>();

  useInput((input, key) => {
    if (answer !== undefined) return;
    const lower = input.toLowerCase();
    let yes: boolean | undefined;
    if (lower === 'y') yes = true;
    else if (lower === 'n' || key.return || key.escape) yes = false;
    if (yes === undefined) return;
    setAnswer(yes);
    onAnswer(yes);
  });

  // Exit after the answer has been drawn, so it stays visible on the line.
  useEffect(() => {
    if (answer !== undefined) exit();
  }, [answer, exit]);

  return (
    <Text>
      {question} <Text dimColor>[y/N]</Text>
      {answer === undefined ? ' ' : answer ? ' yes' : ' no'}
    </Text>
  );
}

/** Shows the prompt on stderr, so stdout stays free for results. */
export function askInTerminal(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const instance = render(
      <ConfirmPrompt
        question={question}
        onAnswer={(yes) => {
          answered = true;
          resolve(yes);
        }}
      />,
      { stdout: process.stderr, exitOnCtrlC: true },
    );
    void instance.waitUntilExit().then(() => {
      if (!answered) resolve(false);
    });
  });
}

/**
 * Asks before doing something. `--yes` skips the question. The prompt needs a
 * terminal on stdin (to answer) and on stderr (to show the question; Ink only
 * writes the final frame to a redirected stream). Without both, the command
 * fails with exit code 2 and asks for --yes.
 */
export async function confirm(
  question: string,
  options: {
    yes: boolean;
    stdinIsTTY: boolean;
    stderrIsTTY: boolean;
    ask?: (question: string) => Promise<boolean>;
  },
): Promise<boolean> {
  if (options.yes) return true;
  if (!options.stdinIsTTY || !options.stderrIsTTY) {
    throw new UsageError(
      `${question} needs confirmation, but there is no terminal to ask in. Pass --yes to confirm.`,
      undefined,
      'confirmation_required',
    );
  }
  return (options.ask ?? askInTerminal)(question);
}
