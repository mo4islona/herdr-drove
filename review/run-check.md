Task {{n}} of a review run: **run the full test set**. These tasks merged into `{{base}}` since the last full run: {{covers}}.

{{place}}

Keep command output short, because each later turn reads it again: send long build and test output to a log file, and show only the summary and the failures. Wait for a long run with one blocking command, not with repeated checks.

1. Run `git fetch`, then create a new branch from `{{from}}`. Name it `check-{{n}}`.
2. Run the full test set the way the repo's notes say (`AGENTS.md`, `CLAUDE.local.md`). When the notes name a test server, use it. Other tasks run tests at the same time: on a shared test machine, use the folder of this slot, `{{folder}}`, for the repo copy, the logs and any database. Update the repo copy in it and keep its build folders such as `target`. Remove the build folders first only when they are over {{limit}}.
3. If all tests pass, write this JSON to `{{file}}`: `{"passed": true, "summary": "<one line: what ran>"}`. Do not open a pull request.
4. If a test fails, find the cause and fix it with the smallest change. Run the failed tests again. Commit, push, and open a **draft** pull request against `{{base}}` with `gh pr create --draft --base {{base}}`. Then write this JSON to `{{file}}`: `{"pr": <PR number>, "branch": "<branch name>", "summary": "<one line: what failed and what you fixed>"}`.

Before you reply, remove the logs and the databases of this task from the `{{folder}}` folder. Keep them only when a test still fails. Keep the repo copy and its build folders. {{last}}

Then reply only "Task done". When there is a pull request, an independent reviewer reviews it next.
