# Start work

Press `s` on a Linear card or a GitHub PR, and dash gets a coding agent
working on it: in the right project, on the right branch, in a new tab named
after the story. Run it from the shell, a script or another agent with
`dash start ENG-123`.

It needs dash running in Rex or Herdr, and your projects in
[projects.yaml](projects.md).

## What happens

1. **The tab is open already?** A tab named after the story (`ENG-123`, or
   `acme/api#42` for a PR) is shown, and nothing else happens.
2. **Which project.** A PR whose repository is exactly one project's `repo`
   goes to that project. Otherwise dash asks the picker agent (`claude` by
   default, in non-interactive mode) with the story and your projects list, and
   gets back a project, a branch name and a one-line reason. If the picker is
   not installed, takes longer than 60 seconds, or answers with something dash
   cannot use (a project not in the list, a bad branch name), you pick the
   project yourself, with the reason shown.
3. **Which branch.** The story's own branch wins: Linear's suggested branch
   name, or the PR's head branch (a fork's PR goes to a local `pr-<number>`
   branch). Only a story without one uses the picker's name, or one made from
   the story, like `eng-123-fix-login-redirect`.
4. **You confirm.** A dialog shows the project and its folder, the branch, the
   agent and the reason: Enter starts, `p` picks another project (type to
   filter), `b` edits the branch name, Esc cancels. Nothing has changed yet.
5. **git prepares the branch** (dash runs git itself; nothing the AI wrote is
   run). It fetches `origin`, then switches to the local branch, tracks the
   remote one, or creates it from the latest `origin/<defaultBranch>`. A local
   branch behind origin is fast-forwarded; one that has diverged stops the
   flow. A PR's branch must be fetched, or nothing starts. If the
   project has uncommitted changes, dash stops and switches nothing (unless it
   is on that branch already): commit or stash them, or use worktree mode.
6. **The agent starts** in a new tab named after the story, in the project's
   folder (or the worktree), with the story as its first message.

Each step shows in the status line. A step that fails stops the rest and says
why; the steps before it stand.

## Config

All optional. These are the defaults:

```yaml
agents:
  default: claude
  claude:
    command: [claude]
    pick: [claude, -p, --output-format, json, --model, haiku]
  codex:
    command: [codex]
    pick: [codex, exec, --skip-git-repo-check, '-']

startWork:
  picker: claude # an agent with a pick command, or none to always pick yourself
  confirm: true # false starts without the dialog
  branchMode: switch # or worktree
  # worktreeDir: ~/code/.worktrees
  prompt: |
    Work on {{identifier}}: {{title}}
    {{url}}

    You are in the {{project}} project, on branch {{branch}}.

    {{description}}
```

| Agent field | Meaning                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| `command`   | How to start the agent in the new tab: a list, or one string (`claude --model opus`).                    |
| `pick`      | A non-interactive run for picking the project; dash writes the request to its stdin and reads JSON back. |
| `promptVia` | `argv` (default): the prompt is the last argument. `send`: dash types it into the agent after it starts. |

`agents.default` is the agent for projects that do not set their own `agent`
in projects.yaml. Add other agents under their own name:

```yaml
agents:
  default: codex
  aider: { command: aider, promptVia: send }
```

`startWork.prompt` can use `{{identifier}}`, `{{title}}`, `{{description}}`,
`{{url}}`, `{{branch}}`, `{{project}}` and `{{source}}` (`linear` or `github`).
The description is cut at 4 kB. A prompt over 32 kB is typed in rather than
passed as an argument.

### Worktree mode

With `branchMode: worktree`, the repository you have open is left alone: the
branch gets its own folder, `<repo>/../.worktrees/<project id>/<branch>` (or
under `worktreeDir`), made with `git worktree add` and reused next time. A `/`
in the branch name is written `%2F` in the folder name, so `feat/example` and
`feat-example` get different folders. Use it when you keep uncommitted work
around, or run several agents at once.

## From the shell

```sh
dash start ENG-123
dash start acme/api#42
dash start https://linear.app/acme/issue/ENG-123/fix-login-redirect
dash start ENG-123 --project api --branch eng-123-login --agent codex --yes --json
```

`--project`, `--branch` and `--agent` skip those choices (with `--project`, no
AI is asked). The dialog appears in the terminal; without one (a script, an
agent), pass `--yes`, or dash exits with code 2. With `--json`, stdout is the
outcome:

```json
{
  "outcome": "opened",
  "tab": "ENG-123",
  "project": "api",
  "path": "/home/sam/code/api",
  "branch": "sam/eng-123-fix-login-redirect",
  "agent": "claude"
}
```

`outcome` is `opened`, `reused` (the tab was open) or `cancelled`. Linear
stories need `LINEAR_API_KEY`, PRs `GITHUB_TOKEN`, as for the widgets.

## Privacy

To pick the project, dash sends the story (identifier, title, team, labels and
up to 4 kB of description) and your projects' ids, names, repos, descriptions
and tracker hints to the picker agent, which sends them to its AI provider.
Folder paths are not sent. To keep stories off the network, set
`startWork.picker: none` and pick the project yourself, or put the project in
projects.yaml with a `repo` that matches your PRs.
