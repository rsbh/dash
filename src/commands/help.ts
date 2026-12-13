import { defineCommand } from '../cli/command.js';
import { UsageError } from '../cli/errors.js';
import { commandHelpData, formatCommandHelp, formatTopHelp, topHelpData } from '../cli/help.js';
import { suggest } from '../cli/suggest.js';

export default defineCommand({
  name: 'help',
  summary: 'Show help for dash or for one command',
  usage: 'dash help [command]',
  examples: ['dash help', 'dash help start', 'dash help --json'],
  args: [{ name: 'command', description: 'The command to explain' }],
  run: ({ args, commands }) => {
    const [name] = args;
    if (name === undefined) {
      return { text: formatTopHelp(commands), data: topHelpData(commands) };
    }
    const command = commands.find((c) => c.name === name);
    if (!command) {
      const matches = suggest(
        name,
        commands.map((c) => c.name),
      );
      throw new UsageError(
        `${name} is not a dash command.`,
        matches.length > 0 ? `Did you mean: ${matches.join(', ')}?` : undefined,
        'unknown_command',
      );
    }
    return { text: formatCommandHelp(command), data: commandHelpData(command) };
  },
});
