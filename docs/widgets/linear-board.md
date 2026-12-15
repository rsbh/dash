<!-- Generated from src/widgets/linear-board/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Linear

Your Linear issues as a board: a column per workflow state, such as Todo and
In Progress, with the most urgent issues at the top. Pick what to work on next
from the home screen, then start it in a new tab on the issue's branch.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: linear-board
    type: linear-board
    position: { col: 0, row: 0, colSpan: 2 }
    options:
      cycle: current
      columns:
        - Todo
        - In Progress
```

<!-- example:end -->

This board shows your issues in the current cycle (sprint) that are in Todo or
In Progress, in that order.

## Options

<!-- options:start -->

| Option           | Type                    | Default            | Description                                                                                                                                      |
| ---------------- | ----------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `columns`        | list of string          |                    | Workflow states to show, in this order, matched by name ignoring case (such as [Todo, In Progress]). Default: every unstarted and started state. |
| `cycle`          | `current` or `any`      | `"any"`            | current: only issues in their team's active cycle (sprint). any: every cycle.                                                                    |
| `assignee`       | `me` or `any` or string | `"me"`             | Whose issues: me (the API key’s user), any, or a user’s email                                                                                    |
| `teams`          | list of string          | `[]`               | Only these teams, by key (such as ENG). Empty: every team.                                                                                       |
| `project`        | string                  |                    | Only issues in the project with this name                                                                                                        |
| `labels`         | list of string          | `[]`               | Only issues that have all of these labels                                                                                                        |
| `limitPerColumn` | whole number            | `10`               | Cards per column at most; the rest show as +N more                                                                                               |
| `apiKeyEnv`      | string                  | `"LINEAR_API_KEY"` | The environment variable holding your Linear personal API key                                                                                    |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Environment variables: `LINEAR_API_KEY`

<!-- requires:end -->

## API key

The widget reads a Linear personal API key from `LINEAR_API_KEY`, never from the
config: dash refuses an `apiKey` or `token` option. To make a key, open Linear,
go to Settings → Account → Security & access → Personal API keys, and create
one. A read-only key is enough. Then add it to your shell profile and restart
dash:

```sh
export LINEAR_API_KEY=lin_api_…
```

To keep several keys (a work and a personal workspace), put each in its own
variable and name it with `apiKeyEnv`, such as `apiKeyEnv: WORK_LINEAR_KEY`. The
key is only sent to `api.linear.app`.

## Which issues

- **Columns:** `columns` lists workflow states by name, in board order, matched
  ignoring case across every team on the board. Without it, the board shows
  every unstarted and started state (such as Todo, In Progress and In Review)
  in Linear's order. A name that no team has shows a warning above the board.
- **Sprint:** `cycle: current` keeps the issues in each team's active cycle.
- **Who:** `assignee` is `me` (the key's user) by default; `any` shows everyone's
  issues, and an email shows that person's.
- **Where:** `teams` (team keys such as `ENG`), `project` (by name) and `labels`
  (an issue needs all of them) narrow it down.
- **How many:** each column shows `limitPerColumn` cards; the rest show as
  `+N more`. dash asks for at most 250 issues per refresh, so on a bigger board
  the counts are a lower bound.

## Each card

A priority marker (`!` urgent, `↑` high, `·` medium, `↓` low, blank for none), the
identifier and the title. Cards are ordered by priority, then most recently
updated first. In a column narrower than 16 cells, cards show the identifier
only. Without a UTF-8 locale the markers are `!`, `^`, `-` and `v`.

## Keys

When the board has focus: `h`/`l` or ←/→ move between columns, `j`/`k` or ↑/↓
between cards, `s` [starts work](../start-work.md) on the issue (its
branch, in the right project, with a coding agent in a new tab), `o` opens the
issue in the browser and `y` copies its identifier.
`r` refreshes; Tab still moves to the next widget. The selection stays on the
same issue across refreshes, even when it moves to another column.

## Actions

Keys bound under `actions` run on the selected issue, with the placeholders
`{{identifier}}`, `{{title}}`, `{{url}}`, `{{branch}}` (Linear's suggested git
branch name), `{{state}}` and `{{team}}`. This one starts work on an issue: Enter
opens a tab in your project named after the issue and switches to its branch.

```yaml
actions:
  start:
    kind: tab
    name: '{{identifier}}'
    cwd: ~/code/app
    command: git switch -c {{branch}}

widgets:
  - id: linear
    type: linear-board
    position: { col: 0, row: 0, colSpan: 2 }
    options: { cycle: current }
    actions: { enter: start }
```

## Errors

A missing key names the variable to set. A rejected key, a rate limit or a
network failure shows in the widget, and the other widgets carry on. After a
rate limit, dash does not ask Linear again until the limit resets. The board
refreshes every 2 minutes (`refresh`, at least `30s`) and on `r`. With no
matching issues it says "No issues match".
