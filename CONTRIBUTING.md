# Contributing to dash

Thanks for helping. Most contributions are widgets, and a widget is one folder:
you add `src/widgets/<type>/`, and nothing else needs editing by hand. This guide
takes you from a fresh clone to a pull request.

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Setup

You need macOS or Linux, [Bun](https://bun.com) 1.5 or newer, and Node.js 24 or
newer (dash runs on Node).

```sh
git clone https://github.com/rsbh/dash.git
cd dash
bun install
bun test            # everything should pass before you change anything
bun run dev         # run dash from source; it restarts when you save
```

| Command              | What it does                                                      |
| -------------------- | ----------------------------------------------------------------- |
| `bun test`           | all tests, including the widget contract checks                   |
| `bun run typecheck`  | type-check                                                        |
| `bun run lint`       | lint (also catches literal colors)                                |
| `bun run format`     | format the code                                                   |
| `bun run generate`   | regenerate the widget registry, the subcommand lists and the docs |
| `bun run new-widget` | create a widget from the template                                 |
| `bun run widget:dev` | preview one widget with fixture data                              |

CI runs all of these on macOS and Linux. Run them before you push and the PR
will be green.

## Add a widget

### 1. Generate it

```sh
bun run new-widget weather
```

This creates `src/widgets/weather/`, a working list widget, and regenerates the
registry and docs, so `type: weather` already works in a config. The type is
kebab-case and is also the folder name. The command refuses a type that exists.

### 2. Know the folder

| File              | What goes in it                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `index.ts`        | `defineWidget({ … })`: the type, title, description, what it needs (`requires`), platforms, an example config entry |
| `options.ts`      | the options schema (zod); every option needs `.describe('…')`                                                       |
| `data.ts`         | the data source: `load(signal)` returns the widget's data (optional)                                                |
| `widget.tsx`      | the Ink component that draws it                                                                                     |
| `fixtures/*.json` | sample `options` and `data`, for tests and the playground                                                           |
| `widget.test.tsx` | its tests                                                                                                           |
| `README.md`       | what it shows and why; the options, example and requirements sections are generated                                 |

How it fits together: dash checks `requires`, calls your data source (through
`ctx`, see below), and passes the result to your component as `data`: loading,
ready, empty or error. `ResourceView` in `src/widgets/use-resource.tsx` draws the
loading, empty and error states for you.

### 3. See it

```sh
bun run widget:dev weather                    # 60×20, first fixture
bun run widget:dev weather --fixture default --size 40x12
```

It shows the widget alone with fixture data, no accounts needed, and reloads when
you save. Keys: `f` next fixture, `l` loading, `m` empty, `e` error, `s` tiny
(10×3), `t` next theme (and no colors), `q` quit. Every state should look right.

### 4. Write it

- **Options** (`options.ts`): describe every one. The docs table comes from the
  schema. Give defaults where you can.
- **Data** (`data.ts`): reach the outside world only through `ctx`:
  `ctx.exec('gh', ['pr', 'list', '--json', 'number'])`, `ctx.fetch(url)`, `ctx.env`,
  `ctx.adapter`. Pass `signal` on, so a reload cancels the old request. Check
  the shape of what comes back (zod is handy) and throw an `Error` with a clear
  message when it is wrong; dash shows it in the widget.
- **Component** (`widget.tsx`): draw within `size` (the inner size in cells). Take
  colors from `useTheme()` only. Use `useWidgetInput` for keys, `ctx.setKeyHints`
  for the footer, and `ctx.setSelection` so actions can use the selected item.
- **Mouse** (optional): `useWidgetMouse((event, { pressEnter }) => …)` gets
  clicks, double-clicks and wheel turns over the widget, focused or not, at
  `event.x`, `event.y` inside its content area (0, 0 is the first cell of the
  first line). dash focuses the widget on a click before the handler runs.
  `pressEnter()` acts as Enter, bound actions included. Enter arrives a moment
  later as a key: `pressEnter(still)` drops it if `still()` is false by then
  (the row it was meant for is no longer selected, say). A list can use
  `useListMouse({ rowAt, selected, select, step, ignore })` instead: a click
  selects a row, a click on the selected row or a double-click presses Enter
  (only if that row is still selected when Enter is read), and the wheel moves
  the selection.
- **Fixtures**: one per interesting case (`default.json`, `busy.json`, …), each
  `{ "options": { … }, "data": … }`. `data` is what `load` returns.
- **Tests** (`widget.test.tsx`): render with `renderWidget(def, { fixture })` from
  `src/devkit/harness.tsx`, and test the data source with
  `fixtureContext({ exec: { … }, fetch: { … } })` from `src/devkit/fixtures.ts`.
  Tests never reach the network or run programs: a plain `fetch` fails, and so
  does the real `ctx`.
- **README**: say what the widget shows and why someone wants it, then run
  `bun run generate` to fill in the options, example and requirements.

### 5. Check it

```sh
bun test src/widgets/weather test/contract
bun run generate && bun run typecheck && bun run lint
```

The contract checks (`test/contract/`) run for every widget folder. They check
that:

- the folder has every file above and at least one fixture;
- the metadata is complete and `type` matches the folder;
- every option is described, and none looks like a secret (`token`, `apiKey`,
  `secret`, `password`);
- the example is a valid config entry, and the fixtures fit the options;
- the code reaches programs and the network only through `ctx`;
- it renders data (each fixture), loading, empty and error at 80×20 and 10×3,
  with and without colors, without crashing or React warnings, and with no
  color outside the theme.

Each failure names the widget and what to fix.

### 6. Open the PR

Commit the widget folder and the generated files (`src/widgets/registry.gen.ts`,
`docs/widgets/`). If another widget lands first and the registry conflicts, rebase
and run `bun run generate`.

## Conventions

- **Colors** come from the theme (`useTheme().color.…`), never literals. Lint
  enforces it.
- **No secrets in options.** Configs get shared and committed. Credentials come
  from environment variables listed in `requires.env`, such as `LINEAR_API_KEY`.
- **Data** comes from CLIs the user already has (`gh`, `git`), listed in
  `requires.bins`, or from HTTPS APIs. Never scrape, and never write to a service
  without the user pressing a key for it.
- **Requirements** are declared, not assumed. A widget whose requirements are not
  met shows what is missing and how to fix it; it never errors.
- **Keep it small.** A widget should start fast and stay quiet: poll no more often
  than its `refreshMs`, and do the work in `load`, not on render.
- **Writing:** plain, short sentences in UI text, docs and errors. An error says
  what went wrong and what to do.

## Dependencies

dash keeps its dependencies few. Prefer what is already there (Ink, React, zod,
yaml) and Node's standard library. A new runtime dependency needs a note in the
PR: what it does, why the existing ones are not enough, its size, and its
license (MIT-compatible). Dev dependencies are easier, but say why.

## Commits and pull requests

- PR titles follow [Conventional Commits](https://www.conventionalcommits.org):
  `feat(widgets): add weather`, `fix(grid): keep focus after reload`,
  `docs: explain fixtures`. Commits in the PR can be anything; it is squashed.
- One change per PR. A new widget is one PR.
- Fill in the PR template's checklist.
- For a bug, add a test that fails without the fix.

## Other changes

Bigger changes (the grid, config format, terminal control, new commands) are
easier to land if you open an issue first and agree on the approach. Bug reports
and widget ideas go in [issues](https://github.com/rsbh/dash/issues/new/choose).
