The reviewer approved pull request #{{pr}} (branch `{{branch}}`). Before the merge, bring the branch up to date and run its tests.

{{place}}

Keep command output short, because each later turn reads it again: send long build and test output to a log file, and show only the summary and the failures. Wait for a long run with one blocking command, not with repeated checks.

1. Run `git fetch origin` and merge `origin/{{base}}` into the branch. If a conflict comes, resolve it so that both changes keep their behavior. Commit and push. {{conflict}}
2. {{scope}} When the notes name a test server, use it. Other tasks run tests at the same time: on a shared test machine, use the folder of this slot, `{{folder}}`, for the repo copy, the logs and any database, also when the notes name one shared folder. Update the repo copy in it and keep its build folders such as `target`.
3. {{fixRule}}

A test that fails on `origin/{{base}}` in the same way is not a failure of this PR. Check it there once, and name it in the summary. Do not fix it here, and let it not fail this step: the drove fixes `{{base}}` in its full test set task.
4. Remove the logs and the databases of this task from the `{{folder}}` folder. Keep them only when a test still fails. Keep the repo copy and its build folders: the next task of this slot uses them. Also remove the `{{old}}` folder, if this task made one.
5. Write this JSON to `{{file}}`: `{"passed": true | false, "fixed": true | false, "summary": "<one line: what ran, and what failed, what you fixed or which conflicts you resolved>"}`.

Then reply only "Tests done".
