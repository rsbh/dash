<!-- Generated from src/widgets/projects/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Projects

Your projects, from the projects file next to your config
(`~/.config/dash/projects.yaml`), each with the git branch its folder is on.
Press Enter to jump to the project's tab, or to open one in its folder. See
[the projects file](../../../docs/projects.md) for how to write it.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: projects
    type: projects
    position: { col: 0, row: 0 }
```

<!-- example:end -->

## Options

<!-- options:start -->

| Option | Type           | Default | Description                                                 |
| ------ | -------------- | ------- | ----------------------------------------------------------- |
| `tags` | list of string | `[]`    | Only projects with one of these tags. Empty: every project. |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Programs on PATH: `git`

<!-- requires:end -->

## Each row

The project's name and tags, and on the right its folder's current branch,
or what is wrong with the folder (`! folder not found`, `! not a git repo`).

## Keys

- `j`/`k` or the arrows move.
- Enter shows the tab named after the project's `id`, or opens a new tab with
  that name in the project's folder (in Rex or Herdr).
- `/` filters by name, id or tag as you type. Enter keeps the filter, Esc
  clears it.

Bound actions (`actions:` on the widget) get the placeholders `{{id}}`,
`{{name}}`, `{{repo}}`, `{{path}}` and `{{branch}}`.

## Notes

- Saving the projects file updates the list. If the saved file has a problem,
  the previous list stays and a banner says what is wrong.
- With no projects yet, the widget says to run `dash projects add` in a
  repository.
