import { defineWidget } from '../types.js';
import { createSource } from './data.js';
import { optionsSchema } from './options.js';
import { LIST_HINTS, Projects } from './widget.js';

export default defineWidget({
  type: 'projects',
  title: 'Projects',
  description: 'Your projects with their git branch; Enter opens or shows a tab in one',
  platforms: ['darwin', 'linux'],
  requires: { bins: ['git'] },
  options: optionsSchema,
  example: { position: { col: 0, row: 0 } },
  data: createSource,
  isEmpty: (data) => data.rows.length === 0,
  Component: Projects,
  keyHints: LIST_HINTS,
  capturesArrows: true,
  minSize: { w: 16, h: 1 },
});
