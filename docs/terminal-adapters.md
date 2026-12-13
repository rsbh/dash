# Terminal adapters

dash drives the terminal it runs in through an adapter: a small object that
turns "open a tab", "split this pane" or "focus that tab" into the terminal's
own CLI calls. Widgets and actions only see the adapter, so a new terminal
needs no widget changes.

| Adapter | Detected by      | CLIs                                    |
| ------- | ---------------- | --------------------------------------- |
| `rex`   | `REX_BLOCK`      | `rex`                                   |
| `herdr` | `HC_TERMINAL_ID` | `herdr-app` (window), `hc` (terminals)  |
| `none`  | anything else    | none: every operation says it needs one |

## The interface

`src/terminal/types.ts`:

```ts
interface TerminalAdapter {
  id: 'rex' | 'herdr' | 'none';
  supports: { tab; split; send; focus; list; rename; close: boolean };
  openTab(o: { name?; cwd?; argv?; focus? }): Promise<PaneRef>;
  split(o: { direction?; cwd?; argv?; focus? }): Promise<PaneRef>; // beside dash's pane
  send(pane, text): Promise<void>; // types text and presses Enter
  focus(tabOrPane): Promise<void>; // in any session or space
  listTabs(): Promise<TabInfo[]>; // every session or space
  findTab(name): Promise<TabInfo | undefined>;
  renameTab(tab, name): Promise<void>;
  closeTab(tab): Promise<void>;
}
```

Refs (`PaneRef`, `TabRef`) carry the terminal's own IDs and are only read by
the adapter that made them.

## Adding an adapter

1. **Detect it.** Add a detector to `DETECTORS` in `src/terminal/detect.ts`, such
   as `{ id: 'tmux', detect: (env) => Boolean(env.TMUX) }`. Order matters: the
   innermost multiplexer should come first.
2. **Name its CLIs.** Add each binary to `BINARIES` in `src/terminal/exec.ts`
   with the places it is installed when it is not on PATH.
3. **Write the adapter** in `src/terminal/<id>.ts`. Build each call as an
   argument list in an exported `<id>Args` object, so tests can snapshot it.
   Call the CLI only through the `Exec` you are given: it runs `execFile`
   (never a shell) with a 5 second timeout and turns failures into
   `TerminalError`s with a readable message.
4. **Keep values out of option parsing.** Put options before `--` and values
   (names, text, programs) after it, or in a JSON argument. A tab name such as
   `--evil` must not become a flag.
5. **Declare what works** in `supports`. Actions that need something
   unsupported are disabled in the footer, with the reason.
6. **Register it**: add its id to `ADAPTER_IDS` in `src/terminal/types.ts` and a
   case to `createAdapter` (`src/terminal/index.ts`). The config's
   `terminal.adapter`, the `--terminal` flag and the help text all read
   `ADAPTER_IDS`, so they accept the new id with no other change.
7. **Test it** against recorded JSON from the real CLI (see
   `test/fixtures/terminal/`), and run the manual check: a tab and a split
   running `echo ok`, and an action with `focus: false` that leaves dash
   focused.
