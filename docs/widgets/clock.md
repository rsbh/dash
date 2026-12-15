<!-- Generated from src/widgets/clock/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Clock

The time and date, in your time zone or any other, and optionally the time in
more zones, such as UTC. It updates every 10 seconds, or every second with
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

| Option     | Type           | Default | Description                                                                          |
| ---------- | -------------- | ------- | ------------------------------------------------------------------------------------ |
| `hour24`   | boolean        |         | Show 13:05 instead of 1:05 PM. Defaults to the locale's preference.                  |
| `seconds`  | boolean        | `false` | Show seconds, updated every second.                                                  |
| `timeZone` | string         |         | IANA time zone, such as Europe/Berlin. Defaults to the system time zone.             |
| `zones`    | list of string | `[]`    | More time zones, one line each under the date, such as [UTC, Asia/Tokyo]. At most 6. |

<!-- options:end -->

## More time zones

`zones` adds a line per zone under the date, with the same `hour24` and
`seconds` settings:

```yaml
options:
  zones: [UTC, Asia/Tokyo]
```

```
     14:05
Tuesday, 15 December 2026

UTC    08:35
Tokyo  17:35
```

A zone that is already on the next day, or still on the previous one, shows
`+1` or `-1` after its time.

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Nothing else: no programs, keys or terminal.

<!-- requires:end -->

## Notes

- With `timeZone`, the date also follows that zone, so near midnight it can
  differ from your own.
- It needs at least 8 × 1 cells inside its frame; smaller, it shows "too small".
  Each zone needs one more row (and one for the gap above them); in a shorter
  frame the last lines are cut off.
