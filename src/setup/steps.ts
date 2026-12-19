import { BINARIES, type BinaryKey, type Exec } from '../terminal/exec.js';

/** One thing setup does: a command it runs, or a snippet for a file the user owns. */
export type Step =
  | {
      describe: string;
      /** The program and its arguments, as run. */
      command: string[];
      /** How the text output shows the command, when the full one is too long to read. */
      shown?: string;
    }
  | { describe: string; snippet: { file: string; text: string } }
  | { describe: string };

/** Quotes an argument for a POSIX shell when it needs it, so a printed command can be pasted. */
export function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
}

/**
 * Records every step and runs commands only when not printing. Reads (listing
 * terminals, the shown layout) go straight to `exec`: they change nothing and
 * the plan depends on them.
 */
export class StepRunner {
  readonly steps: Step[] = [];

  constructor(
    private readonly exec: Exec,
    readonly print: boolean,
  ) {}

  /** Runs a command that changes something; undefined when printing. */
  async run(
    describe: string,
    key: BinaryKey,
    args: readonly string[],
    shown?: string,
  ): Promise<string | undefined> {
    const command = [BINARIES[key].command, ...args];
    this.steps.push({ describe, command, ...(shown !== undefined ? { shown } : {}) });
    return this.print ? undefined : this.exec(key, args);
  }

  /** Something setup found or decided, with nothing to run. */
  note(describe: string) {
    this.steps.push({ describe });
  }

  /** A snippet for the user to add to a file of theirs; setup never writes it. */
  snippet(describe: string, file: string, text: string) {
    this.steps.push({ describe, snippet: { file, text } });
  }
}

/** The steps as text: what was done (or would be), each command, and the snippets. */
export function formatSteps(steps: readonly Step[], print: boolean): string {
  const lines: string[] = [print ? 'Would do (nothing was changed):' : 'Done:'];
  for (const step of steps) {
    lines.push(`- ${step.describe}`);
    if ('command' in step)
      lines.push(`    ${step.shown ?? step.command.map(shellQuote).join(' ')}`);
    if ('snippet' in step) {
      lines.push('', `  Add to ${step.snippet.file}:`, '');
      lines.push(...step.snippet.text.split('\n').map((l) => `    ${l}`), '');
    }
  }
  return lines.join('\n').trimEnd();
}
