import { defineWidget } from '../types.js';
import { createSource } from './data.js';
import { optionsSchema } from './options.js';
import { LIST_HINTS, Todo } from './widget.js';

export default defineWidget({
  type: 'todo',
  title: 'Todo',
  description: 'A to-do list with todo, doing and done, kept in a local JSON file',
  author: 'rsbh',
  platforms: ['darwin', 'linux'],
  requires: {},
  options: optionsSchema,
  example: { position: { col: 0, row: 0, rowSpan: 2 } },
  data: createSource,
  // An empty list still has a file to add to, so the widget draws it itself.
  isEmpty: () => false,
  Component: Todo,
  keyHints: LIST_HINTS,
  capturesArrows: true,
  minSize: { w: 12, h: 1 },
});
