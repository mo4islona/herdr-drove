Review {{target}}. {{access}} Read the PR description first, if there is one.

This is a read-only review: do not edit, commit or push anything.

Check four things, in this order:

1. **Bugs.** Logic errors, unhandled edge cases, wrong error handling, races, resource leaks, security holes, broken contracts with callers.
2. **Complexity.** Judge the whole change against its base branch, not only its separate parts.
   - Say what the change adds in total: production lines, new state, new concepts and the mechanisms that interact.
   - Answer: can a much simpler design give the same guarantees? If yes, describe it.
   - Flag abstractions, layers, options, generics or configuration that the change does not need today, and show the simpler version.
   - Start this section with a short verdict on the total complexity, also when you have no findings.
3. **Reuse.** Flag new code that duplicates a helper, type or pattern that already exists in the repo. Name the existing code to use instead.
4. **Comments.** A comment must state only what the code cannot show: a non-obvious constraint, an invariant, or why the code does not use the obvious way.
   - Flag a new comment that restates the code, narrates the change, or justifies it to a reviewer. The fix is to delete it.
   - Flag a new item of the deliberate public API: an SDK or library interface that users call, a user-facing endpoint, a CLI command or option, or a user config key, that has no doc comment. Give the doc comment to add. Do not flag code that is public only for other modules or crates of the repo, for example a `pub` item of an internal Rust crate: a missing doc comment there is not a finding.

Rules:

- Verify each finding against the code before you report it. No guesses, no style-only remarks. Comment findings are not style-only.
- For each finding give `file:line`, what is wrong, a concrete failure or cost, and the fix.
- Order the findings by severity: bug, then complexity, then reuse, then comments, then nits.
- Group the comment findings in one list: one line for each, with `file:line`.
- If a category has no findings, say so in one line. The complexity verdict is still necessary.

Write the complete review as Markdown to `{{file}}`. Write that file once, when the review is final. Then reply only "Review written to {{file}}".
