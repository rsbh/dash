import { defineWidget } from '../types.js';
import { optionsSchema } from './options.js';
import { Clock } from './widget.js';

export default defineWidget({
  type: 'clock',
  title: 'Clock',
  description: 'The time and date, in any time zone',
  author: 'rsbh',
  platforms: ['darwin', 'linux'],
  requires: {},
  options: optionsSchema,
  example: { position: { col: 0, row: 0 }, options: { hour24: true } },
  Component: Clock,
  minSize: { w: 8, h: 1 },
});
