import { z } from 'zod';
import { defineCommand, type SharedOptions } from '../cli/command.js';
import { CliError, UsageError } from '../cli/errors.js';
import { loadDataFile } from '../config/load.js';
import { findConfig } from '../config/paths.js';
import type { Project } from '../projects/load.js';
import { askInTerminal } from '../start-work/ask-in-terminal.js';
import {
  agentsSchema,
  resolveStartWork,
  startWorkSchema,
  type StartWorkConfig,
} from '../start-work/config.js';
import type { DialogRequest } from '../start-work/dialog.js';
import { fetchStory } from '../start-work/fetch-story.js';
import { startWork, StartWorkError, type Decision, type Outcome } from '../start-work/flow.js';
import { parseRef, REF_FORMATS } from '../start-work/ref.js';
import { runProgram, type Runner } from '../start-work/run.js';
import { terminalAdapter } from '../terminal/index.js';
import type { TerminalAdapter } from '../terminal/types.js';
import { terminalSettings } from './open.js';
import { loadOrFail, projectsLocation } from './projects.js';

const startWorkOnly = z.object({
  agents: agentsSchema.optional(),
  startWork: startWorkSchema.optional(),
});

/**
 * The config's agents and startWork settings, as the dashboard uses them.
 * Only those sections are read, so a problem elsewhere does not stop dash start.
 */
export function startWorkSettings(
  shared: SharedOptions,
  env: Record<string, string | undefined>,
): StartWorkConfig {
  const location = findConfig({ explicit: shared.config, env });
  if (location.kind !== 'file') return resolveStartWork(undefined, undefined);
  const loaded = loadDataFile(location.path, startWorkOnly);
  if (!loaded.ok) {
    throw new CliError('bad_config', `${location.path}: ${loaded.issues[0]!.message}`);
  }
  const problems: string[] = [];
  const settings = resolveStartWork(loaded.data.agents, loaded.data.startWork, (path, message) =>
    problems.push(`${path.join('.')}: ${message}`),
  );
  if (problems.length > 0) throw new CliError('bad_config', `${location.path}: ${problems[0]}`);
  return settings;
}

export type StartDeps = {
  adapter: TerminalAdapter;
  projects: readonly Project[];
  settings: StartWorkConfig;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  run: Runner;
  env: Record<string, string | undefined>;
  /** Whether a dialog can be shown: a terminal on stdin and stderr. */
  interactive: boolean;
  ask: <T>(make: (resolve: (value: T) => void) => DialogRequest) => Promise<T>;
  log: (message: string) => void;
};

export type StartFlags = { project?: string; branch?: string; agent?: string; yes: boolean };

/** `dash start <ref>`: the start-work flow for one story, from the shell. */
export async function runStart(ref: string, flags: StartFlags, deps: StartDeps): Promise<Outcome> {
  const parsed = parseRef(ref);
  if (!parsed) throw new UsageError(`${ref} is not a story dash can start: use ${REF_FORMATS}`);
  const asks = deps.settings.confirm && !flags.yes;
  if (asks && !deps.interactive) {
    throw new UsageError(
      'dash start asks before it acts, but there is no terminal to ask in. Pass --yes to go ahead.',
      undefined,
      'confirmation_required',
    );
  }
  let story;
  try {
    story = await fetchStory(parsed, { fetch: deps.fetch, env: deps.env });
  } catch (error) {
    throw new CliError('not_found', (error as Error).message);
  }
  try {
    return await startWork(
      story,
      {
        adapter: deps.adapter,
        projects: () => deps.projects,
        config: deps.settings,
        run: deps.run,
        env: deps.env,
        report: deps.log,
        confirm: asks
          ? (proposal) =>
              deps.ask<Decision | undefined>((resolve) => ({
                kind: 'confirm',
                proposal,
                projects: deps.projects,
                agentFor: (p) => flags.agent ?? p.agent ?? deps.settings.defaultAgent,
                resolve,
              }))
          : undefined,
        choose: (why, list) => {
          if (!deps.interactive) {
            return Promise.reject(
              new StartWorkError(`${why}: there is no terminal to pick in, so pass --project <id>`),
            );
          }
          return deps.ask<Project | undefined>((resolve) => ({
            kind: 'pick',
            why,
            projects: list,
            resolve,
          }));
        },
      },
      { project: flags.project, branch: flags.branch, agent: flags.agent, yes: flags.yes },
    );
  } catch (error) {
    if (error instanceof StartWorkError) throw new CliError('start_failed', error.message);
    throw error;
  }
}

export default defineCommand({
  name: 'start',
  summary:
    'Start work on a story or PR: its branch, in its project, with a coding agent in a new tab',
  usage: 'dash start <ref> [--project <id>] [--branch <name>] [--agent <name>] [--yes]',
  examples: [
    'dash start ENG-123',
    'dash start acme/api#42 --yes',
    'dash start https://linear.app/acme/issue/ENG-123 --project api --json --yes',
  ],
  args: [{ name: 'ref', required: true, description: REF_FORMATS }],
  confirms: true,
  flags: {
    project: {
      type: 'string',
      valueName: '<id>',
      description: 'Work in this project; the AI does not pick',
    },
    branch: { type: 'string', valueName: '<name>', description: 'Use this branch' },
    agent: { type: 'string', valueName: '<name>', description: 'Run this agent from the config' },
  },
  run: async ({ args, flags, shared, env, stdinIsTTY, log }) => {
    const settings = startWorkSettings(shared, env);
    const outcome = await runStart(
      args[0]!,
      { project: flags.project, branch: flags.branch, agent: flags.agent, yes: shared.yes },
      {
        adapter: terminalAdapter(terminalSettings(shared, env), env),
        projects: loadOrFail(projectsLocation(shared, env)),
        settings,
        fetch: (url, init) => fetch(url, init),
        run: runProgram,
        env,
        interactive: stdinIsTTY && (process.stderr.isTTY ?? false),
        ask: (make) => askInTerminal(make, !shared.color),
        log,
      },
    );
    const { text, ...data } = outcome;
    return { text, data };
  },
});
