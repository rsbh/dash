<!-- Generated from src/widgets/github-reviews/README.md by scripts/gen-widget-docs.ts. Edit that file, then run `bun run generate`. -->

# Reviews

Open pull requests waiting for your review on GitHub, most recently updated
first, with who opened them and their checks. Pairs well with `github-prs`.

## Example

<!-- example:start -->

```yaml
widgets:
  - id: github-reviews
    type: github-reviews
    position: { col: 0, row: 0, colSpan: 2 }
    options:
      limit: 10
```

<!-- example:end -->

## Options

<!-- options:start -->

| Option    | Type           | Default        | Description                                                                                    |
| --------- | -------------- | -------------- | ---------------------------------------------------------------------------------------------- |
| `repos`   | list of string | `[]`           | Only PRs in these repositories: owner/name, or owner/* for all of an owner. Empty: everywhere. |
| `exclude` | list of string | `[]`           | Leave out PRs in these repositories (owner/name or owner/*)                                    |
| `limit`   | whole number   | `20`           | How many PRs to show at most                                                                   |
| `host`    | string         | `"github.com"` | GitHub host; for GitHub Enterprise, also set GH_HOST and GH_ENTERPRISE_TOKEN                   |
| `claude`  | object         | `{}`           | The Claude review choice of the Enter menu                                                     |

<!-- options:end -->

## Requirements

<!-- requires:start -->

- Platforms: macOS, Linux
- Environment variables: `GITHUB_TOKEN`

<!-- requires:end -->

## Token

The widget reads a GitHub token from `GITHUB_TOKEN`, never from the config.
Make a token at <https://github.com/settings/tokens>, or use the one the GitHub
CLI has: `export GITHUB_TOKEN=$(gh auth token)`. A classic token needs the
`repo` scope to list PRs in private repositories, and that scope can also
write to them; dash only reads. A fine-grained token can be read-only, but it
covers one owner (you or one organization), so PRs elsewhere are not listed.
Set the token in your shell profile and restart dash. `GITHUB_TOKEN` is only ever sent
to github.com. For GitHub Enterprise, set `host` in the config, and in your
environment set `GH_HOST` to the same host and `GH_ENTERPRISE_TOKEN` to a token
from it: dash sends a token to another host only when your environment names it,
so a config change alone cannot send your token somewhere new.

## Each row

`owner/repo#number` `@author` title, and on the right:

| Marker                   | ASCII             | Meaning                            |
| ------------------------ | ----------------- | ---------------------------------- |
| `◌`                      | `D`               | Draft                              |
| `●` green / red / yellow | `ok` / `x` / `..` | Checks passing / failing / running |
| `✓`                      | `A`               | Approved                           |
| `✗`                      | `C`               | Changes requested                  |
| `○`                      | `R`               | Review required                    |

The ASCII markers are used when the terminal's locale is not UTF-8.

## Keys

- `j` / `k` or the arrows: move through the list.
- Enter: a menu for the selected PR. Pick with `j`/`k` and Enter, or with
  its number; Esc closes it.
  1. **Open in browser**: the PR's page.
  2. **Open in new tab**: a tab named `owner/name#number` (PR numbers repeat
     across repositories) in the project's folder. It fetches the PR from
     `origin`, switches to its branch (a fork's PR goes to a local `pr-<number>`
     branch), fast-forwards it, and leaves your shell open. When a tab with
     that name is open already, it is shown instead.
  3. **Open in new tab with Claude**: the same, then runs `claude` with a
     prompt asking it to review the PR. Claude does not start if the checkout
     failed.
- `s`: [start work](../start-work.md) on the PR: its branch, in its
  project, with a coding agent in a new tab named `owner/name#number`.
- `o`: open the PR in the browser. `y`: copy its link.
- `r`: load the list again. It also reloads every 2 minutes; `refresh` can
  change that, down to 30 s (GitHub's search allows 30 requests a minute).

The tab choices need dash running in Rex or Herdr, and a project for the PR's
repository in your [projects file](../projects.md): run
`dash projects add` in your clone. Without one, the menu says so and only the
browser choice works. The checkout never discards work: when local changes or
commits are in the way, it stops with git's message in the tab. It may have
switched to the PR's branch by then, but nothing is discarded.

`claude.command` and `claude.prompt` change what the third choice runs. The
prompt may use `{{number}}`, `{{title}}`, `{{url}}`, `{{branch}}` and `{{repo}}`;
the command is split on spaces.

```yaml
widgets:
  - id: reviews
    type: github-reviews
    position: { col: 0, row: 0 }
    options:
      claude:
        command: claude --model opus
        prompt: 'Review {{repo}}#{{number}} ({{url}}) for security problems only'
```

Keys bound under the widget's `actions:` run an action on the selected PR in
place of the widget's own, with the placeholders `{{number}}`, `{{repo}}`,
`{{owner}}`, `{{name}}`, `{{branch}}`, `{{url}}`, `{{title}}` and `{{author}}`.
Binding `enter` replaces the menu:

```yaml
actions:
  checkout:
    kind: tab
    name: '{{repo}}#{{number}}'
    cwd: '~/code/{{name}}'
    command: 'gh pr checkout {{number}} -R {{repo}}'

widgets:
  - id: reviews
    type: github-reviews
    position: { col: 0, row: 0 }
    actions: { enter: checkout }
```

## Notes

- With no matching PRs it says "No reviews requested".
- When the token is missing, wrong or out of requests, or GitHub cannot be
  reached, the widget says why and what to do, and tries again on the next refresh.
