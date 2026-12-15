# Releasing dash

Releases are automatic: merging the release PR publishes everything. This page is for
maintainers.

## How a release happens

1. **PR titles are Conventional Commits** (`feat: …`, `fix(ctl): …`, `docs: …`), checked by the
   `PR title` workflow. PRs are squash-merged, so the title becomes the commit on `main`.
2. **release-please** (`.github/workflows/release.yml`) keeps a release PR open on `main` with the
   next version and the changelog. Before 1.0, `feat` bumps the minor version and `fix` the patch.
3. **Merging the release PR** tags `vX.Y.Z` and creates the GitHub Release. The same workflow
   then:
   - builds the four archives (`dash-<target>.tar.gz`, each with `bin/dash` and
     `libexec/dash/dash`) and `checksums.txt` on Linux, where Bun cross-compiles all of them
   - smoke-tests each archive on its own platform: `--version`, `-c 'echo ok'`, and the first
     frame of the dashboard in a pseudo-terminal, quit with `q`
   - only when all four pass: attaches the archives and checksums to the release, publishes
     `@rsbh/dash` to npm with provenance, and writes `Formula/dash.rb` in
     [rsbh/homebrew-tap](https://github.com/rsbh/homebrew-tap)

CI runs the same build and smoke test on every PR (`.github/workflows/ci.yml`), so a release
should not be the first time a problem shows.

## Setup (once)

| Where             | What                                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm               | Claim `@rsbh/dash`, then either add **trusted publishing** for `rsbh/dash`, workflow `release.yml` (preferred: no token), or create an automation token and save it as the `NPM_TOKEN` secret. |
| GitHub, rsbh/dash | Secret `HOMEBREW_TAP_TOKEN`: a fine-grained token with **Contents: read and write** on `rsbh/homebrew-tap` only.                                                                               |
| GitHub, rsbh/dash | Settings → Actions → General: allow GitHub Actions to create pull requests (release-please needs it).                                                                                          |

## The first release

`release-please-config.json` has `"release-as": "0.1.0"` so the first release is 0.1.0. **Remove
that line in the first PR after 0.1.0 is out**, or every later release PR will ask for 0.1.0 again.

## Build and test locally

```sh
bun scripts/build-binaries.ts                       # all four archives in dist-bin/
python3 -I scripts/smoke-binary.py dist-bin/dash-darwin-arm64.tar.gz "$(node -p "require('./package.json').version")"
bun scripts/homebrew-formula.ts --version 0.1.0 --checksums dist-bin/checksums.txt
```

To try one platform quickly, build just its archive. This replaces `dist-bin/`, so the formula
step above needs a full build again afterwards:

```sh
bun scripts/build-binaries.ts --target darwin-arm64
```
