import { tabsUnavailable } from '../actions/run.js';
import { findProject, type Project } from '../projects/load.js';
import { TerminalError, type TerminalAdapter } from '../terminal/types.js';
import type { StartWorkConfig } from './config.js';
import { GitPrepError, prepareBranch } from './git.js';
import { launchPlan } from './launch.js';
import { aiPick, chooseBranch, PickError, repoMatch, type Pick } from './pick.js';
import { renderPrompt } from './prompt.js';
import { ProgramError, type Runner } from './run.js';
import type { Story } from './story.js';

/** What dash is about to do, for the confirm dialog. */
export type Proposal = {
  story: Story;
  project: Project;
  branch: string;
  agent: string;
  reason: string;
};

/** What the person changed in the dialog: the project and the branch. */
export type Decision = { project: Project; branch: string };

export type FlowDeps = {
  adapter: TerminalAdapter;
  projects: () => readonly Project[];
  config: StartWorkConfig;
  run: Runner;
  env?: Readonly<Record<string, string | undefined>>;
  /** Each step, as it starts: for the status line. */
  report?: (text: string) => void;
  /** Asks before acting; undefined cancels. Leave out to act without asking. */
  confirm?: (proposal: Proposal) => Promise<Decision | undefined>;
  /** Lets the person pick the project (why: the reason they have to). Undefined cancels. */
  choose: (why: string, projects: readonly Project[]) => Promise<Project | undefined>;
};

/** Choices made up front (dash start's flags), which skip the picker or the dialog. */
export type Overrides = { project?: string; branch?: string; agent?: string; yes?: boolean };

export type Outcome = {
  outcome: 'reused' | 'opened' | 'cancelled';
  tab: string;
  project?: string;
  path?: string;
  branch?: string;
  agent?: string;
  /** For the status line. */
  text: string;
};

/** Start work stopped; `message` says why, for the status line. Earlier steps stand. */
export class StartWorkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartWorkError';
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The agent a project uses: the flag, else the project's own, else the default. */
function agentFor(project: Project, deps: FlowDeps, override?: string): string {
  const name = override ?? project.agent ?? deps.config.defaultAgent;
  if (!deps.config.agents[name]) {
    const names = Object.keys(deps.config.agents).toSorted().join(', ');
    throw new StartWorkError(
      override
        ? `unknown agent ${name}: use one of ${names}`
        : `project ${project.id} uses agent ${name}, which the config does not define (agents: ${names})`,
    );
  }
  return name;
}

/** The project and the reason: the flag, a repo match, the picker agent, or you. */
async function pickProject(
  story: Story,
  deps: FlowDeps,
  override: string | undefined,
): Promise<Pick | undefined> {
  const projects = deps.projects();
  if (override !== undefined) {
    const project = findProject(projects, override);
    if (!project) throw new StartWorkError(`no project ${override}`);
    return { project, reason: 'chosen' };
  }
  if (projects.length === 0) {
    throw new StartWorkError('there are no projects to start work in: see dash projects add');
  }
  const matched = repoMatch(story, projects);
  if (matched) return matched;
  const manual = async (why: string) => {
    const project = await deps.choose(why, projects);
    return project ? { project, reason: 'picked by you' } : undefined;
  };
  const picker = deps.config.picker;
  if (picker === 'none') return manual('Pick the project');
  const pickArgv = deps.config.agents[picker]?.pick;
  if (!pickArgv) return manual('Pick the project');
  deps.report?.(`${story.identifier}: asking ${picker} which project…`);
  try {
    return await aiPick(story, projects, pickArgv, deps.run);
  } catch (error) {
    if (error instanceof PickError || error instanceof ProgramError) {
      return manual(`${picker} could not pick (${messageOf(error)}): pick the project`);
    }
    throw error;
  }
}

/**
 * Starts work on a story: shows its tab if it is open; otherwise picks the
 * project and branch, asks, prepares the branch with git and opens a tab
 * named after the story, running the coding agent with the story as its
 * first message. Each step reports; a failing one stops the flow.
 */
export async function startWork(
  story: Story,
  deps: FlowDeps,
  overrides: Overrides = {},
): Promise<Outcome> {
  const { adapter } = deps;
  const tab = story.identifier;
  const unavailable = tabsUnavailable(adapter);
  if (unavailable) throw new StartWorkError(`Can't start work on ${tab}: ${unavailable}`);

  if (adapter.supports.list) {
    const existing = await adapter.findTab(tab).catch(() => undefined);
    if (existing) {
      const shown = adapter.supports.focus ? await adapter.focus(existing.ref) : false;
      return {
        outcome: 'reused',
        tab,
        text: shown ? `${tab}: showed its open tab` : `${tab}: its tab is already open`,
      };
    }
  }

  const cancelled = (): Outcome => ({ outcome: 'cancelled', tab, text: `${tab}: cancelled` });
  const pick = await pickProject(story, deps, overrides.project);
  if (!pick) return cancelled();
  let project = pick.project;
  let branch = overrides.branch ?? chooseBranch(story, pick.branch);
  let agent = agentFor(project, deps, overrides.agent);

  if (deps.confirm && deps.config.confirm && !overrides.yes) {
    const decision = await deps.confirm({ story, project, branch, agent, reason: pick.reason });
    if (!decision) return cancelled();
    ({ project, branch } = decision);
    agent = agentFor(project, deps, overrides.agent);
  }

  deps.report?.(`${tab}: preparing ${branch} in ${project.id}…`);
  let cwd: string;
  try {
    const prepared = await prepareBranch(
      {
        path: project.path,
        projectId: project.id,
        branch,
        defaultBranch: project.defaultBranch,
        remoteRef: story.branchName === branch ? story.remoteRef : undefined,
        // A PR's branch is on GitHub: not fetching it must not start a new one.
        requireRemote: story.source === 'github' && story.branchName === branch,
        mode: deps.config.branchMode,
        worktreeDir: deps.config.worktreeDir,
      },
      deps.run,
      deps.env,
    );
    cwd = prepared.cwd;
    deps.report?.(`${tab}: ${prepared.done}; opening ${agent}…`);
  } catch (error) {
    if (error instanceof GitPrepError || error instanceof ProgramError) {
      throw new StartWorkError(`${tab}: ${messageOf(error)}`);
    }
    throw error;
  }

  const prompt = renderPrompt(deps.config.prompt, story, { branch, project: project.id });
  const launch = launchPlan(deps.config.agents[agent]!, prompt);
  try {
    const pane = await adapter.openTab({
      name: tab,
      cwd,
      argv: launch.argv,
      focus: true,
      group: project.workspace,
    });
    if (launch.send !== undefined) await adapter.send(pane, launch.send);
  } catch (error) {
    if (error instanceof TerminalError) {
      throw new StartWorkError(`${tab}: could not open the tab: ${error.message}`);
    }
    throw error;
  }
  return {
    outcome: 'opened',
    tab,
    project: project.id,
    path: cwd,
    branch,
    agent,
    text: `${tab}: ${agent} is working in ${project.id} on ${branch}`,
  };
}
