import { defineCommand, type FlagSpecs } from '../cli/command.js';
import { UsageError } from '../cli/errors.js';
import { formatCommandHelp, formatTopHelp } from '../cli/help.js';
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
      const sorted = commands.toSorted((a, b) => a.name.localeCompare(b.name));
      return {
        text: formatTopHelp(commands),
        data: sorted.map((c) => ({ name: c.name, summary: c.summary, usage: c.usage })),
      };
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
    const { summary, usage, examples, args: argSpecs = [], flags = {}, confirms = false } = command;
    return {
      text: formatCommandHelp(command),
      data: {
        name,
        summary,
        usage,
        examples,
        args: argSpecs,
        flags: Object.entries(flags as FlagSpecs).map(([flag, spec]) => ({ name: flag, ...spec })),
        confirms,
      },
    };
  },
});
