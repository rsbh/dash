import { tmpdir } from 'node:os';
import { z } from 'zod';
import type { Project } from '../projects/load.js';
import { ProgramError, type Runner } from './run.js';
import { clip, type Story } from './story.js';

/** What a pick decided: the project, the branch when the picker proposed one, and why. */
export type Pick = { project: Project; branch?: string; reason: string };

/** The picker gives up after this long, and you pick yourself. */
export const PICK_TIMEOUT_MS = 60_000;

/** The one project whose repo is the story's (a PR), or undefined. */
export function repoMatch(story: Story, projects: readonly Project[]): Pick | undefined {
  if (!story.repo) return undefined;
  const repo = story.repo.toLowerCase();
  const matches = projects.filter((p) => p.repo.toLowerCase() === repo);
  return matches.length === 1 ? { project: matches[0]!, reason: 'repo match' } : undefined;
}

/** What the picker is told: the story, the projects (only what helps), and the answer's shape. */
export function pickPrompt(story: Story, projects: readonly Project[]): string {
  const list = projects.map((p) => ({
    id: p.id,
    name: p.name,
    repo: p.repo,
    ...(p.description ? { description: p.description } : {}),
    ...(p.tags.length > 0 ? { tags: p.tags } : {}),
    ...(p.linear ? { linear: p.linear } : {}),
    ...(p.jira ? { jira: p.jira } : {}),
  }));
  const item = {
    source: story.source,
    identifier: story.identifier,
    title: story.title,
    ...(story.team ? { team: story.team } : {}),
    ...(story.labels?.length ? { labels: story.labels } : {}),
    ...(story.repo ? { repo: story.repo } : {}),
    description: clip(story.description),
  };
  return [
    'You pick which project a developer should work on a story in, and a git branch name for it.',
    'Answer with one JSON object and nothing else:',
    '{"project": "<id from the list>", "branch": "<git branch name>", "reason": "<at most 100 characters>"}',
    'The branch name is lowercase, starts with the identifier and has a few words from the title, such as eng-123-fix-login.',
    '',
    `Story: ${JSON.stringify(item)}`,
    '',
    `Projects: ${JSON.stringify(list)}`,
  ].join('\n');
}

const answerSchema = z.object({
  project: z.string().min(1),
  branch: z.string().trim().min(1).optional(),
  reason: z.string().optional(),
});

/** The first `{…}` in `text` that parses as JSON, or undefined. */
function firstObject(text: string): unknown {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (c === '\\') i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  return undefined;
}

/**
 * The picker's answer from its output: claude's JSON envelope (`result` holds
 * the answer), or the first JSON object in the text (codex, others).
 */
export function parsePickOutput(stdout: string): z.infer<typeof answerSchema> {
  let text = stdout;
  try {
    const envelope = JSON.parse(stdout) as unknown;
    if (envelope && typeof envelope === 'object' && 'result' in envelope) {
      const { result } = envelope as { result: unknown };
      if (typeof result === 'string') text = result;
    } else {
      const direct = answerSchema.safeParse(envelope);
      if (direct.success) return direct.data;
    }
  } catch {
    // Not one JSON document: look for the object in the text.
  }
  const parsed = answerSchema.safeParse(firstObject(text));
  if (!parsed.success) throw new PickError('the picker did not answer with a project as JSON');
  return parsed.data;
}

/** Why the picker's answer cannot be used; you pick yourself, with this shown. */
export class PickError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PickError';
  }
}

/** Whether git accepts `name` as a branch name. */
export async function validBranch(name: string, run: Runner): Promise<boolean> {
  try {
    await run(['git', 'check-ref-format', '--branch', name]);
    return true;
  } catch (error) {
    if (error instanceof ProgramError && error.code === 'missing') throw error;
    return false;
  }
}

/**
 * Asks the picker agent (`pickArgv`, prompt on stdin, from a folder with no
 * project in it) and checks its answer: a project from the list, a valid
 * branch. Throws PickError (or ProgramError) when it cannot be used.
 */
export async function aiPick(
  story: Story,
  projects: readonly Project[],
  pickArgv: readonly string[],
  run: Runner,
  timeoutMs = PICK_TIMEOUT_MS,
): Promise<Pick> {
  if (projects.length === 0) throw new PickError('there are no projects (see dash projects add)');
  const stdout = await run(pickArgv, {
    input: pickPrompt(story, projects),
    cwd: tmpdir(),
    timeoutMs,
  });
  const answer = parsePickOutput(stdout);
  const project = projects.find((p) => p.id === answer.project);
  if (!project) throw new PickError(`the picker chose ${answer.project}, which is not a project`);
  let branch = answer.branch;
  // The story's own branch wins anyway; a bad proposal only matters without one.
  if (branch !== undefined && !story.branchName && !(await validBranch(branch, run))) {
    throw new PickError(`the picker proposed ${branch}, which is not a valid branch name`);
  }
  if (story.branchName) branch = undefined;
  const reason = (answer.reason ?? '').trim().slice(0, 100) || 'picked by the agent';
  return { project, ...(branch ? { branch } : {}), reason };
}

/** A branch name from the story: `eng-123-fix-login-redirect`. */
export function branchFromStory(story: Story): string {
  const slug = `${story.identifier} ${story.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug || 'work';
}

/**
 * The branch to use: the story's own (Linear's suggestion, a PR's head) wins;
 * else the picker's proposal; else one made from the story.
 */
export function chooseBranch(story: Story, proposed: string | undefined): string {
  return story.branchName ?? proposed ?? branchFromStory(story);
}
