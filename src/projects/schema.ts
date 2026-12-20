import { z } from 'zod';

/** `api`, `web-app`: what tabs and `dash open` use. */
export const PROJECT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** `owner/name` on GitHub. */
export const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;

const names = z.array(z.string().trim().min(1));

/** Where a project without `workspace` opens: the Herdr space or Rex session of this name. */
export const DEFAULT_WORKSPACE = 'default';

/** One project as written in the file. */
export const projectSchema = z.strictObject({
  id: z.string().regex(PROJECT_ID, 'use kebab-case, like api or web-app'),
  name: z.string().trim().min(1, 'give the project a name'),
  repo: z.string().regex(REPO, 'use owner/name, like acme/api'),
  path: z
    .string({
      error: (issue) =>
        issue.input === null
          ? "a bare ~ is empty in YAML: write '~' (in quotes) for your home folder"
          : undefined,
    })
    .min(1),
  tags: names.default([]),
  description: z.string().optional(),
  defaultBranch: z.string().trim().min(1).default('main'),
  linear: z.strictObject({ teams: names.default([]), labels: names.default([]) }).optional(),
  jira: z.strictObject({ projects: names.default([]) }).optional(),
  /** A coding agent from the main config's `agents`. */
  agent: z.string().trim().min(1).optional(),
  /** The Herdr space or Rex session its tabs open in; projects with the same one share it. */
  workspace: z
    .string()
    .trim()
    .min(1, 'name the space or session, or leave workspace out')
    .default(DEFAULT_WORKSPACE),
});

export type ProjectEntry = z.infer<typeof projectSchema>;

/**
 * The whole file. `agents` are the agent names the main config defines; until
 * it defines any, `agent` may be any name.
 */
export function projectsFileSchema(agents: readonly string[] = []) {
  return z
    .strictObject({ projects: z.array(projectSchema).default([]) })
    .superRefine((file, ctx) => {
      const first = new Map<string, number>();
      file.projects.forEach((project, index) => {
        const seen = first.get(project.id);
        if (seen === undefined) first.set(project.id, index);
        else {
          ctx.addIssue({
            code: 'custom',
            path: ['projects', index, 'id'],
            message: `duplicate id ${project.id}: projects[${seen}] has it too`,
          });
        }
        if (agents.length > 0 && project.agent && !agents.includes(project.agent)) {
          ctx.addIssue({
            code: 'custom',
            path: ['projects', index, 'agent'],
            message: `unknown agent ${project.agent}: use one of ${agents.join(', ')}`,
          });
        }
      });
    });
}
