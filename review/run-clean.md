Task {{n}} of a review run: **remove the files of the run on the test machine**. All other tasks of the run ended.

{{place}}

1. Find the test machine in the repo's notes (`AGENTS.md`, `CLAUDE.local.md`). If the notes name no test machine, go to step 4.
2. In the test folder on that machine, find each file and folder whose name starts with `{{id}}-`.
3. Stop the processes that run from these folders, such as a database server. Then remove the files and folders. Do not remove anything else.
4. Write this JSON to `{{file}}`: `{"summary": "<one line: what you removed and how much disk space it freed>"}`.

Then reply only "Task done".
