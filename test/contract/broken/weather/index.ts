import { defineWidget } from '../../../../src/widgets/types.js';
import { optionsSchema } from './options.js';
import { Weather } from './widget.js';

/** A widget that breaks the contract on purpose; see broken.test.ts. */
export default defineWidget({
  type: 'forecast',
  title: 'Weather',
  description: 'Weather',
  author: 'someone',
  platforms: ['darwin', 'linux'],
  requires: {},
  options: optionsSchema,
  example: { position: { col: 0, row: 0 }, options: { city: 42 } },
  data: () => ({ load: () => Promise.resolve('sunny') }),
  Component: Weather,
});
