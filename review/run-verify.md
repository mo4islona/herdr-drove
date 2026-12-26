The reviewer approved pull request #{{pr}} (branch `{{branch}}`). Before the merge, bring the branch up to date and run its tests.

You already work in a worktree of your own: do not run `git worktree add`. Switch branches in the current folder.

1. Run `git fetch origin` and merge `origin/{{base}}` into the branch. If a conflict comes, resolve it so that both changes keep their behavior. Commit and push. {{conflict}}
2. {{scope}} When the notes name a test server, use it. Other tasks run tests at the same time: on a shared test machine, use a folder of your own, `task-{{n}}`, for the repo copy, the logs and any database, also when the notes name one shared folder.
3. If a test fails because of this PR or the merge, fix the cause with the smallest change. Commit, push, and run the failed tests again. Do not change code that no failed test asks for.
4. Remove what you made for this task on the test machine: the `task-{{n}}` folder, its logs and its databases. Keep them only when a test still fails.
5. Write this JSON to `{{file}}`: `{"passed": true | false, "fixed": true | false, "summary": "<one line: what ran, and what failed, what you fixed or which conflicts you resolved>"}`.

Then reply only "Tests done".
