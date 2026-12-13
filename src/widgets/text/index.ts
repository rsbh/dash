import { defineWidget } from '../types.js';
import { optionsSchema } from './options.js';
import { TextWidget } from './widget.js';

export default defineWidget({
  type: 'text',
  title: 'Note',
  description: 'A note: any text you write in the config',
  author: 'rsbh',
  platforms: ['darwin', 'linux'],
  requires: {},
  options: optionsSchema,
  example: {
    position: { col: 0, row: 0, colSpan: 2 },
    title: 'Today',
    options: { text: '- Review open pull requests\n- Ship the widget grid' },
  },
  Component: TextWidget,
});
