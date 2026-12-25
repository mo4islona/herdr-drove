Review pull request #{{pr}} “{{title}}” (branch `{{branch}}`). Its branch is checked out here, so the working tree has its code. Read the PR description first.

This is a read-only review: do not edit, commit or push anything. Do not run the full test set. To check a finding, you can run single tests where the repo notes say tests run, in a folder of your own (`review-{{pr}}`) on a shared test machine.

Check four things, in this order:

1. **Bugs.** Logic errors, unhandled edge cases, wrong error handling, races, resource leaks, security holes, broken contracts with callers.
2. **Complexity.** Judge the whole change against its base branch. Say what it adds in total, and whether a much simpler design gives the same guarantees. Flag abstractions, layers or options that the change does not need today.
3. **Reuse.** Flag new code that duplicates a helper, type or pattern that already exists in the repo.
4. **Comments.** Flag a new comment that only restates the code, and a new public API item with no doc comment.

Verify each finding against the code before you report it. For each finding give `file:line`, what is wrong, a concrete failure or cost, and the fix. The findings with severity {{block}} block this task.

Write two files, in this order:

1. The review as Markdown to `{{file}}`. Number the findings F1, F2, ...
2. This JSON to `{{json}}`:
   `{"findings": [{"id": "F1", "severity": "bug" | "complexity" | "reuse" | "comment" | "nit", "status": "new", "title": "...", "where": "file:line"}]}`
   With no findings, write `{"findings": []}`.

Then reply only "Review written".
