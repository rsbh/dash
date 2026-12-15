/**
 * The `dash init` wizard: what was found, where to look for repositories,
 * which become projects, the theme and agent, then a preview before
 * anything is written. Esc quits at any step and writes nothing.
 */
import { Box, Text, render, useApp, useInput } from 'ink';
import { useEffect, useState } from 'react';
import type { CommandResult } from '../cli/command.js';
import { displayPath } from '../config/paths.js';
import { AGENTS, defaultAgent, type Environment } from '../env/detect.js';
import { systemGit } from '../projects/git.js';
import { useTheme } from '../theme/context.js';
import { builtinCatalog, themeNames } from '../theme/load.js';
import { widgetTypes } from '../widgets/registry.js';
import {
  discoverProjects,
  environmentLines,
  leftOutLines,
  planFiles,
  scanDirs,
  summary,
  writeFiles,
  type Plan,
  type Targets,
  type Written,
} from './init.js';
import type { Suggestions } from './repos.js';

/** The flags of dash init the wizard uses. */
export type InitFlags = { scan?: string; theme?: string; agent?: string; force?: boolean };

export type WizardDeps = {
  environment: Environment;
  where: Targets;
  home: string;
  /** The folders offered at first, comma-separated. */
  initialDirs: string;
  /** --theme and --agent: the choices selected at first. */
  theme?: string;
  agent?: string;
  /** --force: replace existing files (with backups) without asking. */
  force?: boolean;
  discover: (dirs: string, onFolder: (dir: string) => void) => Promise<Suggestions>;
  plan: (choices: { projects: Suggestions['projects']; theme: string; agent?: string }) => Plan;
  write: (plan: Plan, replace: (path: string) => Promise<boolean> | boolean) => Promise<Written>;
  themes: readonly string[];
};

export type WizardResult =
  | { kind: 'written'; found: Suggestions; plan: Plan; written: Written }
  | { kind: 'printed'; plan: Plan }
  | { kind: 'cancelled' }
  /** Stopped by an error, perhaps after a file was written. */
  | { kind: 'failed'; message: string };

type Step =
  | { name: 'folders' }
  | { name: 'scanning'; folder: string }
  | { name: 'projects' }
  | { name: 'theme' }
  | { name: 'agent' }
  | { name: 'preview'; plan: Plan }
  | { name: 'replace'; plan: Plan; path: string }
  | { name: 'writing' };

/** ↑/↓ or k/j over `count` rows. */
function moved(
  input: string,
  key: { upArrow: boolean; downArrow: boolean },
  at: number,
  count: number,
) {
  if (key.upArrow || input === 'k') return Math.max(0, at - 1);
  if (key.downArrow || input === 'j') return Math.min(count - 1, at + 1);
  return at;
}

export function InitWizard({
  deps,
  onDone,
}: {
  deps: WizardDeps;
  onDone: (r: WizardResult) => void;
}) {
  const { exit } = useApp();
  const ui = useTheme();
  const [step, setStep] = useState<Step>({ name: 'folders' });
  const [dirs, setDirs] = useState(deps.initialDirs);
  const [found, setFound] = useState<Suggestions>({ projects: [], skipped: [] });
  const [chosen, setChosen] = useState<boolean[]>([]);
  const [cursor, setCursor] = useState(0);
  const [theme, setTheme] = useState(Math.max(0, deps.themes.indexOf(deps.theme ?? 'default')));
  const installed = AGENTS.filter((a) => deps.environment.tools.agents[a]);
  const agents = installed.length > 0 ? installed : [...AGENTS];
  const [agent, setAgent] = useState(
    Math.max(
      0,
      (agents as readonly string[]).indexOf(
        deps.agent ?? defaultAgent(deps.environment.tools) ?? agents[0]!,
      ),
    ),
  );
  // The open replace question: answered with y/n, or stopped with Esc.
  const [question, setQuestion] = useState<
    { answer: (yes: boolean) => void; stop: () => void } | undefined
  >();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<WizardResult>();

  const finish = (r: WizardResult) => setResult(r);
  useEffect(() => {
    if (result) {
      onDone(result);
      exit();
    }
  }, [result, onDone, exit]);

  const scan = () => {
    setStep({ name: 'scanning', folder: '' });
    void deps
      .discover(dirs, (folder) => setStep({ name: 'scanning', folder }))
      .then((suggestions) => {
        setFound(suggestions);
        setChosen(suggestions.projects.map(() => true));
        setCursor(0);
        setStep({ name: 'projects' });
      });
  };

  const preview = (agentIndex = agent) => {
    try {
      const plan = deps.plan({
        projects: found.projects.filter((_, i) => chosen[i]),
        theme: deps.themes[theme]!,
        agent: installed.length > 0 ? agents[agentIndex] : undefined,
      });
      setStep({ name: 'preview', plan });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const write = (plan: Plan) => {
    setStep({ name: 'writing' });
    // Every question comes before any file is written (see writeFiles), so
    // Esc at one stops with nothing written.
    let stopped = false;
    const ask = (path: string) =>
      deps.force
        ? true
        : new Promise<boolean>((resolve, reject) => {
            setQuestion({
              answer: resolve,
              stop: () => {
                stopped = true;
                reject(new Error('stopped'));
              },
            });
            setStep({ name: 'replace', plan, path });
          });
    void deps.write(plan, ask).then(
      (written) => finish({ kind: 'written', found, plan, written }),
      (e: unknown) => {
        if (stopped) finish({ kind: 'cancelled' });
        else setError(e instanceof Error ? e.message : String(e));
      },
    );
  };

  useInput((input, key) => {
    if (result) return;
    if (key.escape) {
      // An error ends the wizard, as failed: a file may have been written before it.
      if (error) return finish({ kind: 'failed', message: error });
      // While a write is under way it finishes: the summary says what was written.
      if (step.name === 'writing') return;
      if (step.name === 'replace') {
        question?.stop();
        setQuestion(undefined);
        return;
      }
      return finish({ kind: 'cancelled' });
    }
    switch (step.name) {
      case 'folders':
        if (key.return) return scan();
        if (key.backspace || key.delete) return setDirs((d) => d.slice(0, -1));
        if (input && !key.ctrl && !key.meta) return setDirs((d) => d + input);
        return;
      case 'projects':
        if (key.return) return setStep({ name: 'theme' });
        if (input === ' ' && found.projects.length > 0) {
          return setChosen((c) => c.map((on, i) => (i === cursor ? !on : on)));
        }
        if (input === 'a') return setChosen((c) => c.map(() => !c.every(Boolean)));
        return setCursor((at) => moved(input, key, at, found.projects.length));
      case 'theme':
        if (key.return) {
          if (installed.length > 1) return setStep({ name: 'agent' });
          return preview();
        }
        return setTheme((at) => moved(input, key, at, deps.themes.length));
      case 'agent':
        if (key.return) return preview();
        return setAgent((at) => moved(input, key, at, agents.length));
      case 'preview':
        if (key.return) return write(step.plan);
        if (input === 'p') return finish({ kind: 'printed', plan: step.plan });
        return;
      case 'replace': {
        const lower = input.toLowerCase();
        if (lower === 'y' || lower === 'n' || key.return) {
          question?.answer(lower === 'y');
          setQuestion(undefined);
          setStep({ name: 'writing' });
        }
        return;
      }
      default:
    }
  });

  const home = (path: string) => displayPath(path, deps.home);

  if (error) {
    return (
      <Box flexDirection="column">
        <Text color={ui.color.error}>dash init: {error}</Text>
        {muted('Esc to quit')}
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Text bold>dash init</Text>
      <Text> </Text>
      {deps.environment && (
        <Box flexDirection="column">
          {environmentLines(deps.environment).map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </Box>
      )}
      <Text> </Text>
      {step.name === 'folders' && (
        <Box flexDirection="column">
          <Text>
            Look for repositories in: <Text color={ui.color.accent}>{dirs}</Text>
            <Text inverse> </Text>
          </Text>
          {muted('Folders separated by commas. Enter searches, Esc quits.')}
        </Box>
      )}
      {step.name === 'scanning' && <Text>Searching {home(step.folder)}…</Text>}
      {step.name === 'projects' && (
        <Box flexDirection="column">
          <Text>
            Projects ({chosen.filter(Boolean).length} of {found.projects.length}):
          </Text>
          {found.projects.length === 0 && muted('  No repositories with a GitHub remote found.')}
          {found.projects.map((p, i) => (
            <Text key={p.path} inverse={i === cursor}>
              {chosen[i] ? '[x]' : '[ ]'} {p.id.padEnd(16)} {p.repo.padEnd(24)} {home(p.path)}
              {p.tags.length > 0 ? `  ${p.tags.join(', ')}` : ''}
            </Text>
          ))}
          {found.skipped.map((s) => (
            <Text key={s.path} dimColor>
              {'    '}skipped {home(s.path)}: {s.reason}
            </Text>
          ))}
          {muted('Space toggles, a toggles all, Enter continues.')}
        </Box>
      )}
      {step.name === 'theme' && (
        <Box flexDirection="column">
          <Text>Theme:</Text>
          {deps.themes.map((name, i) => (
            <Text key={name} inverse={i === theme}>
              {'  '}
              {name}
            </Text>
          ))}
          {muted(
            '↑/↓ chooses, Enter continues. dash themes shows their colors; T tries them later.',
          )}
        </Box>
      )}
      {step.name === 'agent' && (
        <Box flexDirection="column">
          <Text>Coding agent for dash start:</Text>
          {agents.map((name, i) => (
            <Text key={name} inverse={i === agent}>
              {'  '}
              {name}
            </Text>
          ))}
          {muted('↑/↓ chooses, Enter continues.')}
        </Box>
      )}
      {step.name === 'preview' && (
        <Box flexDirection="column">
          <Text>
            Layout: {step.plan.layout.widgets.map((w) => w.id).join(', ')} · theme {step.plan.theme}
            {step.plan.agent ? ` · agent ${step.plan.agent}` : ''}
          </Text>
          {leftOutLines(step.plan.layout).map((line) => (
            <Text key={line} dimColor>
              {'  '}
              {line}
            </Text>
          ))}
          <Text>
            Writes {home(deps.where.config.path)}
            {step.plan.projects !== undefined ? ` and ${home(deps.where.projects.path)}` : ''}.
          </Text>
          {muted('Enter writes, p prints them instead, Esc quits.')}
        </Box>
      )}
      {step.name === 'replace' && (
        <Text>
          {home(step.path)} exists. Replace it (keeping a backup)? <Text dimColor>[y/N]</Text>
        </Text>
      )}
      {step.name === 'writing' && <Text>Writing…</Text>}
    </Box>
  );
}

const muted = (text: string) => <Text dimColor>{text}</Text>;

/** The real dependencies, for the command. */
export async function wizardDeps(options: {
  environment: Environment;
  where: Targets;
  env: Record<string, string | undefined>;
  home: string;
  flags: InitFlags;
}): Promise<WizardDeps> {
  const { flags } = options;
  const initial = await scanDirs(flags.scan, options.home);
  return {
    environment: options.environment,
    where: options.where,
    home: options.home,
    initialDirs: initial.map((d) => displayPath(d, options.home)).join(', '),
    theme: flags.theme,
    agent: flags.agent,
    force: flags.force,
    discover: async (dirs, onFolder) =>
      discoverProjects(await scanDirs(dirs, options.home), systemGit(options.env), onFolder),
    plan: (choices) => planFiles(options.environment, choices, widgetTypes, options.home),
    write: (plan, replace) => writeFiles(plan, options.where, replace),
    themes: themeNames(builtinCatalog),
  };
}

/** Runs the wizard on stderr (stdout stays free for the result), then reports. */
export async function runWizard(options: {
  environment: Environment;
  where: Targets;
  env: Record<string, string | undefined>;
  home: string;
  flags: InitFlags;
}): Promise<CommandResult> {
  const deps = await wizardDeps(options);
  let outcome: WizardResult = { kind: 'cancelled' };
  const instance = render(<InitWizard deps={deps} onDone={(r) => (outcome = r)} />, {
    stdout: process.stderr,
    exitOnCtrlC: true,
  });
  await instance.waitUntilExit();
  return wizardResult(outcome, deps);
}

/** What the command prints for the wizard's outcome. */
export function wizardResult(outcome: WizardResult, deps: WizardDeps): CommandResult {
  if (outcome.kind === 'cancelled')
    return { text: 'Nothing was written.', data: outcome, exitCode: 1 };
  if (outcome.kind === 'failed') {
    return {
      text: `dash init stopped: ${outcome.message}\nRun dash doctor to see which files are in place.`,
      data: outcome,
      exitCode: 1,
    };
  }
  if (outcome.kind === 'printed') {
    const parts = [`# ${displayPath(deps.where.config.path, deps.home)}`, outcome.plan.config];
    if (outcome.plan.projects !== undefined) {
      parts.push(`# ${displayPath(deps.where.projects.path, deps.home)}`, outcome.plan.projects);
    }
    return { text: parts.join('\n').trimEnd(), data: outcome.plan };
  }
  return {
    text: summary(deps.environment, outcome.found, outcome.plan, outcome.written, deps.home),
    data: outcome,
  };
}
