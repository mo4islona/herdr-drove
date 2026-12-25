# Herdr Drove

A Herdr mod for cross-model code review, and **Drove**: a long run that takes a plan
file, splits it into tasks, and drives each task to a merged pull request with an author agent,
a reviewer agent from another model family, and an orchestrator on top.

## What it does

**Review** (tab bar button and command palette)

- Reviews the work in the current tab with a reviewer from the other model family
  (Claude Code reviews Codex, Codex reviews Claude Code).
- Opens the reviewer in a split next to the author, shows the result, and sends approved findings
  back to the author.
- Re-review after fixes, with the earlier findings carried over.

**Drove** (`Start a drove from a plan`)

1. The orchestrator splits a plan file into tasks, each with an effort (Quick, Standard, Deep) and an
   optional dependency on an earlier task.
2. Each task becomes one draft PR. The author writes it; a fresh reviewer reviews it; the
   orchestrator reads the review and decides: approve, fix, or arbitrate.
3. Disputes and the round limit go to the orchestrator as an arbiter first. Only findings that the
   code cannot settle reach you.
4. Minor findings (reuse, comment, nit) get one fix with no new round.
5. Before the merge, the author merges the base into the branch and runs the full test set once.
   A merge conflict sends the task back to that step.
6. Approved PRs are squash-merged, and tasks that depend on them start.

Up to N tasks run at once (default 3). Each extra slot is an author agent in its own git worktree,
in its own tab. The panel next to the author shows progress, the task in work, links to the PR and
agents, and the decisions that need you. A click on a task shows its details.

## Requirements

- Herdr app with `hc` (herdr-core), and the `workspace-chrome` mod icons.
- `gh`, authenticated for the repo.
- `claude` CLI (the orchestrator runs `claude -p`) and `codex`, for the two model families.

## Install

```sh
./install.sh          # links review/ to ~/.config/herdr-app/mods/review
./install.sh --copy   # copies it instead
```

The mod name stays `review`, so its commands are `review.start`, `review.run`, `review.showrun`
and the rest.

### Sidebar group (optional)

`patches/agents-drove-group.diff` adds a group named after each drove to an `agents` sidebar mod. It lists
each slot's author and the reviewers of its tasks, with a done/total count. The drove state is in
shared state (`review.runs`), so the patch reads only that.

### Tab group (optional)

`patches/tabs-drove-group.diff` shows the tabs of each drove as one tab in a `tabs` mod:
the drove title and done/total, with the task of the active tab and the status of all its tabs. A click opens the main tab
with the panel. Its arrow lists the tasks in work, each with the status of its tab.

## Configuration

Constants at the top of `review/run.js`:

| Constant | Meaning |
|---|---|
| `PRESETS` | Rounds, reviewer effort and blocking severities per effort level |
| `ORCHESTRATOR` | The orchestrator model and effort |
| `DEFAULT_PARALLEL` | Tasks at once for a new drove |
| `MAX_ARBITRATIONS`, `MAX_SYNCS` | Limits before a task comes to you |

The prompts are the `*.md` templates in `review/`. `run-*.md` are the drove templates.

## Notes

- Saving a file in the mod folder reloads the mod. Do not edit it while a drove sends a prompt.
- Worktrees live in `<repo parent>/.herdr-worktrees/<repo>-s<k>` and are removed when the drove ends.
  Each slot gets its own `CARGO_TARGET_DIR` inside its worktree.
- Agents may ask to trust a new worktree folder. The drove never answers that prompt; it notifies you.
