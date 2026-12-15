import { homedir } from 'node:os';
import { defineCommand } from '../cli/command.js';
import { UsageError } from '../cli/errors.js';
import { displayPath, findConfig } from '../config/paths.js';
import { AGENTS, detectEnvironment } from '../env/detect.js';
import {
  discoverProjects,
  planFiles,
  scanDirs,
  summary,
  targets,
  writeFiles,
} from '../onboarding/init.js';
import { githubHosts } from '../onboarding/repos.js';
import { systemGit } from '../projects/git.js';
import { findProjects } from '../projects/load.js';
import { findProgram } from '../terminal/exec.js';
import { builtinCatalog, themeNames } from '../theme/load.js';
import { widgetTypes } from '../widgets/registry.js';

export default defineCommand({
  name: 'init',
  summary: 'Set dash up: find your tools and repositories, and write a starter config',
  usage: 'dash init [--scan <dirs>] [--theme <name>] [--agent <name>] [--force] [--print] [--yes]',
  examples: [
    'dash init',
    'dash init --yes --scan ~/work,~/oss',
    'dash init --print --yes',
    'dash init --yes --force --theme dark --agent codex',
  ],
  flags: {
    scan: {
      type: 'string',
      valueName: '<dirs>',
      description:
        'Look for repositories here, comma-separated (default: ~/code, ~/projects, ~/src)',
    },
    theme: { type: 'string', valueName: '<name>', description: 'The theme (default: default)' },
    agent: {
      type: 'string',
      valueName: '<name>',
      description: 'The coding agent: claude or codex (default: the first one installed)',
    },
    force: {
      type: 'boolean',
      description: 'Replace existing files without asking, keeping a backup of each',
    },
    print: { type: 'boolean', description: 'Print the files instead of writing them' },
  },
  confirms: true,
  run: async ({ flags, shared, env, stdinIsTTY, log }) => {
    if (flags.agent !== undefined && !(AGENTS as readonly string[]).includes(flags.agent)) {
      throw new UsageError(`Unknown agent ${flags.agent}: use ${AGENTS.join(' or ')}.`);
    }
    const themes = themeNames(builtinCatalog);
    if (flags.theme !== undefined && !themes.includes(flags.theme)) {
      throw new UsageError(`Unknown theme ${flags.theme}: use one of ${themes.join(', ')}.`);
    }
    const home = env.HOME || homedir();
    const configLocation = findConfig({ explicit: shared.config, env, home });
    const where = targets(
      configLocation,
      findProjects(configLocation, { explicit: shared.projects }),
    );
    const environment = detectEnvironment({
      env,
      findProgram: (command) => findProgram(command, env),
      widgetTypes,
    });

    const interactive = stdinIsTTY && !shared.yes && !flags.print;
    if (interactive) {
      const { runWizard } = await import('../onboarding/wizard.js');
      return runWizard({ environment, where, env, home, flags });
    }
    if (!flags.print && !shared.yes) {
      throw new UsageError(
        'dash init asks questions, and there is no terminal: pass --yes to use the defaults, or --print to see them.',
      );
    }

    const dirs = await scanDirs(flags.scan, home);
    log(
      dirs.length > 0
        ? `Looking for repositories in ${dirs.map((d) => displayPath(d, home)).join(', ')}…`
        : 'No ~/code, ~/projects or ~/src to look in for repositories (--scan names others).',
    );
    const found = await discoverProjects(dirs, systemGit(env), { hosts: githubHosts(env) });
    const plan = planFiles(
      environment,
      { projects: found.projects, theme: flags.theme, agent: flags.agent },
      widgetTypes,
      home,
    );

    if (flags.print) {
      const parts = [`# ${displayPath(where.config.path, home)}`, plan.config];
      if (plan.projects !== undefined) {
        parts.push(`# ${displayPath(where.projects.path, home)}`, plan.projects);
      }
      return {
        text: parts.join('\n').trimEnd(),
        data: {
          config: { path: where.config.path, text: plan.config },
          projects:
            plan.projects === undefined ? null : { path: where.projects.path, text: plan.projects },
        },
      };
    }

    // Without questions, only --force replaces a file: --yes alone keeps it.
    const written = await writeFiles(plan, where, () => flags.force === true);
    return {
      text: summary(environment, found, plan, written, home),
      data: { environment, found, layout: plan.layout, written },
    };
  },
});
