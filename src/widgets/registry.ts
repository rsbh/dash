import clock from './clock/index.js';
import text from './text/index.js';
import type { AnyWidgetDef } from './types.js';

/** Every built-in widget type. Static imports keep bundles and binaries working. */
export const widgetTypes: readonly AnyWidgetDef[] = [clock, text];

export function widgetType(type: string, types = widgetTypes): AnyWidgetDef | undefined {
  return types.find((w) => w.type === type);
}
