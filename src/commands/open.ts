import { defineCommand } from '../cli/command.js';
import { CliError } from '../cli/errors.js';
import { suggest } from '../cli/suggest.js';
import { displayPath } from '../config/paths.js';
import { ActionError, openTab } from '../actions/run.js';
import { findProject, type Project } from '../projects/load.js';
import { terminalAdapter } from '../terminal/index.js';
import type { TerminalAdapter } from '../terminal/types.js';
import { loadOrFail, projectsLocation } from './projects.js';

/** Shows or opens the tab of the project `query` names (id or name, ignoring case). */
export async function openProject(
  projects: readonly Project[],
  query: string,
  adapter: TerminalAdapter,
): Promise<{ project: Project; text: string }> {
  const project = findProject(projects, query);
  if (!project) {
    const close = suggest(
      query.toLowerCase(),
      projects.map((p) => p.id),
    );
    throw new CliError(
      'unknown_project',
      `No project ${query}${close.length > 0 ? `. Did you mean: ${close.join(', ')}?` : ''}` +
        (projects.length === 0 ? ' (there are no projects yet: see dash projects add)' : ''),
    );
  }
  try {
    return { project, text: await openTab(adapter, { name: project.id, cwd: project.path }) };
  } catch (error) {
    if (error instanceof ActionError) {
      throw new CliError('cannot_open', `${error.message} (${displayPath(project.path)})`);
    }
    throw error;
  }
}

export default defineCommand({
  name: 'open',
  summary: "Show a project's tab, or open one in its folder (in Rex or Herdr)",
  usage: 'dash open <project>',
  examples: ['dash open api', 'dash open "Acme API"'],
  args: [{ name: 'project', required: true, description: 'The project id or name' }],
  run: async ({ args, shared, env }) => {
    const projects = loadOrFail(projectsLocation(shared, env));
    const adapter = terminalAdapter({ adapter: shared.terminal }, env);
    const { project, text } = await openProject(projects, args[0]!, adapter);
    return { text, data: { project: project.id, path: project.path, result: text } };
  },
});
