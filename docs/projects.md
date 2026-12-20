# Projects

dash keeps a list of your local projects: what each is called, which GitHub
repository it is, and which folder it lives in. The projects widget lists them,
`dash open` jumps to one, and AI agents and scripts read the list with
`dash projects --json`.

## Where the file lives

`projects.yaml` (or `projects.yml`, or `projects.json`) in the same folder as
the config: `~/.config/dash/` by default, or `$XDG_CONFIG_HOME/dash/`. When the
config comes from `--config`, the projects file is looked for next to it.
`--projects <path>` uses another file.

There is no file until you add a project. dash runs fine without one; the
projects widget then says how to add one.

## Example

```yaml
projects:
  - id: api
    name: Acme API
    repo: acme/api
    path: ~/code/api
    tags: [backend, payments]
    description: Payments and auth service (Go)
    defaultBranch: main
    linear: { teams: [ENG], labels: [backend] }
    workspace: acme

  - id: web
    name: Acme Web
    repo: acme/web
    path: ~/code/web
    tags: [frontend]
    workspace: acme
```

[examples/projects.yaml](../examples/projects.yaml) has the same, with comments.

## Fields

| Field           | Required | What it is                                                                        |
| --------------- | -------- | --------------------------------------------------------------------------------- |
| `id`            | yes      | Short and unique, in kebab-case (`api`, `web-app`). Tabs and `dash open` use it.  |
| `name`          | yes      | What lists show.                                                                  |
| `repo`          | yes      | The GitHub repository, `owner/name`.                                              |
| `path`          | yes      | The folder. `~` is your home folder; a relative path starts at the file's folder. |
| `tags`          | no       | Words to filter by, such as `backend`.                                            |
| `description`   | no       | A line about the project, for you and for AI agents.                              |
| `defaultBranch` | no       | The branch work starts from. Default `main`.                                      |
| `linear`        | no       | `teams` and `labels` whose Linear issues belong here.                             |
| `jira`          | no       | `projects` whose Jira issues belong here.                                         |
| `agent`         | no       | The coding agent to use for this project.                                         |
| `workspace`     | no       | The Herdr space its tabs open in ([below](#workspaces)). Default `default`.       |

## Workspaces

In Herdr, a project's tabs open in the space named by its `workspace`:
opening the project (Enter in the projects widget, `dash open`) and starting
work on one of its stories or pull requests both put their tab there. Projects
with the same `workspace` share a space, so related ones (an API and its web
app) stay together. A project without `workspace` opens in the space named
`default`.

- The first time, dash makes the space, in the project's folder, with the
  project's tab in it. After that it uses the space with that name, so a space
  you named yourself is used too; with two of the same name, the first.
- A tab already open for the project is shown where it is, never moved.
- Rex does not use workspaces yet: there a project's tab opens in the session
  you are in.

## Checks

Loading stops with an error naming the field (and its line) when a required
field is missing, `repo` is not `owner/name`, an `id` is not kebab-case, two
projects share an `id`, or a field is unknown.

A folder that does not exist, or is not a git repository, is only a warning:
the project still loads, and the widget and `dash projects` show the warning
in place of its branch.

## While dash runs

Saving the file updates the projects widget within a couple of seconds. If the
saved file has a problem, dash keeps the previous list and shows a banner with
the problem until you fix it. `R` reloads it too.

## Commands

```sh
dash projects                    # the list, as a table
dash projects --json             # the list as JSON: absolute paths, defaults, warnings, branch
dash projects add                # add the repository you are in
dash projects add ~/code/web --tags frontend --id web --workspace acme
dash projects rm web             # asks first; --yes does not
dash open api                    # show the api tab, or open one in its folder
```

`dash projects add [path]` reads the repository: its top folder, `repo` from
the `origin` remote, and `defaultBranch` from `origin`'s default branch. The id
and name come from the folder name. `--id`, `--name`, `--repo`, `--tags a,b`,
`--agent` and `--workspace` set them instead. Without an `origin` remote, pass
`--repo owner/name`. A folder that is already a project is not added twice.

`add` and `rm` keep the comments and order in the file. They create the file
when there is none.

`dash open <project>` takes an id or a name (case does not matter). It shows
the tab named after the project's id, or opens a new one with that name in the
project's folder and workspace. It needs Rex or Herdr; an unknown project lists close ids.

## The projects widget

```yaml
widgets:
  - id: projects
    type: projects
    position: { col: 0, row: 0 }
```

See [the widget's page](widgets/projects.md) for its keys and options.
