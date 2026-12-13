import { defineCommand } from '../cli/command.js';
import { detectAdapter } from '../terminal/detect.js';
import { widgetTypes } from '../widgets/registry.js';
import {
  createHost,
  requirementStatus,
  type Host,
  type RequirementStatus,
} from '../widgets/requirements.js';
import type { AnyWidgetDef } from '../widgets/types.js';

export type WidgetListing = {
  type: string;
  title: string;
  description: string;
  author: string;
  platforms: readonly string[];
  requires: RequirementStatus[];
  /** Every requirement is met: the widget works on this machine. */
  ready: boolean;
};

/** Every widget with its requirements, marked met or missing on `host`. */
export function listWidgets(types: readonly AnyWidgetDef[], host: Host): WidgetListing[] {
  return types.map((def) => {
    const requires = requirementStatus(def, host);
    return {
      type: def.type,
      title: def.title,
      description: def.description,
      author: def.author,
      platforms: def.platforms,
      requires,
      ready: requires.every((r) => r.met),
    };
  });
}

/** The listing as text: one line per widget, then one per requirement. */
export function formatWidgets(listing: readonly WidgetListing[]): string {
  const width = Math.max(...listing.map((w) => w.type.length));
  return listing
    .map((w) => {
      const lines = [`${w.type.padEnd(width)}  ${w.description}`];
      for (const r of w.requires) {
        const mark = r.met ? '✓' : '✗';
        lines.push(`${' '.repeat(width)}  ${mark} ${r.name}${r.met ? '' : `: ${r.fix}`}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

export default defineCommand({
  name: 'widgets',
  summary: 'List the available widgets and whether this machine has what each needs',
  usage: 'dash widgets [--json]',
  examples: ['dash widgets', 'dash widgets --json'],
  run: ({ shared, env }) => {
    const adapter = detectAdapter(env, shared.terminal ?? 'auto');
    const listing = listWidgets(widgetTypes, createHost(env, adapter));
    return { text: formatWidgets(listing), data: listing };
  },
});
