/**
 * The agent guide (`dash skill`, docs/agent-guide.md): hand-written recipes
 * and rules from guide.md.tmpl, with the command reference generated from the
 * command index, so it lists every command dash has.
 */
import { SHARED_FLAGS, YES_FLAG, type AnyCommand, type FlagSpecs } from '../cli/command.js';
import template from './guide.md.tmpl' with { type: 'text' };

function flagLines(flags: FlagSpecs): string[] {
  return Object.entries(flags).map(([name, spec]) => {
    const value = spec.type === 'string' ? ` ${spec.valueName ?? '<value>'}` : '';
    return `- \`--${name}${value}\`: ${spec.description}`;
  });
}

function commandSection(command: AnyCommand): string {
  const lines = [
    `### \`dash ${command.name}\``,
    '',
    command.summary,
    '',
    '```',
    command.usage,
    '```',
  ];
  const args = command.args ?? [];
  if (args.length > 0) {
    lines.push(
      '',
      'Arguments:',
      '',
      ...args.map((a) => `- \`${a.name}\`: ${a.description}${a.required ? '' : ' (optional)'}`),
    );
  }
  const own: FlagSpecs = { ...command.flags, ...(command.confirms ? YES_FLAG : {}) };
  if (Object.keys(own).length > 0) lines.push('', 'Options:', '', ...flagLines(own));
  if (command.examples.length > 0) {
    lines.push('', 'Examples:', '', '```sh', ...command.examples, '```');
  }
  return lines.join('\n');
}

/** The whole guide, for these commands. */
export function renderGuide(commands: readonly AnyCommand[]): string {
  const sorted = commands.toSorted((a, b) => a.name.localeCompare(b.name));
  const filled = template
    .replace('{{shared}}', flagLines(SHARED_FLAGS).join('\n'))
    .replace('{{commands}}', sorted.map(commandSection).join('\n\n'));
  return `${filled.trimEnd()}\n`;
}
