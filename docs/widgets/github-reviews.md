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
- `o`: open the PR in the browser. `y`: copy its link.
- `r`: load the list again. It also reloads every 2 minutes; `refresh` can
  change that, down to 30 s (GitHub's search allows 30 requests a minute).
- Keys bound under the widget's `actions:` run an action on the selected PR,
  with the placeholders `{{number}}`, `{{repo}}`, `{{owner}}`, `{{name}}`,
  `{{branch}}`, `{{url}}`, `{{title}}` and `{{author}}`. For example, Enter
  checks the PR out in a new tab:

```yaml
actions:
  checkout:
    kind: tab
    name: '{{repo}}#{{number}}' # PR numbers repeat across repos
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
