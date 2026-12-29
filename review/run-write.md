Task {{n}} of {{total}} of a review run: **{{title}}**

{{place}}

Keep command output short, because each later turn reads it again: send long build and test output to a log file, and show only the summary and the failures. Wait for a long run with one blocking command, not with repeated checks.

{{body}}
{{criteria}}

1. Run `git fetch`, then create a new branch from `{{from}}`. Name it for this task.
2. Do the task. {{tests}} Other tasks of this run use the same machines at the same time: on a shared test machine, use the folder of this slot, `{{folder}}` in the test folder, and not the shared copy. The next task of this slot uses the folder again: update the repo copy in it, for example with `rsync --delete` that keeps the build folders such as `target`. Do not remove the folder: the drove removes it after its last task. {{cores}}
3. Commit, push, and open a **draft** pull request against `{{base}}` with `gh pr create --draft --base {{base}}`.
4. Write this JSON to `{{file}}`: `{"pr": <PR number>, "branch": "<branch name>"}`.

Then reply only "Task done". An independent reviewer reviews the PR next.
