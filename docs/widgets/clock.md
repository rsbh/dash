<!-- Generated from src/widgets/clock/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Clock

The time and date, in your time zone or any other, and optionally the date and
time in more zones, such as UTC. It updates every 10 seconds, or every second with
`seconds: true`.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: clock
    type: clock
    position: { col: 0, row: 0 }
    options:
      hour24: true
```

<!-- example:end -->

## Options

<!-- options:start -->

| Option     | Type           | Default | Description                                                                                                                                    |
| ---------- | -------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `hour24`   | boolean        |         | Show 13:05 instead of 1:05 PM. Defaults to the locale's preference.                                                                            |
| `seconds`  | boolean        | `false` | Show seconds, updated every second.                                                                                                            |
| `timeZone` | string         |         | IANA time zone, such as Europe/Berlin. Defaults to the system time zone.                                                                       |
| `zones`    | list of string | `[]`    | More time zones, such as [UTC, Asia/Tokyo]: a YYYY/MM/DD HH:mm line for your own zone and each of these, in place of the date line. At most 6. |

<!-- options:end -->

## More time zones

`zones` shows the date and time in more zones, such as UTC. The date line
under the time gives way to one line per zone, starting with your own, each
as `YYYY/MM/DD HH:mm` in 24-hour time (with seconds when `seconds: true`):

```yaml
options:
  zones: [UTC, Asia/Tokyo]
```

```
          14:05

  Local  2026/12/15 14:05
  UTC    2026/12/15 08:35
  Tokyo  2026/12/15 17:35
```

Every line has its full date, so a zone that is already on the next day, or
still on the previous one, is plain to see. With `timeZone` set, the first line
is named after that zone instead of `Local`. The layout dash shows without a
config file uses `zones: [UTC]`.

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Nothing else: no programs, keys or terminal.

<!-- requires:end -->

## Notes

- With `timeZone`, the date also follows that zone, so near midnight it can
  differ from your own.
- It needs at least 8 × 1 cells inside its frame; smaller, it shows "too small".
  With `zones`, it needs a row for the gap, one for your own zone and one per
  zone; in a shorter frame the last lines are cut off.
