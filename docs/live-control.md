# Live control: dash beside your agent

`dash pane` opens dash in a pane next to the one you (or your AI agent) run it
from, and `dash ctl` drives a running dash: focus or zoom a widget, select a
story or PR, refresh, switch theme, show a note, or quit. `dash pane` needs
[Rex or Herdr](terminal-adapters.md). `dash ctl` works in any terminal: outside
them it drives the dash named with `--instance`, or the one started last.

## An agent's walkthrough

From a coding agent's pane, the agent runs the commands below. They assume a
config with a Linear board widget whose `id` is `board`, showing a story
`ENG-123`; with your own config, use the ids `dash ctl status` lists.

```sh
dash pane                                  # dash opens on the right; the keyboard stays with the agent
dash ctl status --json                     # what is on the dashboard
dash ctl zoom board                        # the Linear board over the whole dashboard
dash ctl select board ENG-123              # its card selected
dash ctl notify "ENG-123 is ready for review" --level success
dash ctl unzoom
dash ctl quit                              # dash exits, and its pane closes
```

Running `dash pane` again while dash is open beside the agent opens nothing: it
names the dash already there.

## dash pane

```
dash pane [--right|--left|--below|--above|--tab] [--size <percent>] [--focus] [--new]
```

| Flag                                                | What it does                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `--right` (default), `--left`, `--below`, `--above` | Where the new pane goes, next to yours.                                         |
| `--tab`                                             | A new tab instead of a pane.                                                    |
| `--size <percent>`                                  | The new pane's share of the space, 10 to 90. Default: half.                     |
| `--focus`                                           | Move the keyboard to dash. By default it stays in your pane.                    |
| `--new`                                             | Open another dash even if one already runs in this window (Rex) or tab (Herdr). |

The new dash uses the same `--config`, `--projects` and `--terminal` you gave
`dash pane`. With `--json` it prints:

```json
{ "outcome": "opened", "instance": "d-7f3a", "pane": "t12", "placement": "right", "started": true }
```

`outcome` is `reused` when dash was already beside you; then `placement` is
`null`. `started` is false when the new dash took more than 5 seconds to come
up. A `note` says what the terminal could not do as asked, such as a size
Herdr did not apply. Outside Rex and Herdr, `dash pane` exits with 1.

In Herdr, a pane on the left or above is made by splitting right or below and
swapping the two panes, and `--size` moves the border a little, measures it,
then moves it the rest of the way.

## dash ctl

```
dash ctl <command> [args] [--instance <id>] [--json]
```

| Command                 | What it does                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`                  | The running dashboards: id, terminal, pane, window or tab, start time.                                                                                                                   |
| `status`                | The widgets with their type, title and state (`loading`, `ready`, `empty`, `error`, `needs`, or `too_small` when its cell cannot show it), the focused and zoomed widget, and the theme. |
| `focus <widget>`        | Focus a widget, by its `id` in the config.                                                                                                                                               |
| `zoom [widget]`         | Show one widget over the whole dashboard (default: the focused one).                                                                                                                     |
| `unzoom`                | Back to the grid.                                                                                                                                                                        |
| `select <widget> <key>` | Focus the widget and select a row: a Linear id (`ENG-123`), a PR (`acme/api#42`), or a project id. Keys after it act on that row.                                                        |
| `refresh [widget]`      | Reload one widget's data, or every widget's.                                                                                                                                             |
| `theme <name>`          | Switch the theme for this session, as `T` does.                                                                                                                                          |
| `reload`                | Read the config, projects and themes again, as `R` does.                                                                                                                                 |
| `notify <text>`         | A note above the status line. `--level` is `info` (the default), `success`, `warning` or `error`; `--ttl 30s` sets how long it shows (default 10 s, at most 24 h).                       |
| `quit`                  | Quit, as `q` does. In Rex and Herdr the pane closes.                                                                                                                                     |

`dash ctl` talks to the dash in your window (Rex) or tab (Herdr), else the one
started last; `--instance <id>` picks another. With none running, it exits
with 1 and suggests `dash pane`. A widget id it does not know, a key not in
the list, or a bad argument also exit with 1, and `--json` gives the error's
`code` (such as `unknown_widget`, `not_found`, `no_instance`).

## Zoom

`z` in dash zooms the focused widget to the whole dashboard, and `z` or `Esc`
brings the grid back. While zoomed, the widget keeps the focus; the others go
on loading, hidden.

## Privacy and safety

Each dash listens on a Unix socket in a folder only you can open (mode 0700):
`$XDG_RUNTIME_DIR/dash`, or `~/.cache/dash/run` on macOS (`DASH_RUNTIME_DIR`
picks another; `dash pane` sets it for the dash it opens). It never opens a
network port. A command cannot name a program to run or a file to change: it
can only do what dash's keys do. That includes what a widget does to load
its data, so `refresh` may run the same queries as `r` (such as `git` in the
projects widget's folders). Notes are shown as plain text, with escape sequences
and other control characters removed, and at most 500 characters.
