# Releasing dash

You release by publishing a GitHub Release; CI does the rest. This page is for maintainers.

## How to release

1. On GitHub, **Releases → Draft a new release**. Create a new tag `vX.Y.Z` on `main` (for
   example `v0.2.0`, or `v0.2.0-rc.1` for a prerelease), write the notes (or use **Generate
   release notes**), and **Publish release**.
2. The `Release` workflow (`.github/workflows/release.yml`) then:
   - takes the version from the tag and writes it into `package.json` for this run only.
     `package.json` on `main` stays at `0.0.0`: never bump it by hand
   - builds the four archives (`dash-<target>.tar.gz`, each with `bin/dash` and
     `libexec/dash/dash`) and `checksums.txt` on Linux, where Bun cross-compiles all of them
   - smoke-tests each archive on its own platform: `--version`, `-c 'echo ok'`, and the first
     frame of the dashboard in a pseudo-terminal, quit with `q`
   - only when all four pass: attaches the archives, `dash-installer.sh` and `checksums.txt` to
     your release, publishes `@rsbh/dash` to npm with provenance (a prerelease under the `next`
     tag), and writes `Formula/dash.rb` in
     [rsbh/homebrew-tap](https://github.com/rsbh/homebrew-tap)

A tag that is not `vX.Y.Z` fails the first job, before anything is built. If a later job fails
(say npm is down), re-run the failed jobs from the workflow run: uploads replace what is there,
and the tap commit is skipped when the formula is unchanged.

The CLI does the same as the web page:

```sh
gh release create v0.2.0 --target main --generate-notes
```

## One-time setup

| Where             | What                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm               | On npmjs.com, @rsbh/dash → Settings → **Trusted publishing**: GitHub Actions, repository `rsbh/dash`, workflow `release.yml`. No token or secret: the workflow proves who it is with GitHub's OIDC token. |
| GitHub, rsbh/dash | Secret `HOMEBREW_TAP_TOKEN`: a fine-grained token with **Contents: read and write** on `rsbh/homebrew-tap` only.                                                                                          |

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
