## What this changes

<!-- One or two sentences. For a new widget: what it shows and who it is for. -->

## How I checked it

<!-- Commands you ran, what you looked at in `bun run widget:dev` or in dash. -->

## Checklist

- [ ] The PR title follows Conventional Commits (`feat(widgets): add weather`, `fix(grid): …`)
- [ ] `bun test`, `bun run typecheck`, `bun run lint` and `bun run format:check` pass
- [ ] `bun run generate` is run and the generated files are committed
- [ ] A bug fix has a test that fails without it

### For a new or changed widget

- [ ] Everything is inside `src/widgets/<type>/` (plus the generated registry and docs)
- [ ] `index.ts` has a one-line description, my GitHub handle as `author`, `requires` and `platforms`
- [ ] Every option has a description; credentials come from env vars in `requires.env`, not options
- [ ] Programs and the network are reached only through `ctx` (`ctx.exec`, `ctx.fetch`)
- [ ] Fixtures cover the interesting cases, and tests use them (no real accounts)
- [ ] In `bun run widget:dev <type>`, data, loading (`l`), empty (`m`), error (`e`), tiny (`s`) and each theme (`t`) look right
- [ ] Colors come from `useTheme()` only
- [ ] The README says what the widget shows and why someone would want it
- [ ] No new runtime dependency, or the PR explains why it is needed, its size and license
