import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { defineCommand } from '../cli/command.js';
import { CliError, UsageError } from '../cli/errors.js';
import { displayPath } from '../config/paths.js';
import { systemGit } from '../projects/git.js';
import { renderGuide } from '../skill/guide.js';
import {
  ForeignSkillError,
  SkillReadError,
  installSkill,
  projectSkillDir,
  uninstallSkill,
  userSkillDir,
} from '../skill/install.js';
import { version } from '../version.js';

type Env = Record<string, string | undefined>;

const ACTIONS = ['install', 'uninstall'] as const;

/** The folder for SKILL.md: --dir, else the repository's (--project), else the user's. */
export async function skillDir(
  flags: { project?: boolean; dir?: string },
  env: Env,
  cwd = process.cwd(),
): Promise<string> {
  if (flags.dir !== undefined && flags.project) {
    throw new UsageError('Pass --project or --dir, not both.');
  }
  if (flags.dir !== undefined) return resolve(cwd, flags.dir);
  if (flags.project) {
    const root = await systemGit(env)(cwd, ['rev-parse', '--show-toplevel']).catch(() => undefined);
    if (!root) {
      throw new CliError(
        'no_repository',
        'No git repository found here: run `dash skill install --project` inside one, or use --dir.',
      );
    }
    return projectSkillDir(root.trim());
  }
  return userSkillDir(env.HOME || homedir());
}

export default defineCommand({
  name: 'skill',
  summary: 'Print the guide for AI agents, or install it as a Claude Code skill',
  usage: 'dash skill [install | uninstall] [--project | --dir <path>] [--force]',
  examples: [
    'dash skill',
    'dash skill install',
    'dash skill install --project',
    'dash skill install --dir ~/agents/skills/dash',
    'dash skill uninstall',
  ],
  args: [{ name: 'action', description: 'install or uninstall (default: print the guide)' }],
  flags: {
    project: {
      type: 'boolean',
      description: "install/uninstall: in this repository's .claude/skills/dash",
    },
    dir: {
      type: 'string',
      valueName: '<path>',
      description: 'install/uninstall: in this folder instead',
    },
    force: {
      type: 'boolean',
      description: 'install: replace a SKILL.md that dash did not write',
    },
  },
  run: async ({ args, flags, env, commands }) => {
    const [action] = args;
    if (action === undefined) {
      const guide = renderGuide(commands);
      return { text: guide.trimEnd(), data: { version, guide } };
    }
    if (!(ACTIONS as readonly string[]).includes(action)) {
      throw new UsageError(
        `${action} is not a skill action.`,
        'Use `dash skill`, `dash skill install` or `dash skill uninstall`.',
      );
    }
    const dir = await skillDir(flags, env);
    try {
      return await (action === 'install' ? install(dir, flags.force) : uninstall(dir));
    } catch (error) {
      if (error instanceof SkillReadError) {
        throw new CliError(
          'unreadable_skill',
          `Cannot read ${displayPath(error.path)}, so it was left as it is: ${error.message.replace(/^cannot read \S+: /, '')}`,
        );
      }
      throw error;
    }
  },
});

async function install(dir: string, force: boolean | undefined) {
  try {
    const { path, replaced } = await installSkill(dir, version, { force });
    return {
      data: { path, version, replaced },
      text: `${replaced ? 'Updated' : 'Installed'} the dash skill: ${displayPath(path)}\nClaude Code loads it in new sessions; it tells the agent to run \`dash skill\` for the guide.`,
    };
  } catch (error) {
    if (error instanceof ForeignSkillError) {
      throw new CliError(
        'foreign_skill',
        `${displayPath(error.path)} exists and was not written by dash. Pass --force to replace it.`,
      );
    }
    throw error;
  }
}

async function uninstall(dir: string) {
  const result = await uninstallSkill(dir);
  if (!result.removed && result.reason === 'foreign') {
    throw new CliError(
      'foreign_skill',
      `${displayPath(result.path)} was not written by dash, so it was left alone.`,
    );
  }
  return {
    data: result,
    text: result.removed
      ? `Removed ${displayPath(result.path)}${result.removedDir ? ' and its empty folder' : ''}.`
      : `No dash skill at ${displayPath(result.path)}.`,
  };
}
