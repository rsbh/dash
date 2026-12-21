#!/usr/bin/env node
import { render } from 'ink';
import { App } from './app.js';
import { terminalFactory } from './terminal/index.js';
import { runCli } from './cli/router.js';
import { findConfig } from './config/paths.js';
import { fileConfigSource } from './config/source.js';
import { findProjects } from './projects/load.js';
import { fileProjectsStore } from './projects/store.js';
import { existsSync } from 'node:fs';
import { commands } from './commands/index.gen.js';
import { version } from './version.js';
import { controlStarter } from './control/instance.js';
import { instanceId } from './control/registry.js';
import { runtimeDir } from './control/runtime.js';
import { installMethod, runningFrom, upgradeCommandFor } from './install/method.js';
import { findProgram } from './terminal/exec.js';
import { checkForUpdate, updateCachePath, updateCheckDisabled } from './install/update.js';
import { MouseStdin } from './mouse/stdin.js';
import { terminalMouse } from './mouse/terminal.js';

/** The footer hint for a newer release: `0.4.0 available: <upgrade command>`. */
async function updateHint(): Promise<string | undefined> {
  const running = await runningFrom();
  // A checkout is updated with git, by the person working on it.
  if (installMethod(running) === 'source') return undefined;
  const latest = await checkForUpdate({ current: version, cachePath: updateCachePath() });
  if (latest === undefined) return undefined;
  return `${latest} available: ${await upgradeCommandFor(running, (command) => findProgram(command))}`;
}

async function main(): Promise<number> {
  const outcome = await runCli(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    stderrIsTTY: process.stderr.isTTY === true,
    env: process.env,
    version,
    commands,
  });
  if (outcome.kind === 'exit') return outcome.code;

  const explicit = outcome.shared.config;
  const location = findConfig({ explicit });
  if (location.kind === 'file' && location.explicit && !existsSync(location.path)) {
    process.stderr.write(`dash: config file not found: ${explicit}\n`);
    return 1;
  }

  const projectsFile = outcome.shared.projects;
  if (projectsFile !== undefined && !existsSync(projectsFile)) {
    process.stderr.write(`dash: projects file not found: ${projectsFile}\n`);
    return 1;
  }

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    process.stderr.write(
      [
        'dash: the dashboard needs an interactive terminal (stdin and stdout must be a TTY).',
        'Without one, use its commands:',
        '  dash pane               open the dashboard in a Rex or Herdr pane beside you',
        '  dash ctl status --json  read and control a running dashboard',
        '  dash skill              the guide for AI agents (dash skill install adds it to Claude Code)',
        '  dash --help             every command',
        '',
      ].join('\n'),
    );
    return 1;
  }

  // Ink reads keys from a stdin with the mouse reports taken out; dash reads those.
  // With --no-mouse, Ink reads the terminal as it is and nothing asks for reports.
  const mouseStdin = outcome.mouse ? new MouseStdin(process.stdin) : undefined;
  const mouse = mouseStdin
    ? terminalMouse(mouseStdin, (text) => process.stdout.write(text))
    : undefined;
  // However dash ends (a crash included), the shell must not get mouse reports.
  if (mouse) process.on('exit', mouse.stop);

  // User widgets are imported before the first frame, so a config using one loads at once.
  const source = fileConfigSource(location);
  await source.prepare?.();

  const instance = render(
    <App
      version={version}
      source={source}
      monochrome={!outcome.shared.color}
      terminal={terminalFactory(outcome.shared.terminal)}
      projects={fileProjectsStore(() =>
        findProjects(location, { explicit: outcome.shared.projects }),
      )}
      control={controlStarter({ dir: runtimeDir(), id: instanceId(), version })}
      checkForUpdate={updateCheckDisabled() ? undefined : updateHint}
      mouse={mouse}
    />,
    {
      exitOnCtrlC: true,
      alternateScreen: true,
      ...(mouseStdin ? { stdin: mouseStdin as unknown as NodeJS.ReadStream } : {}),
    },
  );
  // A closed pane (SIGHUP) or a kill (SIGTERM): unmount, so the dashboard
  // unregisters and removes its socket before it goes.
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) {
    process.once(signal, () => instance.unmount());
  }
  await instance.waitUntilExit();
  mouse?.stop();
  return 0;
}

process.exitCode = await main();
