import { z } from 'zod';
import { builtinThemes } from '../theme/builtins.js';
import { tokenOverridesSchema, type TokenOverrides } from '../theme/tokens.js';
import type { AnyWidgetDef } from '../widgets/types.js';

/** `90`, `90s`, `5m`, `1h` or `500ms` → milliseconds. A bare number is seconds. */
export function parseDuration(value: string | number): number | undefined {
  if (typeof value === 'number') return value > 0 ? value * 1000 : undefined;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(value.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[
    (match[2] ?? 's') as 'ms' | 's' | 'm' | 'h'
  ];
  const ms = amount * unit;
  return ms > 0 ? ms : undefined;
}

const tracks = z.union([
  z.number().int().min(1).max(48),
  z.array(z.number().positive()).min(1).max(48),
]);

export const gridSchema = z.strictObject({
  columns: tracks,
  rows: tracks,
  gap: z.number().int().min(0).max(4).default(0),
});

const positionSchema = z.strictObject({
  col: z.number().int().min(0),
  row: z.number().int().min(0),
  colSpan: z.number().int().min(1).default(1),
  rowSpan: z.number().int().min(1).default(1),
});

const widgetSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, 'use letters, digits, - and _ (for example prs or my-board)'),
  type: z.string(),
  title: z.string().optional(),
  position: positionSchema,
  refresh: z
    .union([z.string(), z.number()])
    .optional()
    .refine((v) => v === undefined || parseDuration(v) !== undefined, {
      message: 'use a duration such as 30s, 5m or 1h',
    }),
  options: z.unknown().optional(),
  /** Token overrides that apply only inside this widget. */
  theme: tokenOverridesSchema.optional(),
});

export type GridConfig = z.infer<typeof gridSchema>;
export type Position = z.infer<typeof positionSchema>;

export type WidgetConfig = {
  id: string;
  type: string;
  title?: string;
  position: Position;
  refreshMs?: number;
  /** Parsed by the widget type's optionsSchema. */
  options: unknown;
  theme?: TokenOverrides;
};

export type DashConfig = { theme?: string; grid: GridConfig; widgets: WidgetConfig[] };

export function trackCount(spec: GridConfig['columns']): number {
  return typeof spec === 'number' ? spec : spec.length;
}

/**
 * The config schema for a set of widget types. Beyond the shape, it checks
 * duplicate ids, unknown types (listing the known ones), each widget's
 * options against its type, and placement: out of bounds and overlaps.
 */
export function buildConfigSchema(
  widgetTypes: readonly AnyWidgetDef[],
  themeNames: readonly string[] = [...builtinThemes.keys()],
) {
  const byType = new Map(widgetTypes.map((w) => [w.type, w]));
  const known = [...byType.keys()].toSorted().join(', ');

  return z
    .strictObject({
      theme: z.string().optional(),
      grid: gridSchema,
      widgets: z.array(widgetSchema).default([]),
    })
    .superRefine((config, ctx) => {
      if (config.theme !== undefined && !themeNames.includes(config.theme)) {
        ctx.addIssue({
          code: 'custom',
          path: ['theme'],
          message: `unknown theme "${config.theme}". Available themes: ${themeNames.toSorted().join(', ')}`,
        });
      }

      const cols = trackCount(config.grid.columns);
      const rows = trackCount(config.grid.rows);
      const firstIndex = new Map<string, number>();
      const owner = new Map<string, string>();

      config.widgets.forEach((widget, index) => {
        const at = (...path: (string | number)[]) => ['widgets', index, ...path];

        const previous = firstIndex.get(widget.id);
        if (previous !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: at('id'),
            message: `duplicate widget id "${widget.id}" (also used by widgets[${previous}])`,
          });
        } else {
          firstIndex.set(widget.id, index);
        }

        const def = byType.get(widget.type);
        if (!def) {
          ctx.addIssue({
            code: 'custom',
            path: at('type'),
            message: `unknown widget type "${widget.type}". Known types: ${known}`,
          });
        } else {
          const parsed = def.optionsSchema.safeParse(widget.options ?? {});
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              ctx.addIssue({
                code: 'custom',
                path: at('options', ...(issue.path as (string | number)[])),
                message: issue.message,
              });
            }
          }
        }

        const { col, row, colSpan, rowSpan } = widget.position;
        if (col + colSpan > cols) {
          ctx.addIssue({
            code: 'custom',
            path: at('position'),
            message: `widget "${widget.id}" exceeds the grid width: col ${col} + colSpan ${colSpan} > ${cols} columns`,
          });
        }
        if (row + rowSpan > rows) {
          ctx.addIssue({
            code: 'custom',
            path: at('position'),
            message: `widget "${widget.id}" exceeds the grid height: row ${row} + rowSpan ${rowSpan} > ${rows} rows`,
          });
        }
        const overlaps = new Set<string>();
        for (let r = row; r < Math.min(row + rowSpan, rows); r++) {
          for (let c = col; c < Math.min(col + colSpan, cols); c++) {
            const key = `${c},${r}`;
            const other = owner.get(key);
            if (other !== undefined && other !== widget.id) overlaps.add(other);
            else owner.set(key, widget.id);
          }
        }
        for (const other of overlaps) {
          ctx.addIssue({
            code: 'custom',
            path: at('position'),
            message: `widgets "${other}" and "${widget.id}" overlap`,
          });
        }
      });
    })
    .transform((config): DashConfig => ({
      theme: config.theme,
      grid: config.grid,
      widgets: config.widgets.map((w) => ({
        id: w.id,
        type: w.type,
        title: w.title,
        position: w.position,
        refreshMs: w.refresh === undefined ? undefined : parseDuration(w.refresh),
        options: byType.get(w.type)?.optionsSchema.safeParse(w.options ?? {}).data,
        theme: w.theme as TokenOverrides | undefined,
      })),
    }));
}
