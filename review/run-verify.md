The reviewer approved pull request #{{pr}} (branch `{{branch}}`). Before the merge, bring the branch up to date and run its tests.

{{place}}

Keep command output short, because each later turn reads it again: send long build and test output to a log file, and show only the summary and the failures. Wait for a long run with one blocking command, not with repeated checks.

1. Run `git fetch origin` and merge `origin/{{base}}` into the branch. If a conflict comes, resolve it so that both changes keep their behavior. Commit and push. {{conflict}}
2. {{scope}} When the notes name a test server, use it. Other tasks run tests at the same time: on a shared test machine, use a folder of your own, `{{folder}}`, for the repo copy, the logs and any database, also when the notes name one shared folder.
3. {{fixRule}}

A test that fails on `origin/{{base}}` in the same way is not a failure of this PR. Check it there once, and name it in the summary. Do not fix it here, and let it not fail this step: the drove fixes `{{base}}` in its full test set task.
4. Remove what you made for this task on the test machine: the `{{folder}}` folder, its logs and its databases. Keep them only when a test still fails.
5. Write this JSON to `{{file}}`: `{"passed": true | false, "fixed": true | false, "summary": "<one line: what ran, and what failed, what you fixed or which conflicts you resolved>"}`.

Then reply only "Tests done".
