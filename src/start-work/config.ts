import { z } from 'zod';
import { placeholders } from '../actions/template.js';
import { splitWords } from '../actions/words.js';

/** What a prompt template may use. */
export const PROMPT_PLACEHOLDERS = [
  'identifier',
  'title',
  'description',
  'url',
  'branch',
  'project',
  'source',
] as const;

export const DEFAULT_PROMPT = `Work on {{identifier}}: {{title}}
{{url}}

You are in the {{project}} project, on branch {{branch}}.

{{description}}`;

/** The pickers dash knows for the agents it knows; another agent needs its own `pick`. */
export const BUILTIN_AGENTS: Readonly<Record<string, Agent>> = {
  claude: {
    command: ['claude'],
    pick: ['claude', '-p', '--output-format', 'json', '--model', 'haiku'],
    promptVia: 'argv',
  },
  codex: {
    command: ['codex'],
    pick: ['codex', 'exec', '--skip-git-repo-check', '-'],
    promptVia: 'argv',
  },
};

/** An argv: a list, or one string split into words as the shell would. */
const argv = z
  .union([z.string().trim().min(1), z.array(z.string().min(1)).min(1)], {
    error: 'give the program and its arguments, such as [claude] or "claude --model opus"',
  })
  .transform((value, ctx) => {
    if (Array.isArray(value)) return value;
    try {
      const words = splitWords(value);
      if (words.length > 0) return words;
      ctx.addIssue({ code: 'custom', message: 'give a program to run' });
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
    return z.NEVER;
  });

const agentSchema = z.strictObject({
  command: argv.describe('How to start the agent in a new tab, such as [claude]'),
  pick: argv
    .optional()
    .describe('A non-interactive run that answers with JSON, for picking the project'),
  promptVia: z
    .enum(['argv', 'send'], { error: 'use argv or send' })
    .default('argv')
    .describe('argv: the prompt is the last argument; send: dash types it after the start'),
});

export type Agent = {
  command: string[];
  pick?: string[];
  promptVia: 'argv' | 'send';
};

const AGENT_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

export const agentsSchema = z
  .object({ default: z.string().trim().min(1).optional() })
  .catchall(agentSchema)
  .superRefine((agents, ctx) => {
    for (const name of Object.keys(agents)) {
      if (name !== 'default' && !AGENT_NAME.test(name)) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'use letters, digits, - and _ for agent names',
        });
      }
    }
  });

export const startWorkSchema = z.strictObject({
  picker: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('The agent that picks the project, or none to always pick yourself'),
  confirm: z.boolean().default(true),
  branchMode: z.enum(['switch', 'worktree'], { error: 'use switch or worktree' }).default('switch'),
  worktreeDir: z.string().trim().min(1).optional(),
  prompt: z
    .string()
    .min(1)
    .default(DEFAULT_PROMPT)
    .superRefine((prompt, ctx) => {
      const unknown = placeholders(prompt).filter(
        (name) => !(PROMPT_PLACEHOLDERS as readonly string[]).includes(name),
      );
      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown placeholder ${unknown.map((n) => `{{${n}}}`).join(', ')}: use ${PROMPT_PLACEHOLDERS.join(', ')}`,
        });
      }
    }),
});

/** Agents and start-work settings with every default filled in. */
export type StartWorkConfig = {
  agents: Readonly<Record<string, Agent>>;
  defaultAgent: string;
  /** An agent name, or `none` for the manual picker. */
  picker: string;
  confirm: boolean;
  branchMode: 'switch' | 'worktree';
  worktreeDir?: string;
  prompt: string;
};

type AgentsInput = { default?: string } & { readonly [name: string]: Agent | string | undefined };
type StartWorkInput = z.infer<typeof startWorkSchema>;

/**
 * The built-in agents with the config's on top, the default agent and the
 * picker. A built-in agent redefined without `pick` keeps its built-in one.
 * Problems (a default or picker naming no agent) go to `issue`.
 */
export function resolveStartWork(
  agentsInput: AgentsInput | undefined,
  startWork: StartWorkInput | undefined,
  issue: (path: (string | number)[], message: string) => void = () => {},
): StartWorkConfig {
  const agents: Record<string, Agent> = { ...BUILTIN_AGENTS };
  const { default: chosen, ...configured } = agentsInput ?? {};
  for (const [name, agent] of Object.entries(configured)) {
    if (typeof agent !== 'object') continue;
    agents[name] = { ...agent, pick: agent.pick ?? BUILTIN_AGENTS[name]?.pick };
  }
  const names = Object.keys(agents).toSorted();
  let defaultAgent = chosen ?? 'claude';
  if (!agents[defaultAgent]) {
    issue(['agents', 'default'], `unknown agent ${defaultAgent}: use one of ${names.join(', ')}`);
    defaultAgent = 'claude';
  }
  let picker = startWork?.picker;
  if (picker === undefined) {
    // The default agent picks, when it can; otherwise you pick.
    picker = agents[defaultAgent]?.pick ? defaultAgent : 'none';
  } else if (picker !== 'none') {
    if (!agents[picker]) {
      issue(
        ['startWork', 'picker'],
        `unknown agent ${picker}: use none or one of ${names.join(', ')}`,
      );
      picker = 'none';
    } else if (!agents[picker]!.pick) {
      issue(
        ['startWork', 'picker'],
        `agent ${picker} has no pick command: add agents.${picker}.pick, or use none`,
      );
      picker = 'none';
    }
  }
  return {
    agents,
    defaultAgent,
    picker,
    confirm: startWork?.confirm ?? true,
    branchMode: startWork?.branchMode ?? 'switch',
    worktreeDir: startWork?.worktreeDir,
    prompt: startWork?.prompt ?? DEFAULT_PROMPT,
  };
}

/** The settings with nothing configured. */
export const defaultStartWork = (): StartWorkConfig => resolveStartWork(undefined, undefined);
