import { defineWidget } from '../types.js';
import { createSource } from './data.js';
import { optionsSchema } from './options.js';
import { LIST_HINTS, TerminalTabs } from './widget.js';

export default defineWidget({
  type: 'terminal-tabs',
  title: 'Tabs',
  description:
    'Every tab in Rex or Herdr, by session or space, with its program and agent status; show, rename or close one',
  platforms: ['darwin', 'linux'],
  requires: { adapters: ['rex', 'herdr'] },
  options: optionsSchema,
  example: { position: { col: 0, row: 0 }, refresh: '5s' },
  refresh: { default: '5s', min: '2s' },
  data: createSource,
  isEmpty: (data) => data.rows.length === 0,
  Component: TerminalTabs,
  keyHints: LIST_HINTS,
  capturesArrows: true,
  minSize: { w: 16, h: 2 },
});
