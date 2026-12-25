The reviewer approved pull request #{{pr}} (branch `{{branch}}`). Before the merge, bring the branch up to date and run the full test set once.

1. Run `git fetch origin` and merge `origin/{{base}}` into the branch. If a conflict comes, resolve it so that both changes keep their behavior. Commit and push. {{conflict}}
2. Run the full test set the way the repo's notes say (`AGENTS.md`, `CLAUDE.local.md`). When the notes name a test server, use it. Other tasks run their full set at the same time: on a shared test machine, use a folder of your own, `task-{{n}}`, for the repo copy, the logs and any database, also when the notes name one shared folder.
3. If a test fails because of this PR or the merge, fix the cause with the smallest change. Commit, push, and run the failed tests again. Do not change code that no failed test asks for.
4. Write this JSON to `{{file}}`: `{"passed": true | false, "fixed": true | false, "summary": "<one line: what ran, and what failed, what you fixed or which conflicts you resolved>"}`.

Then reply only "Tests done".
