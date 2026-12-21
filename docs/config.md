# Configuring dash

dash reads one config file that sets up the grid and the widgets in it.

## Where the file lives

dash looks in `$XDG_CONFIG_HOME/dash/`, or `~/.config/dash/` when `XDG_CONFIG_HOME` is not set, and
uses the first of these that exists:

1. `config.yaml`
2. `config.yml`
3. `config.json`

`dash --config <path>` uses another file instead. If that file does not exist, dash exits with code
1 and names it.

Without a config file, dash shows a default layout (a clock with UTC under the local time, and a
welcome note) that says where to create one. `dash init` writes a starter config with widgets that
work on this machine, and a projects file from your repositories; see [cli.md](cli.md#dash-init).

While dash runs, it watches the file and applies your changes within about a second of saving. If
the new version has a problem, the previous layout stays on screen and a red banner shows the
error. Press `R` to reload by hand.

## Example

[`examples/config.yaml`](../examples/config.yaml):

```yaml
grid:
  columns: [1, 2, 1]
  rows: 2

widgets:
  - id: clock
    type: clock
    position: { col: 0, row: 0 }
    options:
      hour24: true

  - id: today
    type: text
    title: Today
    position: { col: 1, row: 0, colSpan: 2 }
    options:
      text: |
        - Review open pull requests
        - Ship the widget grid
```

The same config in JSON:

```json
{
  "grid": { "columns": [1, 2, 1], "rows": 2 },
  "widgets": [
    {
      "id": "clock",
      "type": "clock",
      "position": { "col": 0, "row": 0 },
      "options": { "hour24": true }
    },
    {
      "id": "today",
      "type": "text",
      "title": "Today",
      "position": { "col": 1, "row": 0, "colSpan": 2 },
      "options": { "text": "- Review open pull requests\n- Ship the widget grid" }
    }
  ]
}
```

## `theme`

The name of a built-in or custom theme, such as `dark`. Defaults to `default`, which uses your
terminal's colors. See [themes.md](themes.md).

## `terminal`

dash can open tabs and splits in the terminal it runs in. It recognizes Rex (`REX_BLOCK` is set)
and Herdr (`HC_TERMINAL_ID` is set); in any other terminal, actions are shown as disabled. The
header shows which one dash found: `terminal: rex`, `terminal: herdr` or `terminal: none`.

```yaml
terminal:
  adapter: auto # or rex, herdr, none
  bin: # only when the CLIs are not on PATH or in the usual places
    rex: /Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex
    herdrApp: ~/.local/bin/herdr-app
    hc: ~/.local/bin/hc
```

`dash --terminal <auto|rex|herdr|none>` overrides `adapter` for one run, for example
`dash --terminal none` to see the dashboard as it looks in a plain terminal.

| Field          | Default | Meaning                                                                |
| -------------- | ------- | ---------------------------------------------------------------------- |
| `adapter`      | `auto`  | `auto` detects the terminal; `rex`, `herdr` or `none` forces one.      |
| `bin.rex`      | found   | The `rex` CLI. Otherwise dash looks on PATH, then inside Rex.app.      |
| `bin.herdrApp` | found   | The `herdr-app` CLI. Otherwise PATH, then `~/.local/bin`.              |
| `bin.hc`       | found   | The `hc` CLI (Herdr's terminals). Otherwise PATH, then `~/.local/bin`. |

Each terminal command has 5 seconds to finish. If it is missing, slow or fails, the status line
above the footer says what happened and dash keeps running.

## `actions`

Named actions that open a tab or split dash's pane. A widget binds keys to them (see `actions` in
[`widgets`](#widgets)).

```yaml
actions:
  checkout:
    kind: tab
    name: 'PR {{number}}'
    cwd: ~/code/app
    command: gh pr checkout {{number}}
  tests:
    kind: split
    direction: below
    command: bun test --watch
    focus: false
  dev:
    kind: tab
    name: dev server
    send: bun run dev # typed into the tab's shell, then Enter
```

| Field       | Default               | Meaning                                                                                                                                    |
| ----------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`      | —                     | `tab` or `split`.                                                                                                                          |
| `name`      | none                  | The tab's name. If a tab with this name is open anywhere, dash reuses it: it shows it, or with `focus: false` leaves it in the background. |
| `cwd`       | the terminal's folder | Where to start. `~/code` is under your home folder; write a lone home folder as `'~'` in quotes, because YAML reads a bare `~` as empty.   |
| `command`   | a shell               | The program to run, such as `gh pr checkout {{number}}`.                                                                                   |
| `direction` | `right`               | For a split: `right`, `left`, `above` or `below` of dash's pane.                                                                           |
| `focus`     | `true`                | Move to the new tab or pane. `false` keeps the keyboard in dash.                                                                           |
| `send`      | none                  | Text typed into the new shell, followed by Enter. No `{{placeholders}}`: the shell would read their values as code.                        |

`{{placeholders}}` in `name`, `cwd` and `command` are filled from the item selected in the
widget, such as a pull request's `number` or `branch`; each widget lists the fields it offers. If
the item lacks a field, the action does not run and the status line names it.

`command` is split into words like a shell would split it (quotes group words), but no shell runs
it: `;`, `|`, `$VAR` and `~` are passed on as they are. Each placeholder value stays inside its
word, so a branch named `x; rm -rf ~` reaches the program as one argument. Use
`command: sh -c '...'` when you want a shell.

## `agents` and `startWork`

The coding agents dash can start (`claude` and `codex` are built in) and how
start work picks the project and prepares the branch. All optional; see
[start-work.md](start-work.md).

## `updates`

Once a day dash checks for a newer release and shows how to upgrade at the right end of the footer.
See [install.md](install.md#updates).

```yaml
updates:
  check: false # never check
```

| Field   | Default | Meaning                                                 |
| ------- | ------- | ------------------------------------------------------- |
| `check` | `true`  | Look for a newer release once a day, in the background. |

`DASH_NO_UPDATE_CHECK=1` in the environment turns the check off too.

## `mouse`

dash reads the mouse while it runs: see [Clicks and the wheel](#clicks-and-the-wheel) for what a
click does.

```yaml
mouse: false # leave the mouse to the terminal
```

While dash reads the mouse, the terminal's own text selection needs a modifier: hold `Shift` while
dragging (`Option` in iTerm2 and Terminal.app on macOS). `mouse: false`, or `dash --no-mouse` for
one run, leaves the mouse to the terminal. A saved change applies without a restart.

## `grid`

| Field     | Type                       | Default | Meaning                                                                  |
| --------- | -------------------------- | ------- | ------------------------------------------------------------------------ |
| `columns` | number, or list of weights | —       | `4` means 4 equal columns; `[1, 2, 1]` weights.                          |
| `rows`    | number, or list of weights | —       | The same, for rows.                                                      |
| `gap`     | number (0–4)               | `0`     | Empty cells between widgets; with `0`, neighbours share one border line. |

### How sizes are worked out

The grid fills the space between the header and the footer. Each column gets a share of the width
in proportion to its weight (equal columns all have weight 1), after the gaps are taken out. Shares
are rounded to whole cells so that they always add up to the full width; the cells left over by
rounding go to the columns with the largest remainders. Rows work the same way with the height.

For example, `columns: 4` on a 120-column terminal gives four columns of 30 cells, and `rows: [1, 2]`
makes the second row twice as tall as the first, give or take one cell.

Each widget is drawn in a frame: the border takes one cell on each side, and the title sits in its
top edge (`╭─ Clock ───╮`). With no gap, widgets that touch share the border between them, joined
with `┬`, `├`, `┼` and the like. With `borderStyle: none` there is no border: the title takes a line
and a cell of space surrounds the widget. A widget that does not fit in its area shows "too small"
instead.

## `widgets`

A list of widgets, drawn in the order given. That order is also the Tab order.

| Field      | Type     | Default         | Meaning                                                                                                                                         |
| ---------- | -------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`       | string   | —               | Unique name: letters, digits, `-` and `_`.                                                                                                      |
| `type`     | string   | —               | The widget type, such as `clock` or `text` (see [widgets](widgets/README.md)).                                                                  |
| `title`    | string   | the type's name | Shown at the top of the frame.                                                                                                                  |
| `position` | object   | —               | Where the widget goes; see below.                                                                                                               |
| `refresh`  | duration | the type's      | How often a data widget reloads: `30s`, `5m`, `1h` or `500ms`. Some types have a default and a minimum (the GitHub ones: `2m`, at least `30s`). |
| `options`  | object   | `{}`            | Settings for this widget type; see the widget's section.                                                                                        |
| `theme`    | object   | none            | Theme tokens for this widget only; see [themes.md](themes.md).                                                                                  |
| `actions`  | object   | none            | Keys that run [actions](#actions) here: `{ enter: checkout }`.                                                                                  |

### `position`

| Field     | Default | Meaning                             |
| --------- | ------- | ----------------------------------- |
| `col`     | —       | First column, counted from 0.       |
| `row`     | —       | First row, counted from 0.          |
| `colSpan` | `1`     | How many columns the widget covers. |
| `rowSpan` | `1`     | How many rows the widget covers.    |

A widget must fit inside the grid, and two widgets may not cover the same cell. Both are reported
as errors that name the widgets involved.

## Widget types

Each widget type has a page in [widgets/](widgets/README.md) with its options, an example and
what it needs: [`clock`](widgets/clock.md), [`text`](widgets/text.md), [`todo`](widgets/todo.md),
[`github-prs`](widgets/github-prs.md) and [`github-reviews`](widgets/github-reviews.md). `dash widgets` lists
them all and shows whether this machine has what each one needs. A widget that is missing
something (a program, an environment variable, a terminal) says what and how to fix it in its
frame instead of loading.

Your own widgets, in `widgets/` next to the config, are types too: see
[user-widgets.md](user-widgets.md).

## Keys

| Key                     | Action                                              |
| ----------------------- | --------------------------------------------------- |
| `Tab`, `Shift+Tab`      | Focus the next or previous widget, in config order. |
| `h` `j` `k` `l`, arrows | Focus the nearest widget in that direction.         |
| `r`                     | Reload the focused widget's data.                   |
| `R`                     | Reload the config file.                             |
| `T`                     | Next theme, for this session only.                  |
| `z`                     | Zoom the focused widget to the whole body, or back. |
| `q`, `Esc`, `Ctrl+C`    | Quit (`Esc` unzooms first).                         |

A widget's `actions` keys (`enter`, `space` or one character) run their action while it has
focus. The keys above belong to dash and cannot be bound. The footer lists the bound keys; one
that the terminal cannot run is struck through with the reason, such as `needs Rex or Herdr`.

Other keys go to the focused widget. A widget that uses the arrow keys itself, such as a list, gets
`h` `j` `k` `l` and the arrows; then only `Tab` and `Shift+Tab` move focus. The footer shows the
focused widget's own keys.

## Clicks and the wheel

| Where                          | Click                               | Double-click                       |
| ------------------------------ | ----------------------------------- | ---------------------------------- |
| A widget                       | Focus it                            |                                    |
| A row in a list                | Focus the widget and select the row | Act on the row, as Enter does      |
| The selected row, when focused | Act on it, as Enter does            |                                    |
| A widget's title (top edge)    | Focus it                            | Zoom it to the whole body, or back |
| A key in the footer            | Press that key                      |                                    |

The lists are projects, todo, terminal tabs, my PRs, reviews and the Linear board. Enter does what
it does there: a bound `enter` action, the PR menu, or showing the tab. The wheel over a list moves
its selection, without moving the focus.

Clicks on the widgets wait while one takes text (a filter, a rename, a new todo) and while a dialog
or the PR menu is open; footer keys still work. In Rex and Herdr, clicks reach dash once its pane
has focus.

## Errors

Every problem names the file, the line when known, and the field. For example:

```
~/.config/dash/config.yaml:16: widgets[2].type: unknown widget type "weather". Known types: clock, text
```

If dash starts with a broken config, it shows these errors instead of the grid. Fix the file and
save it, and dash picks it up.
