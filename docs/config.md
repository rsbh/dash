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

Without a config file, dash shows a default layout (a clock and a welcome note) that says where to
create one.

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

## `grid`

| Field     | Type                       | Default | Meaning                                         |
| --------- | -------------------------- | ------- | ----------------------------------------------- |
| `columns` | number, or list of weights | —       | `4` means 4 equal columns; `[1, 2, 1]` weights. |
| `rows`    | number, or list of weights | —       | The same, for rows.                             |
| `gap`     | number (0–4)               | `0`     | Empty cells between widgets.                    |

### How sizes are worked out

The grid fills the space between the header and the footer. Each column gets a share of the width
in proportion to its weight (equal columns all have weight 1), after the gaps are taken out. Shares
are rounded to whole cells so that they always add up to the full width; the cells left over by
rounding go to the columns with the largest remainders. Rows work the same way with the height.

For example, `columns: 4` on a 120-column terminal gives four columns of 30 cells, and `rows: [1, 2]`
makes the second row twice as tall as the first, give or take one cell.

Each widget is drawn in a frame: the border takes one cell on each side and the title takes one
line. A widget that does not fit in its area shows "too small" instead.

## `widgets`

A list of widgets, drawn in the order given. That order is also the Tab order.

| Field      | Type     | Default         | Meaning                                                        |
| ---------- | -------- | --------------- | -------------------------------------------------------------- |
| `id`       | string   | —               | Unique name: letters, digits, `-` and `_`.                     |
| `type`     | string   | —               | The widget type, such as `clock` or `text`.                    |
| `title`    | string   | the type's name | Shown at the top of the frame.                                 |
| `position` | object   | —               | Where the widget goes; see below.                              |
| `refresh`  | duration | none            | How often a data widget reloads: `30s`, `5m`, `1h` or `500ms`. |
| `options`  | object   | `{}`            | Settings for this widget type; see the widget's section.       |
| `theme`    | object   | none            | Theme tokens for this widget only; see [themes.md](themes.md). |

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

### `clock`

The local time and date.

| Option     | Default           | Meaning                                |
| ---------- | ----------------- | -------------------------------------- |
| `hour24`   | your locale's     | `true` for 13:05, `false` for 1:05 PM. |
| `seconds`  | `false`           | Show seconds.                          |
| `timeZone` | the system's zone | An IANA zone such as `Europe/Berlin`.  |

### `text`

Text you write in the config.

| Option  | Default | Meaning             |
| ------- | ------- | ------------------- |
| `text`  | —       | The text to show.   |
| `align` | `left`  | `left` or `center`. |

## Keys

| Key                     | Action                                              |
| ----------------------- | --------------------------------------------------- |
| `Tab`, `Shift+Tab`      | Focus the next or previous widget, in config order. |
| `h` `j` `k` `l`, arrows | Focus the nearest widget in that direction.         |
| `r`                     | Reload the focused widget's data.                   |
| `R`                     | Reload the config file.                             |
| `T`                     | Next theme, for this session only.                  |
| `q`, `Esc`, `Ctrl+C`    | Quit.                                               |

Other keys go to the focused widget. A widget that uses the arrow keys itself, such as a list, gets
`h` `j` `k` `l` and the arrows; then only `Tab` and `Shift+Tab` move focus. The footer shows the
focused widget's own keys.

## Errors

Every problem names the file, the line when known, and the field. For example:

```
~/.config/dash/config.yaml:16: widgets[2].type: unknown widget type "weather". Known types: clock, text
```

If dash starts with a broken config, it shows these errors instead of the grid. Fix the file and
save it, and dash picks it up.
