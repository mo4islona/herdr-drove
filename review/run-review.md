Review pull request #{{pr}} “{{title}}” (branch `{{branch}}`). Its branch is checked out here, so the working tree has its code. Read the PR description first.

{{task}}

Do not run `git worktree add`: to read another branch, use `git show <branch>:<path>` or `git diff`.

This is a read-only review: do not edit, commit or push anything. Do not run the full test set. To check a finding, you can run single tests where the repo notes say tests run, in a folder of your own (`review-{{pr}}`) on a shared test machine.

Check five things, in this order:

0. **Done.** {{done}}
1. **Bugs.** Logic errors, unhandled edge cases, wrong error handling, races, resource leaks, security holes, broken contracts with callers.
2. **Complexity.** Judge the whole change against its base branch. Say what it adds in total, and whether a much simpler design gives the same guarantees. Flag abstractions, layers or options that the change does not need today.
3. **Reuse.** Flag new code that duplicates a helper, type or pattern that already exists in the repo.
4. **Comments.** Flag a new comment that only restates the code, and a new item of the deliberate public API: an SDK or library interface that users call, a user-facing endpoint, a CLI command or option, or a user config key, with no doc comment. Do not flag code that is public only for other modules or crates of the repo, for example a `pub` item of an internal Rust crate: a missing doc comment there is not a finding.

Verify each finding against the code before you report it. For each finding give `file:line`, what is wrong, a concrete failure or cost, and the fix.

Give each bug an impact:
- `high`: data loss, a wrong result that users see, a security hole, or a crash in a main path.
- `medium`: wrong behavior in an edge case that normal use can reach.
- `low`: a rare edge case, or a small cost.

Write two files, in this order:

1. The review as Markdown to `{{file}}`. Number the findings F1, F2, ...
2. This JSON to `{{json}}`:
   `{"findings": [{"id": "F1", "severity": "bug" | "complexity" | "reuse" | "comment" | "nit", "impact": "high" | "medium" | "low", "status": "new", "title": "...", "where": "file:line"}]}`
   Give `impact` for bugs only.
   With no findings, write `{"findings": []}`.

Before you reply, remove your `review-{{pr}}` folder on the test machine, if you made one.

Then reply only "Review written".
