/** Values from the item the user selected in a widget, such as a PR's `number` and `branch`. */
export type ActionItem = Readonly<Record<string, string | number | boolean | undefined>>;

/** `{{name}}`, with optional spaces inside the braces. The one placeholder grammar. */
const PLACEHOLDER_SOURCE = String.raw`\{\{\s*([^{}\s]*)\s*\}\}`;
const PLACEHOLDER = new RegExp(PLACEHOLDER_SOURCE, 'g');

/** The length of the placeholder starting at `at` in `text`, or 0 when none starts there. */
export function placeholderAt(text: string, at: number): number {
  const sticky = new RegExp(PLACEHOLDER_SOURCE, 'y');
  sticky.lastIndex = at;
  return sticky.exec(text)?.[0].length ?? 0;
}

export class TemplateError extends Error {}

/** The placeholder names a template uses, in order. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((m) => m[1]!);
}

/** Fills `{{name}}` placeholders from the item. A missing field is an error naming it. */
export function fill(template: string, item: ActionItem): string {
  return template.replace(PLACEHOLDER, (_, name: string) => {
    const value = Object.hasOwn(item, name) ? item[name] : undefined;
    if (value === undefined) {
      throw new TemplateError(
        name === ''
          ? 'an empty {{}} placeholder'
          : `the selected item has no "${name}" for {{${name}}}`,
      );
    }
    return String(value);
  });
}
