<!-- Generated from src/widgets/clock/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Clock

The time and date, in your time zone or any other. It updates every 10 seconds,
or every second with `seconds: true`.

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

| Option     | Type    | Default | Description                                                              |
| ---------- | ------- | ------- | ------------------------------------------------------------------------ |
| `hour24`   | boolean |         | Show 13:05 instead of 1:05 PM. Defaults to the locale's preference.      |
| `seconds`  | boolean | `false` | Show seconds, updated every second.                                      |
| `timeZone` | string  |         | IANA time zone, such as Europe/Berlin. Defaults to the system time zone. |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Nothing else: no programs, keys or terminal.

<!-- requires:end -->

## Notes

- With `timeZone`, the date also follows that zone, so near midnight it can
  differ from your own.
- It needs at least 8 × 1 cells inside its frame; smaller, it shows "too small".
