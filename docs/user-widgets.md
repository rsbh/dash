# Your own widgets

dash loads widgets you write yourself, next to your config, and uses them like the built-in ones:
`type: oncall` in `config.yaml` once `widgets/oncall/widget.js` is there. Your coding agent can
write one too: the dash skill has a recipe for it.

```sh
dash widgets new oncall      # a working widget to start from
$EDITOR ~/.config/dash/widgets/oncall/widget.js
dash widgets check oncall    # load it and draw it, with its fixture, as text
```

Then add it to `config.yaml`:

```yaml
widgets:
  - id: oncall
    type: oncall
    position: { col: 0, row: 0 }
    refresh: 1m
    options: { command: ['uptime'] }
```

A running dashboard loads the widget again when you save it, and shows a problem in its error
banner instead of the widget.

## Where they live

The `widgets/` folder next to the config file in use: `~/.config/dash/widgets/` (or
`$XDG_CONFIG_HOME/dash/widgets/`), or beside the file `--config` names.

```text
widgets/
  dash-widget.d.ts        # the API's types, written by dash widgets new
  oncall/
    widget.js             # the widget
    fixture.json          # what dash widgets check draws it with
```

- One folder per widget. Its name is the widget's `type`: kebab-case, such as `on-call`, and not a
  built-in type (`dash widgets` lists those).
- Folders whose names start with `_` or `.` are skipped: `_draft/` is a good place for a widget you
  are not done with.

## The file

`widget.js` is plain JavaScript, an ES module with no build step. It imports nothing: its default
export is a function, which dash calls with its widget API, and which returns the widget:

```js
// @ts-check
/** @type {import('../dash-widget').UserWidgetModule} */
export default ({ defineWidget, h, Box, Text, z, useTheme }) =>
  defineWidget({
    api: 1,
    type: 'hello',
    title: 'Hello',
    description: 'Says hello',
    platforms: ['darwin', 'linux'],
    requires: {},
    options: z.strictObject({
      name: z.string().default('you').describe('Who to greet'),
    }),
    example: { position: { col: 0, row: 0 }, options: { name: 'dash' } },
    Component: ({ options }) => {
      const ui = useTheme();
      return h(Box, null, h(Text, { color: ui.color.accent }, `hello ${options.name}`));
    },
  });
```

Elements are made with `h(type, props, ...children)` (React's `createElement`) instead of JSX:
`h(Text, { bold: true }, 'hi')` is `<Text bold>hi</Text>`. The `// @ts-check` and `@type` lines
let an editor check the file against `dash-widget.d.ts`.

The definition has the fields of a built-in widget (see
[CONTRIBUTING.md](../CONTRIBUTING.md#4-write-it)), plus `api`:

| Field                                                         | What it is                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `api`                                                         | The API version the widget is written for: `1`                          |
| `type`                                                        | The folder's name                                                       |
| `title`, `description`                                        | The frame's title, and one line for `dash widgets`                      |
| `platforms`                                                   | `['darwin', 'linux']`, or the one it works on                           |
| `requires`, `requiresFor`                                     | Programs (`bins`), environment variables (`env`) and terminals it needs |
| `options`                                                     | A zod schema; describe every field with `.describe('…')`                |
| `example`                                                     | A config entry for it; `dash widgets check` validates it                |
| `data`                                                        | `(options, ctx) => ({ load(signal) })`: loads the data, through `ctx`   |
| `Component`                                                   | `({ options, data, size, focused, ctx }) => element`                    |
| `refresh`, `minSize`, `isEmpty`, `keyHints`, `capturesArrows` | As for a built-in widget                                                |

## The API

What dash passes to your function, version 1:

| Name                              | What it is                                                               |
| --------------------------------- | ------------------------------------------------------------------------ |
| `api`                             | `1`                                                                      |
| `h`, `Fragment`                   | React's `createElement` and `Fragment`                                   |
| `Box`, `Text`                     | Ink's layout and text components                                         |
| `z`                               | zod 4, for the options schema                                            |
| `useTheme()`                      | The theme: `ui.color.text`, `.muted`, `.accent`, `.success`, `.error`, … |
| `ResourceView`                    | Draws loading, empty and error, and calls back with the data when ready  |
| `useState`, `useEffect`, `useRef` | React's hooks                                                            |
| `defineWidget`                    | Returns the definition it is given                                       |

They are dash's own copies, so hooks work as in a built-in widget. `data`'s `ctx` has `exec`
(run a program, no shell), `fetch` and `env`; the component's `ctx` has `openUrl`, `copy` and
`openTab`. The full types are in `dash-widget.d.ts`.

A widget that needs a newer API than your dash offers is not loaded, with "update dash".

## Rules

- **Reach programs and the network through `ctx`**: `ctx.exec` and `ctx.fetch`, never your own
  `fetch` or child processes. dash then times them out, and `dash widgets check` never runs them.
- **Colors come from the theme** (`useTheme()`), so the widget follows the person's theme and
  `NO_COLOR`.
- **Credentials go in environment variables** listed in `requires.env`, never in options: the
  config is a file people share.
- **Load in `data`, draw in `Component`.** dash shows loading, empty and error for you
  (`ResourceView`), refreshes on `r` and on `refresh:`, and never draws a widget smaller than
  `minSize`.

## Checking a widget

`dash widgets check [type]` loads your widgets (or the one named) without a terminal and, for each:

- reports why it did not load, if it did not;
- validates its `example` and its `fixture.json` options;
- draws it once in its frame, at 60×12 cells (`--size 40x8` for another), with `fixture.json`'s
  `data` as what `load` returned, and prints that.

It exits with 1 when any widget has a problem. `--json` gives each widget's `ok`, `problems` and
`rendered` text. `fixture.json` is:

```json
{ "options": { "command": ["uptime"] }, "data": ["10:42  up 3 days"] }
```

`dash widgets` lists your widgets beside the built-in ones, and the ones that did not load with
their problem; `dash doctor` warns about those too.

## When something is wrong

A widget that does not load (a syntax error, an exception, a built-in type, a bad example) is left
out, and the rest of the dashboard runs. If the config uses it, the config's error banner names
the widget's file and the problem, and the last good layout stays on screen until you fix and save
it. A widget that throws while drawing shows its error in its own frame.

## Trust

A user widget runs inside dash, with your permissions, like any program you install. dash loads
widgets only from your own config folder: read a widget before you put it there.
