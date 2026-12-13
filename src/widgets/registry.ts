import { widgetTypes } from './registry.gen.js';
import type { AnyWidgetDef } from './types.js';

/** Every widget type, from the generated registry (one per folder in src/widgets). */
export { widgetTypes };

export function widgetType(type: string, types = widgetTypes): AnyWidgetDef | undefined {
  return types.find((w) => w.type === type);
}
