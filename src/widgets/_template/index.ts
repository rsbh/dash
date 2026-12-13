import { defineWidget } from '../types.js';
import { createSource } from './data.js';
import { optionsSchema } from './options.js';
import { MyWidget } from './widget.js';

export default defineWidget({
  type: 'my-widget',
  title: 'My widget',
  description: 'A list of items from a JSON address',
  author: 'your-github-handle',
  platforms: ['darwin', 'linux'],
  // Programs (bins), environment variables (env) and terminals (adapters) it needs.
  requires: {},
  options: optionsSchema,
  example: { position: { col: 0, row: 0 }, options: { limit: 5 } },
  data: createSource,
  Component: MyWidget,
  minSize: { w: 10, h: 1 },
});
