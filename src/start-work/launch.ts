import type { Agent } from './config.js';

/** The longest prompt passed as an argument; a longer one is typed in instead. */
export const ARGV_PROMPT_LIMIT = 32 * 1024;

export type Launch = {
  argv: string[];
  /** Typed into the agent once it starts, followed by Enter. */
  send?: string;
};

/**
 * How to start `agent` with `prompt` as its first message: as its last
 * argument, or typed in (`promptVia: send`, or a prompt too long for argv).
 * Typed text goes on one line: Enter would send it early.
 */
export function launchPlan(agent: Agent, prompt: string): Launch {
  const viaArgv = agent.promptVia === 'argv' && Buffer.byteLength(prompt) <= ARGV_PROMPT_LIMIT;
  if (viaArgv) return { argv: [...agent.command, prompt] };
  return {
    argv: [...agent.command],
    send: prompt
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join(' '),
  };
}
