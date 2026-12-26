The reviewer reviewed pull request #{{pr}} (branch `{{branch}}`). The review is in `{{review}}`.

You already work in a worktree of your own: do not run `git worktree add`. Switch branches in the current folder.

Answer these findings: {{ids}}. {{note}}

{{optional}}

- Fix each finding that is real.
- Reject a finding only when it is wrong. Give a reason that the reviewer can check in the code.
- Do not change code that no finding asks for.
- Run only the tests that cover your change, where the repo notes say tests run (for example a test server in `CLAUDE.local.md`). Other tasks of this run use the same machines at the same time: on a shared test machine, copy the repo to a folder of your own, `task-{{n}}` in the test folder, and not to the shared copy. Do not run the full test set, also when the repo notes ask for it after each change: the drove runs it.

Commit and push to the PR branch. Then write this JSON to `{{reply}}`:
`{"findings": [{"id": "F1", "action": "fixed" | "rejected", "reason": "..."}]}`

Then reply only "Fixes done".
