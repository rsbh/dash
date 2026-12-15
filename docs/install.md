# Installing dash

dash runs on macOS and Linux, on Apple Silicon / ARM64 and Intel / x86-64. There are three ways to
install it. All three keep the system `dash` shell working: shell-style calls (`dash -c '…'`,
`dash script.sh`, piped input) still go to `/bin/dash`. See
[the README](../README.md#dash-and-the-system-dash-shell).

| Method    | Command                                                                                    | Needs               |
| --------- | ------------------------------------------------------------------------------------------ | ------------------- |
| Installer | `curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh \| sh` | curl or wget, tar   |
| Homebrew  | `brew install rsbh/tap/dash`                                                               | Homebrew            |
| npm       | `npm i -g @rsbh/dash`, or `npx @rsbh/dash` without installing                              | Node.js 24 or newer |

The installer and Homebrew install a standalone build that does not need Node. npm installs the
JavaScript package, which runs on your Node.

## Installer

```sh
curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh
```

The installer is attached to every release as `dash-installer.sh`, with that release's version
in it: the `latest` URL installs the latest release, and
`https://github.com/rsbh/dash/releases/download/v0.2.0/dash-installer.sh` installs 0.2.0. It
picks the archive for your machine, checks it against the release's `checksums.txt` (a mismatch
installs nothing), and installs:

- `~/.local/bin/dash`, the `dash` command (`$XDG_BIN_HOME/dash` when that is set)
- `~/.local/libexec/dash/dash`, the program it runs

If `~/.local/bin` is not on your PATH yet, the installer writes `~/.local/bin/env` (and
`env.fish`), which adds it, and sources that from `~/.profile`, your `~/.bashrc` and
`~/.bash_profile` if you have them, `~/.zshrc`, and fish's `conf.d`. Restart your shell, or run
`. ~/.local/bin/env`, to use dash right away.

| Option             | Environment variable    | Meaning                                                               |
| ------------------ | ----------------------- | --------------------------------------------------------------------- |
| `--no-modify-path` | `DASH_NO_MODIFY_PATH=1` | Leave shell startup files alone.                                      |
| `-q`, `--quiet`    |                         | Print only errors.                                                    |
|                    | `DASH_VERSION`          | The release to install, such as `0.2.0`.                              |
|                    | `DASH_INSTALL_DIR`      | Where `dash` goes. The program goes in `../libexec/dash/` from there. |

Options go after `sh -s --` when the script comes through a pipe:

```sh
curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh -s -- --no-modify-path
```

### Without the installer

Each release has one archive per platform (`dash-darwin-arm64.tar.gz`, `dash-darwin-x64.tar.gz`,
`dash-linux-x64.tar.gz`, `dash-linux-arm64.tar.gz`) and a `checksums.txt`. To install one by hand:

```sh
target=darwin-arm64   # or darwin-x64, linux-x64, linux-arm64
base=https://github.com/rsbh/dash/releases/latest/download
curl -fsSLO "$base/dash-$target.tar.gz"
curl -fsSLO "$base/checksums.txt"
# Unpacks only when the checksum matches (use sha256sum -c - on Linux without shasum):
grep " dash-$target.tar.gz\$" checksums.txt | shasum -a 256 -c - &&
  mkdir -p ~/.local &&
  tar -xzf "dash-$target.tar.gz" -C ~/.local   # bin/dash and libexec/dash/dash
```

Keep the two files together: `bin/dash` runs `../libexec/dash/dash`.

## Homebrew

```sh
brew install rsbh/tap/dash
```

The formula installs `dash` and declares a conflict with Homebrew's own `dash-shell` formula (the
dash shell, also a `dash` command). If you have that one installed, brew says so instead of
replacing it. macOS's `/bin/dash` is not from Homebrew and is not affected.

## npm

```sh
npm i -g @rsbh/dash
```

The package needs Node.js 24 or newer; npm warns on older versions. `npx @rsbh/dash` runs it
without a global install. Shell-style calls go straight to `/bin/dash` without starting Node, so
they are as fast as calling the shell directly.

## Check the install: `dash doctor`

```sh
dash doctor
```

doctor prints one line per check, and how to fix any that is not right:

- the dash version and how it was installed
- Node's version (npm installs)
- the system dash shell, and that `dash -c '…'` reaches it
- that `dash` on your PATH is this install
- whether your config and projects files are valid
- the tools dash works with: `rex`, `herdr-app`, `hc`, `claude` and `codex`
- the tokens it reads: `GITHUB_TOKEN` (and `GH_ENTERPRISE_TOKEN` when `GH_HOST` is set) and
  `LINEAR_API_KEY`

```
✓ dash         0.2.0, installed with Homebrew (/opt/homebrew/Cellar/dash/0.2.0/libexec/dash/dash)
✓ System dash  /bin/dash
✓ Shell guard  dash -c … runs /bin/dash
✓ PATH         `dash` runs /opt/homebrew/bin/dash
✓ Config       /Users/ana/.config/dash/config.yaml
✓ Projects     3 in /Users/ana/.config/dash/projects.yaml
· GitHub       GITHUB_TOKEN is not set: the PR widgets and dash start on a PR need it
               → export GITHUB_TOKEN=$(gh auth token) in your shell profile, or make a token at https://github.com/settings/tokens (repo scope for private repos), then restart dash
· Codex        codex not found: start work cannot use it
               → install Codex
```

`✓` passes, `·` is a note (something optional is missing), `!` is a warning, and `✗` is an error.
doctor exits with 1 when there is an error and 0 otherwise. `dash doctor --json` prints
`{ "ok": …, "checks": [{ "id", "name", "status", "detail", "fix" }] }`.

## Updates

Once a day, in the background, dash asks the npm registry for the latest version. If there is a
newer one, the right end of the footer shows how to upgrade, for example
`0.4.0 available: brew upgrade rsbh/tap/dash`. The check never slows dash down, and if it fails
(offline, say) nothing is shown. The answer is cached in `~/.cache/dash/update.json`
(`$XDG_CACHE_HOME/dash` when set).

To turn it off, set `updates.check: false` in the [config](config.md#updates), or
`DASH_NO_UPDATE_CHECK=1` in your environment: then dash makes no request at all.

| Installed with | Upgrade                       |
| -------------- | ----------------------------- |
| Homebrew       | `brew upgrade rsbh/tap/dash`  |
| Installer      | run the install command again |
| npm            | `npm i -g @rsbh/dash`         |

## Uninstall

| Installed with | Uninstall                                                                            |
| -------------- | ------------------------------------------------------------------------------------ |
| Homebrew       | `brew uninstall dash`, then `brew untap rsbh/tap` if unused                          |
| Installer      | `rm ~/.local/bin/dash && rm -r ~/.local/libexec/dash` (see below for another folder) |
| npm            | `npm uninstall -g @rsbh/dash`                                                        |

The installer puts two things side by side: `dash` in the install folder, and the program in
`libexec/dash` next to that folder (beside its real location, if the folder is a link). If you
installed with `DASH_INSTALL_DIR` or `XDG_BIN_HOME`, remove those instead, for example for
`DASH_INSTALL_DIR=/opt/tools/bin`:

```sh
rm /opt/tools/bin/dash && rm -r /opt/tools/libexec/dash
```

`dash doctor` shows where yours is. The `. "…/env"` lines the installer added to your shell's
startup files only add the folder to PATH: delete them, along with `env` and `env.fish` in that
folder, if nothing else uses them.

Your config and projects stay in `~/.config/dash/`; delete that folder too to remove everything.
