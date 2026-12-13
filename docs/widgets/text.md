<!-- Generated from src/widgets/text/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Note (`text`)

Shows text you write in the config: a to-do list, a reminder, the keys you
bound. Save the config and it updates at once.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: text
    type: text
    title: Today
    position: { col: 0, row: 0, colSpan: 2 }
    options:
      text: |-
        - Review open pull requests
        - Ship the widget grid
```

<!-- example:end -->

## Options

<!-- options:start -->

| Option  | Type               | Default  | Description                                                  |
| ------- | ------------------ | -------- | ------------------------------------------------------------ |
| `text`  | string             | required | The text to show. Use a YAML block (`\|`) for several lines. |
| `align` | `left` or `center` | `"left"` | `center` centers the text both ways in the widget.           |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Nothing else: no programs, keys or terminal.

<!-- requires:end -->

## Notes

- Long lines wrap to the widget's width; text past the bottom is cut off.
