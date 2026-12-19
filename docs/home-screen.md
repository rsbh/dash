# dash as a home screen

`dash setup` keeps dash one key away. In Herdr it can be a panel docked beside your tabs or a
home view you switch to. In Rex it is a tab named `home`, kept first.

Setup never changes your own files. It reads your layout, makes new layouts with Herdr's own
commands, and prints the key bindings for you to add yourself. `--print` shows every command and
snippet without running anything:

```sh
dash setup herdr --panel left --print
```

## Herdr: a docked panel

```sh
dash setup herdr --panel left     # or right, or top
```

```
┌──────┬────────────┬──────────────────────────┐
│ side │ dash       │ your tabs                │
│ bar  │ (420 px)   │                          │
└──────┴────────────┴──────────────────────────┘
```

1. Starts dash in a Herdr terminal named `dash`, unless one is already running. It has no parent,
   so closing the pane you ran setup from does not end it. `--keep` brings it back after
   herdr-core restarts, as a shell: run `dash` in it. Setup again would reuse that shell, since
   it finds the terminal by name; to start over, `hc kill dash`, then run setup with `--force`.
2. Copies the layout Herdr shows now (say `my-main`) as `dash-panel` and switches to it.
   `my-main` is not changed.
3. In `dash-panel`, puts the dash terminal next to the tab area: 420 px wide on the left or
   right, or 300 px tall on top. Drag the border to resize it; Herdr remembers.

## Herdr: a home view

```sh
dash setup herdr --home
```

This makes `dash-home`, a copy of your layout where the tab area sits in a stack with dash: one
of them fills the space at a time. Setup prints these lines for `~/.config/herdr-app/keys.json`.
They work only while `dash-home` is shown:

```json
"layout:dash-home": {
  "cmd-shift-h": {"command":"layout.select","args":{"stack":"dash-home-stack","child":"dash"}},
  "cmd-shift-t": {"command":"layout.select","args":{"stack":"dash-home-stack","child":"main"}}
}
```

`cmd-shift-h` shows dash and `cmd-shift-t` brings your tabs back. `main` is the id of your
layout's tab area; setup prints the right one. Pick other keys if you like (`cmd-0`, for
example, already resets the zoom).

### How the layouts point at dash

A Herdr layout shows a terminal by its address (`{"terminal": "t12"}`), not by its name, so
setup looks up the `dash` terminal with `hc ls` and writes its address. If the `dash` terminal
ends and setup starts a new one, the old layout points at a terminal that is gone. Setup says
so; run it again with `--force` to rebuild the layout. It says the same when a setup layout has
no dash in it, as when an earlier setup stopped halfway.

`layout.set` changes whichever layout Herdr shows, so setup checks that its new layout is still
the one shown just before changing it, and stops if you switched away.

### Running setup again

- A running `dash` terminal is reused, never started twice.
- If `dash-panel` (or `dash-home`) exists, setup switches to it and changes nothing.
- `--force` rebuilds it from the layout shown now. Switch to your own layout first: setup will
  not build from `dash-panel` or `dash-home`.

### Undo

Switch back to your layout with `cmd-shift-l` (or `herdr-app do layout.switch '{"name":"my-main"}'`).
To remove everything:

```sh
rm ~/.config/herdr-app/layouts/dash-panel.json ~/.config/herdr-app/layouts/dash-home.json
hc kill dash
```

## Rex: a home tab

```sh
dash setup rex
```

1. Opens a tab named `home` running dash, in the session you run setup from (or Rex's default
   session from outside Rex), unless there already is one running dash. A `home` tab running
   something else is left alone: setup stops and asks you to close or rename it.
2. Moves it to position 1.
3. Prints a line for `~/.config/rex/init.lua`:

   ```lua
   rex.bind("ctrl+w>h", "client.tab.goto", { index = 1 }) -- dash home tab
   ```

   The key goes to the first tab, which is `home` as long as nothing is moved in front of it.
   Running setup again moves it back to the front. Reload the config with `ctrl+w r`, or
   `rex config reload`.

Rex has to be running: setup never starts a Rex server.

### Undo

Close the `home` tab, and remove the line from `init.lua` if you added it.

## When it can't

- Herdr's window or Rex is not reachable: exit 1, naming the one that was not found.
- Your layout has no tab area (a block showing `{"tab": "active"}`): setup stops instead of
  guessing where dash goes.
- iTerm2 and other terminals have no setup yet: run `dash` in a tab you keep open.
