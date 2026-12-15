import { defineWidget } from '../types.js';
import { KEY_HINT } from './api.js';
import { createSource } from './data.js';
import { optionsSchema } from './options.js';
import { BOARD_HINTS, LinearBoard } from './widget.js';

export default defineWidget({
  type: 'linear-board',
  title: 'Linear',
  description: 'Your Linear issues as a board: a column per state, such as Todo and In Progress',
  platforms: ['darwin', 'linux'],
  requires: { env: ['LINEAR_API_KEY'] },
  // apiKeyEnv may name another variable.
  requiresFor: (options) => ({ env: [options.apiKeyEnv] }),
  fixHints: { LINEAR_API_KEY: KEY_HINT },
  options: optionsSchema,
  example: {
    position: { col: 0, row: 0, colSpan: 2 },
    options: { cycle: 'current', columns: ['Todo', 'In Progress'] },
  },
  // Linear allows plenty, but the board needs no more than this.
  refresh: { default: '2m', min: '30s' },
  data: createSource,
  // A warning (an unknown column) is worth showing even with no issues.
  isEmpty: (board) => board.warnings.length === 0 && board.columns.every((c) => c.total === 0),
  Component: LinearBoard,
  keyHints: BOARD_HINTS,
  capturesArrows: true,
  minSize: { w: 24, h: 3 },
});
