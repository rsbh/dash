import { findProgram } from '../terminal/exec.js';
import type { AdapterId } from '../terminal/types.js';
import type { Platform, RequiredAdapter, WidgetDef } from './types.js';

type Env = Readonly<Record<string, string | undefined>>;

/** What dash knows about the machine it runs on, for checking widget requirements. */
export type Host = {
  env: Env;
  platform: string;
  /** The terminal adapter in use. */
  adapter: AdapterId;
  /** Whether a program is on PATH. Cached, so each program is looked up once per session. */
  hasProgram: (command: string) => boolean;
};

export function createHost(
  env: Env = process.env,
  adapter: AdapterId = 'none',
  platform: string = process.platform,
): Host {
  const found = new Map<string, boolean>();
  return {
    env,
    platform,
    adapter,
    hasProgram: (command) => {
      if (!found.has(command)) found.set(command, findProgram(command, env) !== undefined);
      return found.get(command)!;
    },
  };
}

export type RequirementKind = 'bin' | 'env' | 'adapter' | 'platform';

export type RequirementStatus = {
  kind: RequirementKind;
  /** `gh`, `LINEAR_API_KEY`, `Rex or Herdr` or `macOS or Linux`. */
  name: string;
  met: boolean;
  /** How to meet it; set when it is not met. */
  fix?: string;
};

const ADAPTER_NAMES: Record<RequiredAdapter, string> = { rex: 'Rex', herdr: 'Herdr' };
const PLATFORM_NAMES: Record<Platform, string> = { darwin: 'macOS', linux: 'Linux' };

/** Fix hints for common programs. A widget's own `fixHints` take precedence. */
const PROGRAM_FIXES: Readonly<Record<string, string>> = {
  gh: 'install it (brew install gh), run gh auth login, then restart dash',
  git: 'install it (brew install git, or your package manager), then restart dash',
};

function or(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/** Every requirement of a widget, with whether this machine meets it. */
export function requirementStatus(
  def: Pick<WidgetDef, 'requires' | 'platforms' | 'fixHints'>,
  host: Host,
): RequirementStatus[] {
  const hint = (name: string, fallback: string) => def.fixHints?.[name] ?? fallback;
  const result: RequirementStatus[] = [];
  const add = (kind: RequirementKind, name: string, met: boolean, fix: string) =>
    result.push(met ? { kind, name, met } : { kind, name, met, fix });

  const platforms = def.platforms.map((p) => PLATFORM_NAMES[p] ?? p);
  if (def.platforms.length > 0 && !(def.platforms as readonly string[]).includes(host.platform)) {
    add(
      'platform',
      or(platforms),
      false,
      hint('platform', `this widget runs on ${or(platforms)} only`),
    );
  }
  for (const bin of def.requires.bins ?? []) {
    add(
      'bin',
      bin,
      host.hasProgram(bin),
      hint(bin, PROGRAM_FIXES[bin] ?? `install ${bin}, put it on PATH, then restart dash`),
    );
  }
  for (const name of def.requires.env ?? []) {
    add(
      'env',
      name,
      (host.env[name] ?? '') !== '',
      hint(name, `set it in your shell profile (export ${name}=…), then restart dash`),
    );
  }
  const adapters = def.requires.adapters ?? [];
  if (adapters.length > 0) {
    const names = or(adapters.map((a) => ADAPTER_NAMES[a]));
    add(
      'adapter',
      names,
      (adapters as readonly AdapterId[]).includes(host.adapter),
      hint('terminal', `run dash inside ${names}`),
    );
  }
  return result;
}

/** The requirements this machine does not meet; empty when the widget can load. */
export function missingRequirements(
  def: Pick<WidgetDef, 'requires' | 'platforms' | 'fixHints'>,
  host: Host,
): RequirementStatus[] {
  return requirementStatus(def, host).filter((r) => !r.met);
}
