/**
 * `dash doctor`: checks the install and what dash works with, and says how to
 * fix each problem. Errors make doctor exit 1; warnings and notes do not.
 */
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { formatIssue, type ConfigIssue } from '../config/load.js';
import type { ConfigLocation } from '../config/paths.js';
import { DEFAULT_FALLBACKS, findSystemDash } from '../shell-guard.js';
import {
  defaultInstallDir,
  findLauncher,
  INSTALL_METHOD_NAMES,
  installMethod,
  upgradeCommand,
  type InstallMethod,
} from './method.js';
import { isNewer } from './update.js';
import { ENTERPRISE_HOST_ENV, ENTERPRISE_TOKEN_ENV, TOKEN_ENV } from '../widgets/_github/api.js';
import { detectTokens, detectTools, type Tokens } from '../env/detect.js';

type Env = Readonly<Record<string, string | undefined>>;

export type CheckStatus = 'ok' | 'note' | 'warning' | 'error';

export type Check = {
  /** Short and stable, for scripts: `install`, `node`, `github`, … */
  id: string;
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
};

export type DoctorDeps = {
  version: string;
  running: { path: string; binary: boolean };
  env: Env;
  /** Node's version, such as 24.11.0. */
  nodeVersion: string;
  /** Where a program is on PATH, if anywhere. */
  findProgram: (command: string) => string | undefined;
  /** Runs a program; resolves with its stdout, rejects when it fails or exits non-zero. */
  run: (bin: string, args: readonly string[]) => Promise<string>;
  config: {
    location: ConfigLocation;
    /** Loads the user widgets, for `load` to check the config against. */
    prepare?: () => Promise<void>;
    load: () => { ok: true } | { ok: false; issues: ConfigIssue[] };
  };
  /** The user widgets folder: how many loaded, and the ones that did not. */
  userWidgets?: () => Promise<{
    dir: string;
    count: number;
    problems: readonly { type: string; file: string; message: string }[];
  }>;
  projects: () => { ok: true; count: number; path?: string } | { ok: false; issues: ConfigIssue[] };
  /** Where to look for the system dash after PATH (default /bin/dash, /usr/bin/dash). */
  shellFallbacks?: readonly string[];
  /** The Claude Code skill in ~/.claude/skills/dash: its version when dash wrote it. */
  skill?: () => Promise<{ path: string; version?: string } | undefined>;
};

const MIN_NODE = 24;

const issuesText = (issues: readonly ConfigIssue[]) => {
  const shown = issues.slice(0, 3).map(formatIssue);
  return issues.length > 3
    ? [...shown, `and ${issues.length - 3} more`].join('; ')
    : shown.join('; ');
};

async function installChecks(deps: DoctorDeps, method: InstallMethod): Promise<Check[]> {
  const checks: Check[] = [
    {
      id: 'install',
      name: 'dash',
      status: 'ok',
      detail: `${deps.version}, installed with ${INSTALL_METHOD_NAMES[method]} (${deps.running.path})`,
    },
  ];

  if (!deps.running.binary) {
    const major = Number(deps.nodeVersion.split('.')[0]);
    checks.push(
      major >= MIN_NODE
        ? { id: 'node', name: 'Node', status: 'ok', detail: deps.nodeVersion }
        : {
            id: 'node',
            name: 'Node',
            status: 'error',
            detail: `${deps.nodeVersion}: dash needs Node ${MIN_NODE} or newer`,
            fix:
              method === 'npm'
                ? `install Node ${MIN_NODE}+, or switch to the standalone build: brew install rsbh/tap/dash`
                : `install Node ${MIN_NODE} or newer`,
          },
    );
  }

  const launcher = await findLauncher(deps.running, deps.findProgram);
  const reinstall = upgradeCommand(method, {
    installDir: launcher ? dirname(launcher) : undefined,
    defaultDir: defaultInstallDir(deps.env),
  });
  const self = launcher ?? deps.running.path;
  const shell = findSystemDash({
    pathEnv: deps.env.PATH,
    self,
    fallbacks: deps.shellFallbacks ?? DEFAULT_FALLBACKS,
  });
  if (!shell) {
    checks.push({
      id: 'system-dash',
      name: 'System dash',
      status: 'warning',
      detail: 'no dash shell found: shell-style calls (dash -c …, dash script.sh) will fail',
      fix: 'install the dash shell if your scripts use it (apt install dash, brew install dash-shell)',
    });
  } else {
    checks.push({ id: 'system-dash', name: 'System dash', status: 'ok', detail: shell });
    // The guard: a shell-style call through this install reaches that shell.
    const entry = launcher ?? deps.running.path;
    const answer = await deps.run(entry, ['-c', 'echo dash-guard-ok']).then(
      (out) => out.trim(),
      () => undefined,
    );
    checks.push(
      answer === 'dash-guard-ok'
        ? { id: 'guard', name: 'Shell guard', status: 'ok', detail: `dash -c … runs ${shell}` }
        : {
            id: 'guard',
            name: 'Shell guard',
            status: 'error',
            detail: `\`${entry} -c 'echo dash-guard-ok'\` did not print dash-guard-ok`,
            fix: `reinstall dash: ${reinstall}`,
          },
    );
  }

  // `dash` on PATH: this install, or something that comes first.
  if (method !== 'source' && !launcher) {
    const onPath = deps.findProgram('dash');
    checks.push({
      id: 'path',
      name: 'PATH',
      status: 'warning',
      detail: onPath ? `\`dash\` runs ${onPath}, not this install` : '`dash` is not on PATH',
      fix: 'put the folder you installed dash into on PATH, before other folders',
    });
  } else if (method !== 'source' && launcher) {
    const onPath = deps.findProgram('dash');
    const real = onPath ? await realpath(onPath).catch(() => onPath) : undefined;
    const ours = await realpath(launcher).catch(() => launcher);
    if (real !== ours) {
      checks.push({
        id: 'path',
        name: 'PATH',
        status: 'warning',
        detail: onPath ? `\`dash\` runs ${onPath}, not this install` : '`dash` is not on PATH',
        fix: `put ${dirname(ours)} before other folders on PATH`,
      });
    } else {
      checks.push({ id: 'path', name: 'PATH', status: 'ok', detail: `\`dash\` runs ${onPath}` });
    }
  }
  return checks;
}

function fileChecks(deps: DoctorDeps): Check[] {
  const checks: Check[] = [];
  const { location } = deps.config;
  // Loaded either way: the themes are checked even for the default layout.
  const loaded = deps.config.load();
  if (!loaded.ok) {
    const files = [...new Set(loaded.issues.map((issue) => issue.file))];
    checks.push({
      id: 'config',
      name: 'Config',
      status: 'error',
      detail: issuesText(loaded.issues),
      fix: `fix ${files.join(', ')} (see docs/config.md and docs/themes.md)`,
    });
  } else {
    checks.push({
      id: 'config',
      name: 'Config',
      status: 'ok',
      detail:
        location.kind === 'file'
          ? location.path
          : `none yet, so dash shows the default layout (create ${location.suggested})`,
    });
  }
  const projects = deps.projects();
  checks.push(
    projects.ok
      ? {
          id: 'projects',
          name: 'Projects',
          status: 'ok',
          detail: projects.path
            ? `${projects.count} in ${projects.path}`
            : 'no projects file (dash projects add creates one)',
        }
      : {
          id: 'projects',
          name: 'Projects',
          status: 'error',
          detail: issuesText(projects.issues),
          fix: 'fix the projects file (see docs/projects.md)',
        },
  );
  return checks;
}

/**
 * The tokens dash reads (see src/env/detect.ts): GITHUB_TOKEN for github.com,
 * GH_ENTERPRISE_TOKEN for the host GH_HOST names, and LINEAR_API_KEY. The
 * GitHub widgets never use gh's login, so that is not what is checked.
 */
function tokenChecks(tokens: Tokens): Check[] {
  const checks: Check[] = [
    tokens.github
      ? { id: 'github', name: 'GitHub', status: 'ok', detail: `${TOKEN_ENV} is set (github.com)` }
      : {
          id: 'github',
          name: 'GitHub',
          status: 'note',
          detail: `${TOKEN_ENV} is not set: the PR widgets and dash start on a PR need it`,
          fix: `export ${TOKEN_ENV}=$(gh auth token) in your shell profile, or make a token at https://github.com/settings/tokens (repo scope for private repos), then restart dash`,
        },
  ];
  const { enterprise } = tokens;
  if (enterprise) {
    checks.push(
      enterprise.token
        ? {
            id: 'github-enterprise',
            name: 'GitHub Ent.',
            status: 'ok',
            detail: `${ENTERPRISE_TOKEN_ENV} is set (${enterprise.host})`,
          }
        : {
            id: 'github-enterprise',
            name: 'GitHub Ent.',
            status: 'note',
            detail: `${ENTERPRISE_HOST_ENV}=${enterprise.host}, but ${ENTERPRISE_TOKEN_ENV} is not set: widgets on ${enterprise.host} need it`,
            fix: `make a token on ${enterprise.host}, export ${ENTERPRISE_TOKEN_ENV}=…, then restart dash`,
          },
    );
  }
  return checks;
}

const LINEAR_CHECK = (set: boolean): Check =>
  set
    ? { id: 'linear', name: 'Linear', status: 'ok', detail: 'LINEAR_API_KEY is set' }
    : {
        id: 'linear',
        name: 'Linear',
        status: 'note',
        detail: 'LINEAR_API_KEY is not set: the Linear board needs it',
        fix: 'create a personal API key in Linear (Settings → API) and export LINEAR_API_KEY',
      };

/** A program dash works with: where it is, or a note on what is missing without it. */
const program = (
  id: string,
  name: string,
  command: string,
  path: string | undefined,
  without: string,
  fix: string,
): Check =>
  path
    ? { id, name, status: 'ok', detail: path }
    : { id, name, status: 'note', detail: `${command} not found: ${without}`, fix };

async function integrationChecks(deps: DoctorDeps): Promise<Check[]> {
  const tools = detectTools(deps.findProgram);
  const tokens = detectTokens(deps.env);
  const checks: Check[] = [
    program(
      'rex',
      'Rex',
      'rex',
      tools.rex,
      'dash cannot drive Rex',
      'install Rex to open tabs and panes from dash',
    ),
    program(
      'herdr',
      'Herdr',
      'herdr-app',
      tools.herdr,
      'dash cannot drive Herdr',
      'install Herdr to open tabs and panes from dash',
    ),
  ];
  if (tools.herdr) {
    checks.push(
      program(
        'hc',
        'Herdr hc',
        'hc',
        tools.hc,
        'dash cannot type into Herdr panes',
        'install Herdr’s hc CLI',
      ),
    );
  }
  checks.push(
    ...tokenChecks(tokens),
    program(
      'claude',
      'Claude Code',
      'claude',
      tools.agents.claude,
      'start work cannot use it',
      'install Claude Code',
    ),
    program(
      'codex',
      'Codex',
      'codex',
      tools.agents.codex,
      'start work cannot use it',
      'install Codex',
    ),
    LINEAR_CHECK(tokens.linear),
  );
  return checks;
}

/** The agent skill: absent is fine, older than this dash is worth fixing. */
/** User widgets that did not load; nothing at all without a widgets folder. */
async function userWidgetChecks(deps: DoctorDeps): Promise<Check[]> {
  if (!deps.userWidgets) return [];
  const { dir, count, problems } = await deps.userWidgets();
  if (count === 0 && problems.length === 0) return [];
  if (problems.length === 0) {
    return [
      { id: 'user-widgets', name: 'User widgets', status: 'ok', detail: `${count} in ${dir}` },
    ];
  }
  return problems.map((p) => ({
    id: 'user-widgets',
    name: `User widget ${p.type}`,
    status: 'warning' as const,
    detail: `did not load (${p.file}): ${p.message}`,
    fix: `fix it, then run dash widgets check ${p.type} (see docs/user-widgets.md)`,
  }));
}

async function skillChecks(deps: DoctorDeps): Promise<Check[]> {
  if (!deps.skill) return [];
  const skill = await deps.skill();
  const name = 'Agent skill';
  if (!skill) {
    return [
      {
        id: 'skill',
        name,
        status: 'note',
        detail: 'not installed: Claude Code does not know how to use dash',
        fix: 'dash skill install',
      },
    ];
  }
  if (skill.version === undefined) {
    return [
      {
        id: 'skill',
        name,
        status: 'ok',
        detail: `${skill.path} (not written by dash, left as is)`,
      },
    ];
  }
  if (isNewer(deps.version, skill.version)) {
    return [
      {
        id: 'skill',
        name,
        status: 'warning',
        detail: `${skill.path} is from dash ${skill.version}, older than this dash (${deps.version})`,
        fix: 'dash skill install',
      },
    ];
  }
  return [{ id: 'skill', name, status: 'ok', detail: skill.path }];
}

export async function runDoctor(deps: DoctorDeps): Promise<Check[]> {
  const method = installMethod(deps.running);
  const install = await installChecks(deps, method);
  // The config may use user widgets: load them before it is checked.
  await deps.config.prepare?.();
  return [
    ...install,
    ...fileChecks(deps),
    ...(await userWidgetChecks(deps)),
    ...(await integrationChecks(deps)),
    ...(await skillChecks(deps)),
  ];
}

const MARKS: Record<CheckStatus, string> = { ok: '✓', note: '·', warning: '!', error: '✗' };

/** The report: one line per check, and its fix under any that is not ok. */
export function formatDoctor(checks: readonly Check[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.flatMap((c) => [
    `${MARKS[c.status]} ${c.name.padEnd(width)}  ${c.detail}`,
    ...(c.fix && c.status !== 'ok' ? [`  ${' '.repeat(width)}  → ${c.fix}`] : []),
  ]);
  const errors = checks.filter((c) => c.status === 'error').length;
  const warnings = checks.filter((c) => c.status === 'warning').length;
  lines.push(
    '',
    errors > 0
      ? `${errors} error${errors === 1 ? '' : 's'}${warnings > 0 ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}`
      : warnings > 0
        ? `No errors, ${warnings} warning${warnings === 1 ? '' : 's'}`
        : 'All good',
  );
  return lines.join('\n');
}
