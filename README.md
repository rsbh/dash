# dash

A terminal home screen: a grid of widgets (pull requests, reviews, stories, open tabs) that can drive
Rex and Herdr: open tabs, split panes and start coding agents.

> **Status:** early. This first version is the app shell; widgets come next.

## Install

On macOS or Linux, with the installer (no Node needed):

```sh
curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh
```

or with Homebrew:

```sh
brew install rsbh/tap/dash
```

or with npm, on Node.js 24 or newer:

```sh
npm i -g @rsbh/dash
```

Then `dash doctor` checks the install and the tools dash works with. The installer is a short
shell script: [read it](install.sh) first if you like. See [docs/install.md](docs/install.md) for
its options, updates and uninstalling.

## Requirements

- macOS or Linux
- [Node.js](https://nodejs.org) 24 or newer for the npm package (the installer and Homebrew need none)
- [Bun](https://bun.com) 1.5 or newer to develop it

## Development

```sh
bun install
bun run dev          # run from source and restart on changes
bun run build        # bundle to dist/ (runs on Node)
bun run start        # run the built app with Node
```

| Command                | What it does                                              |
| ---------------------- | --------------------------------------------------------- |
| `bun test`             | run the tests                                             |
| `bun run typecheck`    | type-check with `bun check`                               |
| `bun run lint`         | lint with `bun lint`                                      |
| `bun run format`       | format with `bun fmt`                                     |
| `bun run format:check` | check formatting without writing                          |
| `bun run generate`     | regenerate the widget registry, subcommand lists and docs |
| `bun run new-widget`   | create a widget folder from the template                  |
| `bun run widget:dev`   | preview one widget with fixture data                      |

Adding a widget is one folder in `src/widgets/`: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Using dash

Start with `dash init`. It finds your terminal, coding agents, tokens (`GITHUB_TOKEN`,
`LINEAR_API_KEY`) and the git repositories in `~/code`, `~/projects` and `~/src`. Then it writes
`~/.config/dash/config.yaml` and `projects.yaml`, using only widgets that work on this machine. It
asks before replacing a file and keeps a backup of the old one. `dash init --yes` skips the
questions, and `dash init --print` shows the files without writing them.

Then run `dash` in an interactive terminal to open the dashboard. Change its widgets and grid in
`~/.config/dash/config.yaml`; see [docs/config.md](docs/config.md) and
[examples/config.yaml](examples/config.yaml).

| Key                  | Action |
| -------------------- | ------ |
| `q`, `Esc`, `Ctrl+C` | quit   |

The mouse works too: click a widget or a row to select it, click it again (or double-click) to act
on it, and click a key in the footer. `mouse: false` in the config or `dash --no-mouse` turns it
off; see [docs/config.md](docs/config.md#clicks-and-the-wheel).

`dash --help` lists the commands and options, and `dash --version` prints the version. See
[docs/cli.md](docs/cli.md) for every command, the `--json` output, and exit codes.

Colors come from a theme: `theme: dark` in the config, `T` to cycle themes while
dash runs, and `dash themes` to list them. See [docs/themes.md](docs/themes.md) for
custom themes.

`dash widgets` lists the widgets and whether this machine has what each one needs;
[docs/widgets](docs/widgets/README.md) has a page per widget. To make your own, run
`dash widgets new <type>`, or ask your coding agent: see
[docs/user-widgets.md](docs/user-widgets.md).

Your projects (name, GitHub repository and folder) live in
`~/.config/dash/projects.yaml`. `dash projects add` in a repository adds it,
`dash projects` lists them, and `dash open <project>` jumps to its tab. See
[docs/projects.md](docs/projects.md).

From a coding agent's pane, `dash pane` opens dash beside it, and `dash ctl` drives it:
`dash ctl zoom board`, `dash ctl select board ENG-123`, `dash ctl notify "done"`. See
[docs/live-control.md](docs/live-control.md).

To keep dash one key away, `dash setup herdr --panel left` docks it beside your Herdr tabs,
`dash setup herdr --home` makes a home view you switch to, and `dash setup rex` keeps a `home`
tab first in Rex. See [docs/home-screen.md](docs/home-screen.md).

To teach your AI agent all of this, run `dash skill install`: Claude Code then knows how to show
your dashboard, start work, and change your config. `dash skill` prints the same guide for any
other agent; see [docs/agent-guide.md](docs/agent-guide.md).

### dash and the system `dash` shell

Many systems already have a shell called `dash` (`/bin/dash`), and scripts call it by name. To keep
them working, the `dash` command checks how it was called:

- Shell-style calls go to the system shell, unchanged: `dash -c '...'`, any short option such as
  `-e` or `+x`, `dash script.sh`, piped input (`echo 'echo hi' | dash`), and scripts that start with
  `#!/usr/bin/env dash`. Output, exit codes and signals are exactly those of `/bin/dash`.
- Everything else opens the dashboard: plain `dash` in a terminal, and long options such as
  `--help`.

To start the interactive shell itself, run `/bin/dash` or `dash -i`.

## Contributing

Widgets are the easiest place to start: `bun run new-widget <type>` gives you a working one to
edit, and CI checks the rest. See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
