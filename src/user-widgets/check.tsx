/**
 * `dash widgets check`: loads the user widgets and draws each once with its
 * fixture, as text, without a terminal, so whoever wrote the widget (often a
 * coding agent) can see what it draws. No data source runs: the fixture is
 * the data.
 */
import { renderToString } from 'ink';
import { fixtureOptions, previewCtx, previewData, WidgetPreview } from '../devkit/preview.js';
import { builtinThemes } from '../theme/builtins.js';
import { ThemeProvider } from '../theme/context.js';
import type { AnyWidgetDef, Size } from '../widgets/types.js';
import { loadUserWidgets, USER_WIDGET_FIXTURE, type UserWidget } from './load.js';

/** The outer size a widget is drawn at, frame included, unless asked for another. */
export const CHECK_SIZE: Size = { w: 60, h: 12 };

export type WidgetCheck = {
  type: string;
  /** The widget's file. */
  file: string;
  ok: boolean;
  problems: string[];
  /** The widget drawn with its fixture, when it got that far. */
  rendered?: string;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Draws one loaded widget with its fixture at `size`: the text, or the problems. */
export function drawWidget(
  widget: UserWidget,
  size: Size,
  monochrome = true,
): { rendered?: string; problems: string[] } {
  const { def, fixture } = widget;
  if (def.data && fixture?.data === undefined) {
    return {
      problems: [
        `it has a data source, so ${USER_WIDGET_FIXTURE} needs "data": what load would return`,
      ],
    };
  }
  let options: unknown;
  try {
    options = fixtureOptions(def, fixture);
  } catch (error) {
    return { problems: [messageOf(error)] };
  }
  const problems: string[] = [];
  let rendered: string | undefined;
  try {
    rendered = renderToString(
      <ThemeProvider name="default" theme={builtinThemes.get('default')!} monochrome={monochrome}>
        <WidgetPreview
          def={def as AnyWidgetDef}
          options={options}
          data={previewData(def, 'data', fixture)}
          size={size}
          ctx={previewCtx(def.type)}
          onError={(error) => problems.push(`it threw while drawing: ${error.message}`)}
        />
      </ThemeProvider>,
      { columns: size.w },
    );
  } catch (error) {
    problems.push(`it threw while drawing: ${messageOf(error)}`);
  }
  return { rendered, problems };
}

/** Checks the user widgets in `dir`, or the one named `only`. */
export async function checkUserWidgets(
  dir: string,
  options: { only?: string; size?: Size; builtins?: readonly AnyWidgetDef[] } = {},
): Promise<WidgetCheck[]> {
  const loaded = await loadUserWidgets(dir, { only: options.only, builtins: options.builtins });
  const checks: WidgetCheck[] = loaded.problems.map((p) => ({
    type: p.type,
    file: p.file,
    ok: false,
    problems: [p.message],
  }));
  for (const widget of loaded.widgets) {
    const { rendered, problems } = drawWidget(widget, options.size ?? CHECK_SIZE);
    checks.push({
      type: widget.def.type,
      file: `${widget.folder}/widget.js`,
      ok: problems.length === 0,
      problems,
      rendered,
    });
  }
  return checks.toSorted((a, b) => a.type.localeCompare(b.type));
}

/** The checks as text: each widget, ✓ or ✗, its problems, then what it drew. */
export function formatChecks(checks: readonly WidgetCheck[]): string {
  return checks
    .map((c) => {
      const lines = [`${c.ok ? '✓' : '✗'} ${c.type}  ${c.file}`];
      for (const problem of c.problems) lines.push(`  ${problem}`);
      if (c.rendered !== undefined) lines.push(c.rendered);
      return lines.join('\n');
    })
    .join('\n\n');
}
