import { z } from 'zod';

export const ACTION_KINDS = ['tab', 'split'] as const;
export const DIRECTIONS = ['right', 'left', 'above', 'below'] as const;

/** One named action from the config. String fields may hold `{{placeholders}}`. */
export const actionSchema = z.strictObject({
  kind: z.enum(ACTION_KINDS),
  /** The tab's name. An open tab with this name is shown instead of opening another. */
  name: z.string().min(1).optional(),
  cwd: z
    .string({
      error: (issue) =>
        issue.input === null
          ? "a bare ~ is empty in YAML: write '~' (in quotes) for your home folder"
          : undefined,
    })
    .min(1)
    .optional(),
  /** The program to run, split into words like a shell would (but never run by one). */
  command: z.string().optional(),
  /** Where a split goes, next to dash's pane. */
  direction: z.enum(DIRECTIONS).optional(),
  /** Focus the new tab or pane (default); false keeps dash in front. */
  focus: z.boolean().default(true),
  /**
   * Text typed into the new pane's shell, followed by Enter. The shell reads it,
   * so it may not use {{placeholders}}: an item value such as a PR title would be
   * run as shell syntax. Values go in `command`, where each stays one argument.
   */
  send: z
    .string()
    .refine((text) => !/\{\{/.test(text), {
      message:
        'send is typed into a shell, so it cannot use {{placeholders}}; put values in command, where each stays one argument',
    })
    .optional(),
});

export type Action = z.infer<typeof actionSchema>;

/** Keys an action can be bound to: Enter, Space, or one printable character. */
export const ACTION_KEY = /^(enter|space|[!-~])$/;
