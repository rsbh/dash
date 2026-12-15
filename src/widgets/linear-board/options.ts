import { z } from 'zod';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Option names that would hold the key itself: refused with where the key goes instead. */
const SECRET_KEY = /^(api[-_]?key|token|key|secret|password)$/i;

export const optionsSchema = z.strictObject(
  {
    columns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe(
        'Workflow states to show, in this order, matched by name ignoring case (such as [Todo, In Progress]). Default: every unstarted and started state.',
      ),
    cycle: z
      .enum(['current', 'any'], { error: 'use current or any' })
      .default('any')
      .describe("current: only issues in their team's active cycle (sprint). any: every cycle."),
    assignee: z
      .union([z.literal('me'), z.literal('any'), z.email({ error: 'use me, any or an email' })])
      .default('me')
      .describe('Whose issues: me (the API key’s user), any, or a user’s email'),
    teams: z
      .array(z.string().trim().min(1))
      .default([])
      .describe('Only these teams, by key (such as ENG). Empty: every team.'),
    project: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Only issues in the project with this name'),
    labels: z
      .array(z.string().trim().min(1))
      .default([])
      .describe('Only issues that have all of these labels'),
    limitPerColumn: z
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe('Cards per column at most; the rest show as +N more'),
    apiKeyEnv: z
      .string()
      .regex(ENV_NAME, 'use an environment variable name, such as LINEAR_API_KEY')
      .default('LINEAR_API_KEY')
      .describe('The environment variable holding your Linear personal API key'),
  },
  {
    error: (issue) =>
      issue.code === 'unrecognized_keys' && issue.keys.some((key) => SECRET_KEY.test(key))
        ? 'do not put the API key in the config: export it as LINEAR_API_KEY (or the variable apiKeyEnv names) instead'
        : undefined,
  },
);

export type LinearOptions = z.infer<typeof optionsSchema>;
