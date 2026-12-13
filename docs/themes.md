# Themes

Every color dash draws comes from a theme. Pick one in the config:

```yaml
theme: dark
```

Run `dash themes` to see every theme with a sample of its colors, or
`dash themes --json` for each theme's full set of tokens.

Press `T` while dash runs to cycle through the themes. The choice lasts
for the session; the config is not changed.

## Built-in themes

| Theme           | Colors                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `default`       | The 16 ANSI colors only, so it follows your terminal's color scheme (Rex, Herdr, iTerm2, ...). |
| `dark`          | Soft pastel hex colors for a dark background.                                                  |
| `light`         | Deeper hex colors that keep their contrast on a light background.                              |
| `high-contrast` | Bright ANSI colors and bold borders.                                                           |

Hex colors are reduced to the nearest 256 or 16 colors on terminals without
truecolor support.

## Custom themes

Put a theme file in the `themes/` folder next to your config file, for
example `~/.config/dash/themes/night.yaml`. The file name is the theme name.
YAML (`.yaml`, `.yml`) and JSON (`.json`) both work.

```yaml
# ~/.config/dash/themes/night.yaml
extends: dark # start from another theme; without extends, from default
accent: '#f5c2e7'
borderFocused: '#f5c2e7'
priority:
  urgent: '#ff5f87'
borderStyle: double
```

Only the tokens you set change; the rest come from the theme it extends. A
custom theme can extend a built-in or another custom theme. A file named after
a built-in (`dark.yaml`) replaces it; inside it, `extends: dark` means the
built-in dark.

dash reloads a theme within a second or two of you saving it. A broken theme
file is reported with its file, line and token, and the last good look stays
on screen.

See [examples/themes/night.yaml](../examples/themes/night.yaml).

### Colors

A color is one of:

- a hex color: `'#89b4fa'` or `'#abc'` (quote it in YAML, since `#` starts a comment);
- an ANSI name: `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white`, `gray`,
  and the bright versions `brightRed` (or `redBright`), ...;
- an ANSI-256 index: a number from 0 to 255;
- `default`: the terminal's own color.

### Tokens

| Token                                   | Used for                                                       |
| --------------------------------------- | -------------------------------------------------------------- |
| `text`                                  | Widget text.                                                   |
| `muted`                                 | Secondary text: dates, hints, "Loading...".                    |
| `accent`                                | Highlights: the dash name, key names, the clock.               |
| `border`                                | Widget borders, header and footer rules.                       |
| `borderFocused`                         | The focused widget's border and title.                         |
| `title`                                 | Titles of widgets that are not focused.                        |
| `selectionFg`, `selectionBg`            | A selected row inside a widget.                                |
| `success`, `warning`, `error`, `info`   | States; `error` colors config problems and failed widgets.     |
| `priority.urgent` ... `priority.low`    | Issue priorities (`urgent`, `high`, `medium`, `low`).          |
| `status.working` ... `status.attention` | Agent and job states (`working`, `idle`, `done`, `attention`). |
| `borderStyle`                           | `round`, `single`, `double`, `bold` or `none`.                 |

With `borderStyle: none` widgets have no border; the focused widget's title is
marked with `▸`.

## One widget's colors

A widget can change tokens for itself only:

```yaml
widgets:
  - id: alerts
    type: text
    position: { col: 0, row: 0 }
    options: { text: Deploy frozen }
    theme:
      text: '#f38ba8'
      borderStyle: double
```

## No colors

When `NO_COLOR` or `FORCE_COLOR=0` is set (or with `--no-color`), dash uses no colors at all.
The focused widget gets a heavier border (bold, or double when the theme's
borders are already bold) and an inverse title, so focus is still clear.

`FORCE_COLOR=1`, `2` or `3` forces 16, 256 or truecolor output, for example when the terminal does
not say what it supports, or for `dash themes` piped into another program.
