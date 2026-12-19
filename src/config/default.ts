import { displayPath } from './paths.js';
import type { DashConfig } from './schema.js';
import { defaultStartWork } from '../start-work/config.js';

/** The layout shown when there is no config file yet. */
export function defaultConfig(suggestedPath: string, home?: string): DashConfig {
  const path = displayPath(suggestedPath, home);
  return {
    terminal: { adapter: 'auto' },
    actions: {},
    startWork: defaultStartWork(),
    updates: { check: true },
    mouse: true,
    grid: { columns: [1, 2], rows: 1, gap: 0 },
    widgets: [
      {
        id: 'clock',
        type: 'clock',
        position: { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
        options: { seconds: false, zones: ['UTC'] },
      },
      {
        id: 'welcome',
        type: 'text',
        title: 'Welcome to dash',
        position: { col: 1, row: 0, colSpan: 1, rowSpan: 1 },
        options: {
          align: 'left',
          text: [
            'This is the default layout.',
            '',
            'Run dash init to set dash up: it finds your tools and repositories',
            `and writes ${path} with widgets that work here.`,
            '',
            'Or write it yourself: see docs/config.md. dash reloads it when you save.',
          ].join('\n'),
        },
      },
    ],
  };
}
