<!-- Generated from src/widgets/terminal-tabs/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Terminal tabs

Every tab open in Rex or Herdr, grouped by Rex session or Herdr space: its
name, the program in it, and, in Herdr, how its agent is doing. With several
agents and projects open, it shows what is running and which agent needs you,
and takes you there.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: terminal-tabs
    type: terminal-tabs
    position: { col: 0, row: 0 }
    refresh: 5s
```

<!-- example:end -->

## Options

<!-- options:start -->

| Option     | Type                | Default     | Description                                                               |
| ---------- | ------------------- | ----------- | ------------------------------------------------------------------------- |
| `group`    | `session` or `none` | `"session"` | `session`: tabs under their Rex session or Herdr space. `none`: one list. |
| `hideSelf` | boolean             | `true`      | Leave out dash's own tab.                                                 |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Terminal: Rex or Herdr

<!-- requires:end -->

## Notes

- Agent status comes from Herdr: `●` working, `!` needs input, `✓` done, `○`
  idle. Rex does not report it, so Rex tabs show only their program.
- Keys: Enter shows the tab (in another session, Rex shows it once its app is
  on that session), `n` renames it, `x` closes it after `y`, `/` filters by tab,
  group or program, and `r` refreshes.
- The list refreshes every 5 seconds (`refresh`, at least `2s`). dash's own tab
  is left out unless `hideSelf: false`.
- `dash ctl select <widget> <name>` selects a tab by its name.
- In a terminal other than Rex or Herdr, it says that it needs one of them.
