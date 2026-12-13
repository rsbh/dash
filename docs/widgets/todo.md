<!-- Generated from src/widgets/todo/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Todo

A to-do list on your home screen. Each item is to do, doing or done, and the list
lives in a JSON file on your machine: no account, no service.

## Keys

While the widget has focus:

| Key         | What it does                                       |
| ----------- | -------------------------------------------------- |
| `j` `k` ↑ ↓ | move between items                                 |
| `space`     | next status: to do → doing → done → to do          |
| `a`         | add an item: type it, Enter to save, Esc to cancel |
| `e`         | edit the selected item                             |
| `d` `d`     | delete the selected item (press d twice)           |

While you type, every key goes into the text (`q` does not quit); Ctrl+U clears it.
Actions bound on this widget get the selected item as `{{id}}`, `{{text}}` and
`{{status}}`.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: todo
    type: todo
    position: { col: 0, row: 0, rowSpan: 2 }
```

<!-- example:end -->

## Options

<!-- options:start -->

| Option     | Type    | Default | Description                                                                                                  |
| ---------- | ------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `file`     | string  |         | The JSON file the list lives in. Defaults to todo.json in the dash config folder (~/.config/dash/todo.json). |
| `showDone` | boolean | `true`  | Show finished items, at the bottom of the list.                                                              |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Nothing else: no programs, keys or terminal.

<!-- requires:end -->

## The file

```json
{
  "items": [
    {
      "id": "a1b2c3d4",
      "text": "Ship the widget",
      "status": "doing",
      "created": "2026-12-13T09:00:00.000Z"
    }
  ]
}
```

- `status` is `todo`, `doing` or `done`. Finished items are shown last.
- Each `id` must be unique: a file where two items share one is reported and
  left alone.
- The file is created when you add the first item, and you can edit it by hand.
- Several dash windows on this machine can share one file: each change takes a
  lock (`todo.json.lock`) and reads the file again first, so no change is lost.
  A lock left by a dash that crashed on this machine is cleared on its own; if
  dash says the file is busy and no dash is running, remove the lock file.
  Keeping the file in a folder synced between machines is not safe: two
  machines changing it at once can overwrite each other.
- dash sees changes made elsewhere when it loads the list again: press `r`, or
  set `refresh` on the widget (for example `refresh: 5s`).
- If the file is not valid JSON, the widget shows why and leaves the file alone.
- `file` may be a symbolic link: changes go to the file it points to, and the
  link stays.
