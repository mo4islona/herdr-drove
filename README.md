<img src="docs/logo.svg" width="72" alt="Herdr Drove logo">

# Herdr Drove

Give Drove a plan and get back merged pull requests. One AI model writes the code, a different one reviews
it, and you step in only for the decisions that need you. Drove is a mod for [Herdr](https://herdr.dev).

![Drove turns a plan into six tasks, reviews each one and merges the pull requests](docs/drove.gif)

## Features

### Turn a plan into merged pull requests

- **Hand over the whole plan.** Paste it or open a file. Drove divides it into small tasks and shows you the
  list before any work starts.
- **Get more done at once.** Several tasks move forward together, and the ones that depend on another wait for
  their turn.
- **Get a second opinion on every change.** A different model reviews each task, so it can see what the author
  missed.
- **Put the care where the risk is.** Give a small change a quick look and a risky one a deep review.
- **Answer only the questions that matter.** Most disagreements between the author and the reviewer are settled
  without you. When one is a product choice, you decide with one click.
- **See why.** Each finding reads like a conversation: what the reviewer found, what the author answered, and
  how it ended.
- **Merge with confidence.** Choose when to run the full suite and how many PRs can verify at once. If you prefer to
  merge yourself, Drove leaves the pull requests open.
- **Know where things stand.** One panel shows what is done, what is in progress and what waits for you.
- **Step in at any time.** Open any agent and watch it work, or pause the drove.
- **Choose your models.** Pick who writes, who reviews and who makes the decisions.

### Review a single pull request

- **Start a review in one click** for the work in front of you.
- **Read the findings first.** Nothing goes back to the author until you approve it.
- **Check the fixes.** The same reviewer looks again and tells you what is fixed and what is still open.

## How a drove works

1. A plan in the exact format (see [Write a plan](#write-a-plan)) keeps its tasks as written. The orchestrator
   splits a plan in free text into tasks, each with an effort, checks and an optional dependency on an earlier task.
2. The author writes the task and opens a draft PR. A fresh reviewer reviews it. The orchestrator reads the
   review and decides: approve, fix, or arbitrate.
3. Disputes and the round limit go to the orchestrator as an arbiter first. Only findings that the
   code cannot settle reach you.
4. Minor findings (reuse, comment, nit) get one fix with no new round.
5. The author updates the branch and checks the changes before merging. Choose a full run before each
   merge, every N merges, or **At the end**. The last option runs focused tests during review and one
   full suite on the merged base. A failure there can require a follow-up PR. From round two, the panel
   collects open reuse, comment, nit and low-impact complexity findings under **Deferred findings**.
   Bugs still block. The test concurrency limit covers verification and conflict retries in this mode.
   Focused tests inside author turns follow worker limits in the prompt.
   Task times estimate wall time by phase. Writing and fixes include their focused checks. Waiting
   includes scheduling and decisions. Older tasks may include queue time in the phase that followed.
6. Approved PRs are squash-merged, and tasks that depend on them start.
7. After the last merge, one task checks each acceptance criterion of the plan on the base branch. A criterion
   that does not hold goes to you: add a task for the gaps, check again, or accept as is.

## Requirements

- Herdr app with `hc` (herdr-core), and the `workspace-chrome` mod icons.
- `gh`, authenticated for the repo.
- `claude` CLI (the orchestrator runs `claude -p`) and `codex`, for the two model families.

## Install

Tell your agent in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: github.com/mo4islona/herdr-drove (copy review/ to mods/review/)
```

Or run this command:

```sh
curl -fsSL https://raw.githubusercontent.com/mo4islona/herdr-drove/main/install.sh | sh
```

This puts the mod in `~/.config/herdr-app/mods/review`. To update, move that
folder out of `mods/` and run the command again.

To work on the mod, clone the repo and link it:

```sh
./install.sh          # links review/ to ~/.config/herdr-app/mods/review
./install.sh --copy   # copies it instead
```

The mod name stays `review`, so its commands are `review.start`, `review.run`, `review.showrun`
and the rest.

### Write a plan

`skills/drove-plan` is a skill for Claude Code and Codex. It writes a plan in the exact format: a goal, acceptance
criteria, and numbered tasks, each with an effort, its dependencies and a `Done when:` list. The skill needs a
checkout, because its checker reads the plan with `review/plan.js`. In the root of the checkout, link it into the
skills of the two tools:

```sh
ln -s "$PWD/skills/drove-plan" ~/.claude/skills/drove-plan
ln -s "$PWD/skills/drove-plan" ~/.agents/skills/drove-plan
```

`node skills/drove-plan/check.mjs <plan.md>` reads a plan with the parser of the drove.

### Sidebar group (optional)

`patches/agents-drove-group.diff` adds a group named after each drove to an `agents` sidebar mod. It lists
each slot's author and the reviewers of its tasks, with a done/total count. The drove state is in
shared state (`review.runs`), so the patch reads only that.

### Tab group (optional)

`patches/tabs-drove-group.diff` shows the tabs of each drove as one tab in a `tabs` mod:
the drove title and done/total, with the task of the active tab and the status of all its tabs. A click opens the drove tab
that you saw last, or else the tab of the first task in work. Its arrow lists the tasks in work, each with the status of its tab.

## Configuration

Constants at the top of `review/run.js`:

| Constant | Meaning |
|---|---|
| `PRESETS` | Rounds, reviewer effort and blocking severities per effort level |
| `ORCHESTRATOR` | The orchestrator model and effort |
| `DEFAULT_PARALLEL` | Tasks at once for a new drove |
| `MAX_ARBITRATIONS`, `MAX_SYNCS` | Limits before a task comes to you |

The prompts are the `*.md` templates in `review/`. `run-*.md` are the drove templates.

## Tests

```sh
npm install
npm test
```

The tests run without Herdr: `tests/fake/` replaces its modules, and no agent or GitHub call is real.

## Notes

- Saving a file in the mod folder reloads the mod. Do not edit it while a drove sends a prompt.
- Worktrees live in `<repo parent>/.herdr-worktrees/<repo>-s<k>` and are removed when the drove ends.
  Each slot gets its own `CARGO_TARGET_DIR` inside its worktree.
- Agents may ask to trust a new worktree folder. The drove never answers that prompt; it notifies you.

## License

[MIT](LICENSE)
