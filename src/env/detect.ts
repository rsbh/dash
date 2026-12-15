/**
 * What dash finds on this machine: the terminal, the programs it works with,
 * the tokens it reads, and which widgets can load. `dash init` builds its
 * starter files from this, `dash doctor` reports it, and `dash widgets` uses
 * the same requirement checks, so all three agree.
 */
import { detectAdapter } from '../terminal/detect.js';
import type { AdapterId } from '../terminal/types.js';
import { ENTERPRISE_HOST_ENV, ENTERPRISE_TOKEN_ENV, TOKEN_ENV } from '../widgets/_github/api.js';
import { createHost, requirementStatus, type RequirementStatus } from '../widgets/requirements.js';
import type { AnyWidgetDef } from '../widgets/types.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The coding agents dash knows, in the order a default is picked from. */
export const AGENTS = ['claude', 'codex'] as const;
export type AgentName = (typeof AGENTS)[number];

export type Tools = {
  rex?: string;
  herdr?: string;
  hc?: string;
  git?: string;
  /** Each agent's path, when it is installed. */
  agents: Partial<Record<AgentName, string>>;
};

export type Tokens = {
  /** GITHUB_TOKEN: the GitHub widgets and `dash start` on a PR read it, not gh's login. */
  github: boolean;
  /** GH_HOST when it names a host other than github.com, and whether its token is set. */
  enterprise?: { host: string; token: boolean };
  /** LINEAR_API_KEY: the Linear board and `dash start` on a story. */
  linear: boolean;
};

export type WidgetReadiness = {
  type: string;
  ready: boolean;
  /** The requirements this machine does not meet, each with how to fix it. */
  missing: RequirementStatus[];
};

export type Environment = {
  terminal: AdapterId;
  tools: Tools;
  tokens: Tokens;
  widgets: WidgetReadiness[];
};

const isSet = (value: string | undefined) => (value ?? '') !== '';

/** The programs dash works with, found on PATH by `findProgram`. */
export function detectTools(findProgram: (command: string) => string | undefined): Tools {
  const herdr = findProgram('herdr-app');
  const agents: Tools['agents'] = {};
  for (const name of AGENTS) {
    const path = findProgram(name);
    if (path) agents[name] = path;
  }
  return {
    rex: findProgram('rex'),
    herdr,
    // hc only matters next to Herdr.
    hc: herdr ? findProgram('hc') : undefined,
    git: findProgram('git'),
    agents,
  };
}

/** The tokens dash reads from the environment. */
export function detectTokens(env: Env): Tokens {
  const host = env[ENTERPRISE_HOST_ENV];
  return {
    github: isSet(env[TOKEN_ENV]),
    enterprise:
      host && host.toLowerCase() !== 'github.com'
        ? { host, token: isSet(env[ENTERPRISE_TOKEN_ENV]) }
        : undefined,
    linear: isSet(env.LINEAR_API_KEY),
  };
}

/** The installed agent to use by default: the first of claude and codex found. */
export function defaultAgent(tools: Tools): AgentName | undefined {
  return AGENTS.find((name) => tools.agents[name]);
}

/** Everything at once, for `dash init`. */
export function detectEnvironment(options: {
  env: Env;
  findProgram: (command: string) => string | undefined;
  widgetTypes: readonly AnyWidgetDef[];
  platform?: string;
}): Environment {
  const terminal = detectAdapter(options.env);
  const host = createHost(options.env, terminal, options.platform);
  return {
    terminal,
    tools: detectTools(options.findProgram),
    tokens: detectTokens(options.env),
    widgets: options.widgetTypes.map((def) => {
      const missing = requirementStatus(def, host).filter((r) => !r.met);
      return { type: def.type, ready: missing.length === 0, missing };
    }),
  };
}
