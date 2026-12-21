import { z } from 'zod';
import { ACTION_KEY, actionSchema, type Action } from '../actions/schema.js';
import type { BinaryPaths } from '../terminal/exec.js';
import { ADAPTER_SETTINGS, type AdapterSetting } from '../terminal/types.js';
import { builtinThemes } from '../theme/builtins.js';
import { tokenOverridesSchema, type TokenOverrides } from '../theme/tokens.js';
import type { AnyWidgetDef } from '../widgets/types.js';
import {
  agentsSchema,
  resolveStartWork,
  startWorkSchema,
  type StartWorkConfig,
} from '../start-work/config.js';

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

const refreshMs = (refresh: string | number | undefined) =>
  refresh === undefined ? undefined : parseDuration(refresh);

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
  /** Keys bound to actions while this widget has focus: `{ enter: checkout, s: tests }`. */
  actions: z.record(z.string(), z.string()).optional(),
});

/** Which terminal to drive, and where its CLIs are when they are not on PATH. */
export const terminalSchema = z.strictObject({
  adapter: z
    .enum(ADAPTER_SETTINGS, { error: `use one of: ${ADAPTER_SETTINGS.join(', ')}` })
    .default('auto'),
  bin: z
    .strictObject({ rex: z.string().min(1), herdrApp: z.string().min(1), hc: z.string().min(1) })
    .partial()
    .optional(),
});

export type TerminalConfig = { adapter: AdapterSetting; bin?: BinaryPaths };

const ACTION_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

export type GridConfig = z.infer<typeof gridSchema>;
export type Position = z.infer<typeof positionSchema>;

export type WidgetConfig = {
  id: string;
  type: string;
  title?: string;
  position: Position;
  refreshMs?: number;
  /** Parsed by the widget type's options schema. */
  options: unknown;
  theme?: TokenOverrides;
  /** Action names by key (`enter`, `space` or one character). */
  actions?: Readonly<Record<string, string>>;
};

export type DashConfig = {
  theme?: string;
  terminal: TerminalConfig;
  actions: Readonly<Record<string, Action>>;
  grid: GridConfig;
  widgets: WidgetConfig[];
  /** Coding agents and the start-work flow, with defaults filled in. */
  startWork: StartWorkConfig;
  /** Whether dash looks for a newer release once a day. */
  updates: UpdatesConfig;
  /** Whether clicks and the wheel act in dash (on by default). */
  mouse: boolean;
};

export type UpdatesConfig = { check: boolean };

/** `updates.check: false` turns the daily check for a newer release off. */
export const updatesSchema = z
  .strictObject({ check: z.boolean().default(true) })
  .default({ check: true });

/** Keys dash itself uses, which an action cannot take. */
const RESERVED_KEYS = new Set(['q', 'r', 'R', 'T', 'z']);
const ARROW_KEYS = new Set(['h', 'j', 'k', 'l']);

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
  /** User widgets that did not load, by type: why, reported instead of "unknown type". */
  brokenTypes: ReadonlyMap<string, string> = new Map(),
) {
  const byType = new Map(widgetTypes.map((w) => [w.type, w]));
  const known = [...byType.keys()].toSorted().join(', ');

  return z
    .strictObject({
      theme: z.string().optional(),
      terminal: terminalSchema.default({ adapter: 'auto' }),
      actions: z
        .record(
          z.string().regex(ACTION_NAME, 'use letters, digits, - and _ for action names'),
          actionSchema,
        )
        .default({}),
      grid: gridSchema,
      widgets: z.array(widgetSchema).default([]),
      agents: agentsSchema.optional(),
      startWork: startWorkSchema.optional(),
      updates: updatesSchema,
      mouse: z.boolean().default(true),
    })
    .superRefine((config, ctx) => {
      resolveStartWork(config.agents, config.startWork, (path, message) =>
        ctx.addIssue({ code: 'custom', path, message }),
      );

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
        const broken = def ? undefined : brokenTypes.get(widget.type);
        if (broken !== undefined) {
          ctx.addIssue({ code: 'custom', path: at('type'), message: broken });
        } else if (!def) {
          ctx.addIssue({
            code: 'custom',
            path: at('type'),
            message: `unknown widget type "${widget.type}". Known types: ${known}`,
          });
        } else {
          const min = def.refresh?.min === undefined ? undefined : parseDuration(def.refresh.min);
          const configured =
            widget.refresh === undefined ? undefined : parseDuration(widget.refresh);
          if (min !== undefined && configured !== undefined && configured < min) {
            ctx.addIssue({
              code: 'custom',
              path: at('refresh'),
              message: `${def.type} refreshes at most every ${def.refresh!.min}: use ${def.refresh!.min} or more`,
            });
          }
          const parsed = def.options.safeParse(widget.options ?? {});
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

        for (const [key, action] of Object.entries(widget.actions ?? {})) {
          const problem = !ACTION_KEY.test(key)
            ? `"${key}" is not a key: use enter, space or one character`
            : RESERVED_KEYS.has(key) || (ARROW_KEYS.has(key) && !def?.capturesArrows)
              ? `"${key}" is used by dash itself; pick another key`
              : !Object.hasOwn(config.actions, action)
                ? `unknown action "${action}". ${
                    Object.keys(config.actions).length === 0
                      ? 'Define it under actions:'
                      : `Defined actions: ${Object.keys(config.actions).toSorted().join(', ')}`
                  }`
                : undefined;
          if (problem) ctx.addIssue({ code: 'custom', path: at('actions', key), message: problem });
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
      startWork: resolveStartWork(config.agents, config.startWork),
      updates: config.updates,
      mouse: config.mouse,
      theme: config.theme,
      terminal: config.terminal,
      actions: config.actions,
      grid: config.grid,
      widgets: config.widgets.map((w) => ({
        id: w.id,
        type: w.type,
        title: w.title,
        position: w.position,
        refreshMs: refreshMs(w.refresh ?? byType.get(w.type)?.refresh?.default),
        options: byType.get(w.type)?.options.safeParse(w.options ?? {}).data,
        theme: w.theme as TokenOverrides | undefined,
        actions: w.actions,
      })),
    }));
}
