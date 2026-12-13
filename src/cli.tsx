#!/usr/bin/env node
import { render } from 'ink';
import { App } from './app.js';
import { EXIT_USAGE, helpText, parseArgs } from './args.js';
import { version } from './version.js';

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));

  switch (parsed.kind) {
    case 'help':
      process.stdout.write(`${helpText}\n`);
      return 0;
    case 'version':
      process.stdout.write(`${version}\n`);
      return 0;
    case 'error':
      process.stderr.write(`dash: ${parsed.message}\nRun \`dash --help\` for usage.\n`);
      return EXIT_USAGE;
    case 'run':
      break;
  }

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    process.stderr.write(
      'dash: the dashboard needs an interactive terminal (stdin and stdout must be a TTY).\n',
    );
    return 1;
  }

  const instance = render(<App version={version} />, {
    exitOnCtrlC: true,
    alternateScreen: true,
  });
  await instance.waitUntilExit();
  return 0;
}

process.exitCode = await main();
